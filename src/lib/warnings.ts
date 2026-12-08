import type { Game, IncompletePriorRoundInfo, PairingWarning } from '../engine/types.ts';
import type { Lang } from './i18n.ts';

export interface WarningPlayerSummary {
  firstName: string;
  lastName: string;
}

export interface WarningRoundGame {
  id?: string;
  table: number;
  whiteId: string;
  blackId: string | null;
}

export interface WarningPriorRound {
  roundNumber: number;
  games: ReadonlyArray<Pick<Game, 'whiteId' | 'blackId'>>;
}

export interface WarningFormatContext {
  playerMap: ReadonlyMap<string, WarningPlayerSummary>;
  roundGames?: ReadonlyArray<WarningRoundGame>;
  priorRounds?: ReadonlyArray<WarningPriorRound>;
}

export interface FormattedPairingWarning {
  code: PairingWarning['code'];
  severity: 'danger' | 'warn';
  label: string;
  boardLabel: string | null;
  playersText: string | null;
  detail: string;
  previousRounds: number[];
  incompleteRounds: IncompletePriorRoundInfo[];
  table: number | null;
}

export interface RematchGameBadge {
  warning: PairingWarning;
  previousRounds: number[];
}

export function isHighSeverityWarningCode(code: PairingWarning['code'] | string): boolean {
  return code === 'REMATCH' || code === 'FORBIDDEN_BROKEN' || code === 'DOUBLE_BYE';
}

function pairMatches(a1: string, a2: string, b1: string, b2: string): boolean {
  return (a1 === b1 && a2 === b2) || (a1 === b2 && a2 === b1);
}

function pairIdKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function formatName(player: WarningPlayerSummary): string {
  return `${player.lastName} ${player.firstName}`.trim();
}

function capitalizeSentence(text: string): string {
  return text.length > 0 ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

function resolvePreviousRounds(
  warning: PairingWarning,
  priorRounds?: ReadonlyArray<WarningPriorRound>,
): number[] {
  if (warning.previousRounds && warning.previousRounds.length > 0) {
    return [...warning.previousRounds].sort((a, b) => a - b);
  }
  if (!priorRounds || warning.playerIds.length < 2) return [];
  const [p1, p2] = warning.playerIds;
  if (!p1 || !p2) return [];
  const found: number[] = [];
  for (const r of priorRounds) {
    for (const g of r.games) {
      if (g.blackId !== null && pairMatches(g.whiteId, g.blackId, p1, p2)) {
        if (!found.includes(r.roundNumber)) found.push(r.roundNumber);
        break;
      }
    }
  }
  return found.sort((a, b) => a - b);
}

function resolveTable(
  warning: PairingWarning,
  roundGames?: ReadonlyArray<WarningRoundGame>,
): number | null {
  if (typeof warning.table === 'number') return warning.table;
  if (!roundGames) return null;
  if (warning.code === 'DOUBLE_BYE' && warning.playerIds.length >= 1) {
    const byeGame = roundGames.find((g) => g.blackId === null && g.whiteId === warning.playerIds[0]);
    return byeGame ? 0 : null;
  }
  if (warning.playerIds.length >= 2) {
    const [p1, p2] = warning.playerIds;
    if (!p1 || !p2) return null;
    const match = roundGames.find(
      (g) => g.blackId !== null && pairMatches(g.whiteId, g.blackId, p1, p2),
    );
    return match ? match.table : null;
  }
  return null;
}

function humanizeFallbackCode(code: string): string {
  const words = code.toLowerCase().split('_').filter(Boolean);
  if (words.length === 0) return 'Warning';
  return (
    words[0]!.charAt(0).toUpperCase() +
    words[0]!.slice(1) +
    (words.length > 1 ? ` ${words.slice(1).join(' ')}` : '')
  );
}

function warningLabel(code: PairingWarning['code'], lang: Lang): string {
  switch (code) {
    case 'REMATCH':
      return lang === 'de' ? 'Wiederholung' : 'Rematch';
    case 'FORBIDDEN_BROKEN':
      return lang === 'de' ? 'Verbotene Paarung' : 'Forbidden pair';
    case 'UNWANTED_PAIRED':
      return lang === 'de' ? 'Unerwünschte Paarung' : 'Unwanted pair';
    case 'DOUBLE_BYE':
      return lang === 'de' ? 'Mehrfaches Freilos' : 'Repeat bye';
    case 'INCOMPLETE_PRIOR_ROUND':
      return lang === 'de' ? 'Fehlende Ergebnisse' : 'Missing results';
    default:
      return humanizeFallbackCode(String(code));
  }
}

function formatBoardsSuffix(tables: ReadonlyArray<number> | undefined, lang: Lang): string {
  if (!tables || tables.length === 0 || tables.length > 4) return '';
  const sorted = [...tables].filter((t) => t > 0).sort((a, b) => a - b);
  if (sorted.length === 0 || sorted.length > 4) return '';
  if (sorted.length === 1) {
    return lang === 'de' ? ` (Brett ${sorted[0]})` : ` (Board ${sorted[0]})`;
  }
  return lang === 'de'
    ? ` (Bretter ${sorted.join(', ')})`
    : ` (Boards ${sorted.join(', ')})`;
}

function joinRoundList(items: ReadonlyArray<string>, lang: Lang): string {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) {
    return `${items[0]} ${lang === 'de' ? 'und' : 'and'} ${items[1]}`;
  }
  return items.join(', ');
}

