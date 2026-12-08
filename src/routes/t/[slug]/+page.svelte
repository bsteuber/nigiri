<script lang="ts">
  import { untrack } from 'svelte';
  import type { GameResult } from '../../../engine/types.ts';
  import type { FullTdTournamentState } from '../../../server/tournaments.ts';
  import { apiJson } from '$lib/api.ts';
  import { formatDateRange } from '$lib/format.ts';
  import { currentLang, t, type Lang } from '$lib/i18n.ts';
  import { isTournamentFinished } from '$lib/lifecycle.ts';
  import { createOfflineQueue, type OfflineQueueState } from '$lib/offline.ts';
  import StandingsTable from '$lib/components/StandingsTable.svelte';
  import TdExportsTab from '$lib/components/TdExportsTab.svelte';
  import TdRegistrationTab from '$lib/components/TdRegistrationTab.svelte';
  import TdRoundsTab from '$lib/components/TdRoundsTab.svelte';
  import TdSettingsTab from '$lib/components/TdSettingsTab.svelte';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();

  let clientLang = $state<Lang | null>(null);
  const lang = $derived<Lang>(clientLang ?? data.lang);
  $effect(() => currentLang.subscribe((v) => (clientLang = v)));

  let tdState = $state<FullTdTournamentState | null>(null);
  let loadedSlug = $state<string>(untrack(() => data.initialState.tournament.slug));
  let activeTab = $state<'rounds' | 'standings' | 'registration' | 'exports' | 'settings'>(
    untrack(() => (data.initialState.rounds.length > 0 ? 'rounds' : 'registration')),
  );
  let selectedRoundNum = $state(
    untrack(() => data.initialState.rounds.reduce((m, r) => Math.max(m, r.roundNumber), 0)),
  );
  // Safety latch: starts locked only when opening an already-finished tournament; never locks mid-session.
  let tournamentLocked = $state<boolean>(untrack(() => isTournamentFinished(data.initialState)));
  let unlockedForSession = $state(false);

  $effect(() => {
    const incomingSlug = data.initialState.tournament.slug;
    if (loadedSlug !== incomingSlug) {
      loadedSlug = incomingSlug;
      tdState = null;
      activeTab = data.initialState.rounds.length > 0 ? 'rounds' : 'registration';
      selectedRoundNum = data.initialState.rounds.reduce(
        (m, r) => Math.max(m, r.roundNumber),
        0,
      );
      tournamentLocked = isTournamentFinished(data.initialState);
      unlockedForSession = false;
    }
  });

  const currentState = $derived(tdState ?? data.initialState);
  const isCurrentlyFinished = $derived(isTournamentFinished(currentState));
  const slug = $derived(currentState.tournament.slug);
  const formattedDates = $derived(
    formatDateRange(
      currentState.tournament.config.startDate,
      currentState.tournament.config.endDate,
      lang,
    ),
  );

  let refreshSeq = 0;
  let mutationEpoch = 0;

  async function refreshState() {
    const targetSlug = data.initialState.tournament.slug;
    const mySeq = ++refreshSeq;
    const startEpoch = mutationEpoch;
    try {
      const fresh = await apiJson<FullTdTournamentState>(
        `/api/tournaments/${encodeURIComponent(targetSlug)}`,
      );
      if (
        data.initialState.tournament.slug === targetSlug &&
        mySeq === refreshSeq &&
        startEpoch === mutationEpoch
      ) {
        tdState = fresh;
      }
    } catch {
      // Keep current state while offline
    }
  }

  let queueState = $state<OfflineQueueState>({
    online: true,
    syncing: false,
    pendingCount: 0,
    conflicts: [],
    authRequired: false,
  });

  const offlineQueue = $derived(createOfflineQueue(data.initialState.tournament.slug, refreshState));

  $effect(() => {
    const q = offlineQueue;
    const paused = tournamentLocked;
    const unsubStore = q.state.subscribe((s) => (queueState = s));
    const stopQueue = q.start({ paused });
    return () => {
      unsubStore();
      stopQueue();
    };
  });

  function handleOptimisticPlayerStatus(
    playerId: string,
    status: 'preliminary' | 'final',
    version?: number,
  ) {
    mutationEpoch += 1;
    const base = tdState ?? data.initialState;
    tdState = {
      ...base,
      players: base.players.map((p) =>
        p.id === playerId ? { ...p, status, version: version ?? p.version } : p,
      ),
    };
  }

  function handleOptimisticGameResult(gameId: string, result: GameResult, version?: number) {
    mutationEpoch += 1;
    const base = tdState ?? data.initialState;
    tdState = {
      ...base,
      rounds: base.rounds.map((r) => ({
        ...r,
        games: r.games.map((g) =>
          g.id === gameId ? { ...g, result, version: version ?? g.version } : g,
        ),
      })),
    };
  }

  const maxRound = $derived(currentState.rounds.reduce((m, r) => Math.max(m, r.roundNumber), 0));
  const activePrintRound = $derived(
    currentState.rounds.some((r) => r.roundNumber === selectedRoundNum)
      ? selectedRoundNum
      : maxRound,
  );
  const printHref = $derived.by(() => {
    if (activeTab === 'rounds' && activePrintRound > 0) {
      return `/t/${encodeURIComponent(slug)}/print/pairings/${activePrintRound}?autoprint=1`;
    }
    if (activeTab === 'standings') {
      return `/t/${encodeURIComponent(slug)}/print/walllist?autoprint=1`;
    }
    return null;
  });
  const printLabel = $derived(
    activeTab === 'rounds' ? t('printPairings', lang) : t('printWalllist', lang),
  );
  const showSyncBadge = $derived(
    queueState.conflicts.length > 0 ||
      queueState.syncing ||
      !queueState.online ||
      queueState.pendingCount > 0,
  );
