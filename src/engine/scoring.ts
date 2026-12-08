import { clampGor, computeEgfClass, computeGameGorDelta, egfClassWeight } from './gor.ts';
import { computeKomi } from './handicap.ts';
import { effectiveRank, MIN_RANK } from './rank.ts';
import type {
  Criterion,
  Game,
  GameResult,
  Player,
  RoundCell,
  RoundCellOutcome,
  StandingEntry,
  TournamentConfig,
} from './types.ts';

export const MMS_ZERO = 30;

/** Points earned by `playerId` in `game` (1 win, 0.5 jigo, 0 loss/unknown). */
export function gamePointsFor(game: Game, playerId: string): number {
  if (playerId !== game.whiteId && playerId !== game.blackId) return 0;
  const r: GameResult = game.result;
  if (r === 'both_win') return 1;
  if (r === 'jigo') return 0.5;
  if (r === 'white' || r === 'white_by_default') {
    return playerId === game.whiteId ? 1 : 0;
  }
  if (r === 'black' || r === 'black_by_default') {
    return playerId === game.blackId ? 1 : 0;
  }
  return 0;
}

/** Round score per config (floor to integer or nearest half-point). */
export function roundScore(score: number, roundDown: boolean): number {
  const eps = 1e-6;
  if (roundDown) {
    return Math.floor(score + eps);
  }
  return Math.round(score * 2) / 2;
}

/** Compute MacMahon base starting score for a player (0 in Swiss). */
export function computeMmBase(player: Player, config: TournamentConfig): number {
  if (config.system !== 'macmahon') return 0;
  const r = effectiveRank(player.rank, player.rating, config.useDeclaredRank);
  const clamped = Math.min(Math.max(r, config.macmahon.mmFloor), config.macmahon.mmBar);
  const superBonus = config.macmahon.supergroupEnabled && player.supergroup ? 1 : 0;
  return clamped + MMS_ZERO + superBonus + (player.mmAdjust ?? 0);
}

/** Deterministic EGF "Lottery" tie-breaker based on splitmix64 of player ID. */
export function lotteryValue(playerId: string): number {
  // FNV-1a 64-bit hash of string ID into splitmix64 finalizer
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < playerId.length; i++) {
    h ^= BigInt(playerId.charCodeAt(i));
    h = BigInt.asUintN(64, h * 0x100000001b3n);
  }
  h = BigInt.asUintN(64, (h ^ (h >> 30n)) * 0xbf58476d1ce4e5b9n);
  h = BigInt.asUintN(64, (h ^ (h >> 27n)) * 0x94d049bb133111ebn);
  h = BigInt.asUintN(64, h ^ (h >> 31n));
  return Number(h % 100000n) / 1000;
}

/** Validate placement criteria according to EGF rules (no duplicates, max one SOS flavor). */
export function validatePlacementCriteria(criteria: ReadonlyArray<Criterion>): string | null {
  const used = criteria.filter((c) => c !== 'NONE');
  const seen = new Set<Criterion>();
  for (const c of used) {
    if (seen.has(c)) return `Criterion ${c} is used more than once`;
    seen.add(c);
  }
  const sosSet = new Set<Criterion>(['SOSM', 'SOSMM1', 'SOSMM2', 'SOSW', 'SOSWM1', 'SOSWM2']);
  let sosCount = 0;
  for (const c of used) {
    if (sosSet.has(c)) sosCount++;
  }
  if (sosCount > 1) return 'Only one of SOS, SOS-1, or SOS-2 may be used';
  return null;
}

/**
 * Derive visible standings/walllist columns from placement criteria:
 * drops non-tabular tie-breakers, always shows NBW, and shows MMS right after ScoreX
 * so absent-round half-points feeding SOS and pairing remain visible.
 */
export function buildDisplayCriteria(placementCriteria: ReadonlyArray<Criterion>): Criterion[] {
  const list = placementCriteria.filter(
    (c) => c !== 'NONE' && c !== 'EGFDC' && c !== 'PREV' && c !== 'LOTTERY',
  );
  if (!list.includes('NBW')) list.push('NBW');
  const scoreXIdx = list.indexOf('SCOREX');
  if (scoreXIdx !== -1 && !list.includes('MMS')) {
    list.splice(scoreXIdx + 1, 0, 'MMS');
  }
  return list;
}