export function findIncompletePublishedRounds(
  rounds: ReadonlyArray<{
    roundNumber: number;
    status: 'draft' | 'published';
    games: ReadonlyArray<Pick<Game, 'table' | 'blackId' | 'result'>>;
  }>,
  beforeRoundNumber?: number,
): IncompletePriorRoundInfo[] {
  const result: IncompletePriorRoundInfo[] = [];
  for (const r of rounds) {
    if (r.status !== 'published') continue;
    if (beforeRoundNumber !== undefined && r.roundNumber >= beforeRoundNumber) continue;
    const openGames = r.games.filter((g) => g.blackId !== null && g.result === 'unknown');
    if (openGames.length === 0) continue;
    const tables = openGames
      .map((g) => g.table)
      .filter((t) => t > 0)
      .sort((a, b) => a - b);
    result.push({
      roundNumber: r.roundNumber,
      openCount: openGames.length,
      ...(tables.length > 0 ? { tables } : {}),
    });
  }
  return result.sort((a, b) => a.roundNumber - b.roundNumber);
}

export function formatIncompletePriorPromptTitle(
  incompleteRounds: ReadonlyArray<IncompletePriorRoundInfo>,
  lang: Lang,
): string {
  if (incompleteRounds.length === 1) {
    const r = incompleteRounds[0]!;
    const boards = formatBoardsSuffix(r.tables, lang);
    if (lang === 'de') {
      const noun = r.openCount === 1 ? 'offenes Ergebnis' : 'offene Ergebnisse';
      return `Runde ${r.roundNumber} hat noch ${r.openCount} ${noun}${boards}`;
    }
    const noun = r.openCount === 1 ? 'unrecorded result' : 'unrecorded results';
    return `Round ${r.roundNumber} still has ${r.openCount} ${noun}${boards}`;
  }

  const list = joinRoundList(
    incompleteRounds.map((r) =>
      lang === 'de' ? `Runde ${r.roundNumber} (${r.openCount})` : `Round ${r.roundNumber} (${r.openCount})`,
    ),
    lang,
  );
  return lang === 'de'
    ? `Offene Ergebnisse in ${list}`
    : `Unrecorded results in ${list}`;
}

function formatIncompletePriorDetail(
  incompleteRounds: ReadonlyArray<IncompletePriorRoundInfo>,
  lang: Lang,
): string {
  if (incompleteRounds.length === 1) {
    const r = incompleteRounds[0]!;
    const boards = formatBoardsSuffix(r.tables, lang);
    if (lang === 'de') {
      const noun = r.openCount === 1 ? 'offenem Ergebnis' : 'offenen Ergebnissen';
      return `Ausgelost mit ${r.openCount} ${noun} in Runde ${r.roundNumber}${boards} — als 0 Pkt. gewertet; nach Eingabe neu auslosen`;
    }
    const noun = r.openCount === 1 ? 'unrecorded result' : 'unrecorded results';
    const pronoun = r.openCount === 1 ? 'it' : 'them';
    return `Paired while Round ${r.roundNumber} had ${r.openCount} ${noun}${boards} — counted as 0 pts; re-pair after entering ${pronoun}`;
  }

  if (incompleteRounds.length > 1) {
    const list = joinRoundList(
      incompleteRounds.map((r) =>
        lang === 'de' ? `Runde ${r.roundNumber} (${r.openCount})` : `Round ${r.roundNumber} (${r.openCount})`,
      ),
      lang,
    );
    return lang === 'de'
      ? `Ausgelost mit offenen Ergebnissen in ${list} — als 0 Pkt. gewertet; nach Eingabe neu auslosen`
      : `Paired while ${list} had unrecorded results — counted as 0 pts; re-pair after entering them`;
  }

  return lang === 'de'
    ? 'Ausgelost mit offenen Ergebnissen in früheren Runden — als 0 Pkt. gewertet; nach Eingabe neu auslosen'
    : 'Paired while earlier rounds had unrecorded results — counted as 0 pts; re-pair after entering them';
}

