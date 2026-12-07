<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { formatRank } from '../../engine/rank.ts';
  import { evalScalarCriterion } from '../../engine/scoring.ts';
  import type { Criterion, RoundCell, StandingEntry } from '../../engine/types.ts';
  import type { PublicStandingEntry } from '../../server/public.ts';
  import { formatScore } from '$lib/format.ts';
  import { criterionShortLabel, t, type Lang } from '$lib/i18n.ts';
  import GoStone from './GoStone.svelte';

  let {
    standings,
    criteria,
    roundCount,
    lang,
    compact = false,
    useDeclaredRank = true,
    searchable = true,
    searchQuery = $bindable(''),
  }: {
    standings: Array<StandingEntry | PublicStandingEntry>;
    criteria: Criterion[];
    roundCount: number;
    lang: Lang;
    compact?: boolean;
    useDeclaredRank?: boolean;
    searchable?: boolean;
    searchQuery?: string;
  } = $props();

  let expandedPlayerId = $state<string | null>(null);
  let standingsWrapEl = $state<HTMLDivElement | null>(null);
  let isScrolledX = $state(false);
  let canScrollRight = $state(false);
  let isMobileViewport = $state(false);

  function syncScrollState() {
    if (!standingsWrapEl) {
      isScrolledX = false;
      canScrollRight = false;
      return;
    }
    isScrolledX = standingsWrapEl.scrollLeft > 0;
    canScrollRight =
      standingsWrapEl.scrollLeft + standingsWrapEl.clientWidth < standingsWrapEl.scrollWidth - 2;
  }

  onMount(() => {
    syncScrollState();
    const mq = window.matchMedia('(max-width: 640px)');
    const syncViewport = () => {
      isMobileViewport = mq.matches;
      syncScrollState();
    };
    syncViewport();
    mq.addEventListener('change', syncViewport);
    window.addEventListener('resize', syncScrollState);
    return () => {
      mq.removeEventListener('change', syncViewport);
      window.removeEventListener('resize', syncScrollState);
    };
  });

  const standingsIds = $derived(new Set(standings.map((s) => s.player.id)));
  const denseRounds = $derived(roundCount >= 7);
  const hasTies = $derived(standings.some((row, idx) => row.place !== idx + 1));
  const nrDigits = $derived(Math.max(1, String(standings.length).length));
  const oppWidthCh = $derived(nrDigits + 1);
  const stickyNrWidthPx = $derived.by(() => {
    if (!hasTies) {
      if (nrDigits <= 2) return compact ? 36 : 40;
      return (compact ? 24 : 28) + nrDigits * 8;
    }
    return (compact ? 36 : 40) + nrDigits * 15;
  });
  const mobileNrWidthPx = $derived(nrDigits <= 2 ? 30 : 20 + nrDigits * 6);

  const normalizedQuery = $derived(searchQuery.trim().toLowerCase());
  const visibleStandings = $derived.by(() => {
    const indexed = standings.map((row, idx) => ({ row, rowNum: idx + 1 }));
    if (!searchable || !normalizedQuery) return indexed;
    return indexed.filter(({ row }) => {
      const p = row.player;
      const haystack = `${p.lastName} ${p.firstName} ${p.firstName} ${p.lastName} ${p.club} ${p.country}`.toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  });

  $effect(() => {
    if (expandedPlayerId && !standingsIds.has(expandedPlayerId)) {
      expandedPlayerId = null;
    }
  });

  $effect(() => {
    void standings.length;
    void visibleStandings.length;
    void roundCount;
    void tick().then(syncScrollState);
  });

  const displayCriteria = $derived.by(() => {
    const list = criteria.filter(
      (c) => c !== 'NONE' && c !== 'EGFDC' && c !== 'PREV' && c !== 'LOTTERY',
    );
    if (!list.includes('NBW')) list.push('NBW');
    return list;
  });

  const desktopExtraCols = $derived((roundCount > 0 ? 2 : 1) + 1);
  const totalColumns = $derived(4 + roundCount + displayCriteria.length + desktopExtraCols);
  const mobileColumns = $derived(2 + roundCount + displayCriteria.length);
  const effectiveColSpan = $derived(isMobileViewport ? mobileColumns : totalColumns);

  function formatGorDelta(delta: number): string {
    const rounded = Math.round(delta * 10) / 10;
    const abs = Math.abs(rounded).toFixed(1);
    const localized = lang === 'de' ? abs.replace('.', ',') : abs;
    if (rounded > 0) return `+${localized}`;
    if (rounded < 0) return `−${localized}`;
    return localized;
  }

  function colorLabel(color: 'white' | 'black' | null): string {
    if (color === 'white') return t('white', lang);
    if (color === 'black') return t('black', lang);
    return '';
  }

  function cellTooltip(cell: RoundCell): string {
    if (cell.outcome === 'bye') return `R${cell.round}: ${t('bye', lang)}`;
    if (cell.outcome === 'unplayed') return `R${cell.round}: ${t('outcomeSatOut', lang)}`;
    const colorPart = cell.color ? ` (${colorLabel(cell.color)})` : '';
    const rk = cell.opponentRank !== null ? ` (${formatRank(cell.opponentRank)})` : '';
    const hc = cell.handicap > 0 ? ` · H${cell.handicap}` : '';
    const ff = cell.forfeit ? ` · ${t('outcomeForfeit', lang)}` : '';
    return `R${cell.round}${colorPart}: vs ${cell.opponentName ?? '—'}${rk}${hc}${ff}`;
  }

  function outcomeLabel(cell: RoundCell): string {
    if (cell.outcome === 'bye') return t('bye', lang);
    if (cell.outcome === 'unplayed') return t('outcomeSatOut', lang);
    if (cell.outcome === 'open') return t('outcomePlaying', lang);
    if (cell.outcome === 'draw') return t('outcomeDraw', lang);
    if (cell.forfeit) {
      return cell.outcome === 'win'
        ? `${t('outcomeWon', lang)} · ${t('outcomeForfeit', lang)}`
        : t('outcomeForfeit', lang);
    }
    return cell.outcome === 'win' ? t('outcomeWon', lang) : t('outcomeLost', lang);
  }

  function mobileMetaItems(row: StandingEntry | PublicStandingEntry, rowNum: number): string[] {
    const items: string[] = [];
    const fullName = `${row.player.lastName} ${row.player.firstName}`.trim();
    if (fullName) {
      items.push(`${fullName} (${formatRank(row.player.rank)})`);
    }
    if (row.place !== rowNum) {
      items.push(`${t('place', lang)} ${row.place}`);
    }
    const club = (row.player.club || row.player.country || '').trim();
    if (club) items.push(club);
    return items;
  }

  function toggleRow(playerId: string) {
    expandedPlayerId = expandedPlayerId === playerId ? null : playerId;
  }

  function handleRowKeydown(e: KeyboardEvent, playerId: string) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleRow(playerId);
    }
  }

  async function jumpToOpponent(e: MouseEvent, opponentId: string | null) {
    e.stopPropagation();
    if (!opponentId || !standingsIds.has(opponentId)) return;
    if (normalizedQuery && !visibleStandings.some((v) => v.row.player.id === opponentId)) {
      searchQuery = '';
    }
    expandedPlayerId = opponentId;
    await tick();
    if (typeof document !== 'undefined') {
      const el = document.querySelector<HTMLElement>(
        `tr[data-standing-player="${CSS.escape(opponentId)}"]`,
      );
      el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      el?.focus({ preventScroll: true });
    }
  }