export interface TournamentHistory {
  throughRound: number;
  entriesById: Map<string, StandingEntry>;
  playedPairs: Set<string>;
  lastMeetingWhite: Map<string, string>;
  roundGames: Map<number, Game[]>;
}

export function pairKey(a: string, b: string): string {
  return a < b ? `${a}\0${b}` : `${b}\0${a}`;
}

/**
 * Digest game history through `throughRound` (0 = before Round 1) and compute all
 * scoring metrics (MMS, ScoreX, NBW, SOS/SOS-1/SOS-2/SOSOS/SODOS/CUSS, color balance, DUDD).
 */
export function computeHistory(
  players: ReadonlyArray<Player>,
  games: ReadonlyArray<Game>,
  config: TournamentConfig,
  throughRound: number,
): TournamentHistory {
  const filteredGames = games.filter((g) => g.round >= 1 && g.round <= throughRound);
  const roundGames = new Map<number, Game[]>();
  for (let r = 1; r <= throughRound; r++) roundGames.set(r, []);
  for (const g of filteredGames) {
    roundGames.get(g.round)?.push(g);
  }

  const mmBaseMap = new Map<string, number>();
  const winsMap = new Map<string, number>();
  const missedMap = new Map<string, number>();
  const byeCountMap = new Map<string, number>();
  const colorBalMap = new Map<string, number>();
  const drawnUpMap = new Map<string, number>();
  const drawnDownMap = new Map<string, number>();

  for (const p of players) {
    mmBaseMap.set(p.id, computeMmBase(p, config));
    winsMap.set(p.id, 0);
    missedMap.set(p.id, 0);
    byeCountMap.set(p.id, 0);
    colorBalMap.set(p.id, 0);
    drawnUpMap.set(p.id, 0);
    drawnDownMap.set(p.id, 0);
  }

  const playedPairs = new Set<string>();
  const lastMeetingWhite = new Map<string, string>();

  // Per-round presence & cumulative tracking
  const playedInRound = new Map<number, Set<string>>();
  for (let r = 1; r <= throughRound; r++) {
    const present = new Set<string>();
    const rGames = roundGames.get(r)!;
    for (const g of rGames) {
      present.add(g.whiteId);
      if (g.blackId !== null) {
        present.add(g.blackId);
        const pk = pairKey(g.whiteId, g.blackId);
        playedPairs.add(pk);
        lastMeetingWhite.set(pk, g.whiteId);

        if (g.handicap === 0) {
          colorBalMap.set(g.whiteId, (colorBalMap.get(g.whiteId) ?? 0) + 1);
          colorBalMap.set(g.blackId, (colorBalMap.get(g.blackId) ?? 0) - 1);
        }

        if (g.drawnUpDown === 1) {
          // White had higher score -> White was drawn DOWN, Black was drawn UP
          drawnDownMap.set(g.whiteId, (drawnDownMap.get(g.whiteId) ?? 0) + 1);
          drawnUpMap.set(g.blackId, (drawnUpMap.get(g.blackId) ?? 0) + 1);
        } else if (g.drawnUpDown === -1) {
          // White had lower score -> White was drawn UP, Black was drawn DOWN
          drawnUpMap.set(g.whiteId, (drawnUpMap.get(g.whiteId) ?? 0) + 1);
          drawnDownMap.set(g.blackId, (drawnDownMap.get(g.blackId) ?? 0) + 1);
        }
      } else {
        byeCountMap.set(g.whiteId, (byeCountMap.get(g.whiteId) ?? 0) + 1);
      }

      const wPts = gamePointsFor(g, g.whiteId);
      if (wPts > 0) winsMap.set(g.whiteId, (winsMap.get(g.whiteId) ?? 0) + wPts);
      if (g.blackId !== null) {
        const bPts = gamePointsFor(g, g.blackId);
        if (bPts > 0) winsMap.set(g.blackId, (winsMap.get(g.blackId) ?? 0) + bPts);
      }
    }
    playedInRound.set(r, present);
    for (const p of players) {
      if (!present.has(p.id)) {
        missedMap.set(p.id, (missedMap.get(p.id) ?? 0) + 1);
      }
    }
  }

  // Compute main scores (MMS, ScoreX, NBW)
  const mmsMap = new Map<string, number>();
  const scoreXMap = new Map<string, number>();
  const nbwMap = new Map<string, number>();
  const missedSosMMap = new Map<string, number>();

  for (const p of players) {
    const base = mmBaseMap.get(p.id)!;
    const w = winsMap.get(p.id)!;
    const missed = missedMap.get(p.id)!;

    const nbw = roundScore(w + missed * config.main.nbwValueAbsent, config.main.roundDownScore);
    nbwMap.set(p.id, nbw);

    if (config.system === 'macmahon') {
      const mms = roundScore(
        base + w + missed * config.main.mmsValueAbsent,
        config.main.roundDownScore,
      );
      mmsMap.set(p.id, mms);
      scoreXMap.set(p.id, roundScore(base + w, config.main.roundDownScore));
      missedSosMMap.set(
        p.id,
        config.main.sosValueAbsentUseBase
          ? base
          : roundScore(base + throughRound / 2, config.main.roundDownScore),
      );
    } else {
      mmsMap.set(p.id, nbw);
      scoreXMap.set(p.id, nbw);
      missedSosMMap.set(p.id, 0);
    }
  }

  // Per-round SOS contributions (both MMS-based with handicap adjustment and NBW-based)
  const sosmRounds = new Map<string, number[]>();
  const soswRounds = new Map<string, number[]>();
  const sodosmMap = new Map<string, number>();
  const sodoswMap = new Map<string, number>();
  for (const p of players) {
    sosmRounds.set(p.id, []);
    soswRounds.set(p.id, []);
    sodosmMap.set(p.id, 0);
    sodoswMap.set(p.id, 0);
  }

  for (let r = 1; r <= throughRound; r++) {
    const rGames = roundGames.get(r)!;
    const roundSosM = new Map<string, number>();
    const roundSosW = new Map<string, number>();

    for (const g of rGames) {
      if (g.blackId === null) {
        // Bye: counts as player's own pseudo-SOS for MMS, 0 for NBW
        roundSosM.set(g.whiteId, missedSosMMap.get(g.whiteId) ?? 0);
        roundSosW.set(g.whiteId, 0);
        continue;
      }
      const wMms = mmsMap.get(g.whiteId) ?? 0;
      const bMms = mmsMap.get(g.blackId) ?? 0;
      const wNbw = nbwMap.get(g.whiteId) ?? 0;
      const bNbw = nbwMap.get(g.blackId) ?? 0;

      // Handicap-adjusted SOS (OpenGotha/EGF convention):
      // White played weaker opponent with handicap -> opponent's adjusted score = bMms + handicap
      // Black played stronger opponent with handicap -> opponent's adjusted score = wMms - handicap
      const whiteOppSosM = bMms + g.handicap;
      const blackOppSosM = wMms - g.handicap;
      roundSosM.set(g.whiteId, whiteOppSosM);
      roundSosM.set(g.blackId, blackOppSosM);
      roundSosW.set(g.whiteId, bNbw);
      roundSosW.set(g.blackId, wNbw);

      const wPts = gamePointsFor(g, g.whiteId);
      const bPts = gamePointsFor(g, g.blackId);
      if (wPts > 0) {
        sodosmMap.set(g.whiteId, (sodosmMap.get(g.whiteId) ?? 0) + wPts * whiteOppSosM);
        sodoswMap.set(g.whiteId, (sodoswMap.get(g.whiteId) ?? 0) + wPts * bNbw);
      }
      if (bPts > 0) {
        sodosmMap.set(g.blackId, (sodosmMap.get(g.blackId) ?? 0) + bPts * blackOppSosM);
        sodoswMap.set(g.blackId, (sodoswMap.get(g.blackId) ?? 0) + bPts * wNbw);
      }
    }

    for (const p of players) {
      sosmRounds.get(p.id)!.push(roundSosM.get(p.id) ?? missedSosMMap.get(p.id) ?? 0);
      soswRounds.get(p.id)!.push(roundSosW.get(p.id) ?? 0);
    }
  }

  const sumDropSmallest = (arr: number[], drop: number): number => {
    if (arr.length <= drop) return 0;
    const sorted = [...arr].sort((a, b) => a - b);
    let total = 0;
    for (let i = drop; i < sorted.length; i++) total += sorted[i]!;
    return total;
  };

  const sosmMap = new Map<string, number>();
  const sosmm1Map = new Map<string, number>();
  const sosmm2Map = new Map<string, number>();
  const soswMap = new Map<string, number>();
  const soswm1Map = new Map<string, number>();
  const soswm2Map = new Map<string, number>();

  for (const p of players) {
    const mr = sosmRounds.get(p.id)!;
    const wr = soswRounds.get(p.id)!;
    sosmMap.set(p.id, sumDropSmallest(mr, 0));
    sosmm1Map.set(p.id, sumDropSmallest(mr, 1));
    sosmm2Map.set(p.id, sumDropSmallest(mr, 2));
    soswMap.set(p.id, sumDropSmallest(wr, 0));
    soswm1Map.set(p.id, sumDropSmallest(wr, 1));
    soswm2Map.set(p.id, sumDropSmallest(wr, 2));
  }

  // SOSOS (sum of opponents' SOS): for played games, add opponent's SOS;
  // for missed rounds (not byes), add mmBase * throughRound for SOSOSM and 0 for SOSOSW (matching OpenGotha/Pairgoth).
  const sososmMap = new Map<string, number>();
  const sososwMap = new Map<string, number>();
  for (const p of players) {
    sososmMap.set(p.id, 0);
    sososwMap.set(p.id, 0);
  }
  for (let r = 1; r <= throughRound; r++) {
    const rGames = roundGames.get(r)!;
    const presentInRound = playedInRound.get(r)!;
    for (const g of rGames) {
      if (g.blackId === null) continue;
      sososmMap.set(g.whiteId, (sososmMap.get(g.whiteId) ?? 0) + (sosmMap.get(g.blackId) ?? 0));
      sososmMap.set(g.blackId, (sososmMap.get(g.blackId) ?? 0) + (sosmMap.get(g.whiteId) ?? 0));
      sososwMap.set(g.whiteId, (sososwMap.get(g.whiteId) ?? 0) + (soswMap.get(g.blackId) ?? 0));
      sososwMap.set(g.blackId, (sososwMap.get(g.blackId) ?? 0) + (soswMap.get(g.whiteId) ?? 0));
    }
    if (config.system === 'macmahon') {
      for (const p of players) {
        if (!presentInRound.has(p.id)) {
          // Missed round only (not byes, matching Pairgoth/OpenGotha):
          // pseudo-opponent has SOS = missedSos * throughRound
          sososmMap.set(
            p.id,
            (sososmMap.get(p.id) ?? 0) + (missedSosMMap.get(p.id) ?? 0) * throughRound,
          );
        }
      }
    }
  }

  // Cumulative scores (CUSSM, CUSSW): sum of round-by-round scores after r = 1..throughRound
  const cussmMap = new Map<string, number>();
  const cusswMap = new Map<string, number>();
  const runningWins = new Map<string, number>();
  const runningMissed = new Map<string, number>();
  for (const p of players) {
    cussmMap.set(p.id, 0);
    cusswMap.set(p.id, 0);
    runningWins.set(p.id, 0);
    runningMissed.set(p.id, 0);
  }
  for (let r = 1; r <= throughRound; r++) {
    const rGames = roundGames.get(r)!;
    const present = playedInRound.get(r)!;
    for (const g of rGames) {
      const wp = gamePointsFor(g, g.whiteId);
      if (wp > 0) runningWins.set(g.whiteId, runningWins.get(g.whiteId)! + wp);
      if (g.blackId !== null) {
        const bp = gamePointsFor(g, g.blackId);
        if (bp > 0) runningWins.set(g.blackId, runningWins.get(g.blackId)! + bp);
      }
    }
    for (const p of players) {
      if (!present.has(p.id)) {
        runningMissed.set(p.id, runningMissed.get(p.id)! + 1);
      }
      const rw = runningWins.get(p.id)!;
      const rm = runningMissed.get(p.id)!;
      const rNbw = roundScore(rw + rm * config.main.nbwValueAbsent, config.main.roundDownScore);
      cusswMap.set(p.id, cusswMap.get(p.id)! + rNbw);
      if (config.system === 'macmahon') {
        const rMms = roundScore(
          mmBaseMap.get(p.id)! + rw + rm * config.main.mmsValueAbsent,
          config.main.roundDownScore,
        );
        cussmMap.set(p.id, cussmMap.get(p.id)! + rMms);
      } else {
        cussmMap.set(p.id, cussmMap.get(p.id)! + rNbw);
      }
    }
  }

  const entriesById = new Map<string, StandingEntry>();
  for (const p of players) {
    entriesById.set(p.id, {
      place: 0,
      player: p,
      mmBase: mmBaseMap.get(p.id)!,
      nbw: nbwMap.get(p.id)!,
      wins: winsMap.get(p.id)!,
      mms: mmsMap.get(p.id)!,
      scoreX: scoreXMap.get(p.id)!,
      sosm: sosmMap.get(p.id)!,
      sosmm1: sosmm1Map.get(p.id)!,
      sosmm2: sosmm2Map.get(p.id)!,
      sososm: sososmMap.get(p.id)!,
      sodosm: sodosmMap.get(p.id)!,
      cussm: cussmMap.get(p.id)!,
      sosw: soswMap.get(p.id)!,
      soswm1: soswm1Map.get(p.id)!,
      soswm2: soswm2Map.get(p.id)!,
      sososw: sososwMap.get(p.id)!,
      sodosw: sodoswMap.get(p.id)!,
      cussw: cusswMap.get(p.id)!,
      missedRounds: missedMap.get(p.id)!,
      byeCount: byeCountMap.get(p.id)!,
      colorBalance: colorBalMap.get(p.id)!,
      drawnUp: drawnUpMap.get(p.id)!,
      drawnDown: drawnDownMap.get(p.id)!,
      roundResults: [],
      roundCells: [],
      gorImpact: null,
    });
  }

  return {
    throughRound,
    entriesById,
    playedPairs,
    lastMeetingWhite,
    roundGames,
  };
}

