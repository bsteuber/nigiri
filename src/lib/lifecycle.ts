import type { GameResult } from '../engine/types.ts';
import { parseIsoDate } from './format.ts';

export type TournamentLifecycleStatus = 'setup' | 'in_progress' | 'finished';

export const PAST_IDLE_DAYS = 7;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface RoundLike {
  roundNumber: number;
  status: 'draft' | 'published';
  games: ReadonlyArray<{
    blackId: string | null;
    result: GameResult;
  }>;
}

export interface TournamentLifecycleInput {
  totalRounds: number;
  publishedRoundCount: number;
  draftRoundCount?: number;
  publishedGameCount: number;
  unknownPublishedGames: number;
  endDate: unknown;
  updatedAt: unknown;
}

export function isRoundComplete(round: Pick<RoundLike, 'status' | 'games'>): boolean {
  if (round.status !== 'published' || round.games.length === 0) return false;
  return round.games.every((g) => g.blackId === null || g.result !== 'unknown');
}

export function isPastCompletedRound(round: RoundLike, maxRound: number): boolean {
  return round.roundNumber < maxRound && isRoundComplete(round);
}

function parseEndOfDateUtcMs(dateStr: unknown): number | null {
  const parsed = parseIsoDate(dateStr);
  if (!parsed) return null;
  return Date.UTC(parsed.year, parsed.month - 1, parsed.day, 23, 59, 59, 999);
}

export function getTournamentLifecycleStatus(
  input: TournamentLifecycleInput,
  nowMs: number = Date.now(),
): TournamentLifecycleStatus {
  if (input.publishedRoundCount <= 0) {
    return 'setup';
  }

  const draftRoundCount = input.draftRoundCount ?? 0;

  // Condition 1: all planned rounds are published, no open draft round exists, and every non-bye game has a recorded result.
  if (
    draftRoundCount === 0 &&
    input.totalRounds > 0 &&
    input.publishedRoundCount >= input.totalRounds &&
    input.publishedGameCount > 0 &&
    input.unknownPublishedGames === 0
  ) {
    return 'finished';
  }

  // Condition 2: tournament ended > 7 days ago and hasn't been modified in > 7 days.
  const endMs = parseEndOfDateUtcMs(input.endDate);
  const updatedMs = typeof input.updatedAt === 'string' ? Date.parse(input.updatedAt) : Number.NaN;
  const idleWindowMs = PAST_IDLE_DAYS * MS_PER_DAY;
  if (
    endMs !== null &&
    Number.isFinite(updatedMs) &&
    endMs + idleWindowMs < nowMs &&
    updatedMs + idleWindowMs < nowMs
  ) {
    return 'finished';
  }

  return 'in_progress';
}

export function getTdStateLifecycleStatus(
  state: {
    tournament: {
      updatedAt: string;
      config: {
        totalRounds: number;
        endDate: string;
      };
    };
    rounds: ReadonlyArray<RoundLike>;
  },
  nowMs: number = Date.now(),
): TournamentLifecycleStatus {
  let publishedRoundCount = 0;
  let draftRoundCount = 0;
  let publishedGameCount = 0;
  let unknownPublishedGames = 0;

  for (const round of state.rounds) {
    if (round.status === 'draft') {
      draftRoundCount += 1;
      continue;
    }
    publishedRoundCount += 1;
    publishedGameCount += round.games.length;
    for (const g of round.games) {
      if (g.blackId !== null && g.result === 'unknown') {
        unknownPublishedGames += 1;
      }
    }
  }

  return getTournamentLifecycleStatus(
    {
      totalRounds: state.tournament.config.totalRounds,
      publishedRoundCount,
      draftRoundCount,
      publishedGameCount,
      unknownPublishedGames,
      endDate: state.tournament.config.endDate,
      updatedAt: state.tournament.updatedAt,
    },
    nowMs,
  );
}

export function isTournamentFinished(
  state: Parameters<typeof getTdStateLifecycleStatus>[0],
  nowMs: number = Date.now(),
): boolean {
  return getTdStateLifecycleStatus(state, nowMs) === 'finished';
}
