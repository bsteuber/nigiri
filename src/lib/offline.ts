import { writable } from 'svelte/store';
import type { GameResult, RegistrationStatus } from '../engine/types.ts';

export interface OfflineMutation {
  id: string;
  seq: number;
  editRevision: number;
  slug: string;
  kind: 'player_checkin' | 'game_result';
  url: string;
  method: 'PATCH';
  payload: Record<string, unknown>;
  label: string;
  createdAt: string;
}

export interface SyncConflict {
  id: string;
  slug: string;
  mutation: OfflineMutation;
  message: string;
  serverRecord: Record<string, unknown> | null;
  retryableForce: boolean;
}

export interface OfflineQueueState {
  online: boolean;
  syncing: boolean;
  pendingCount: number;
  conflicts: SyncConflict[];
  authRequired: boolean;
}

const DB_NAME = 'nigiri_offline_v1';
const DB_VERSION = 2;
const MUTATION_STORE = 'mutations';
const CONFLICT_STORE = 'conflicts';

let localSeq = 0;
function nextSeq(): number {
  localSeq = (localSeq + 1) % 1000;
  return Date.now() * 1000 + localSeq;
}

function openIdb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is not available in this browser'));
  }
  return new Promise((resolve, reject) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(MUTATION_STORE)) {
          db.createObjectStore(MUTATION_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(CONFLICT_STORE)) {
          db.createObjectStore(CONFLICT_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
    } catch (err) {
      reject(err);
    }
  });
}

async function idbGetMutations(slug: string): Promise<OfflineMutation[]> {
  if (typeof indexedDB === 'undefined') return [];
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MUTATION_STORE, 'readonly');
    const req = tx.objectStore(MUTATION_STORE).getAll();
    req.onsuccess = () => {
      const all = (req.result as OfflineMutation[]) ?? [];
      resolve(
        all
          .filter((m) => m.slug === slug)
          .map((m) => ({
            ...m,
            seq: typeof m.seq === 'number' ? m.seq : Date.parse(m.createdAt) || 0,
            editRevision: typeof m.editRevision === 'number' ? m.editRevision : 1,
          }))
          .sort((a, b) => a.seq - b.seq),
      );
    };
    req.onerror = () => reject(req.error ?? new Error('Failed to read offline queue'));
  });
}

/**
 * Persist a mutation durably, coalescing repeated edits to the same record URL
 * while preserving the original base `expectedVersion` and incrementing `editRevision`
 * so an in-flight flush never deletes a newer edit made while the request was in flight.
 */
async function idbEnqueueCoalesced(mutation: OfflineMutation): Promise<void> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MUTATION_STORE, 'readwrite');
    const store = tx.objectStore(MUTATION_STORE);
    const getReq = store.getAll();
    getReq.onsuccess = () => {
      const all = (getReq.result as OfflineMutation[]) ?? [];
      const existing = all.find((m) => m.slug === mutation.slug && m.url === mutation.url);
      if (existing) {
        const prevRev = typeof existing.editRevision === 'number' ? existing.editRevision : 1;
        const coalesced: OfflineMutation = {
          ...existing,
          editRevision: prevRev + 1,
          payload: {
            ...existing.payload,
            ...mutation.payload,
            ...(existing.payload.expectedVersion !== undefined
              ? { expectedVersion: existing.payload.expectedVersion }
              : {}),
          },
          label: mutation.label,
        };
        store.put(coalesced);
      } else {
        store.put(mutation);
      }
    };
    getReq.onerror = () => reject(getReq.error ?? new Error('Failed to read queue before enqueue'));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to persist offline mutation'));
    tx.onabort = () => reject(tx.error ?? new Error('Offline queue write aborted'));
  });
}

/**
 * Acknowledge a synced mutation by ID & sent editRevision.
 * If a newer edit arrived while the HTTP request was in flight (stored editRevision > sentRevision),
 * retain the row and advance its `expectedVersion` to `nextServerVersion` so the newer edit replays next!
 */