/** Evaluate a scalar criterion for a standing entry (higher is always better). */
export function evalScalarCriterion(
  entry: StandingEntry,
  criterion: Criterion,
  useDeclaredRank: boolean,
): number {
  switch (criterion) {
    case 'NONE':
    case 'EGFDC':
      return 0;
    case 'RANK':
      return effectiveRank(entry.player.rank, entry.player.rating, useDeclaredRank);
    case 'RATING':
      return entry.player.rating;
    case 'NBW':
      return entry.nbw;
    case 'MMS':
      return entry.mms;
    case 'SCOREX':
      return entry.scoreX;
    case 'SOSM':
      return entry.sosm;
    case 'SOSMM1':
      return entry.sosmm1;
    case 'SOSMM2':
      return entry.sosmm2;
    case 'SOSOSM':
      return entry.sososm;
    case 'SODOSM':
      return entry.sodosm;
    case 'CUSSM':
      return entry.cussm;
    case 'SOSW':
      return entry.sosw;
    case 'SOSWM1':
      return entry.soswm1;
    case 'SOSWM2':
      return entry.soswm2;
    case 'SOSOSW':
      return entry.sososw;
    case 'SODOSW':
      return entry.sodosw;
    case 'CUSSW':
      return entry.cussw;
    case 'PREV':
      return entry.player.previousOrder !== undefined ? -entry.player.previousOrder : -1_000_000_000;
    case 'LOTTERY':
      return lotteryValue(entry.player.id);
  }
}

