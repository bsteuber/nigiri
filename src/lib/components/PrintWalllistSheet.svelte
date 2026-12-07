<script lang="ts">
  import { formatRank } from '../../engine/rank.ts';
  import { evalScalarCriterion } from '../../engine/scoring.ts';
  import type { Criterion, StandingEntry } from '../../engine/types.ts';
  import type { PublicStandingEntry } from '../../server/public.ts';
  import { formatDateRange, formatScore } from '$lib/format.ts';
  import { criterionShortLabel, t, type Lang } from '$lib/i18n.ts';
  import { formatDisplayUrl, qrPrintSizeMm, tryRenderGobanQrSvg } from '$lib/qr.ts';
  import GoStone from './GoStone.svelte';

  let {
    tournamentName,
    location = '',
    startDate = '',
    endDate = '',
    totalRounds,
    roundCount,
    hasDraftIncluded = false,
    placementCriteria,
    useDeclaredRank,
    standings,
    lang,
    liveResultsUrl = null,
    embedded = false,
  }: {
    tournamentName: string;
    location?: string;
    startDate?: string;
    endDate?: string;
    totalRounds: number;
    roundCount: number;
    hasDraftIncluded?: boolean;
    placementCriteria: Criterion[];
    useDeclaredRank: boolean;
    standings: Array<StandingEntry | PublicStandingEntry>;
    lang: Lang;
    liveResultsUrl?: string | null;
    embedded?: boolean;
  } = $props();

  const qrSvg = $derived(liveResultsUrl ? tryRenderGobanQrSvg(liveResultsUrl) : null);
  const qrDisplayUrl = $derived(liveResultsUrl ? formatDisplayUrl(liveResultsUrl) : '');
  const qrSizeMm = $derived(liveResultsUrl ? qrPrintSizeMm(liveResultsUrl) : 20);

  const isLandscape = $derived(roundCount >= 6);
  const isDense = $derived(roundCount >= 8);
  const hasTies = $derived(standings.some((row, idx) => row.place !== idx + 1));
  const nrDigits = $derived(Math.max(1, String(standings.length).length));
  const oppWidthCh = $derived(nrDigits + 1);
  const nameWrapThreshold = $derived(isDense ? 20 : 28);

  function fullPlayerName(row: StandingEntry | PublicStandingEntry): string {
    return `${row.player.lastName} ${row.player.firstName}`.trim();
  }

  const formattedDates = $derived(formatDateRange(startDate, endDate, lang));
  const headerSub = $derived([location.trim(), formattedDates].filter(Boolean).join(' · '));

  interface RoundChunk {
    start: number;
    end: number;
    indices: number[];
  }

  const roundChunks = $derived.by<RoundChunk[]>(() => {
    const total = roundCount;
    if (total <= 0) {
      return [{ start: 0, end: 0, indices: [] }];
    }
    const maxPerSheet = 10;
    const chunks: RoundChunk[] = [];
    for (let start = 1; start <= total; start += maxPerSheet) {
      const end = Math.min(total, start + maxPerSheet - 1);
      const indices: number[] = [];
      for (let r = start; r <= end; r++) indices.push(r - 1);
      chunks.push({ start, end, indices });
    }
    return chunks;
  });

  const criteria = $derived.by(() => {
    const list = placementCriteria.filter(
      (c) => c !== 'NONE' && c !== 'EGFDC' && c !== 'PREV' && c !== 'LOTTERY',
    );
    if (!list.includes('NBW')) list.push('NBW');
    return list;
  });
</script>

<div
  class="a4-sheet"
  class:wide-sheet={isLandscape}
  class:dense-sheet={isDense}
  class:embedded-sheet={embedded}