export function formatRematchDetail(previousRounds: ReadonlyArray<number>, lang: Lang): string {
  if (previousRounds.length === 1) {
    return lang === 'de'
      ? `bereits in Runde ${previousRounds[0]} gespielt`
      : `already played in Round ${previousRounds[0]}`;
  }
  if (previousRounds.length > 1) {
    const list = previousRounds.join(', ');
    return lang === 'de'
      ? `bereits in Runden ${list} gespielt`
      : `already played in Rounds ${list}`;
  }
  return lang === 'de'
    ? 'bereits in einer früheren Runde gespielt'
    : 'already played in an earlier round';
}

export function formatRematchChip(previousRounds: ReadonlyArray<number>, lang: Lang): string {
  const base = lang === 'de' ? 'Wiederh.' : 'Rematch';
  if (previousRounds.length === 0) return base;
  return `${base} · R${previousRounds.join(',')}`;
}

export function formatRematchTooltip(previousRounds: ReadonlyArray<number>, lang: Lang): string {
  const prefix = lang === 'de' ? 'Wiederholungspaarung' : 'Rematch';
  return `${prefix} — ${formatRematchDetail(previousRounds, lang)}`;
}

/**
 * Reconcile a round's stored warnings against its actual games and prior rounds so legacy
 * pre-upgrade or imported rounds never hide an active rematch or repeat bye, never display
 * obsolete rematch/repeat-bye or retired LARGE_SCORE_GAP warnings, and drop soft draft
 * warnings once published.
 */
export function reconcileRoundWarnings(
  round: {
    roundNumber: number;
    status?: 'draft' | 'published';
    games: ReadonlyArray<WarningRoundGame>;
    warnings: ReadonlyArray<PairingWarning>;
  },
  priorRounds: ReadonlyArray<WarningPriorRound>,
): PairingWarning[] {
  const playedRoundsByPair = new Map<string, number[]>();
  const priorByePlayerIds = new Set<string>();
  for (const r of priorRounds) {
    if (r.roundNumber >= round.roundNumber) continue;
    for (const g of r.games) {
      if (g.blackId === null) {
        priorByePlayerIds.add(g.whiteId);
        continue;
      }
      const pk = pairIdKey(g.whiteId, g.blackId);
      const list = playedRoundsByPair.get(pk);
      if (list) {
        if (!list.includes(r.roundNumber)) list.push(r.roundNumber);
      } else {
        playedRoundsByPair.set(pk, [r.roundNumber]);
      }
    }
  }
  for (const list of playedRoundsByPair.values()) {
    list.sort((a, b) => a - b);
  }

  const orderedGames = [...round.games].sort((a, b) => {
    if (a.table === 0 && b.table === 0) return 0;
    if (a.table === 0) return 1;
    if (b.table === 0) return -1;
    return a.table - b.table;
  });

  const liveRematches: PairingWarning[] = [];
  const liveDoubleByes: PairingWarning[] = [];
  for (const g of orderedGames) {
    if (g.blackId === null) {
      if (priorByePlayerIds.has(g.whiteId)) {
        liveDoubleByes.push({
          code: 'DOUBLE_BYE',
          message: 'Player received more than one bye',
          playerIds: [g.whiteId],
          table: 0,
        });
      }
      continue;
    }
    const prevRounds = playedRoundsByPair.get(pairIdKey(g.whiteId, g.blackId));
    if (!prevRounds || prevRounds.length === 0) continue;
    const roundSuffix =
      prevRounds.length === 1
        ? ` (already played in Round ${prevRounds[0]})`
        : ` (already played in Rounds ${prevRounds.join(', ')})`;
    liveRematches.push({
      code: 'REMATCH',
      message: `Rematch on Board ${g.table}${roundSuffix}`,
      playerIds: [g.whiteId, g.blackId],
      table: g.table,
      previousRounds: prevRounds,
    });
  }

  const isPublished = round.status === 'published';
  const otherStoredWarnings = round.warnings.filter((w) => {
    const code = w.code as string;
    if (code === 'REMATCH' || code === 'DOUBLE_BYE' || code === 'LARGE_SCORE_GAP') return false;
    if (isPublished && !isHighSeverityWarningCode(code)) return false;
    return true;
  });

  return [...liveRematches, ...liveDoubleByes, ...otherStoredWarnings];
}