/**
 * Apply EGF Direct Comparison (EGFDC) iteratively to a tied group of entries:
 * Within a tied subgroup S (size >= 2), direct comparison applies IF AND ONLY IF
 * every player in S played the exact same number of games (> 0) against other players in S.
 * When applicable, players are partitioned by their points scored within S, and the rule
 * repeats iteratively on each remaining tied sub-group until no further split occurs.
 */
function splitByEgfDirectComparison(
  group: StandingEntry[],
  games: ReadonlyArray<Game>,
): StandingEntry[][] {
  if (group.length < 2) return [group];

  const ids = new Set(group.map((e) => e.player.id));
  const internalGamesCount = new Map<string, number>();
  const internalScore = new Map<string, number>();
  for (const id of ids) {
    internalGamesCount.set(id, 0);
    internalScore.set(id, 0);
  }

  for (const g of games) {
    if (g.blackId === null) continue;
    if (!ids.has(g.whiteId) || !ids.has(g.blackId)) continue;
    if (g.result === 'unknown') continue;
    internalGamesCount.set(g.whiteId, internalGamesCount.get(g.whiteId)! + 1);
    internalGamesCount.set(g.blackId, internalGamesCount.get(g.blackId)! + 1);
    internalScore.set(g.whiteId, internalScore.get(g.whiteId)! + gamePointsFor(g, g.whiteId));
    internalScore.set(g.blackId, internalScore.get(g.blackId)! + gamePointsFor(g, g.blackId));
  }

  const counts = [...internalGamesCount.values()];
  const expectedCount = counts[0]!;
  if (expectedCount <= 0 || counts.some((c) => c !== expectedCount)) {
    return [group];
  }

  // Partition by descending floored internal score (official EGF Direct Comparison rule:
  // accumulated internal points are rounded down to integer before comparing).
  const byScore = new Map<number, StandingEntry[]>();
  for (const entry of group) {
    const s = Math.floor(internalScore.get(entry.player.id)! + 1e-9);
    const bucket = byScore.get(s);
    if (bucket) bucket.push(entry);
    else byScore.set(s, [entry]);
  }

  if (byScore.size <= 1) {
    return [group];
  }

  const sortedScores = [...byScore.keys()].sort((a, b) => b - a);
  const result: StandingEntry[][] = [];
  for (const s of sortedScores) {
    const sub = byScore.get(s)!;
    // Apply iteratively to each resulting tied sub-group
    result.push(...splitByEgfDirectComparison(sub, games));
  }
  return result;
}

