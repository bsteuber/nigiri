<script lang="ts">
  import type { GameResult } from '../../../engine/types.ts';
  import type { FullTdTournamentState } from '../../../server/tournaments.ts';
  import { apiJson } from '$lib/api.ts';
  import { currentLang, t, type Lang } from '$lib/i18n.ts';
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
  let loadedSlug = $state<string>('');
  $effect(() => {
    const incomingSlug = data.initialState.tournament.slug;
    if (loadedSlug !== incomingSlug) {
      loadedSlug = incomingSlug;
      tdState = null;
      activeTab = 'registration';
    }
  });

  const currentState = $derived(tdState ?? data.initialState);
  let activeTab = $state<'registration' | 'rounds' | 'standings' | 'exports' | 'settings'>('registration');

  const slug = $derived(currentState.tournament.slug);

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
    const unsubStore = q.state.subscribe((s) => (queueState = s));
    const stopQueue = q.start();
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
        p.id === playerId
          ? { ...p, status, version: version ?? p.version }
          : p,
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
</script>

<svelte:head>
  <title>{currentState.tournament.name} — Nigiri TD Desk</title>
</svelte:head>

<div class="container">
  <div class="desk-header">
    <div>
      <a href="/" class="back-link">{t('backToDashboard', lang)}</a>
      <h1>{currentState.tournament.name}</h1>
      <div class="desk-meta">
        <span class="badge badge-blue">{currentState.tournament.preset}</span>
        {#if currentState.tournament.config.location}
          <span>{currentState.tournament.config.location}</span>
        {/if}
        <span>{currentState.tournament.config.startDate}</span>
        <a href="/p/{slug}" target="_blank" rel="noopener">{t('publicView', lang)} ↗</a>
      </div>
    </div>

    <!-- Offline / Sync / Conflict Status Badge -->
    <div class="sync-cluster">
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
        <button type="button" class="btn btn-sm" onclick={() => offlineQueue.flush()}>
          ↻ {queueState.pendingCount} {t('statusPending', lang)} · {t('syncNow', lang)}
        </button>
      {:else}
        <span class="badge badge-green">● {t('statusOnline', lang)}</span>
      {/if}
    </div>
  </div>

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
                onclick={() => offlineQueue.resolveConflictForceLocal(c.id)}
              >{t('forceLocal', lang)}</button>
            {/if}
          </div>
        </div>
      {/each}
    </div>
  {/if}

  <!-- Main Tabs -->
  <div class="desk-tabs" role="tablist">
    <button
      type="button"
      role="tab"
      aria-selected={activeTab === 'registration'}
      class:active={activeTab === 'registration'}
      onclick={() => (activeTab = 'registration')}
    >{t('tabRegistration', lang)}</button>
    <button
      type="button"
      role="tab"
      aria-selected={activeTab === 'rounds'}
      class:active={activeTab === 'rounds'}
      onclick={() => (activeTab = 'rounds')}
    >{t('tabRounds', lang)}</button>
    <button
      type="button"
      role="tab"
      aria-selected={activeTab === 'standings'}
      class:active={activeTab === 'standings'}
      onclick={() => (activeTab = 'standings')}
    >{t('tabStandings', lang)}</button>
    <button
      type="button"
      role="tab"
      aria-selected={activeTab === 'exports'}
      class:active={activeTab === 'exports'}
      onclick={() => (activeTab = 'exports')}
    >{t('tabExports', lang)}</button>
    <button
      type="button"
      role="tab"
      aria-selected={activeTab === 'settings'}
      class:active={activeTab === 'settings'}
      onclick={() => (activeTab = 'settings')}
    >{t('tabSettings', lang)}</button>
  </div>

  {#if activeTab === 'registration'}
    <TdRegistrationTab
      state={currentState}
      {lang}
      {offlineQueue}
      onRefresh={refreshState}
      onOptimisticPlayerStatus={handleOptimisticPlayerStatus}
    />
  {:else if activeTab === 'rounds'}
    <TdRoundsTab
      state={currentState}
      {lang}
      {offlineQueue}
      onRefresh={refreshState}
      onOptimisticGameResult={handleOptimisticGameResult}
    />
  {:else if activeTab === 'standings'}
    <div class="card">
      <div class="standings-head">
        <h2>{t('tabStandings', lang)}</h2>
        <a href="/t/{slug}/print/walllist" target="_blank" rel="noopener" class="btn btn-sm">
          {t('printWalllist', lang)}
        </a>
      </div>
      <StandingsTable
        standings={currentState.standings}
        criteria={currentState.tournament.config.placementCriteria}
        roundCount={maxRound}
        useDeclaredRank={currentState.tournament.config.useDeclaredRank}
        {lang}
      />
    </div>
  {:else if activeTab === 'exports'}
    <TdExportsTab state={currentState} {lang} origin={data.origin} />
  {:else if activeTab === 'settings'}
    <TdSettingsTab state={currentState} {lang} onRefresh={refreshState} />
  {/if}
</div>

<style>
  .desk-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 14px;
    flex-wrap: wrap;
    margin-bottom: 16px;
  }
  .back-link {
    font-size: 13px;
    color: var(--ink-muted);
  }
  h1 {
    margin: 4px 0 6px;
    font-size: 24px;
    letter-spacing: -0.02em;
  }
  h2 {
    margin: 0;
    font-size: 18px;
  }
  .desk-meta {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    font-size: 13.5px;
    color: var(--ink-muted);
  }
  .sync-cluster {
    display: flex;
    align-items: center;
    gap: 8px;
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
  .desk-tabs {
    display: flex;
    gap: 4px;
    border-bottom: 1px solid var(--border);
    margin-bottom: 18px;
    overflow-x: auto;
  }
  .desk-tabs button {
    border: none;
    border-bottom: 2px solid transparent;
    background: transparent;
    padding: 10px 14px;
    font: inherit;
    font-size: 14px;
    font-weight: 600;
    color: var(--ink-muted);
    cursor: pointer;
    white-space: nowrap;
  }
  .desk-tabs button:hover {
    color: var(--ink);
  }
  .desk-tabs button.active {
    color: var(--accent);
    border-bottom-color: var(--accent);
  }
  .standings-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 12px;
  }
</style>