async function idbAcknowledgeMutation(
  id: string,
  sentRevision: number,
  nextServerVersion?: number,
): Promise<{ hasNewerEdit: boolean }> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    let hasNewerEdit = false;
    const tx = db.transaction(MUTATION_STORE, 'readwrite');
    const store = tx.objectStore(MUTATION_STORE);
    const getReq = store.get(id);
    getReq.onsuccess = () => {
      const current = getReq.result as OfflineMutation | undefined;
      if (!current) return;
      const curRev = typeof current.editRevision === 'number' ? current.editRevision : 1;
      if (curRev > sentRevision) {
        hasNewerEdit = true;
        store.put({
          ...current,
          payload: {
            ...current.payload,
            ...(nextServerVersion !== undefined ? { expectedVersion: nextServerVersion } : {}),
          },
        });
      } else {
        store.delete(id);
      }
    };
    getReq.onerror = () => reject(getReq.error ?? new Error('Failed to verify mutation revision'));
    tx.oncomplete = () => resolve({ hasNewerEdit });
    tx.onerror = () => reject(tx.error ?? new Error('Failed to acknowledge synced mutation'));
  });
}

async function idbGetConflicts(slug: string): Promise<SyncConflict[]> {
  if (typeof indexedDB === 'undefined') return [];
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CONFLICT_STORE, 'readonly');
    const req = tx.objectStore(CONFLICT_STORE).getAll();
    req.onsuccess = () => {
      const all = (req.result as SyncConflict[]) ?? [];
      resolve(all.filter((c) => c.slug === slug));
    };
    req.onerror = () => reject(req.error ?? new Error('Failed to read conflicts'));
  });
}

async function idbPutConflict(conflict: SyncConflict): Promise<void> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CONFLICT_STORE, 'readwrite');
    tx.objectStore(CONFLICT_STORE).put(conflict);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to persist conflict'));
  });
}

async function idbDeleteConflict(id: string): Promise<void> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CONFLICT_STORE, 'readwrite');
    tx.objectStore(CONFLICT_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to remove conflict'));
  });
}

async function withCrossTabLock<T>(lockName: string, fn: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(lockName, async () => fn());
  }
  return fn();
}

function extractVersionFromResponse(body: Record<string, unknown>): number | undefined {
  const rec = (body.game ?? body.player) as Record<string, unknown> | undefined;
  return rec && typeof rec.version === 'number' ? rec.version : undefined;
}