</script>

<svelte:head>
  <title>{currentState.tournament.name} — Nigiri TD Desk</title>
</svelte:head>

<div class="desk-backdrop">
  <div class="editorial-card">
    <header class="desk-header">
      <div class="desk-title-block">
        <a href="/" class="back-link">{t('backToDashboard', lang)}</a>
        <h1>{currentState.tournament.name}</h1>
        {#if currentState.tournament.config.location || formattedDates}
          <div class="desk-meta">
            {#if currentState.tournament.config.location}
              <span>{currentState.tournament.config.location}</span>
              {#if formattedDates}<span>·</span>{/if}
            {/if}
            {#if formattedDates}
              <span>{formattedDates}</span>
            {/if}
          </div>
        {/if}
      </div>

      <div class="desk-right">
        {#if showSyncBadge}
          {#if queueState.conflicts.length > 0}
            <span class="badge badge-red">
              ⚠ {queueState.conflicts.length} {t('statusConflict', lang)}
            </span>
          {:else if queueState.syncing}
            <span class="badge badge-blue">↻ {t('statusSyncing', lang)}</span>
          {:else if !queueState.online}
            <span class="badge badge-amber">
              ● {t('statusOffline', lang)}{queueState.pendingCount > 0 ? ` (${queueState.pendingCount} ${t('statusPending', lang)})` : ''}
            </span>
          {:else if queueState.pendingCount > 0}
            <button
              type="button"
              class="btn btn-sm"
              disabled={tournamentLocked}
              onclick={() => {
                if (!tournamentLocked) void offlineQueue.flush();
              }}
            >
              ↻ {queueState.pendingCount} {t('statusPending', lang)} · {t('syncNow', lang)}
            </button>
          {/if}
        {/if}

        <a href="/p/{slug}" target="_blank" rel="noopener" class="public-link">
          {t('publicView', lang)} ↗
        </a>

        {#if printHref}
          <a
            href={printHref}
            target="_blank"
            rel="noopener"
            class="print-icon-btn"
            aria-label={printLabel}
            title={printLabel}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="6 9 6 2 18 2 18 9" />
              <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
              <rect x="6" y="14" width="12" height="8" />
            </svg>
          </a>
        {/if}
      </div>
    </header>

    <!-- Finished Tournament Safety Latch Banner -->
    {#if tournamentLocked}
      <div class="lock-banner" role="status">
        <span class="lock-banner-text">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="11" width="18" height="11" rx="2" />
            <path d="M7 11V7a5 5 0 0 1 10 0v4" />
          </svg>
          <span>{t('tournamentFinishedBanner', lang)}</span>
        </span>
        <button
          type="button"
          class="btn btn-sm"
          onclick={() => {
            tournamentLocked = false;
            unlockedForSession = true;
          }}
        >
          {t('unlockEditing', lang)}
        </button>
      </div>
    {:else if unlockedForSession && isCurrentlyFinished}
      <div class="lock-banner lock-banner-subtle" role="status">
        <span>{t('editingUnlockedNotice', lang)}</span>
        <button
          type="button"
          class="btn btn-ghost btn-sm"
          onclick={() => {
            tournamentLocked = true;
            unlockedForSession = false;
          }}
        >
          {t('lockEditing', lang)}
        </button>
      </div>
    {/if}

    <!-- Conflict Resolution Banner -->
    {#if queueState.conflicts.length > 0}
      <div class="alert alert-error conflict-box">
        <strong>{t('conflictBannerTitle', lang)}</strong>
        {#each queueState.conflicts as c (c.id)}
          <div class="conflict-item">
            <div>
              <strong>{c.mutation.label}</strong>
              <div class="small">{c.message}</div>
            </div>
            <div class="conflict-actions">
              <button
                type="button"
                class="btn btn-sm"
                onclick={() => offlineQueue.resolveConflictKeepServer(c.id)}
              >{t('keepServer', lang)}</button>
              {#if c.retryableForce}
                <button
                  type="button"
                  class="btn btn-danger btn-sm"
                  disabled={tournamentLocked}
                  onclick={() => {
                    if (!tournamentLocked) void offlineQueue.resolveConflictForceLocal(c.id);
                  }}
                >{t('forceLocal', lang)}</button>
              {/if}
            </div>
          </div>
        {/each}
      </div>
    {/if}

    <!-- Main Tabs (mirrors Public View + TD sections) -->
    <div class="desk-tabs-bar">
      <div class="desk-tabs" role="tablist" aria-label={t('tournamentSections', lang)}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'rounds'}
          class:active={activeTab === 'rounds'}
          onclick={() => (activeTab = 'rounds')}
        >{t('pairingsTab', lang)}</button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'standings'}
          class:active={activeTab === 'standings'}
          onclick={() => (activeTab = 'standings')}
        >{t('standingsTab', lang)}</button>

        <span class="tab-sep" aria-hidden="true"></span>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'registration'}
          class:active={activeTab === 'registration'}
          onclick={() => (activeTab = 'registration')}
        >
          {t('playersTab', lang)}<span class="tab-count">{currentState.players.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'exports'}
          class:active={activeTab === 'exports'}
          onclick={() => (activeTab = 'exports')}
        >{t('tabExportShort', lang)}</button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'settings'}
          class:active={activeTab === 'settings'}
          onclick={() => (activeTab = 'settings')}
        >{t('tabSettings', lang)}</button>
      </div>
    </div>

    {#key slug}
      {#if activeTab === 'rounds'}
        <TdRoundsTab
          state={currentState}
          {lang}
          {offlineQueue}
          locked={tournamentLocked}
          bind:selectedRoundNum
          onRefresh={refreshState}
          onOptimisticGameResult={handleOptimisticGameResult}
        />
      {:else if activeTab === 'standings'}
        <StandingsTable
          standings={currentState.standings}
          criteria={currentState.tournament.config.placementCriteria}
          roundCount={maxRound}
          useDeclaredRank={currentState.tournament.config.useDeclaredRank}
          {lang}
        />
      {:else if activeTab === 'registration'}
        <TdRegistrationTab
          state={currentState}
          {lang}
          {offlineQueue}
          locked={tournamentLocked}
          onRefresh={refreshState}
          onOptimisticPlayerStatus={handleOptimisticPlayerStatus}
        />
      {:else if activeTab === 'exports'}
        <TdExportsTab state={currentState} {lang} origin={data.origin} />
      {:else if activeTab === 'settings'}
        <TdSettingsTab
          state={currentState}
          {lang}
          locked={tournamentLocked}
          currentUserId={data.user?.id ?? ''}
          onRefresh={refreshState}
        />
      {/if}
    {/key}
  </div>
</div>

<style>
  .desk-backdrop {
    padding: 20px 16px 48px;
  }
  .editorial-card {
    max-width: 1060px;
    margin: 0 auto;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 22px 26px 28px;
    box-shadow: 0 1px 3px rgba(24, 24, 27, 0.04);
  }
  .desk-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 14px;
    flex-wrap: wrap;
    padding-bottom: 12px;
    border-bottom: 1.5px solid var(--ink);
    margin-bottom: 12px;
  }
  .desk-title-block {
    min-width: 0;
  }
  .back-link {
    display: inline-block;
    font-size: 12px;
    color: var(--ink-muted);
    margin-bottom: 3px;
  }
  h1 {
    margin: 0;
    font-family: var(--font-serif);
    font-size: 26px;
    font-weight: 700;
    line-height: 1.2;
    color: var(--ink);
    letter-spacing: -0.01em;
  }
  .desk-meta {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    margin-top: 4px;
    font-size: 13px;
    color: var(--ink-muted);
  }
  .desk-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    flex-shrink: 0;
    padding-top: 16px;
  }
  .public-link {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 9px;
    height: 26px;
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    background: var(--surface);
    color: var(--ink);
    font-size: 12.5px;
    font-weight: 500;
    text-decoration: none;
  }
  .public-link:hover {
    background: var(--surface-subtle);
    text-decoration: none;
  }
  .print-icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 26px;
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    background: var(--surface);
    color: #52525b;
    cursor: pointer;
    text-decoration: none;
  }
  .print-icon-btn:hover {
    color: var(--ink);
    background: var(--surface-subtle);
    text-decoration: none;
  }
  .lock-banner {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    padding: 8px 12px;
    margin-bottom: 12px;
    border-radius: var(--radius-sm);
    border: 1px solid #fde68a;
    background: var(--amber-soft);
    color: var(--amber);
    font-size: 13px;
  }
  .lock-banner-subtle {
    border-color: var(--border);
    background: var(--surface-subtle);
    color: var(--ink-muted);
    padding: 6px 12px;
  }
  .lock-banner-text {
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }
  .conflict-box {
    margin-bottom: 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .conflict-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    padding-top: 6px;
    border-top: 1px solid #fecaca;
  }
  .conflict-actions {
    display: flex;
    gap: 6px;
  }
  .small {
    font-size: 12.5px;
  }
  .desk-tabs-bar {
    border-bottom: 1px solid var(--border);
    margin-bottom: 14px;
    overflow-x: auto;
    overflow-y: hidden;
  }
  .desk-tabs {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .desk-tabs button {
    border: none;
    border-bottom: 2px solid transparent;
    background: transparent;
    padding: 8px 13px;
    font: inherit;
    font-size: 13.5px;
    font-weight: 600;
    color: var(--ink-muted);
    cursor: pointer;
    white-space: nowrap;
  }
  .desk-tabs button:hover {
    color: var(--ink);
  }
  .desk-tabs button.active {
    color: var(--ink);
    border-bottom-color: var(--ink);
  }
  .tab-sep {
    width: 1px;
    height: 15px;
    background: var(--border);
    margin: 0 5px;
    flex-shrink: 0;
  }
  .tab-count {
    margin-left: 5px;
    font-size: 11.5px;
    font-weight: 500;
    color: var(--ink-muted);
  }
  @media (max-width: 640px) {
    .desk-backdrop {
      padding: 10px 8px 32px;
    }
    .editorial-card {
      padding: 16px 12px 20px;
    }
    h1 {
      font-size: 21px;
    }
    .desk-right {
      padding-top: 0;
    }
  }
</style>