/**
 * Compute ranked standings through `throughRound`, applying the full criteria list
 * (including group-relative iterative EGFDC) and populating `place` and `roundResults`.
 */
export function computeStandings(
  players: ReadonlyArray<Player>,
  games: ReadonlyArray<Game>,
  config: TournamentConfig,
  throughRound: number,
  options: {
    criteria?: Criterion[];
    includePreliminary?: boolean;
  } = {},
): StandingEntry[] {
  const includePreliminary = options.includePreliminary ?? false;
  const eligiblePlayers = includePreliminary
    ? players
    : players.filter((p) => p.status === 'final');

  const history = computeHistory(eligiblePlayers, games, config, throughRound);
  const criteria = options.criteria ?? config.placementCriteria;
  const filteredGames = games.filter((g) => g.round >= 1 && g.round <= throughRound);

  // Start with all entries in one tied group, then refine sequentially by each criterion
  let groups: StandingEntry[][] = [[...history.entriesById.values()]];

  for (const crit of criteria) {
    if (crit === 'NONE') continue;
    const nextGroups: StandingEntry[][] = [];
    for (const group of groups) {
      if (group.length <= 1) {
        nextGroups.push(group);
        continue;
      }
      if (crit === 'EGFDC') {
        nextGroups.push(...splitByEgfDirectComparison(group, filteredGames));
      } else {
        const sorted = [...group].sort(
          (a, b) =>
            evalScalarCriterion(b, crit, config.useDeclaredRank) -
            evalScalarCriterion(a, crit, config.useDeclaredRank),
        );
        let bucket: StandingEntry[] = [sorted[0]!];
        let bucketVal = evalScalarCriterion(sorted[0]!, crit, config.useDeclaredRank);
        for (let i = 1; i < sorted.length; i++) {
          const val = evalScalarCriterion(sorted[i]!, crit, config.useDeclaredRank);
          if (Math.abs(val - bucketVal) < 1e-9) {
            bucket.push(sorted[i]!);
          } else {
            nextGroups.push(bucket);
            bucket = [sorted[i]!];
            bucketVal = val;
          }
        }
        nextGroups.push(bucket);
      }
    }
    groups = nextGroups;
  }

  // Assign standard competition places (ties share the same place) and deterministic order within ties
  const ordered: StandingEntry[] = [];
  let rankCursor = 1;
  for (const group of groups) {
    group.sort((a, b) => {
      const lastCmp = a.player.lastName.localeCompare(b.player.lastName);
      if (lastCmp !== 0) return lastCmp;
      const firstCmp = a.player.firstName.localeCompare(b.player.firstName);
      if (firstCmp !== 0) return firstCmp;
      return a.player.id.localeCompare(b.player.id);
    });
    for (const entry of group) {
      entry.place = rankCursor;
      ordered.push(entry);
    }
    rankCursor += group.length;
  }

  // Build 1-based display index map for roundResults strings and structured roundCells
  const displayIndex = new Map<string, number>();
  ordered.forEach((e, idx) => displayIndex.set(e.player.id, idx + 1));

  const playersById = new Map<string, Player>();
  for (const p of players) playersById.set(p.id, p);

  const egfClass = computeEgfClass(config.timeSystem, config.online);
  const egfRated = egfClassWeight(egfClass) > 0;

  // Populate per-round result strings ("4+/b", "12-/w3", "0=", "0-"), structured roundCells, and GoR impact
  for (const entry of ordered) {
    const pid = entry.player.id;
    const results: string[] = [];
    const cells: RoundCell[] = [];
    let totalGorDelta = 0;
    let ratedGames = 0;

    for (let r = 1; r <= throughRound; r++) {
      const rGames = history.roundGames.get(r) ?? [];
      const g = rGames.find((gm) => gm.whiteId === pid || gm.blackId === pid);
      if (!g) {
        results.push('0-');
        cells.push({
          round: r,
          outcome: 'unplayed',
          forfeit: false,
          color: null,
          handicap: 0,
          opponentId: null,
          opponentPlace: null,
          opponentName: null,
          opponentRank: null,
          gorDelta: null,
        });
        continue;
      }
      if (g.blackId === null) {
        results.push('0=');
        cells.push({
          round: r,
          outcome: 'bye',
          forfeit: false,
          color: null,
          handicap: 0,
          opponentId: null,
          opponentPlace: null,
          opponentName: null,
          opponentRank: null,
          gorDelta: null,
        });
        continue;
      }

      const isWhite = g.whiteId === pid;
      const oppId = isWhite ? g.blackId : g.whiteId;
      const oppNum = displayIndex.get(oppId) ?? 0;
      const oppPlayer = playersById.get(oppId);
      const color = isWhite ? 'w' : 'b';
      const cellColor: 'white' | 'black' = isWhite ? 'white' : 'black';

      let sym: string;
      let outcome: RoundCellOutcome;
      let forfeit = false;

      if (g.result === 'unknown') {
        sym = '?';
        outcome = 'open';
      } else if (g.result === 'jigo') {
        sym = '=';
        outcome = 'draw';
      } else if (g.result === 'both_win') {
        sym = '+';
        outcome = 'win';
        forfeit = true;
      } else if (g.result === 'both_lose') {
        sym = '-';
        outcome = 'loss';
        forfeit = true;
      } else if (g.result === 'white') {
        sym = isWhite ? '+' : '-';
        outcome = isWhite ? 'win' : 'loss';
      } else if (g.result === 'black') {
        sym = isWhite ? '-' : '+';
        outcome = isWhite ? 'loss' : 'win';
      } else if (g.result === 'white_by_default') {
        sym = isWhite ? '+' : '-';
        outcome = isWhite ? 'win' : 'loss';
        forfeit = true;
      } else {
        // black_by_default
        sym = isWhite ? '-' : '+';
        outcome = isWhite ? 'loss' : 'win';
        forfeit = true;
      }

      const hdSuffix = g.handicap > 0 ? String(g.handicap) : '';
      results.push(`${oppNum}${sym}/${color}${hdSuffix}`);

      let gorDelta: number | null = null;
      if (egfRated && oppPlayer) {
        const gd = computeGameGorDelta(
          g,
          pid,
          entry.player.rating,
          oppPlayer.rating,
          egfClass,
          computeKomi(g.handicap, config.handicap),
        );
        if (gd.rated) {
          gorDelta = gd.delta;
          totalGorDelta += gd.delta;
          ratedGames += 1;
        }
      }

      cells.push({
        round: r,
        outcome,
        forfeit,
        color: cellColor,
        handicap: g.handicap,
        opponentId: oppId,
        opponentPlace: oppNum > 0 ? oppNum : null,
        opponentName: oppPlayer ? `${oppPlayer.lastName} ${oppPlayer.firstName}`.trim() : null,
        opponentRank: oppPlayer ? oppPlayer.rank : null,
        gorDelta,
      });
    }

    entry.roundResults = results;
    entry.roundCells = cells;
    entry.gorImpact =
      egfRated && Number.isFinite(entry.player.rating) && entry.player.rating > 0
        ? {
            preRating: entry.player.rating,
            estimatedRating: Math.round(clampGor(entry.player.rating + totalGorDelta)),
            totalDelta: totalGorDelta,
            ratedGames,
            egfClass,
          }
        : null;
  }

  return ordered;
}
