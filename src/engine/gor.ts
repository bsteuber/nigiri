import { computeKomi } from './handicap.ts';
import type {
  EgfClass,
  Game,
  HandicapConfig,
  Player,
  PlayerGorImpact,
  TimeSystem,
  TournamentConfig,
} from './types.ts';

export const MIN_GOR = -900;
export const MAX_GOR = 3299;

/**
 * EGD Adjusted Time (TA) in seconds per official EGF / EGD upload rules:
 * - Fischer: main + 120 * increment (capped by maxTime if set)
 * - Japanese: main + 45 * byoyomi
 * - Canadian: main + 60 * byoyomi / stones
 * - Sudden death: main
 */
export function adjustedTimeSeconds(ts: TimeSystem): number {
  if (ts.type === 'fischer') {
    const inc = ts.incrementSeconds ?? 0;
    const raw = ts.mainTimeSeconds + 120 * inc;
    return ts.maxTimeSeconds && ts.maxTimeSeconds > 0 ? Math.min(raw, ts.maxTimeSeconds) : raw;
  }
  if (ts.type === 'canadian') {
    const byo = ts.byoyomiSeconds ?? 0;
    const stones = ts.stones ?? 0;
    return stones > 0 ? ts.mainTimeSeconds + Math.round((60 * byo) / stones) : ts.mainTimeSeconds;
  }
  if (ts.type === 'japanese') {
    const byo = ts.byoyomiSeconds ?? 0;
    const hasPeriods = ts.periods === undefined || ts.periods > 0;
    return byo > 0 && hasPeriods ? ts.mainTimeSeconds + 45 * byo : ts.mainTimeSeconds;
  }
  return ts.mainTimeSeconds;
}

export function computeEgfClass(ts: TimeSystem, online: boolean): EgfClass {
  const main = ts.mainTimeSeconds;
  const adj = adjustedTimeSeconds(ts);
  if (online) {
    if (ts.type === 'fischer') return main >= 1800 && adj >= 3000 ? 'D' : 'X';
    return main >= 2400 && adj >= 3000 ? 'D' : 'X';
  }
  if (ts.type === 'fischer') {
    if (main >= 2700 && adj >= 4500) return 'A';
    if (main >= 1800 && adj >= 3000) return 'B';
    if (main >= 1200 && adj >= 1800) return 'C';
    return 'X';
  }
  if (main >= 3600 && adj >= 4500) return 'A';
  if (main >= 2400 && adj >= 3000) return 'B';
  if (main >= 1500 && adj >= 1800) return 'C';
  return 'X';
}

/** Official 2021 EGF tournament class rating weight. */
export function egfClassWeight(egfClass: EgfClass): number {
  switch (egfClass) {
    case 'A':
      return 1.0;
    case 'B':
      return 0.75;
    case 'C':
      return 0.5;
    case 'D':
      return 0.25;
    case 'X':
      return 0;
  }
}

/** Clamp rating into the valid 2021 EGF domain [-900, 3299]. */
export function clampGor(rating: number): number {
  return Math.max(MIN_GOR, Math.min(MAX_GOR, rating));
}

/** Official 2021 EGF beta(r) = -7 * ln(3300 - r). */
export function egfBeta(rating: number): number {
  return -7 * Math.log(3300 - clampGor(rating));
}

/** Official 2021 EGF con(r) = ((3300 - r) / 200)^1.6. */
export function egfCon(rating: number): number {
  return Math.pow((3300 - clampGor(rating)) / 200, 1.6);
}

/** Official 2021 EGF rating inflation bonus: ln(1 + exp((2300 - r) / 80)) / 5. */
export function egfBonus(rating: number): number {
  return Math.log(1 + Math.exp((2300 - clampGor(rating)) / 80)) / 5;
}

/**
 * Effective rating bonus granted to Black for expected-score (Se) calculation:
 * - handicap >= 1: +100 * (handicap - 0.5)
 * - handicap === 0 && komi <= 1.5: +50
 * - otherwise: 0
 */
export function egfHandicapOffset(handicap: number, komi: number): number {
  if (handicap >= 1) {
    return 100 * (handicap - 0.5);
  }
  if (handicap === 0 && komi <= 1.5) {
    return 50;
  }
  return 0;
}

/** Official 2021 EGF expected score Se for a player against an opponent. */
export function egfExpectedScore(
  playerRating: number,
  opponentRating: number,
  playerColor: 'white' | 'black',
  handicap: number,
  komi: number,
): number {
  const blackBonus = egfHandicapOffset(handicap, komi);
  const rPlayerEff = playerColor === 'black' ? playerRating + blackBonus : playerRating;
  const rOppEff = playerColor === 'black' ? opponentRating : opponentRating + blackBonus;
  return 1 / (1 + Math.exp(egfBeta(rOppEff) - egfBeta(rPlayerEff)));
}

