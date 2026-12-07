<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/stores';
  import { formatRank } from '../../engine/rank.ts';
  import type { Game } from '../../engine/types.ts';
  import type { PublicPlayer, PublicTournamentState } from '../../server/public.ts';
  import { apiJson } from '$lib/api.ts';
  import { formatDateRange } from '$lib/format.ts';
  import { currentLang, setLang, t, type Lang } from '$lib/i18n.ts';
  import { resolveLiveResultsUrl } from '$lib/qr.ts';
  import GoStone from './GoStone.svelte';
  import PrintPairingsSheet from './PrintPairingsSheet.svelte';
  import PrintWalllistSheet from './PrintWalllistSheet.svelte';
  import StandingsTable from './StandingsTable.svelte';

  let {
    initial,
    embed = false,
    origin = '',
  }: {
    initial: PublicTournamentState;
    embed?: boolean;
    origin?: string;
  } = $props();

  let clientLang = $state<Lang | null>(null);
  const lang = $derived<Lang>(clientLang ?? ($page.data.lang as Lang) ?? 'en');
  $effect(() => currentLang.subscribe((v) => (clientLang = v)));

  let live = $state<PublicTournamentState | null>(null);
  const pub = $derived(live ?? initial);

  let selectedTab = $state<'pairings' | 'standings' | null>(null);
  const activeTab = $derived<'pairings' | 'standings'>(
    selectedTab ?? (pub.rounds.length === 0 ? 'standings' : 'pairings'),
  );
  let selectedRoundOverride = $state<number | null>(null);
  const selectedRound = $derived(
    selectedRoundOverride !== null && pub.rounds.some((r) => r.roundNumber === selectedRoundOverride)
      ? selectedRoundOverride
      : pub.rounds.length > 0
        ? pub.publishedRound
        : 0,
  );
  let searchQuery = $state('');

  const playerMap = $derived.by(() => {
    const m = new Map<string, PublicPlayer>();
    for (const p of pub.players) m.set(p.id, p);
    return m;
  });

  const activeRound = $derived(
    pub.rounds.find((r) => r.roundNumber === selectedRound) ?? null,
  );

  const formattedDates = $derived(formatDateRange(pub.startDate, pub.endDate, lang));

  function getPlayer(id: string | null): PublicPlayer | null {
    if (!id) return null;
    return playerMap.get(id) ?? null;
  }

  function matchesQuery(id: string | null, q: string): boolean {
    if (!id || !q) return false;
    const p = playerMap.get(id);
    if (!p) return false;
    const full = `${p.lastName} ${p.firstName} ${p.firstName} ${p.lastName} ${p.club}`.toLowerCase();
    return full.includes(q);
  }

  const normalizedQuery = $derived(searchQuery.trim().toLowerCase());

  const visibleGames = $derived.by(() => {
    if (!activeRound) return [];
    if (!normalizedQuery) return activeRound.games;
    return activeRound.games.filter(
      (g) => matchesQuery(g.whiteId, normalizedQuery) || matchesQuery(g.blackId, normalizedQuery),
    );
  });

  function isWhiteWinner(g: Game): boolean {
    return (
      g.blackId !== null &&
      (g.result === 'white' || g.result === 'white_by_default' || g.result === 'both_win')
    );
  }

  function isBlackWinner(g: Game): boolean {
    return (
      g.blackId !== null &&
      (g.result === 'black' || g.result === 'black_by_default' || g.result === 'both_win')
    );
  }

  function isDefaultWin(g: Game, side: 'white' | 'black'): boolean {
    if (g.blackId === null) return false;
    return side === 'white'
      ? g.result === 'white_by_default'
      : g.result === 'black_by_default';
  }

  function isDraw(g: Game): boolean {
    return g.blackId !== null && g.result === 'jigo';
  }

  function statusNote(g: Game): string {
    if (g.blackId === null) return '';
    switch (g.result) {
      case 'unknown':
        return t('outcomePlaying', lang);
      case 'jigo':
        return t('outcomeDraw', lang);
      case 'white_by_default':
      case 'black_by_default':
        return t('outcomeForfeit', lang);
      case 'both_lose':
        return `0–0 · ${t('outcomeForfeit', lang)}`;
      case 'both_win':
        return '1–1';
      default:
        return '';
    }
  }

  const showStatusCol = $derived(
    activeRound ? activeRound.games.some((g) => statusNote(g) !== '') : false,
  );

  const tableColSpan = $derived(showStatusCol ? 4 : 3);
  const canPrintActive = $derived(activeTab === 'standings' || activeRound !== null);
  const printLandscape = $derived(activeTab === 'standings' && pub.publishedRound >= 6);
  const liveResultsUrl = $derived(
    resolveLiveResultsUrl(pub.publicResultsUrl, origin || $page.url.origin, pub.slug),
  );

  let reqSeq = 0;

  async function reloadPublic() {
    const mySeq = ++reqSeq;
    try {
      const fresh = await apiJson<PublicTournamentState>(
        `/api/public/${encodeURIComponent(initial.slug)}`,
      );
      if (mySeq !== reqSeq) return;
      const hadNoRounds = (live ?? initial).rounds.length === 0;
      live = fresh;
      if (hadNoRounds && fresh.rounds.length > 0) {
        selectedRoundOverride = fresh.publishedRound;
        selectedTab = 'pairings';
      }
    } catch {
      // ignore transient reload failure
    }
  }

  onMount(() => {
    if (typeof EventSource === 'undefined') return;
    const eventsUrl = `/api/public/${encodeURIComponent(initial.slug)}/events`;
    let es: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryAttempt = 0;
    let lastConnectAt = 0;
    let disposed = false;

    const clearRetry = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const closeStream = () => {
      if (es) {
        es.close();
        es = null;
      }
    };

    const scheduleReconnect = () => {
      if (disposed || retryTimer !== null) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const delayMs = Math.min(15_000, 1_000 * Math.pow(2, retryAttempt));
      retryAttempt = Math.min(retryAttempt + 1, 4);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connect();
      }, delayMs);
    };

    const connect = () => {
      if (disposed) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (es && es.readyState === EventSource.CONNECTING) return;
      clearRetry();
      closeStream();
      lastConnectAt = Date.now();
      const source = new EventSource(eventsUrl);
      es = source;

      const onUpdate = () => {
        if (disposed || es !== source) return;
        retryAttempt = 0;
        void reloadPublic();
      };

      source.onopen = () => {
        if (disposed || es !== source) return;
        retryAttempt = 0;
      };
      source.addEventListener('connected', onUpdate);
      source.addEventListener('players_updated', onUpdate);
      source.addEventListener('round_published', onUpdate);
      source.addEventListener('result_updated', onUpdate);
      source.addEventListener('tournament_updated', onUpdate);
      source.onerror = () => {
        if (disposed || es !== source) return;
        closeStream();
        scheduleReconnect();
      };
    };

    const reconnectFresh = () => {
      if (disposed) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (es && es.readyState !== EventSource.CLOSED && Date.now() - lastConnectAt < 1_000) return;
      retryAttempt = 0;
      connect();
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        reconnectFresh();
      } else {
        clearRetry();
        closeStream();
      }
    };

    const onPageShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      reconnectFresh();
    };

    const onOnline = () => {
      reconnectFresh();
    };

    connect();
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', onOnline);

    return () => {
      disposed = true;
      clearRetry();
      closeStream();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('online', onOnline);
    };
  });
