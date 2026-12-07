<script lang="ts">
  import { computeKomi } from '../../engine/handicap.ts';
  import { formatRank } from '../../engine/rank.ts';
  import type { Game } from '../../engine/types.ts';
  import { formatDateRange } from '$lib/format.ts';
  import { t, type Lang } from '$lib/i18n.ts';
  import { formatDisplayUrl, qrPrintSizeMm, tryRenderGobanQrSvg } from '$lib/qr.ts';
  import GoStone from './GoStone.svelte';

  export interface PrintablePlayer {
    id: string;
    lastName: string;
    firstName: string;
    rank: number;
  }

  let {
    tournamentName,
    location = '',
    startDate = '',
    endDate = '',
    totalRounds,
    roundNumber,
    isDraft = false,
    evenKomi,
    handicapKomi,
    games,
    players,
    lang,
    liveResultsUrl = null,
    embedded = false,
  }: {
    tournamentName: string;
    location?: string;
    startDate?: string;
    endDate?: string;
    totalRounds: number;
    roundNumber: number;
    isDraft?: boolean;
    evenKomi: number;
    handicapKomi: number;
    games: Game[];
    players: PrintablePlayer[];
    lang: Lang;
    liveResultsUrl?: string | null;
    embedded?: boolean;
  } = $props();

  const qrSvg = $derived(liveResultsUrl ? tryRenderGobanQrSvg(liveResultsUrl) : null);
  const qrDisplayUrl = $derived(liveResultsUrl ? formatDisplayUrl(liveResultsUrl) : '');
  const qrSizeMm = $derived(liveResultsUrl ? qrPrintSizeMm(liveResultsUrl) : 20);

  const playerMap = $derived.by(() => {
    const m = new Map<string, PrintablePlayer>();
    for (const p of players) m.set(p.id, p);
    return m;
  });

  const pairedGames = $derived(games.filter((g) => g.blackId !== null));
  const byeGames = $derived(games.filter((g) => g.blackId === null));

  function isIntegerKomiGame(g: Game): boolean {
    return Number.isInteger(computeKomi(g.handicap, { evenKomi, handicapKomi }));
  }

  const hasUndecidedGames = $derived(pairedGames.some((g) => g.result === 'unknown'));
  const hasUndecidedIntegerKomi = $derived(
    pairedGames.some((g) => g.result === 'unknown' && isIntegerKomiGame(g)),
  );
  const showResultCol = $derived(
    hasUndecidedGames || pairedGames.some((g) => printNote(g) !== ''),
  );
  const totalCols = $derived(showResultCol ? 4 : 3);

  const formattedDates = $derived(formatDateRange(startDate, endDate, lang));
  const headerSub = $derived([location.trim(), formattedDates].filter(Boolean).join(' · '));

  function getPlayer(id: string | null): PrintablePlayer | null {
    if (!id) return null;
    return playerMap.get(id) ?? null;
  }

  function isWhiteWinner(g: Game): boolean {
    return g.result === 'white' || g.result === 'white_by_default' || g.result === 'both_win';
  }

  function isBlackWinner(g: Game): boolean {
    return g.result === 'black' || g.result === 'black_by_default' || g.result === 'both_win';
  }

  function isDefaultWin(g: Game, side: 'white' | 'black'): boolean {
    return side === 'white'
      ? g.result === 'white_by_default'
      : g.result === 'black_by_default';
  }

  function printNote(g: Game): string {
    switch (g.result) {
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
</script>

<div class="a4-sheet" class:embedded-sheet={embedded}>
  <header class="sheet-head">
    <div class="head-left">
      <h1>{tournamentName}</h1>
      {#if headerSub}
        <p class="sheet-sub">{headerSub}</p>
      {/if}
    </div>
    <div class="head-right">
      <strong class="round-title">
        {t('round', lang)} {roundNumber} / {totalRounds}
      </strong>
      {#if isDraft}
        <span class="draft-stamp">{t('draft', lang)}</span>
      {/if}
    </div>
  </header>

  <table class="print-table">
    <thead>
      <tr>
        <th class="col-tbl">#</th>
        <th class="col-player">
          <span class="th-inline"><GoStone color="white" size="sm" print /> {t('white', lang)}</span>
        </th>
        <th class="col-player">
          <span class="th-inline"><GoStone color="black" size="sm" print /> {t('black', lang)}</span>
        </th>
        {#if showResultCol}
          <th class="col-res" class:col-res-wide={hasUndecidedIntegerKomi}>
            {t('resultPenHeader', lang)}
          </th>
        {/if}
      </tr>
    </thead>
    <tbody>
      {#each pairedGames as g (g.id)}
        {@const wp = getPlayer(g.whiteId)}
        {@const bp = getPlayer(g.blackId)}
        {@const wWin = isWhiteWinner(g)}
        {@const bWin = isBlackWinner(g)}
        {@const wDef = isDefaultWin(g, 'white')}
        {@const bDef = isDefaultWin(g, 'black')}
        {@const draw = g.result === 'jigo'}
        {@const note = printNote(g)}
        <tr>
          <td class="col-tbl">{g.table}</td>
          <td class="col-player">
            <span class="player-line">
              <span
                class="player-pill"
                class:player-pill-win={wWin}
                class:player-pill-default={wDef}
                class:player-pill-draw={draw}
                class:player-pill-unboxed={!wWin && !draw}
              >
                <GoStone color="white" size="sm" print />
                <span class="p-name">
                  {#if wp}
                    <strong>{wp.lastName}</strong>{#if wp.firstName}{' '}{wp.firstName}{/if}
                  {:else}
                    {g.whiteId}
                  {/if}
                </span>
                {#if wWin}
                  <span class="sr-only"> {t('outcomeWon', lang)}</span>
                {/if}
              </span>
              {#if wp}<span class="p-meta">{formatRank(wp.rank)}</span>{/if}
            </span>
          </td>
          <td class="col-player">
            <span class="player-line">
              <span
                class="player-pill"
                class:player-pill-win={bWin}
                class:player-pill-default={bDef}
                class:player-pill-draw={draw}
                class:player-pill-unboxed={!bWin && !draw}
              >
                <GoStone color="black" size="sm" print />
                <span class="p-name">
                  {#if bp}
                    <strong>{bp.lastName}</strong>{#if bp.firstName}{' '}{bp.firstName}{/if}
                  {:else}
                    {g.blackId}
                  {/if}
                </span>
                {#if bWin}
                  <span class="sr-only"> {t('outcomeWon', lang)}</span>
                {/if}
              </span>
              {#if bp}<span class="p-meta">{formatRank(bp.rank)}</span>{/if}
              {#if g.handicap > 0}<span class="hc-chip">H{g.handicap}</span>{/if}
            </span>
          </td>
          {#if showResultCol}
            <td class="col-res" class:col-res-wide={hasUndecidedIntegerKomi}>
              {#if g.result === 'unknown'}
                <span class="pen-boxes">
                  <span class="pen-opt"><span class="pen-box"></span> W</span>
                  <span class="pen-opt"><span class="pen-box"></span> {lang === 'de' ? 'S' : 'B'}</span>
                  {#if isIntegerKomiGame(g)}
                    <span class="pen-opt"><span class="pen-box"></span> Jigo</span>
                  {/if}
                </span>
              {:else if note}
                <span class="print-note">{note}</span>
              {/if}
            </td>
          {/if}
        </tr>
      {/each}
      {#if byeGames.length > 0}
        <tr class="bye-row">
          <td colspan={totalCols} class="bye-cell">
            <strong>{t('bye', lang)}:</strong>
            {#each byeGames as g, i (g.id)}
              {@const wp = getPlayer(g.whiteId)}
              {#if i > 0}, {/if}
              {#if wp}
                <strong>{wp.lastName}</strong>{#if wp.firstName}{' '}{wp.firstName}{/if} ({formatRank(wp.rank)})
              {:else}
                {g.whiteId}
              {/if}
            {/each}
          </td>
        </tr>
      {/if}
    </tbody>
    {#if liveResultsUrl}
      <tfoot class="sheet-qr-tfoot">
        <tr>
          <td colspan={totalCols} class="sheet-qr-td">
            <div class="sheet-qr-footer">
              {#if qrSvg}
                <div class="qr-thumb" style="--qr-mm: {qrSizeMm}mm" aria-hidden="true">
                  {@html qrSvg}
                </div>
              {/if}
              <div class="qr-meta">
                <strong class="qr-title">{t('liveResultsQrLabel', lang)}</strong>
                <span class="qr-url">{qrDisplayUrl}</span>
              </div>
            </div>
          </td>
        </tr>
      </tfoot>
    {/if}
  </table>
</div>

<style>
  .a4-sheet {
    max-width: 210mm;
    margin: 12px auto 32px;
    padding: 10mm;
    background: #ffffff;
    color: #111111;
    border: 1px solid #d4d4d8;
  }
  .a4-sheet.embedded-sheet {
    max-width: none;
    margin: 0;
    padding: 0;
    border: none;
  }
  .sheet-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 12px;
    border-bottom: 1.4pt solid #111111;
    padding-bottom: 5pt;
    margin-bottom: 8pt;
  }
  .head-left {
    min-width: 0;
  }
  .sheet-head h1 {
    margin: 0;
    font-family: Georgia, 'Times New Roman', serif;
    font-size: 15.5pt;
    font-weight: 700;
    line-height: 1.15;
    color: #111111;
  }
  .sheet-sub {
    margin: 2pt 0 0;
    font-size: 8.8pt;
    color: #444444;
  }
  .head-right {
    text-align: right;
    white-space: nowrap;
  }
  .round-title {
    font-size: 11.5pt;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .draft-stamp {
    display: block;
    font-size: 8pt;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  .print-table {
    width: 100%;
    border-collapse: collapse;
    font-family: var(--font-sans);
    font-size: 9.5pt;
    font-variant-numeric: tabular-nums;
  }
  .print-table thead {
    display: table-header-group;
  }
  .print-table th,
  .print-table td {
    background: #ffffff;
    border-bottom: 0.6pt solid #111111;
    padding: 1.8mm 2.2mm;
    text-align: left;
    vertical-align: middle;
  }
  .print-table th {
    border-bottom: 1.2pt solid #111111;
    font-weight: 700;
    font-size: 8.5pt;
    letter-spacing: 0.01em;
    padding-top: 1.4mm;
    padding-bottom: 1.6mm;
  }
  .print-table tbody tr {
    height: 8.5mm;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .th-inline {
    display: inline-flex;
    align-items: center;
    gap: 4pt;
    padding-left: 4.35pt;
  }
  .print-table th.col-tbl,
  .print-table td.col-tbl {
    width: 24pt;
    text-align: right;
    padding-right: 4.5mm;
    font-weight: 600;
  }
  .print-table th.col-res,
  .print-table td.col-res {
    width: 82pt;
    white-space: nowrap;
    text-align: right;
  }
  .print-table th.col-res.col-res-wide,
  .print-table td.col-res.col-res-wide {
    width: 108pt;
  }
  .player-line {
    display: inline-flex;
    align-items: center;
    gap: 4pt;
    flex-wrap: wrap;
  }
  .player-pill {
    display: inline-flex;
    align-items: center;
    gap: 4pt;
    padding: 1pt 3.5pt;
    border: 0.85pt solid transparent;
    border-radius: 2pt;
    color: #111111;
    line-height: 1.2;
  }
  .player-pill-unboxed {
    padding-right: 1pt;
  }
  .player-pill-win {
    border-color: #111111;
  }
  .player-pill-default {
    border-style: dashed;
  }
  .player-pill-draw {
    border-color: #777777;
  }
  .p-name {
    font-weight: 400;
    color: #111111;
  }
  .p-name strong {
    font-weight: 700;
  }
  .p-meta {
    font-size: 8.3pt;
    color: #444444;
    font-variant-numeric: tabular-nums;
  }
  .hc-chip {
    display: inline-block;
    font-size: 7.8pt;
    font-weight: 600;
    color: #222222;
    border: 0.6pt solid #777777;
    border-radius: 2pt;
    padding: 0 3pt;
    line-height: 1.3;
    font-variant-numeric: tabular-nums;
  }

  .pen-boxes {
    display: inline-flex;
    gap: 9pt;
    align-items: center;
    justify-content: flex-end;
  }
  .pen-opt {
    display: inline-flex;
    align-items: center;
    gap: 3pt;
    font-weight: 600;
    font-size: 9pt;
    color: #111111;
  }
  .pen-box {
    display: inline-block;
    width: 8pt;
    height: 8pt;
    border: 0.9pt solid #111111;
    border-radius: 1pt;
    vertical-align: middle;
  }
  .print-note {
    font-size: 8.3pt;
    font-weight: 500;
    color: #333333;
  }

  .print-table tbody tr.bye-row {
    height: auto;
  }
  .print-table td.bye-cell {
    border-bottom: none;
    padding: 7pt 0 2pt;
    font-size: 8.8pt;
    color: #222222;
  }
  .print-table tfoot.sheet-qr-tfoot {
    display: table-footer-group;
  }
  .print-table td.sheet-qr-td {
    border-bottom: none;
    padding: 8pt 0 0;
  }
  .sheet-qr-footer {
    padding-top: 6pt;
    border-top: 0.5pt solid #cccccc;
    display: flex;
    align-items: center;
    gap: 8pt;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .qr-thumb {
    width: var(--qr-mm, 20mm);
    height: var(--qr-mm, 20mm);
    flex-shrink: 0;
    line-height: 0;
  }
  .qr-thumb :global(svg) {
    width: 100%;
    height: 100%;
    display: block;
  }
  .qr-meta {
    display: flex;
    flex-direction: column;
    gap: 1.5pt;
    min-width: 0;
  }
  .qr-title {
    font-size: 8.3pt;
    font-weight: 700;
    color: #111111;
  }
  .qr-url {
    font-size: 8pt;
    color: #333333;
    overflow-wrap: anywhere;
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

  @media print {
    .a4-sheet {
      margin: 0;
      padding: 0;
      border: none;
      max-width: none;
    }
  }
</style>