>
  {#each roundChunks as chunk, chunkIdx}
    <section class="wall-chunk" class:page-break={chunkIdx > 0}>
      <header class="sheet-head">
        <div class="head-left">
          <h1>{tournamentName}</h1>
          {#if headerSub}
            <p class="sheet-sub">{headerSub}</p>
          {/if}
        </div>
        <div class="sheet-round">
          <strong class="round-title">
            {t('round', lang)} {roundCount} / {totalRounds}
          </strong>
          {#if roundChunks.length > 1}
            <span class="chunk-range">R{chunk.start}–R{chunk.end}</span>
          {/if}
          {#if hasDraftIncluded}
            <span class="draft-stamp">{t('draft', lang)}</span>
          {/if}
        </div>
      </header>

      <table class="wall-table" style="--opp-w: {oppWidthCh}ch; --nr-digits: {nrDigits}">
        <thead>
          <tr>
            <th class="col-nr" class:num={!hasTies}>
              {#if hasTies}
                <span class="nr-slot"><span class="nr-num">#</span></span>
              {:else}
                #
              {/if}
            </th>
            <th class="col-name">{t('player', lang)}</th>
            <th class="num col-rk">{t('rank', lang)}</th>
            <th class="col-club">{t('club', lang)}</th>
            {#if chunk.indices.length > 0}
              <th class="col-gap" aria-hidden="true"></th>
              {#each chunk.indices as idx}
                <th class="col-rd">R{idx + 1}</th>
              {/each}
            {/if}
            <th class="col-gap" aria-hidden="true"></th>
            {#each criteria as c, ci}
              <th class="num col-crit" class:col-crit-last={ci === criteria.length - 1}>
                {criterionShortLabel(c, lang)}
              </th>
            {/each}
          </tr>
        </thead>
        <tbody>
          {#each standings as row, rowIdx (row.player.id)}
            {@const longName = fullPlayerName(row).length > nameWrapThreshold}
            <tr>
              <td class="col-nr" class:num={!hasTies}>
                {#if hasTies}
                  <span class="nr-slot">
                    <span class="nr-num">{rowIdx + 1}</span>{#if row.place !== rowIdx + 1}<span class="nr-tie">({row.place})</span>{/if}
                  </span>
                {:else}
                  {rowIdx + 1}
                {/if}
              </td>
              <td class="col-name" class:col-name-wrap={longName}>
                <strong>{row.player.lastName}</strong>{#if row.player.firstName}{' '}{row.player.firstName}{/if}
              </td>
              <td class="num col-rk">{formatRank(row.player.rank)}</td>
              <td class="col-club">{row.player.club || row.player.country}</td>
              {#if chunk.indices.length > 0}
                <td class="col-gap" aria-hidden="true"></td>
                {#each chunk.indices as idx}
                  {@const cell = row.roundCells?.[idx]}
                  <td class="col-rd">
                    {#if !cell || cell.outcome === 'unplayed'}
                      <span class="w-unplayed">—</span>
                    {:else if cell.outcome === 'bye'}
                      <span class="w-bye">{t('bye', lang)}</span>
                    {:else}
                      <span class="w-wrap">
                        <span
                          class="w-cell"
                          class:w-win={cell.outcome === 'win'}
                          class:w-loss={cell.outcome === 'loss'}
                          class:w-draw={cell.outcome === 'draw'}
                          class:w-open={cell.outcome === 'open'}
                        >
                          <span class="w-stone">{#if cell.color}<GoStone color={cell.color} size="sm" print />{/if}</span>
                          <span class="w-score">
                            {#if cell.outcome === 'win'}+{cell.opponentPlace ?? '?'}{:else if cell.outcome === 'loss'}−{cell.opponentPlace ?? '?'}{:else if cell.outcome === 'draw'}={cell.opponentPlace ?? '?'}{:else}{cell.opponentPlace ?? '?'}{/if}
                          </span>
                        </span>
                        {#if cell.handicap > 0}<span class="w-hc">H{cell.handicap}</span>{/if}
                      </span>
                    {/if}
                  </td>
                {/each}
              {/if}
              <td class="col-gap" aria-hidden="true"></td>
              {#each criteria as c, ci}
                <td class="num col-crit" class:col-crit-last={ci === criteria.length - 1}>
                  {formatScore(evalScalarCriterion(row as StandingEntry, c, useDeclaredRank), lang)}
                </td>
              {/each}
            </tr>
          {/each}
        </tbody>
        {#if liveResultsUrl}
          {@const gapCols = chunk.indices.length > 0 ? 2 : 1}
          {@const chunkColSpan = 4 + chunk.indices.length + criteria.length + gapCols}
          <tfoot class="sheet-qr-tfoot">
            <tr>
              <td colspan={chunkColSpan} class="sheet-qr-td">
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
    </section>
  {/each}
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
  .wide-sheet {
    max-width: 297mm;
  }
  .a4-sheet.embedded-sheet {
    max-width: none;
    margin: 0;
    padding: 0;
    border: none;
  }
  .wall-chunk + .wall-chunk {
    margin-top: 14mm;
  }
  .page-break {
    break-before: page;
    page-break-before: always;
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
  .sheet-round {
    display: inline-flex;
    align-items: baseline;
    gap: 8pt;
    white-space: nowrap;
  }
  .round-title {
    font-size: 11.5pt;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .chunk-range {
    font-size: 8.5pt;
    color: #444444;
    font-variant-numeric: tabular-nums;
  }
  .draft-stamp {
    font-size: 8pt;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  .wall-table {
    width: 100%;
    border-collapse: collapse;
    font-family: var(--font-sans);
    font-size: 8.5pt;
    font-variant-numeric: tabular-nums;
    table-layout: auto;
  }
  .wall-table thead {
    display: table-header-group;
  }
  .wall-table th,
  .wall-table td {
    background: #ffffff;
    border-bottom: 0.5pt solid #111111;
    padding: 2.8pt 3.5pt;
    text-align: left;
    white-space: nowrap;
    vertical-align: middle;
  }
  .wall-table th {
    border-bottom: 1.2pt solid #111111;
    font-weight: 700;
    font-size: 8pt;
    letter-spacing: 0.01em;
  }
  .wall-table tbody tr {
    break-inside: avoid;
    page-break-inside: avoid;
  }

  .wall-table th.num,
  .wall-table td.num {
    text-align: right;
  }
  .col-nr {
    width: 1%;
    padding-left: 0;
    padding-right: 6pt;
    color: #333333;
  }
  .nr-slot {
    display: inline-flex;
    align-items: baseline;
    gap: 2.5pt;
  }
  .nr-num {
    display: inline-block;
    min-width: calc(var(--nr-digits, 2) * 1ch);
    text-align: right;
  }
  .nr-tie {
    font-size: 7.4pt;
    color: #666666;
    font-weight: 400;
  }
  .col-name {
    width: 1%;
    padding-right: 8pt;
  }
  .wall-table td.col-name-wrap {
    white-space: normal;
    overflow-wrap: anywhere;
    max-width: 42mm;
  }
  .col-rk {
    width: 1%;
    padding-left: 2pt;
    padding-right: 7pt;
  }
  .col-club {
    width: 1%;
    max-width: 52pt;
    overflow: hidden;
    text-overflow: ellipsis;
    color: #333333;
    padding-left: 2pt;
    padding-right: 4pt;
  }
  .wall-table th.col-gap,
  .wall-table td.col-gap {
    width: auto;
    min-width: 10pt;
    padding: 0 5pt;
  }
  .col-rd {
    width: 1%;
    text-align: left;
    padding: 2pt 3.5pt;
  }
  .wall-table th.col-rd {
    padding-left: 7pt;
  }
  .col-crit {
    width: 1%;
    padding-left: 7pt;
    padding-right: 3pt;
  }
  .wall-table th.col-crit-last,
  .wall-table td.col-crit-last {
    padding-right: 0;
  }

  .w-wrap {
    display: inline-flex;
    align-items: center;
    gap: 2.5pt;
  }
  .w-cell {
    display: inline-flex;
    align-items: center;
    justify-content: flex-start;
    gap: 2.5pt;
    font-family: var(--font-sans);
    font-variant-numeric: tabular-nums;
    font-size: 8pt;
    line-height: 1.15;
    white-space: nowrap;
    border: 0.85pt solid transparent;
    border-radius: 2pt;
    padding: 0.8pt 2.8pt;
  }
  .w-score {
    display: inline-block;
    min-width: calc(var(--opp-w, 2ch) + 0.35ch);
    text-align: left;
    flex-shrink: 0;
  }
  .w-stone {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
    flex-shrink: 0;
  }
  .w-hc {
    font-family: var(--font-sans);
    font-variant-numeric: tabular-nums;
    font-size: 7pt;
    font-weight: 600;
    color: #333333;
    flex-shrink: 0;
  }
  .w-win {
    border-color: #111111;
    font-weight: 700;
    color: #111111;
  }
  .w-loss {
    font-weight: 400;
    color: #333333;
  }
  .w-draw {
    border-color: #888888;
    font-weight: 500;
    color: #111111;
  }
  .w-open {
    border: 0.85pt dashed #555555;
    color: #333333;
  }
  .w-bye {
    display: inline-block;
    padding-left: 3.6pt;
    font-style: italic;
    font-size: 7.8pt;
    color: #333333;
  }
  .w-unplayed {
    display: inline-block;
    padding-left: 3.6pt;
    color: #666666;
  }

  /* Tighter sizing for 8–10 rounds per landscape page so all 10 rounds fit comfortably without clipping */
  .dense-sheet .wall-table {
    font-size: 7.6pt;
  }
  .dense-sheet .wall-table th,
  .dense-sheet .wall-table td {
    padding: 2pt 2.2pt;
  }
  .dense-sheet .wall-table th.col-rd {
    padding-left: 5pt;
  }
  .dense-sheet .wall-table th.col-gap,
  .dense-sheet .wall-table td.col-gap {
    min-width: 6pt;
    padding: 0 3pt;
  }
  .dense-sheet .wall-table td.col-name-wrap {
    max-width: 30mm;
  }
  .dense-sheet .col-club {
    max-width: 36pt;
  }
  .dense-sheet .w-cell {
    font-size: 7.4pt;
    padding: 0.5pt 1.8pt;
    gap: 1.8pt;
  }
  .dense-sheet .w-hc {
    font-size: 6.5pt;
  }
  .dense-sheet .nr-tie {
    font-size: 6.8pt;
  }

  .wall-table tfoot.sheet-qr-tfoot {
    display: table-footer-group;
  }
  .wall-table td.sheet-qr-td {
    border-bottom: none;
    padding: 8pt 0 0;
    white-space: normal;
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
    font-size: 8pt;
    font-weight: 700;
    color: #111111;
  }
  .qr-url {
    font-size: 7.8pt;
    color: #333333;
    overflow-wrap: anywhere;
  }

  @media print {
    .a4-sheet {
      margin: 0;
      padding: 0;
      border: none;
      max-width: none;
    }
    .wall-chunk + .wall-chunk {
      margin-top: 0;
    }
  }
</style>