export function formatPairingWarning(
  warning: PairingWarning,
  lang: Lang,
  ctx: WarningFormatContext,
): FormattedPairingWarning {
  const severity: 'danger' | 'warn' = isHighSeverityWarningCode(warning.code) ? 'danger' : 'warn';
  const label = warningLabel(warning.code, lang);
  const table = resolveTable(warning, ctx.roundGames);
  const boardLabel =
    table !== null && table > 0 ? (lang === 'de' ? `Brett ${table}` : `Board ${table}`) : null;

  const resolvedNames = warning.playerIds
    .map((id) => ctx.playerMap.get(id))
    .filter((p): p is WarningPlayerSummary => Boolean(p))
    .map(formatName);

  const hasExpectedPlayers =
    warning.code === 'INCOMPLETE_PRIOR_ROUND'
      ? false
      : warning.code === 'DOUBLE_BYE'
        ? resolvedNames.length >= 1
        : resolvedNames.length >= 2;
  const playersText = hasExpectedPlayers
    ? warning.code === 'DOUBLE_BYE'
      ? resolvedNames[0]!
      : `${resolvedNames[0]!} ${lang === 'de' ? 'gegen' : 'vs.'} ${resolvedNames[1]!}`
    : null;

  const previousRounds =
    warning.code === 'REMATCH' ? resolvePreviousRounds(warning, ctx.priorRounds) : [];
  const incompleteRounds =
    warning.code === 'INCOMPLETE_PRIOR_ROUND'
      ? [...(warning.incompleteRounds ?? [])].sort((a, b) => a.roundNumber - b.roundNumber)
      : [];

  let detail: string;
  switch (warning.code) {
    case 'REMATCH':
      detail = formatRematchDetail(previousRounds, lang);
      break;
    case 'FORBIDDEN_BROKEN':
      detail =
        playersText !== null
          ? lang === 'de'
            ? 'als verbotene Paarung markiert'
            : 'marked as a forbidden pair'
          : lang === 'de'
            ? 'Diese Paarung ist als verboten markiert'
            : 'These players are marked as a forbidden pair';
      break;
    case 'UNWANTED_PAIRED':
      detail =
        playersText !== null
          ? lang === 'de'
            ? 'als unerwünschte Paarung markiert'
            : 'marked as an unwanted pair'
          : lang === 'de'
            ? 'Diese Paarung ist als unerwünscht markiert'
            : 'These players are marked as an unwanted pair';
      break;
    case 'DOUBLE_BYE':
      detail =
        lang === 'de'
          ? 'hatte bereits ein Freilos in einer früheren Runde'
          : 'already received a bye in an earlier round';
      break;
    case 'INCOMPLETE_PRIOR_ROUND':
      detail = formatIncompletePriorDetail(incompleteRounds, lang);
      break;
    default:
      detail = warning.message;
  }

  if (
    playersText === null &&
    warning.code !== 'FORBIDDEN_BROKEN' &&
    warning.code !== 'UNWANTED_PAIRED' &&
    warning.code !== 'INCOMPLETE_PRIOR_ROUND'
  ) {
    detail = capitalizeSentence(detail);
  }

  return {
    code: warning.code,
    severity,
    label,
    boardLabel,
    playersText,
    detail,
    previousRounds,
    incompleteRounds,
    table,
  };
}

export function findRematchWarningsByGame(
  round: {
    roundNumber: number;
    status?: 'draft' | 'published';
    games: ReadonlyArray<WarningRoundGame & { id: string }>;
    warnings: ReadonlyArray<PairingWarning>;
  },
  priorRounds: ReadonlyArray<WarningPriorRound>,
): Map<string, RematchGameBadge> {
  const reconciled = reconcileRoundWarnings(round, priorRounds);
  const map = new Map<string, RematchGameBadge>();
  for (const w of reconciled) {
    if (w.code !== 'REMATCH' || w.playerIds.length < 2) continue;
    const [p1, p2] = w.playerIds;
    if (!p1 || !p2) continue;
    const game = round.games.find(
      (g) => g.blackId !== null && pairMatches(g.whiteId, g.blackId, p1, p2),
    );
    if (!game) continue;
    map.set(game.id, {
      warning: w,
      previousRounds: resolvePreviousRounds(w, priorRounds),
    });
  }
  return map;
}