export interface GameGorDelta {
  rated: boolean;
  delta: number;
  expectedScore?: number;
}

/**
 * Compute official 2021 EGF per-game GoR delta for `playerId` in `game`,
 * using pre-tournament ratings (ratings are not updated mid-tournament).
 *
 * Only played over-the-board/online results (`white`, `black`, `jigo`) between two players
 * with pre-tournament rating > 0 in an EGF-rated tournament (class A/B/C/D) are rated.
 * Byes, open games, forfeits (`*_by_default`), `both_win`, and `both_lose` return `{ rated: false, delta: 0 }`.
 */
export function computeGameGorDelta(
  game: Game,
  playerId: string,
  playerRating: number,
  opponentRating: number,
  egfClass: EgfClass,
  komi: number,
): GameGorDelta {
  const weight = egfClassWeight(egfClass);
  if (weight <= 0) return { rated: false, delta: 0 };
  if (game.blackId === null) return { rated: false, delta: 0 };
  if (playerId !== game.whiteId && playerId !== game.blackId) return { rated: false, delta: 0 };
  if (
    !Number.isFinite(playerRating) ||
    !Number.isFinite(opponentRating) ||
    playerRating <= 0 ||
    opponentRating <= 0
  ) {
    return { rated: false, delta: 0 };
  }
  if (game.result !== 'white' && game.result !== 'black' && game.result !== 'jigo') {
    return { rated: false, delta: 0 };
  }

  const isWhite = game.whiteId === playerId;
  const actualScore =
    game.result === 'jigo'
      ? 0.5
      : (game.result === 'white' && isWhite) || (game.result === 'black' && !isWhite)
        ? 1
        : 0;

  const expectedScore = egfExpectedScore(
    playerRating,
    opponentRating,
    isWhite ? 'white' : 'black',
    game.handicap,
    komi,
  );
  const delta = weight * (egfCon(playerRating) * (actualScore - expectedScore) + egfBonus(playerRating));
  return { rated: true, delta, expectedScore };
}

/**
 * Compute additive 2021 EGF GoR impact summaries for all players across a tournament
 * (through `throughRound` if given).
 */
export function computeTournamentGorImpact(
  players: ReadonlyArray<Pick<Player, 'id' | 'rating'>>,
  games: ReadonlyArray<Game>,
  config: Pick<TournamentConfig, 'timeSystem' | 'online'> & {
    handicap: Pick<HandicapConfig, 'evenKomi' | 'handicapKomi'>;
  },
  throughRound?: number,
): Map<string, PlayerGorImpact | null> {
  const egfClass = computeEgfClass(config.timeSystem, config.online);
  const weight = egfClassWeight(egfClass);
  const ratingById = new Map<string, number>();
  for (const p of players) ratingById.set(p.id, p.rating);

  const deltaById = new Map<string, number>();
  const countById = new Map<string, number>();
  for (const p of players) {
    deltaById.set(p.id, 0);
    countById.set(p.id, 0);
  }

  if (weight > 0) {
    for (const g of games) {
      if (throughRound !== undefined && (g.round < 1 || g.round > throughRound)) continue;
      if (g.blackId === null) continue;
      const wRating = ratingById.get(g.whiteId);
      const bRating = ratingById.get(g.blackId);
      if (wRating === undefined || bRating === undefined) continue;

      const komi = computeKomi(g.handicap, config.handicap);
      const wd = computeGameGorDelta(g, g.whiteId, wRating, bRating, egfClass, komi);
      if (wd.rated) {
        deltaById.set(g.whiteId, (deltaById.get(g.whiteId) ?? 0) + wd.delta);
        countById.set(g.whiteId, (countById.get(g.whiteId) ?? 0) + 1);
      }

      const bd = computeGameGorDelta(g, g.blackId, bRating, wRating, egfClass, komi);
      if (bd.rated) {
        deltaById.set(g.blackId, (deltaById.get(g.blackId) ?? 0) + bd.delta);
        countById.set(g.blackId, (countById.get(g.blackId) ?? 0) + 1);
      }
    }
  }

  const summaries = new Map<string, PlayerGorImpact | null>();
  for (const p of players) {
    if (weight <= 0 || !Number.isFinite(p.rating) || p.rating <= 0) {
      summaries.set(p.id, null);
      continue;
    }
    const totalDelta = deltaById.get(p.id) ?? 0;
    const ratedGames = countById.get(p.id) ?? 0;
    summaries.set(p.id, {
      preRating: p.rating,
      estimatedRating: Math.round(clampGor(p.rating + totalDelta)),
      totalDelta,
      ratedGames,
      egfClass,
    });
  }
  return summaries;
}
