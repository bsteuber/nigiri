import { adjustedTimeSeconds, computeEgfClass } from '../gor.ts';
import { formatRank } from '../rank.ts';
import { computeStandings, evalScalarCriterion } from '../scoring.ts';
import type { Criterion, Game, Player, StandingEntry, TimeSystem, TournamentConfig } from '../types.ts';

export { adjustedTimeSeconds, computeEgfClass };

/**
 * EGD handicap tag & extension per EGD admin guide:
 * - `h9`: no handicap (even games only — Swiss or MacMahon with ceiling === 0)
 * - `h0`: full handicap (MacMahon with ceiling > 0 and correction === 0)
 * - `h<n>`: handicap reduced by `n` stones (e.g. `h1`, `h2`)
 */
export function egfHandicapTag(config: TournamentConfig): string {
  if (config.system !== 'macmahon' || config.handicap.ceiling <= 0) {
    return 'h9';
  }
  const corr = Math.max(0, Math.min(9, Math.round(config.handicap.correction)));
  return `h${corr}`;
}

export function egfFileExtension(config: TournamentConfig): string {
  return egfHandicapTag(config);
}

function joinNameParts(name: string): string {
  return name
    .trim()
    .split(/[\s\u00A0_]+/)
    .filter(Boolean)
    .join('_');
}