</script>

{#if standings.length === 0}
  <p class="empty-msg">{t('noStandingsYet', lang)}</p>
{:else}
  {#if searchable}
    <div class="standings-toolbar">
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
  {/if}
  <div class="standings-frame" class:can-scroll-right={canScrollRight}>
    <div
      class="standings-wrap"
      class:is-scrolled-x={isScrolledX}
      bind:this={standingsWrapEl}
      onscroll={syncScrollState}
    >
      <table
        class="data-table standings-table"
        class:compact
        class:dense-rounds={denseRounds}
        style="--opp-w: {oppWidthCh}ch; --nr-digits: {nrDigits}; --sticky-nr-w: {stickyNrWidthPx}px; --mobile-nr-w: {mobileNrWidthPx}px"
      >
        <thead>
          <tr>
            <th class="sticky-col sticky-nr" class:num={!hasTies}>
              {#if hasTies}
                <span class="nr-slot"><span class="nr-num">#</span></span>
              {:else}
                #
              {/if}
            </th>
            <th class="sticky-col sticky-name">{t('player', lang)}</th>
            <th class="num col-rank hide-mobile">{t('rank', lang)}</th>
            <th class="col-club hide-mobile">{t('club', lang)}</th>
            {#if roundCount > 0}
              <th class="col-gap hide-mobile" aria-hidden="true"></th>
              {#each Array.from({ length: roundCount }, (_, i) => i + 1) as r, ri}
                <th class="round-head" class:round-first={ri === 0}>R{r}</th>
              {/each}
            {/if}
            <th class="col-gap hide-mobile" aria-hidden="true"></th>
            {#each displayCriteria as c, ci}
              <th class="num col-crit" class:crit-first={ci === 0}>{criterionShortLabel(c, lang)}</th>
            {/each}
            <th class="col-tail hide-mobile" aria-hidden="true"></th>
          </tr>
        </thead>
        <tbody>
          {#if visibleStandings.length === 0}
            <tr>
              <td colspan={effectiveColSpan} class="no-match">{t('noMatchingPlayers', lang)}</td>
            </tr>
          {:else}
            {#each visibleStandings as { row, rowNum } (row.player.id)}
              {@const isExpanded = expandedPlayerId === row.player.id}
              {@const metaItems = isExpanded ? mobileMetaItems(row, rowNum) : []}
              <tr
                class="standing-row"
                class:expanded={isExpanded}
                data-standing-player={row.player.id}
                tabindex="0"
                aria-expanded={isExpanded}
                onclick={() => toggleRow(row.player.id)}
                onkeydown={(e) => handleRowKeydown(e, row.player.id)}
              >
                <td class="tabular sticky-col sticky-nr nr-cell" class:num={!hasTies}>
                  {#if hasTies}
                    <span class="nr-slot">
                      <span class="nr-num">{rowNum}</span>{#if row.place !== rowNum}<span
                        class="tie-place hide-mobile"
                        title={`${t('place', lang)} ${row.place}`}
                      >({row.place})</span>{/if}
                    </span>
                  {:else}
                    {rowNum}
                  {/if}
                </td>
                <td class="name-cell sticky-col sticky-name">
                  <span class="name-inner">
                    <span class="player-name-text">
                      <strong>{row.player.lastName}</strong>{#if row.player.firstName}{' '}{row.player.firstName}{/if}
                    </span>
                    <span class="mobile-rank tabular">{formatRank(row.player.rank)}</span>
                  </span>
                </td>
                <td class="num tabular rank-cell hide-mobile">{formatRank(row.player.rank)}</td>
                <td class="muted club-cell hide-mobile">{row.player.club || row.player.country}</td>
                {#if roundCount > 0}
                  <td class="col-gap hide-mobile" aria-hidden="true"></td>
                  {#each Array.from({ length: roundCount }, (_, i) => i) as idx, ri}
                    {@const cell = row.roundCells?.[idx]}
                    <td
                      class="round-cell"
                      class:round-first={ri === 0}
                      title={cell ? cellTooltip(cell) : ''}
                    >
                      {#if !cell || cell.outcome === 'unplayed'}
                        <span class="cell-unplayed">—</span>
                      {:else if cell.outcome === 'bye'}
                        <span class="cell-bye">{t('bye', lang)}</span>
                      {:else}
                        <span class="pill-wrap">
                          <span
                            class="pill"
                            class:pill-win={cell.outcome === 'win'}
                            class:pill-loss={cell.outcome === 'loss'}
                            class:pill-draw={cell.outcome === 'draw'}
                            class:pill-open={cell.outcome === 'open'}
                          >
                            <span class="pill-stone">
                              {#if cell.color}
                                <GoStone color={cell.color} size="sm" />
                                <span class="sr-only">{colorLabel(cell.color)} </span>
                              {/if}
                            </span>
                            <span class="pill-score">
                              {#if cell.outcome === 'win'}
                                <span class="pill-sign">+</span>{cell.opponentPlace ?? '?'}
                              {:else if cell.outcome === 'loss'}
                                <span class="pill-sign">−</span>{cell.opponentPlace ?? '?'}
                              {:else if cell.outcome === 'draw'}
                                <span class="pill-sign">=</span>{cell.opponentPlace ?? '?'}
                              {:else}
                                {cell.opponentPlace ?? '?'}
                              {/if}
                            </span>
                          </span>
                          {#if cell.handicap > 0}
                            <span class="pill-hc">H{cell.handicap}</span>
                          {/if}
                        </span>
                      {/if}
                    </td>
                  {/each}
                {/if}
                <td class="col-gap hide-mobile" aria-hidden="true"></td>
                {#each displayCriteria as c, ci}
                  <td class="num tabular crit-cell" class:crit-first={ci === 0}>
                    {formatScore(evalScalarCriterion(row as StandingEntry, c, useDeclaredRank), lang)}
                  </td>
                {/each}
                <td class="col-tail hide-mobile" aria-hidden="true"></td>
              </tr>

            {#if isExpanded}
              <tr class="detail-row">
                <td colspan={effectiveColSpan} class="detail-td">
                  <div class="detail-panel">
                    {#if metaItems.length > 0}
                      <div class="mobile-only-meta tabular">
                        {#each metaItems as item, i}
                          {#if i > 0}<span class="meta-sep" aria-hidden="true">·</span>{/if}
                          <span>{item}</span>
                        {/each}
                      </div>
                    {/if}

                    {#if !row.roundCells || row.roundCells.length === 0}
                      <div class="detail-empty">{t('noGamesRecorded', lang)}</div>
                    {:else}
                      <div class="detail-rounds">
                        {#each row.roundCells as cell (cell.round)}
                          <div class="detail-round-item">
                            <span class="dr-round tabular">R{cell.round}</span>

                            <span class="dr-stone">
                              {#if cell.color}
                                <GoStone color={cell.color} size="sm" />
                                <span class="sr-only">{colorLabel(cell.color)}</span>
                              {/if}
                            </span>

                            <span class="dr-opp">
                              {#if cell.outcome === 'bye'}
                                <span class="dr-muted italic">{t('bye', lang)}</span>
                              {:else if cell.outcome === 'unplayed'}
                                <span class="dr-muted">{t('outcomeSatOut', lang)}</span>
                              {:else}
                                <span class="dr-vs">vs</span>
                                {#if cell.opponentId && standingsIds.has(cell.opponentId)}
                                  <button
                                    type="button"
                                    class="opp-link"
                                    onclick={(e) => jumpToOpponent(e, cell.opponentId)}
                                  >{cell.opponentName ?? '—'}</button>
                                {:else}
                                  <span>{cell.opponentName ?? '—'}</span>
                                {/if}
                                {#if cell.opponentRank !== null}
                                  <span class="dr-rk tabular">({formatRank(cell.opponentRank)})</span>
                                {/if}
                                {#if cell.handicap > 0}
                                  <span class="dr-hc tabular">H{cell.handicap}</span>
                                {/if}
                              {/if}
                            </span>

                            <span class="dr-outcome">
                              {#if cell.outcome !== 'unplayed' && cell.outcome !== 'bye'}
                                <span
                                  class="outcome-tag"
                                  class:tag-win={cell.outcome === 'win'}
                                  class:tag-loss={cell.outcome === 'loss'}
                                  class:tag-draw={cell.outcome === 'draw'}
                                  class:tag-open={cell.outcome === 'open'}
                                >{outcomeLabel(cell)}</span>
                              {/if}
                            </span>

                            <span
                              class="dr-gor tabular"
                              class:gor-pos={cell.gorDelta !== null && cell.gorDelta > 0.05}
                              class:gor-neg={cell.gorDelta !== null && cell.gorDelta < -0.05}
                            >
                              {cell.gorDelta !== null ? formatGorDelta(cell.gorDelta) : '—'}
                            </span>
                          </div>
                        {/each}
                      </div>
                    {/if}

                    {#if row.gorImpact}
                      <div class="gor-summary">
                        <span class="gor-label">{t('estGor', lang)}:</span>
                        <strong class="tabular">
                          {row.gorImpact.preRating} → {row.gorImpact.estimatedRating}
                        </strong>
                        <span
                          class="gor-delta tabular"
                          class:gor-pos={row.gorImpact.totalDelta > 0.05}
                          class:gor-neg={row.gorImpact.totalDelta < -0.05}
                        >({formatGorDelta(row.gorImpact.totalDelta)})</span>
                      </div>
                    {/if}
                  </div>
                </td>
              </tr>
            {/if}
          {/each}
        {/if}
      </tbody>
      </table>
    </div>
  </div>
{/if}

<style>
  .tabular {
    font-family: var(--font-sans);
    font-variant-numeric: tabular-nums;
  }
  .empty-msg,
  .no-match {
    color: var(--ink-muted);
    padding: 14px 12px;
    margin: 0;
    font-size: 14px;
  }
  .standings-toolbar {
    display: flex;
    justify-content: flex-end;
    margin-bottom: 10px;
  }
  .search-wrap {
    position: relative;
    width: 240px;
    max-width: 100%;
  }
  .search-input {
    width: 100%;
    padding: 6px 28px 6px 10px;
    font: inherit;
    font-size: 13.5px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
  }
  .search-input:focus {
    outline: 2px solid rgba(24, 24, 27, 0.14);
    border-color: var(--ink);
  }
  .search-clear {
    position: absolute;
    right: 6px;
    top: 50%;
    transform: translateY(-50%);
    border: none;
    background: transparent;
    color: var(--ink-muted);
    font-size: 16px;
    line-height: 1;
    cursor: pointer;
    padding: 2px 4px;
  }
  .search-clear:hover {
    color: var(--ink);
  }
  .standings-frame {
    position: relative;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface);
    overflow: hidden;
  }
  .standings-frame.can-scroll-right::after {
    content: '';
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    width: 24px;
    pointer-events: none;
    z-index: 5;
    background: linear-gradient(to left, rgba(255, 255, 255, 0.96), rgba(255, 255, 255, 0));
  }
  .standings-wrap {
    overflow-x: auto;
    container-type: inline-size;
    background: var(--surface);
  }
  .standings-table {
    border-collapse: separate;
    border-spacing: 0;
  }
  .standings-table th,
  .standings-table td {
    border-bottom: 1px solid var(--border);
  }
  .standings-table thead th {
    border-bottom: 1.5px solid var(--ink);
    background: var(--surface);
  }
  .standings-table tbody tr:last-child td {
    border-bottom: none;
  }

  /* Sticky left columns for 10+ round horizontal scrolling */
  .sticky-col {
    position: sticky;
    z-index: 2;
    background: var(--surface);
  }
  .standings-table thead .sticky-col {
    z-index: 4;
    background: var(--surface);
  }
  .sticky-nr {
    left: 0;
    width: var(--sticky-nr-w, 40px);
    min-width: var(--sticky-nr-w, 40px);
    max-width: var(--sticky-nr-w, 40px);
    padding-left: 8px;
    padding-right: 8px;
    white-space: nowrap;
  }
  .nr-cell {
    color: var(--ink-muted);
    font-weight: 500;
  }
  .nr-slot {
    display: inline-flex;
    align-items: baseline;
    gap: 4px;
  }
  .nr-num {
    display: inline-block;
    min-width: calc(var(--nr-digits, 2) * 1ch);
    text-align: right;
  }
  .tie-place {
    font-size: 11.5px;
    font-weight: 400;
    color: #a1a1aa;
  }
  .sticky-name {
    left: var(--sticky-nr-w, 40px);
    width: 1%;
    padding-right: 12px;
    border-right: 1px solid transparent;
  }
  .standings-wrap.is-scrolled-x .sticky-name {
    border-right-color: var(--border);
    box-shadow: 2px 0 4px -2px rgba(24, 24, 27, 0.06);
  }

  .standing-row {
    cursor: pointer;
    transition: background-color 0.1s;
  }
  .standing-row:hover td,
  .standing-row:hover .sticky-col {
    background: #fafafa;
  }
  .standing-row:hover .player-name-text {
    text-decoration: underline;
    text-decoration-color: #d4d4d8;
    text-underline-offset: 2px;
  }
  .standing-row:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: -2px;
  }
  .standing-row.expanded td,
  .standing-row.expanded .sticky-col {
    background: #f9f9fb;
  }

  .standings-table th.num,
  .standings-table td.num {
    text-align: right;
    white-space: nowrap;
  }
  .muted {
    color: var(--ink-muted);
    white-space: nowrap;
  }
  .name-cell {
    white-space: nowrap;
  }
  .name-inner {
    display: inline-flex;
    align-items: baseline;
    gap: 5px;
    max-width: 100%;
    min-width: 0;
  }
  .player-name-text {
    min-width: 0;
  }
  .mobile-rank {
    display: none;
    font-size: 12px;
    color: var(--ink-muted);
    flex-shrink: 0;
  }
  .col-rank,
  .rank-cell {
    width: 1%;
    white-space: nowrap;
    padding-left: 4px;
    padding-right: 10px;
  }
  td.rank-cell {
    color: var(--ink);
  }
  .col-club,
  .club-cell {
    width: 1%;
    padding-left: 2px;
    padding-right: 6px;
  }
  .club-cell {
    font-size: 13px;
  }
  .standings-table th.col-gap,
  .standings-table td.col-gap {
    width: 1%;
    min-width: 24px;
    padding: 0 12px;
  }
  .standings-table th.col-tail,
  .standings-table td.col-tail {
    width: auto;
    padding: 0;
  }
  .col-crit,
  .crit-cell {
    width: 1%;
    min-width: 44px;
    padding-left: 11px;
    padding-right: 6px;
  }
  .crit-cell {
    font-weight: 500;
  }

  .round-head {
    width: 1%;
    text-align: left;
    padding-left: 11px;
    padding-right: 5px;
    white-space: nowrap;
  }
  .round-cell {
    width: 1%;
    text-align: left;
    white-space: nowrap;
    padding: 5px 5px;
  }

  .pill-wrap {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    justify-content: flex-start;
    gap: 4px;
    padding: 2px 6px;
    border-radius: 5px;
    font-family: var(--font-sans);
    font-size: 12.5px;
    font-variant-numeric: tabular-nums;
    line-height: 1.25;
    border: 1px solid transparent;
  }
  .pill-score {
    display: inline-block;
    min-width: calc(var(--opp-w, 2ch) + 0.35ch);
    text-align: left;
    flex-shrink: 0;
    white-space: nowrap;
  }
  .pill-stone {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
    flex-shrink: 0;
  }
  .pill-win {
    background: var(--win-bg);
    color: var(--ink);
    border-color: var(--win-border);
    font-weight: 600;
  }
  .pill-win .pill-sign {
    color: var(--win-accent);
  }
  .pill-loss {
    background: transparent;
    color: var(--ink-muted);
    border-color: transparent;
    font-weight: 400;
  }
  .pill-draw {
    background: #f4f4f5;
    color: #3f3f46;
    border-color: #d4d4d8;
    font-weight: 500;
  }
  .pill-open {
    background: transparent;
    color: #52525b;
    border: 1px dashed #a1a1aa;
    font-weight: 500;
  }
  .pill-sign {
    font-weight: 700;
  }
  .pill-hc {
    font-family: var(--font-sans);
    font-variant-numeric: tabular-nums;
    font-size: 10.5px;
    font-weight: 600;
    color: var(--ink-muted);
    flex-shrink: 0;
  }
  .cell-bye {
    display: inline-block;
    padding-left: 7px;
    font-style: italic;
    font-size: 12px;
    color: var(--ink-muted);
  }
  .cell-unplayed {
    display: inline-block;
    padding-left: 7px;
    color: #a1a1aa;
    font-size: 12.5px;
  }

  /* Compact and dense-rounds (7+ rounds) adjustments */
  table.compact th,
  table.compact td {
    padding: 5px 7px;
    font-size: 13px;
  }
  table.compact .sticky-nr {
    padding-left: 7px;
    padding-right: 7px;
  }
  table.compact .tie-place {
    font-size: 11px;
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
  table.dense-rounds th.col-gap,
  table.dense-rounds td.col-gap {
    min-width: 14px;
    padding: 0 7px;
  }
  table.dense-rounds th.round-head,
  table.dense-rounds td.round-cell {
    padding: 4px 3px;
  }
  table.dense-rounds .pill {
    padding: 1px 4px;
    font-size: 11.5px;
    gap: 3px;
  }

  /* Inline expanded player breakdown drawer (bounded to visible container width) */
  .detail-row td.detail-td {
    padding: 0;
    background: #fafafa;
    border-bottom: 1px solid var(--border);
  }
  .detail-panel {
    position: sticky;
    left: 0;
    width: min(100cqi, 640px);
    max-width: 100%;
    padding: 10px 14px 12px;
    box-sizing: border-box;
  }
  .mobile-only-meta {
    display: none;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 6px;
    font-size: 12px;
    color: var(--ink-muted);
    padding-bottom: 8px;
    margin-bottom: 6px;
    border-bottom: 1px solid var(--border);
  }
  .meta-sep {
    color: #a1a1aa;
  }
  .detail-empty {
    font-size: 13px;
    color: var(--ink-muted);
  }
  .detail-rounds {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .detail-round-item {
    display: grid;
    grid-template-columns: 28px 16px minmax(0, 1fr) auto 52px;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    padding: 3px 0;
    border-bottom: 1px solid #f0f0f2;
  }
  .detail-round-item:last-child {
    border-bottom: none;
  }
  .dr-round {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-muted);
  }
  .dr-stone {
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .dr-opp {
    min-width: 0;
    display: flex;
    align-items: baseline;
    gap: 5px;
    flex-wrap: wrap;
  }
  .dr-vs {
    color: var(--ink-muted);
    font-size: 12px;
  }
  .opp-link {
    border: none;
    background: none;
    padding: 0;
    font: inherit;
    font-weight: 500;
    color: var(--ink);
    cursor: pointer;
    text-decoration: underline;
    text-decoration-color: #d4d4d8;
    text-underline-offset: 2px;
    text-align: left;
  }
  .opp-link:hover {
    text-decoration-color: var(--ink);
  }
  .dr-rk {
    font-size: 12px;
    color: var(--ink-muted);
  }
  .dr-hc {
    font-size: 11px;
    font-weight: 600;
    padding: 0 5px;
    border-radius: 4px;
    background: var(--surface-subtle);
    border: 1px solid var(--border);
    color: var(--ink);
  }
  .dr-muted {
    color: var(--ink-muted);
  }
  .italic {
    font-style: italic;
  }
  .dr-outcome {
    text-align: right;
  }
  .outcome-tag {
    display: inline-block;
    font-size: 11.5px;
    font-weight: 600;
    padding: 1px 7px;
    border-radius: 999px;
    white-space: nowrap;
  }
  .tag-win {
    background: var(--win-bg);
    color: var(--ink);
    border: 1px solid var(--win-border);
  }
  .tag-loss {
    background: var(--surface-subtle);
    color: var(--ink-muted);
    border: 1px solid var(--border);
  }
  .tag-draw {
    background: #f4f4f5;
    color: #3f3f46;
    border: 1px solid #d4d4d8;
  }
  .tag-open {
    background: transparent;
    color: #52525b;
    border: 1px dashed #a1a1aa;
  }
  .dr-gor {
    text-align: right;
    font-size: 12px;
    color: var(--ink-muted);
  }
  .gor-pos {
    color: var(--green);
    font-weight: 600;
  }
  .gor-neg {
    color: var(--ink-muted);
  }

  .gor-summary {
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--border);
    display: flex;
    align-items: baseline;
    gap: 6px;
    flex-wrap: wrap;
    font-size: 13px;
  }
  .gor-label {
    color: var(--ink-muted);
    font-weight: 500;
  }
  .gor-delta {
    font-weight: 600;
  }

  @media (max-width: 640px) {
    .standings-toolbar {
      margin-bottom: 8px;
    }
    .search-wrap {
      width: 100%;
    }
    .standings-table {
      width: max-content;
      min-width: 100%;
    }
    .hide-mobile {
      display: none !important;
    }
    .sticky-nr,
    table.compact .sticky-nr {
      left: 0;
      width: var(--mobile-nr-w, 30px);
      min-width: var(--mobile-nr-w, 30px);
      max-width: var(--mobile-nr-w, 30px);
      padding-left: 6px;
      padding-right: 4px;
      text-align: right;
    }
    .nr-slot {
      display: inline;
    }
    .nr-num {
      display: inline;
      min-width: 0;
    }
    .nr-cell {
      color: var(--ink-muted);
      font-size: 13.5px;
      font-weight: 500;
    }
    .sticky-name,
    table.compact .sticky-name {
      left: var(--mobile-nr-w, 30px);
      width: 146px;
      min-width: 136px;
      max-width: 148px;
      padding-left: 6px;
      padding-right: 8px;
    }
    .standings-table th,
    .standings-table td {
      padding: 7px 6px;
      font-size: 13.5px;
    }
    .name-inner {
      display: flex;
      width: 100%;
    }
    .player-name-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .mobile-rank {
      display: inline;
    }
    .round-head {
      padding-left: 10px;
      padding-right: 5px;
    }
    .round-cell {
      padding: 5px 4px;
    }
    .standings-table th.round-first {
      padding-left: 14px;
      border-left: none;
    }
    .standings-table td.round-first {
      padding-left: 8px;
      border-left: none;
    }
    .col-crit,
    .crit-cell {
      min-width: 44px;
      padding-left: 9px;
      padding-right: 6px;
    }
    .standings-table th.crit-first,
    .standings-table td.crit-first {
      padding-left: 14px;
    }
    .pill {
      padding: 2px 5px;
      gap: 3px;
      font-size: 12px;
    }
    .mobile-only-meta {
      display: flex;
    }
    .detail-panel {
      position: sticky;
      left: 0;
      width: 100cqi;
      max-width: 100%;
      padding: 8px 10px 10px;
    }
    .detail-round-item {
      grid-template-columns: 24px 14px minmax(0, 1fr) auto 44px;
      gap: 5px;
      font-size: 12.5px;
    }
  }
</style>