export function createOfflineQueue(slug: string, onSynced: () => Promise<void> | void) {
  const initialOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  const state = writable<OfflineQueueState>({
    online: initialOnline,
    syncing: false,
    pendingCount: 0,
    conflicts: [],
    authRequired: false,
  });

  let flushing = false;
  let isPaused = false;
  const lockName = `nigiri-offline-${slug}`;
  const latestConflicts = new Map<string, SyncConflict>();
  const deletedConflictIds = new Set<string>();
  const inFlightForceConflicts = new Set<string>();

  function publishConflicts(): void {
    const list = Array.from(latestConflicts.values());
    state.update((s) => ({ ...s, conflicts: list }));
  }

  async function refreshCount(): Promise<void> {
    try {
      const [items, storedConflicts] = await Promise.all([
        idbGetMutations(slug),
        idbGetConflicts(slug),
      ]);
      for (const c of storedConflicts) {
        if (!latestConflicts.has(c.id) && !deletedConflictIds.has(c.id)) {
          latestConflicts.set(c.id, c);
        }
      }
      state.update((s) => ({
        ...s,
        pendingCount: items.length,
        conflicts: Array.from(latestConflicts.values()),
      }));
    } catch {
      publishConflicts();
    }
  }

  async function recordConflict(conflict: SyncConflict): Promise<void> {
    deletedConflictIds.delete(conflict.id);
    latestConflicts.set(conflict.id, conflict);
    publishConflicts();
    try {
      await idbPutConflict(conflict);
      const latest = latestConflicts.get(conflict.id);
      if (deletedConflictIds.has(conflict.id)) {
        await idbDeleteConflict(conflict.id).catch(() => {});
      } else if (latest && latest.mutation.editRevision > conflict.mutation.editRevision) {
        // A newer in-memory revision superseded this write while it was in flight
        await idbPutConflict(latest).catch(() => {});
      }
    } catch {
      // Keep authoritative in-memory conflict when IDB is unavailable or write fails
    }
  }

  async function submitOrQueue(
    mutation: OfflineMutation,
    resolveLatestOnConflict?: () => { payloadPatch: Record<string, unknown>; label: string } | null,
  ): Promise<{
    synced: boolean;
    queued: boolean;
    conflict?: SyncConflict;
    data?: Record<string, unknown>;
  }> {
    const onlineNow = typeof navigator !== 'undefined' ? navigator.onLine : true;
    state.update((s) => ({ ...s, online: onlineNow }));

    const existing = await idbGetMutations(slug).catch(() => [] as OfflineMutation[]);
    if (isPaused) {
      return { synced: false, queued: false };
    }
    if (!onlineNow || existing.length > 0 || flushing) {
      await idbEnqueueCoalesced(mutation);
      await refreshCount();
      if (onlineNow && !isPaused) {
        void flush();
      }
      return { synced: false, queued: true };
    }

    try {
      const res = await fetch(mutation.url, {
        method: mutation.method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mutation.payload),
      });

      if (res.ok) {
        const data = (await res.json()) as Record<string, unknown>;
        return { synced: true, queued: false, data };
      }

      if (res.status === 409) {
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        const serverRecord =
          (body.currentGame as Record<string, unknown>) ??
          (body.currentPlayer as Record<string, unknown>) ??
          null;
        const latest = resolveLatestOnConflict?.();
        const resolvedMutation: OfflineMutation = latest
          ? {
              ...mutation,
              payload: { ...mutation.payload, ...latest.payloadPatch },
              label: latest.label,
            }
          : mutation;
        const conflict: SyncConflict = {
          id: resolvedMutation.id,
          slug,
          mutation: resolvedMutation,
          message: String(body.message || 'Version conflict'),
          serverRecord,
          retryableForce: serverRecord !== null && typeof serverRecord.version === 'number',
        };
        await recordConflict(conflict);
        return { synced: false, queued: false, conflict };
      }

      if (res.status === 401 || res.status === 403) {
        state.update((s) => ({ ...s, authRequired: true }));
        await idbEnqueueCoalesced(mutation);
        await refreshCount();
        return { synced: false, queued: true };
      }

      const errBody = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      throw new Error(String(errBody.message || `HTTP ${res.status}`));
    } catch (e) {
      if (e instanceof TypeError) {
        state.update((s) => ({ ...s, online: false }));
        await idbEnqueueCoalesced(mutation);
        await refreshCount();
        return { synced: false, queued: true };
      }
      throw e;
    }
  }

  async function flush(): Promise<void> {
    if (flushing || isPaused) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      state.update((s) => ({ ...s, online: false }));
      return;
    }

    flushing = true;
    let shouldReflush = false;
    try {
      await withCrossTabLock(lockName, async () => {
        if (isPaused) return;
        const items = await idbGetMutations(slug);
        if (items.length === 0 || isPaused) {
          await refreshCount();
          return;
        }

        state.update((s) => ({ ...s, syncing: true, online: true, authRequired: false }));
        let anyChanged = false;

        for (const item of items) {
          if (isPaused) break;
          const sentRevision = item.editRevision;
          try {
            const res = await fetch(item.url, {
              method: item.method,
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(item.payload),
            });

            if (res.ok) {
              const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
              const nextVersion = extractVersionFromResponse(body);
              const ack = await idbAcknowledgeMutation(item.id, sentRevision, nextVersion);
              if (ack.hasNewerEdit) shouldReflush = true;
              anyChanged = true;
              continue;
            }

            if (res.status === 409) {
              const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
              const serverRecord =
                (body.currentGame as Record<string, unknown>) ??
                (body.currentPlayer as Record<string, unknown>) ??
                null;
              await recordConflict({
                id: item.id,
                slug,
                mutation: item,
                message: String(body.message || 'Version conflict'),
                serverRecord,
                retryableForce: serverRecord !== null && typeof serverRecord.version === 'number',
              });
              const ack = await idbAcknowledgeMutation(item.id, sentRevision);
              if (ack.hasNewerEdit) shouldReflush = true;
              anyChanged = true;
              continue;
            }

            if (res.status === 401 || res.status === 403) {
              state.update((s) => ({ ...s, authRequired: true }));
              break;
            }

            if (res.status >= 400 && res.status < 500) {
              const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
              await recordConflict({
                id: item.id,
                slug,
                mutation: item,
                message: String(body.message || `Rejected by server (HTTP ${res.status})`),
                serverRecord: null,
                retryableForce: false,
              });
              const ack = await idbAcknowledgeMutation(item.id, sentRevision);
              if (ack.hasNewerEdit) shouldReflush = true;
              anyChanged = true;
              continue;
            }

            break;
          } catch {
            state.update((s) => ({ ...s, online: false }));
            break;
          }
        }

        state.update((s) => ({ ...s, syncing: false }));
        await refreshCount();
        if (anyChanged) {
          await onSynced();
        }
      });
    } finally {
      flushing = false;
      state.update((s) => ({ ...s, syncing: false }));
    }

    if (!isPaused && shouldReflush && (typeof navigator === 'undefined' || navigator.onLine)) {
      void flush();
    }
  }

  async function resolveConflictKeepServer(conflictId: string): Promise<void> {
    deletedConflictIds.add(conflictId);
    latestConflicts.delete(conflictId);
    publishConflicts();
    await idbDeleteConflict(conflictId).catch(() => {});
    await refreshCount();
    await onSynced();
  }

  function updateActiveGameConflict(
    gameId: string,
    result: GameResult,
    label: string,
  ): boolean {
    const targetUrl = `/api/tournaments/${encodeURIComponent(slug)}/games/${encodeURIComponent(gameId)}`;
    let target: SyncConflict | undefined;
    for (const c of latestConflicts.values()) {
      if (c.mutation.url === targetUrl) {
        target = c;
        break;
      }
    }
    if (!target) return false;
    const updated: SyncConflict = {
      ...target,
      mutation: {
        ...target.mutation,
        editRevision: (target.mutation.editRevision ?? 1) + 1,
        payload: { ...target.mutation.payload, result },
        label,
      },
    };
    void recordConflict(updated);
    return true;
  }

  /**
   * Force-apply a conflicted edit against the latest known server version.
   * Uses the latest in-memory conflict (falling back to IndexedDB), clears on success only if no newer revision arrived while in flight.
   */
  async function resolveConflictForceLocal(conflictId: string): Promise<void> {
    if (isPaused || inFlightForceConflicts.has(conflictId) || deletedConflictIds.has(conflictId)) {
      return;
    }
    inFlightForceConflicts.add(conflictId);

    try {
      let conflict = latestConflicts.get(conflictId);
      if (!conflict) {
        const stored = await idbGetConflicts(slug).catch(() => [] as SyncConflict[]);
        conflict = stored.find((c) => c.id === conflictId);
      }
      if (
        isPaused ||
        !conflict ||
        !conflict.retryableForce ||
        deletedConflictIds.has(conflictId)
      ) {
        return;
      }

      const sentRevision = conflict.mutation.editRevision ?? 1;
      const latestVersion =
        typeof conflict.serverRecord?.version === 'number'
          ? conflict.serverRecord.version
          : undefined;
      const payload = {
        ...conflict.mutation.payload,
        ...(latestVersion !== undefined ? { expectedVersion: latestVersion } : {}),
      };

      const res = await fetch(conflict.mutation.url, {
        method: conflict.mutation.method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (deletedConflictIds.has(conflictId)) return;

      if (res.ok) {
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (deletedConflictIds.has(conflictId)) return;
        const current = latestConflicts.get(conflictId);
        if (current && (current.mutation.editRevision ?? 1) > sentRevision) {
          // A newer correction arrived while Force Mine was in flight: preserve it against the new server record
          const nextServerRecord =
            (body.game as Record<string, unknown>) ??
            (body.player as Record<string, unknown>) ??
            current.serverRecord;
          await recordConflict({
            ...current,
            serverRecord: nextServerRecord,
            retryableForce:
              nextServerRecord !== null && typeof nextServerRecord.version === 'number',
          });
          await onSynced();
          return;
        }

        deletedConflictIds.add(conflictId);
        latestConflicts.delete(conflictId);
        publishConflicts();
        await idbDeleteConflict(conflictId).catch(() => {});
        await refreshCount();
        await onSynced();
        return;
      }

      if (res.status === 409) {
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (deletedConflictIds.has(conflictId)) return;
        const serverRecord =
          (body.currentGame as Record<string, unknown>) ??
          (body.currentPlayer as Record<string, unknown>) ??
          null;
        const base = latestConflicts.get(conflictId) ?? conflict;
        await recordConflict({
          ...base,
          message: String(body.message || 'Version conflict'),
          serverRecord,
          retryableForce: serverRecord !== null && typeof serverRecord.version === 'number',
        });
        await onSynced();
        return;
      }

      if (res.status === 401 || res.status === 403) {
        if (deletedConflictIds.has(conflictId)) return;
        state.update((s) => ({ ...s, authRequired: true }));
        const base = latestConflicts.get(conflictId) ?? conflict;
        await recordConflict({
          ...base,
          message: 'Session expired — sign in again to retry Force Mine',
          retryableForce: true,
        });
        return;
      }

      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (deletedConflictIds.has(conflictId)) return;
      const base = latestConflicts.get(conflictId) ?? conflict;
      await recordConflict({
        ...base,
        message: String(body.message || `Force retry failed (HTTP ${res.status})`),
        retryableForce: res.status >= 500,
      });
    } catch {
      state.update((s) => ({ ...s, online: false }));
      // Keep conflict stored intact for retry once back online
    } finally {
      inFlightForceConflicts.delete(conflictId);
    }
  }

  function queueCheckIn(
    playerId: string,
    status: RegistrationStatus,
    expectedVersion: number,
    playerName: string,
  ) {
    return submitOrQueue({
      id: `mut_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      seq: nextSeq(),
      editRevision: 1,
      slug,
      kind: 'player_checkin',
      url: `/api/tournaments/${encodeURIComponent(slug)}/players/${encodeURIComponent(playerId)}`,
      method: 'PATCH',
      payload: { status, expectedVersion },
      label: `${playerName} → ${status}`,
      createdAt: new Date().toISOString(),
    });
  }

  function queueGameResult(
    gameId: string,
    result: GameResult,
    expectedVersion: number,
    label: string,
    resolveLatestOnConflict?: () => { payloadPatch: Record<string, unknown>; label: string } | null,
  ) {
    return submitOrQueue(
      {
        id: `mut_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        seq: nextSeq(),
        editRevision: 1,
        slug,
        kind: 'game_result',
        url: `/api/tournaments/${encodeURIComponent(slug)}/games/${encodeURIComponent(gameId)}`,
        method: 'PATCH',
        payload: { result, expectedVersion },
        label,
        createdAt: new Date().toISOString(),
      },
      resolveLatestOnConflict,
    );
  }

  function start(options?: { paused?: boolean }): () => void {
    isPaused = options?.paused === true;
    let stopped = false;
    void refreshCount().then(() => {
      if (!stopped && !isPaused && typeof navigator !== 'undefined' && navigator.onLine) {
        void flush();
      }
    });

    if (typeof window === 'undefined') {
      return () => {
        stopped = true;
        isPaused = true;
      };
    }
    const onOnline = () => {
      state.update((s) => ({ ...s, online: true }));
      if (!stopped && !isPaused) void flush();
    };
    const onOffline = () => {
      state.update((s) => ({ ...s, online: false }));
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    const interval = isPaused
      ? null
      : window.setInterval(() => {
          if (!stopped && !isPaused && navigator.onLine) void flush();
        }, 15_000);

    return () => {
      stopped = true;
      isPaused = true;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      if (interval !== null) window.clearInterval(interval);
    };
  }

  return {
    state,
    start,
    flush,
    queueCheckIn,
    queueGameResult,
    resolveConflictKeepServer,
    resolveConflictForceLocal,
    updateActiveGameConflict,
  };
}