function formatNumber(n: number): string {
  if (Number.isInteger(n)) return `${n}  `;
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}  ` : rounded.toFixed(1);
}

function formatCriterionHeader(c: Criterion): string {
  return c.replace(/^(S?O?)(SOS|DOS)[MW]?/, '$1$2').padStart(7, ' ');
}

function timeSystemComment(ts: TimeSystem): string {
  const mainMin = Math.round(ts.mainTimeSeconds / 60);
  if (ts.type === 'fischer' && (ts.incrementSeconds ?? 0) > 0) {
    const maxPart = ts.maxTimeSeconds ? `, max ${Math.round(ts.maxTimeSeconds / 60)} minutes` : '';
    return `Fischer ${mainMin} minutes + ${ts.incrementSeconds} seconds${maxPart}`;
  }
  if (ts.type === 'japanese' && (ts.byoyomiSeconds ?? 0) > 0 && (ts.periods === undefined || ts.periods > 0)) {
    const periods = ts.periods ?? 1;
    return `Japanese ${mainMin} minutes, ${periods} periods of ${ts.byoyomiSeconds} seconds`;
  }
  if (ts.type === 'canadian' && (ts.byoyomiSeconds ?? 0) > 0 && (ts.stones ?? 0) > 0) {
    return `Canadian ${mainMin} minutes, ${ts.stones} stones / ${ts.byoyomiSeconds} seconds`;
  }
  return `Sudden death ${mainMin} minutes`;
}

function formatRoundTokensForRows(
  rows: ReadonlyArray<StandingEntry>,
  games: ReadonlyArray<Game>,
  throughRound: number,
): string[][] {
  const rowIndexByPlayer = new Map<string, number>();
  rows.forEach((entry, idx) => rowIndexByPlayer.set(entry.player.id, idx + 1));

  const byRound = new Map<number, Game[]>();
  for (let r = 1; r <= throughRound; r++) byRound.set(r, []);
  for (const g of games) {
    if (g.round >= 1 && g.round <= throughRound) {
      byRound.get(g.round)!.push(g);
    }
  }

  return rows.map((entry) => {
    const pid = entry.player.id;
    const tokens: string[] = [];
    for (let r = 1; r <= throughRound; r++) {
      const g = byRound.get(r)!.find((gm) => gm.whiteId === pid || gm.blackId === pid);
      if (!g) {
        tokens.push('0-');
        continue;
      }
      if (g.blackId === null) {
        tokens.push('0=');
        continue;
      }
      const isWhite = g.whiteId === pid;
      const oppId = isWhite ? g.blackId : g.whiteId;
      const oppNum = rowIndexByPlayer.get(oppId);
      if (oppNum === undefined) {
        tokens.push('0-');
        continue;
      }
      if (g.result === 'white_by_default') {
        tokens.push(`${oppNum}${isWhite ? '+' : '-'}!`);
        continue;
      }
      if (g.result === 'black_by_default') {
        tokens.push(`${oppNum}${isWhite ? '-' : '+'}!`);
        continue;
      }
      if (g.result === 'both_win') {
        tokens.push(`${oppNum}+!`);
        continue;
      }
      if (g.result === 'both_lose') {
        tokens.push(`${oppNum}-!`);
        continue;
      }

      const color = isWhite ? 'w' : 'b';
      let sym: string;
      if (g.result === 'unknown') sym = '?';
      else if (g.result === 'jigo') sym = '=';
      else if (g.result === 'white') sym = isWhite ? '+' : '-';
      else sym = isWhite ? '-' : '+';

      const hdSuffix = g.handicap > 0 ? String(g.handicap) : '';
      tokens.push(`${oppNum}${sym}/${color}${hdSuffix}`);
    }
    return tokens;
  });
}

export interface EgfExportResult {
  filename: string;
  content: string;
}

/**
 * Export tournament standings and round results in official EGD (.h9 / .h<n>) format.
 */
export function exportEgfH9(
  players: ReadonlyArray<Player>,
  games: ReadonlyArray<Game>,
  config: TournamentConfig,
  throughRound: number,
  options: { dropUnplayed?: boolean; version?: string } = {},
): EgfExportResult {
  let standings = computeStandings(players, games, config, throughRound);

  if (options.dropUnplayed) {
    const played = new Set<string>();
    for (const g of games) {
      if (g.round >= 1 && g.round <= throughRound && g.blackId !== null) {
        played.add(g.whiteId);
        played.add(g.blackId);
      }
    }
    standings = standings.filter((s) => played.has(s.player.id));
  }

  // Always compute round tokens against the final exported row numbering (1..standings.length)
  const rowTokens = formatRoundTokensForRows(standings, games, throughRound);

  const criteria: Criterion[] = [...config.placementCriteria].filter(
    (c) => c !== 'NONE' && c !== 'EGFDC' && c !== 'PREV' && c !== 'LOTTERY',
  );
  if (!criteria.includes('NBW')) criteria.push('NBW');
  if (criteria[0] === 'SCOREX' && !criteria.includes('MMS')) {
    criteria.splice(1, 0, 'MMS');
  }

  const egfClass = computeEgfClass(config.timeSystem, config.online);
  const ha = egfHandicapTag(config);
  const adjMin = Math.round(adjustedTimeSeconds(config.timeSystem) / 60);
  const version = options.version ?? '0.1.0';

  const lines: string[] = [
    `; CL[${egfClass}]`,
    `; EV[${config.name}]`,
    `; PC[${config.country.toUpperCase()},${config.location}]`,
    `; DT[${config.startDate},${config.endDate}]`,
    `; HA[${ha}]`,
    `; KM[${config.handicap.evenKomi}]`,
    `; TM[${adjMin}]`,
    `; CM[Generated by Nigiri ${version}]`,
    `; CM[${timeSystemComment(config.timeSystem)}]`,
    ';',
    `; Pl Name                            Rk Co Club  ${criteria.map(formatCriterionHeader).join(' ')}`,
  ];

  standings.forEach((entry, idx) => {
    const p = entry.player;
    const placeStr = String(idx + 1).padStart(4, ' ');
    const fullNameStr = `${joinNameParts(p.lastName)} ${joinNameParts(p.firstName)}`
      .trim()
      .padEnd(30, ' ')
      .slice(0, 30);
    const rkStr = formatRank(p.rank, true).padStart(3, ' ');
    const coStr = (p.country || 'XX').toUpperCase().slice(0, 2).padEnd(2, ' ');
    const clubStr = (p.club || '').slice(0, 4).padStart(4, ' ');
    const critStr = criteria
      .map((c) => formatNumber(evalScalarCriterion(entry, c, config.useDeclaredRank)).padStart(7, ' '))
      .join(' ');
    const resStr = rowTokens[idx]!.map((r) => r.padStart(8, ' ')).join(' ');
    const pinStr = p.egdPin && /^\d{8}$/.test(p.egdPin) ? ` |${p.egdPin}` : '';

    lines.push(`${placeStr} ${fullNameStr} ${rkStr} ${coStr} ${clubStr} ${critStr}  ${resStr}${pinStr}`);
  });

  const dateTag = config.startDate.replace(/-/g, '').slice(2, 8) || '000000';
  const locSlug = (config.location || config.name)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  const filename = `${dateTag}-${locSlug || 'tournament'}.${egfFileExtension(config)}`;

  return {
    filename,
    content: `${lines.join('\n')}\n`,
  };
}
