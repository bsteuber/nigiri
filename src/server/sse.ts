import { closeDb } from './db.ts';

export type PublicSseEventType =
  | 'connected'
  | 'players_updated'
  | 'round_published'
  | 'result_updated'
  | 'tournament_updated';

export interface PublicSseEvent {
  type: PublicSseEventType;
  slug: string;
  timestamp: string;
  publishedRound?: number;
}

type Listener = (event: PublicSseEvent) => void;
type CloseHandler = () => void;

class PublicSseHub {
  private listenersBySlug = new Map<string, Set<Listener>>();
  private closers = new Set<CloseHandler>();
  private shuttingDown = false;

  isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  beginShutdown(): void {
    this.shuttingDown = true;
    this.closeAll();
  }

  resetShutdownForTesting(): void {
    this.shuttingDown = false;
  }

  subscribe(slug: string, listener: Listener): () => void {
    if (this.shuttingDown) {
      return () => {};
    }
    let set = this.listenersBySlug.get(slug);
    if (!set) {
      set = new Set();
      this.listenersBySlug.set(slug, set);
    }
    set.add(listener);
    return () => {
      const current = this.listenersBySlug.get(slug);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listenersBySlug.delete(slug);
      }
    };
  }

  registerCloser(closer: CloseHandler): () => void {
    if (this.shuttingDown) {
      try {
        closer();
      } catch {
        // already closed
      }
      return () => {};
    }
    this.closers.add(closer);
    return () => {
      this.closers.delete(closer);
    };
  }

  closeAll(): void {
    const active = [...this.closers];
    this.closers.clear();
    for (const closer of active) {
      try {
        closer();
      } catch {
        // Ignore already-closed streams during shutdown
      }
    }
    this.listenersBySlug.clear();
  }

  broadcast(slug: string, type: PublicSseEventType, publishedRound?: number): void {
    const set = this.listenersBySlug.get(slug);
    if (!set || set.size === 0) return;
    const payload: PublicSseEvent = {
      type,
      slug,
      timestamp: new Date().toISOString(),
      ...(publishedRound !== undefined ? { publishedRound } : {}),
    };
    for (const listener of set) {
      try {
        listener(payload);
      } catch {
        // Ignore broken listener; cleanup runs on stream cancel
      }
    }
  }

  subscriberCount(slug: string): number {
    return this.listenersBySlug.get(slug)?.size ?? 0;
  }

  activeConnectionCount(): number {
    return this.closers.size;
  }
}

export const publicSseHub = new PublicSseHub();

const SHUTDOWN_HOOK_KEY = Symbol.for('nigiri.sse.shutdownHookInstalled');

function installShutdownHooks(): void {
  const g = globalThis as Record<symbol, boolean>;
  if (g[SHUTDOWN_HOOK_KEY]) return;
  g[SHUTDOWN_HOOK_KEY] = true;

  // Drain and close all SSE streams on termination signals so adapter-node's
  // httpServer.close() finishes right away instead of waiting for SHUTDOWN_TIMEOUT.
  const drainStreams = () => {
    publicSseHub.beginShutdown();
  };
  process.on('SIGTERM', drainStreams);
  process.on('SIGINT', drainStreams);
  process.on('sveltekit:shutdown' as NodeJS.Signals, () => {
    publicSseHub.beginShutdown();
    closeDb();
  });
}

installShutdownHooks();