</script>

<svelte:head>
  {#if printLandscape}
    {@html '<style>@page { size: A4 landscape; margin: 10mm; }</style>'}
  {:else}
    {@html '<style>@page { size: A4 portrait; margin: 10mm; }</style>'}
  {/if}
</svelte:head>

<div class="screen-only" class:public-backdrop={!embed} class:embed-shell={embed}>
  <div class:editorial-card={!embed} class:embed-inner={embed}>
    {#if !embed}
      <header class="pub-header">
        <div class="pub-title-block">
          <h1>{pub.name}</h1>
          {#if pub.location || formattedDates}
            <div class="pub-meta">
              {#if pub.location}
                <span>{pub.location}</span>
                {#if formattedDates}<span>·</span>{/if}
              {/if}
              {#if formattedDates}
                <span>{formattedDates}</span>
              {/if}
            </div>
          {/if}
        </div>

        <div class="pub-right">
          {#if canPrintActive}
            <button
              type="button"
              class="print-icon-btn"
              onclick={() => window.print()}
              aria-label={t('printNow', lang)}
              title={t('printNow', lang)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="6 9 6 2 18 2 18 9" />
                <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
                <rect x="6" y="14" width="12" height="8" />
              </svg>
            </button>
          {/if}
          <div class="lang-mini" role="group" aria-label="Language">
            <button type="button" class:active={lang === 'de'} onclick={() => setLang('de')}>DE</button>
            <button type="button" class:active={lang === 'en'} onclick={() => setLang('en')}>EN</button>
          </div>
        </div>
      </header>
    {/if}

    <div class="pub-tabs-bar">
      <nav class="pub-tabs" aria-label="Tournament sections">
        <button
          type="button"
          class:active={activeTab === 'pairings'}
          onclick={() => (selectedTab = 'pairings')}
        >{t('pairingsTab', lang)}</button>
        <button
          type="button"
          class:active={activeTab === 'standings'}
          onclick={() => (selectedTab = 'standings')}
        >{t('standingsTab', lang)}</button>
      </nav>
      {#if embed}
        <div class="lang-mini embed-lang" role="group" aria-label="Language">
          <button type="button" class:active={lang === 'de'} onclick={() => setLang('de')}>DE</button>
          <button type="button" class:active={lang === 'en'} onclick={() => setLang('en')}>EN</button>
        </div>
      {/if}
    </div>

    {#if activeTab === 'pairings'}
      {#if pub.rounds.length === 0}
        <p class="empty-note">{t('noPublishedRoundsYet', lang)}</p>
      {:else}
        <div class="pairings-toolbar">
          <div class="round-pills">
            {#each pub.rounds as r}
              <button
                type="button"
                class="round-pill"
                class:active={r.roundNumber === selectedRound}
                onclick={() => (selectedRoundOverride = r.roundNumber)}
              >{t('round', lang)} {r.roundNumber}</button>
            {/each}
          </div>

          <div class="search-wrap">
            <input
              type="search"
              class="search-input"
              bind:value={searchQuery}
              placeholder={t('findYourName', lang)}
              aria-label={t('findYourName', lang)}
            />
            {#if searchQuery}
              <button
                type="button"
                class="search-clear"
                aria-label={t('clearSearch', lang)}
                onclick={() => (searchQuery = '')}
              >×</button>
            {/if}
          </div>
        </div>

        {#if activeRound}
          <div class="table-wrap pairings-wrap">
            <table class="data-table pairings-table" class:compact-table={embed}>
              <thead>
                <tr>
                  <th class="col-board">{t('table', lang)}</th>
                  <th class="col-white">
                    <span class="th-stone">
                      <GoStone color="white" size="sm" />
                      <span>{t('white', lang)}</span>
                    </span>
                  </th>
                  <th class="col-black">
                    <span class="th-stone">
                      <GoStone color="black" size="sm" />
                      <span>{t('black', lang)}</span>
                    </span>
                  </th>
                  {#if showStatusCol}
                    <th class="col-note"><span class="sr-only">Status</span></th>
                  {/if}
                </tr>
              </thead>
              <tbody>
                {#if visibleGames.length === 0}
                  <tr class="no-match-row">
                    <td colspan={tableColSpan} class="no-match">{t('noMatchingBoards', lang)}</td>
                  </tr>
                {:else}
                  {#each visibleGames as g (g.id)}
                    {@const wMatch = normalizedQuery ? matchesQuery(g.whiteId, normalizedQuery) : false}
                    {@const bMatch = normalizedQuery ? matchesQuery(g.blackId, normalizedQuery) : false}
                    {@const wp = getPlayer(g.whiteId)}
                    {@const bp = getPlayer(g.blackId)}
                    {@const wWin = isWhiteWinner(g)}
                    {@const bWin = isBlackWinner(g)}
                    {@const wDef = isDefaultWin(g, 'white')}
                    {@const bDef = isDefaultWin(g, 'black')}
                    {@const draw = isDraw(g)}
                    {@const note = statusNote(g)}
                    <tr class:row-match={wMatch || bMatch}>
                      <td class="col-board">
                        {g.blackId === null ? '' : g.table}
                      </td>
                      <td class="col-white">
                        <div class="player-cell" class:matched-player={wMatch}>
                          <span
                            class="player-pill"
                            class:player-pill-win={wWin}
                            class:player-pill-default={wDef}
                            class:player-pill-draw={draw}
                          >
                            {#if g.blackId !== null}
                              <GoStone color="white" size="sm" />
                              <span class="sr-only">{t('white', lang)} </span>
                            {:else}
                              <span class="stone-spacer" aria-hidden="true"></span>
                            {/if}
                            <span class="p-name">
                              {#if wp}
                                <strong>{wp.lastName}</strong>{#if wp.firstName}{' '}{wp.firstName}{/if}
                              {:else}
                                —
                              {/if}
                            </span>
                            {#if wWin}
                              <span class="sr-only"> {t('outcomeWon', lang)}</span>
                            {/if}
                          </span>
                          {#if wp}
                            <span class="p-rank">{formatRank(wp.rank)}</span>
                          {/if}
                        </div>
                      </td>
                      <td class="col-black">
                        {#if g.blackId === null}
                          <div class="player-cell">
                            <span class="player-pill">
                              <span class="stone-spacer" aria-hidden="true"></span>
                              <span class="bye-text">{t('bye', lang)}</span>
                            </span>
                          </div>
                        {:else}
                          <div class="player-cell" class:matched-player={bMatch}>
                            <span
                              class="player-pill"
                              class:player-pill-win={bWin}
                              class:player-pill-default={bDef}
                              class:player-pill-draw={draw}
                            >
                              <GoStone color="black" size="sm" />
                              <span class="sr-only">{t('black', lang)} </span>
                              <span class="p-name">
                                {#if bp}
                                  <strong>{bp.lastName}</strong>{#if bp.firstName}{' '}{bp.firstName}{/if}
                                {:else}
                                  —
                                {/if}
                              </span>
                              {#if bWin}
                                <span class="sr-only"> {t('outcomeWon', lang)}</span>
                              {/if}
                            </span>
                            {#if bp}
                              <span class="p-rank">{formatRank(bp.rank)}</span>
                            {/if}
                            {#if g.handicap > 0}
                              <span class="hc-chip">H{g.handicap}</span>
                            {/if}
                          </div>
                        {/if}
                      </td>
                      {#if showStatusCol}
                        <td class="col-note" class:has-note={note !== ''}>
                          {#if note}
                            <span class="status-note">
                              {note}
                            </span>
                          {/if}
                        </td>
                      {/if}
                    </tr>
                  {/each}
                {/if}
              </tbody>
            </table>
          </div>
        {/if}
      {/if}
    {:else}
      <StandingsTable
        standings={pub.standings}
        criteria={pub.placementCriteria}
        roundCount={pub.publishedRound}
        useDeclaredRank={pub.useDeclaredRank}
        bind:searchQuery
        {lang}
        compact={embed}
      />
    {/if}
  </div>
</div>

{#if canPrintActive}
  <div class="print-only">
    {#if activeTab === 'pairings' && activeRound}
      <PrintPairingsSheet
        tournamentName={pub.name}
        location={pub.location}
        startDate={pub.startDate}
        endDate={pub.endDate}
        totalRounds={pub.totalRounds}
        roundNumber={activeRound.roundNumber}
        evenKomi={pub.evenKomi}
        handicapKomi={pub.handicapKomi}
        games={activeRound.games}
        players={pub.players}
        {lang}
        {liveResultsUrl}
        embedded
      />
    {:else if activeTab === 'standings'}
      <PrintWalllistSheet
        tournamentName={pub.name}
        location={pub.location}
        startDate={pub.startDate}
        endDate={pub.endDate}
        totalRounds={pub.totalRounds}
        roundCount={pub.publishedRound}
        placementCriteria={pub.placementCriteria}
        useDeclaredRank={pub.useDeclaredRank}
        standings={pub.standings}
        {lang}
        {liveResultsUrl}
        embedded
      />
    {/if}
  </div>
{/if}

<style>
  .public-backdrop {
    min-height: 100vh;
    background: #f7f7f5;
    padding: 24px 16px 48px;
  }
  .editorial-card {
    max-width: 1060px;
    margin: 0 auto;
    background: #ffffff;
    border: 1px solid #e4e4e7;
    border-radius: 10px;
    padding: 24px 26px 28px;
    box-shadow: 0 1px 3px rgba(24, 24, 27, 0.04);
  }
  .embed-shell {
    background: #ffffff;
    padding: 6px 14px 16px;
  }
  .embed-inner {
    background: #ffffff;
  }

  .pub-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 14px;
    flex-wrap: wrap;
    padding-bottom: 12px;
    border-bottom: 1.5px solid #18181b;
    margin-bottom: 12px;
  }
  .pub-title-block {
    min-width: 0;
  }
  h1 {
    margin: 0;
    font-family: Georgia, 'Times New Roman', serif;
    font-size: 26px;
    font-weight: 700;
    line-height: 1.2;
    color: #18181b;
    letter-spacing: -0.01em;
  }
  .pub-meta {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    margin-top: 4px;
    font-size: 13px;
    color: #71717a;
  }
  .pub-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }
  .print-icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 24px;
    border: 1px solid #d4d4d8;
    border-radius: 5px;
    background: #ffffff;
    color: #52525b;
    cursor: pointer;
    padding: 0;
  }
  .print-icon-btn:hover {
    color: #18181b;
    background: #f4f4f5;
  }
  .print-only {
    display: none;
  }
  .lang-mini {
    display: inline-flex;
    border: 1px solid #d4d4d8;
    border-radius: 5px;
    overflow: hidden;
  }
  .lang-mini button {
    border: none;
    background: transparent;
    padding: 3px 7px;
    font-size: 11px;
    font-weight: 600;
    color: #71717a;
    cursor: pointer;
  }
  .lang-mini button.active {
    background: #18181b;
    color: #ffffff;
  }

  .pub-tabs-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    border-bottom: 1px solid #e4e4e7;
    margin-bottom: 14px;
  }
  .pub-tabs {
    display: flex;
    gap: 2px;
  }
  .embed-lang {
    flex-shrink: 0;
    margin-bottom: 3px;
  }
  .pub-tabs button {
    border: none;
    border-bottom: 2px solid transparent;
    background: transparent;
    padding: 8px 14px;
    margin-bottom: -1px;
    font: inherit;
    font-size: 13.5px;
    font-weight: 600;
    color: #71717a;
    cursor: pointer;
  }
  .pub-tabs button:hover {
    color: #18181b;
  }
  .pub-tabs button.active {
    color: #18181b;
    border-bottom-color: #18181b;
  }

  .pairings-toolbar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 12px;
  }
  .round-pills {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .round-pill {
    border: 1px solid #d4d4d8;
    background: #ffffff;
    color: #18181b;
    border-radius: 6px;
    padding: 5px 11px;
    font: inherit;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
  }
  .round-pill:hover {
    background: #f4f4f5;
  }
  .round-pill.active {
    background: #18181b;
    border-color: #18181b;
    color: #ffffff;
  }

  .search-wrap {
    position: relative;
    width: 240px;
    flex: 0 0 240px;
    max-width: 100%;
  }
  .search-input {
    width: 100%;
    padding: 6px 28px 6px 10px;
    border: 1px solid #d4d4d8;
    border-radius: 6px;
    background: #ffffff;
    color: #18181b;
    font: inherit;
    font-size: 13.5px;
  }
  .search-input:focus {
    outline: 2px solid rgba(24, 24, 27, 0.14);
    border-color: #18181b;
  }
  .search-clear {
    position: absolute;
    right: 6px;
    top: 50%;
    transform: translateY(-50%);
    border: none;
    background: transparent;
    color: #71717a;
    font-size: 16px;
    line-height: 1;
    cursor: pointer;
    padding: 2px 4px;
  }
  .search-clear:hover {
    color: #18181b;
  }

  .th-stone {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding-left: 8px;
  }
  .pairings-table th.col-board,
  .pairings-table td.col-board {
    width: 52px;
    text-align: right;
    padding-right: 12px;
    color: #71717a;
    font-family: var(--font-sans);
    font-variant-numeric: tabular-nums;
  }
  .pairings-table th.col-note,
  .pairings-table td.col-note {
    text-align: right;
    white-space: nowrap;
    width: 1%;
  }
  .pairings-table td.col-white,
  .pairings-table td.col-black {
    padding-top: 6px;
    padding-bottom: 6px;
  }

  .player-cell {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: #18181b;
    max-width: 100%;
    min-width: 0;
  }
  .player-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 7px;
    border-radius: 5px;
    border: 1px solid transparent;
    color: #18181b;
    line-height: 1.3;
    min-width: 0;
    max-width: 100%;
  }
  .player-pill:not(.player-pill-win):not(.player-pill-draw) {
    padding-right: 3px;
  }
  .player-pill-win {
    background: var(--win-bg, #eef4fa);
    border-color: var(--win-border, #bdd0e6);
    color: #18181b;
  }
  .player-pill-default {
    border-style: dashed;
  }
  .player-pill-draw {
    background: #f4f4f5;
    border-color: #d4d4d8;
    color: #3f3f46;
  }
  .p-name {
    font-weight: 400;
    color: inherit;
    min-width: 0;
  }
  .p-name strong {
    font-weight: 700;
  }
  .p-rank {
    font-family: var(--font-sans);
    font-variant-numeric: tabular-nums;
    font-size: 12.5px;
    color: #71717a;
    flex-shrink: 0;
  }
  .hc-chip {
    display: inline-block;
    font-family: var(--font-sans);
    font-variant-numeric: tabular-nums;
    font-size: 11px;
    font-weight: 600;
    color: #52525b;
    background: #f4f4f5;
    border: 1px solid #e4e4e7;
    border-radius: 4px;
    padding: 0 5px;
    line-height: 1.45;
    flex-shrink: 0;
  }
  .row-match td {
    background: #fafafa;
  }
  .matched-player .p-name {
    text-decoration: underline;
    text-decoration-color: var(--win-accent, #1e4068);
    text-decoration-thickness: 1.5px;
    text-underline-offset: 2px;
  }

  .stone-spacer {
    display: inline-block;
    width: 12px;
    height: 12px;
    flex-shrink: 0;
  }
  .bye-text {
    font-style: italic;
    color: #71717a;
    font-size: 13px;
  }
  .status-note {
    font-size: 12px;
    font-weight: 500;
    color: #71717a;
    white-space: nowrap;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }

  .empty-note,
  .no-match {
    color: #71717a;
    font-size: 14px;
    padding: 16px 12px;
    margin: 0;
  }

  table.compact-table th,
  table.compact-table td {
    padding: 5px 8px;
    font-size: 13px;
  }

  @media (max-width: 640px) {
    .public-backdrop {
      padding: 10px 8px 32px;
    }
    .editorial-card {
      padding: 16px 12px 20px;
    }
    h1 {
      font-size: 21px;
    }
    .pairings-toolbar {
      flex-direction: column;
      align-items: stretch;
      gap: 8px;
    }
    .search-wrap {
      flex: 1 1 100%;
      width: 100%;
    }
    .pairings-wrap {
      overflow-x: hidden;
    }
    .pairings-table {
      display: block;
      width: 100%;
    }
    .pairings-table thead {
      display: none;
    }
    .pairings-table tbody {
      display: block;
      width: 100%;
    }
    .pairings-table tbody tr {
      display: grid;
      grid-template-columns: 28px minmax(0, 1fr);
      column-gap: 6px;
      row-gap: 2px;
      padding: 7px 10px 7px 6px;
      border-bottom: 1px solid #e4e4e7;
      align-items: center;
    }
    .pairings-table tbody tr:last-child {
      border-bottom: none;
    }
    .pairings-table tbody tr.row-match {
      background: #fafafa;
    }
    .pairings-table tbody tr.row-match td {
      background: transparent;
    }
    .pairings-table tbody tr.no-match-row {
      display: block;
      padding: 0;
    }
    .pairings-table td {
      display: block;
      border-bottom: none;
      padding: 0;
      min-width: 0;
    }
    .pairings-table td.col-board {
      grid-column: 1;
      grid-row: 1 / span 2;
      width: auto;
      padding: 0;
      text-align: center;
      font-size: 12.5px;
      color: #71717a;
    }
    .pairings-table td.col-white {
      grid-column: 2;
      grid-row: 1;
      padding: 0;
    }
    .pairings-table td.col-black {
      grid-column: 2;
      grid-row: 2;
      padding: 0;
    }
    .pairings-table td.col-note {
      display: none;
    }
    .pairings-table td.col-note.has-note {
      display: block;
      grid-column: 2;
      grid-row: 3;
      width: auto;
      text-align: left;
      padding: 1px 0 0 25px;
    }
    .player-cell {
      display: flex;
      width: 100%;
      min-width: 0;
      gap: 5px;
    }
    .player-pill {
      padding: 1.5px 6px;
      gap: 5px;
    }
    .p-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .p-rank {
      font-size: 12px;
    }
  }

  @media print {
    .screen-only {
      display: none !important;
    }
    .print-only {
      display: block !important;
    }
  }
</style>
