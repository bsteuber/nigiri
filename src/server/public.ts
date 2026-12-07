import type { Database } from 'bun:sqlite';
import { resolveEffectiveConfig } from '../engine/macmahon.ts';
import { computeStandings } from '../engine/scoring.ts';
import { normalizeSafePublicUrl } from '../lib/qr.ts';
import type {
  Criterion,
  Game,
  PairingSystem,
  Player,
  StandingEntry,
  TimeSystem,
} from '../engine/types.ts';
import {
  getTournamentBySlug,
  mapGameRow,
  mapPlayerRow,
  type TournamentRow,
} from './tournaments.ts';

export interface PublicPlayer {
  id: string;
  lastName: string;
  firstName: string;
  rank: number;
  rating: number;
  country: string;
  club: string;
  egdPin?: string;
  participatingRounds?: number[];
}

export interface PublicStandingEntry extends Omit<StandingEntry, 'player'> {
  player: PublicPlayer;
}

export interface PublicRound {
  roundNumber: number;
  publishedAt: string | null;
  games: Game[];
}

export interface PublicTournamentState {
  slug: string;
  name: string;
  location: string;
  country: string;
  startDate: string;
  endDate: string;
  online: boolean;
  totalRounds: number;
  publishedRound: number;
  system: PairingSystem;
  useDeclaredRank: boolean;
  evenKomi: number;
  handicapKomi: number;
  publicResultsUrl?: string;
  timeSystem: TimeSystem;
  placementCriteria: Criterion[];
  players: PublicPlayer[];
  rounds: PublicRound[];
  standings: PublicStandingEntry[];
  updatedAt: string;
}

function toPublicPlayer(p: Player): PublicPlayer {
  return {
    id: p.id,
    lastName: p.lastName,
    firstName: p.firstName,
    rank: p.rank,
    rating: p.rating,
    country: p.country,
    club: p.club,
    ...(p.egdPin ? { egdPin: p.egdPin } : {}),
    ...(p.participatingRounds ? { participatingRounds: p.participatingRounds } : {}),
  };
}

/**
 * Strictly public tournament snapshot for `/p/<slug>`, `/embed/<slug>`, and `/api/public/<slug>`.
 *
 * Security & visibility boundary:
 * - Includes ONLY confirmed (`status = 'final'`) players with internal metadata stripped.
 * - Includes ONLY `status = 'published'` rounds and games whose participants are confirmed players.
 * - Draft pairings are NEVER returned, NEVER included in standings, and NEVER change `updatedAt`.
 * - Confirmed player changes and results on published rounds appear live immediately.
 */
export function getPublicTournamentState(
  db: Database,
  slug: string,
): PublicTournamentState | null {
  const tournament: TournamentRow | null = getTournamentBySlug(db, slug);
  if (!tournament) return null;

  const finalPlayerRows = db
    .query<Parameters<typeof mapPlayerRow>[0], [string]>(
      `SELECT * FROM players
       WHERE tournament_id = ? AND status = 'final'
       ORDER BY rank DESC, rating DESC, last_name COLLATE NOCASE ASC, first_name COLLATE NOCASE ASC`,
    )
    .all(tournament.id);

  const finalPlayers: Player[] = finalPlayerRows.map(mapPlayerRow);
  const finalPlayerIds = new Set(finalPlayers.map((p) => p.id));

  const publishedRoundRows = db
    .query<{ round_number: number; published_at: string | null }, [string]>(
      `SELECT round_number, published_at
       FROM rounds
       WHERE tournament_id = ? AND status = 'published'
       ORDER BY round_number ASC`,
    )
    .all(tournament.id);

  const publishedGameRows = db
    .query<Parameters<typeof mapGameRow>[0], [string]>(
      `SELECT g.*
       FROM games g
       JOIN rounds r ON r.tournament_id = g.tournament_id AND r.round_number = g.round_number
       WHERE g.tournament_id = ? AND r.status = 'published'
       ORDER BY g.round_number ASC, CASE WHEN g.table_number = 0 THEN 999999 ELSE g.table_number END ASC`,
    )
    .all(tournament.id);

  const gamesByRound = new Map<number, Game[]>();
  const allPublishedGames: Game[] = [];
  for (const row of publishedGameRows) {
    const g = mapGameRow(row);
    // Defensive guard against legacy/inconsistent data: never emit non-final player IDs
    if (!finalPlayerIds.has(g.whiteId) || (g.blackId !== null && !finalPlayerIds.has(g.blackId))) {
      continue;
    }
    const publicGame: Game = {
      id: g.id,
      round: g.round,
      table: g.table,
      whiteId: g.whiteId,
      blackId: g.blackId,
      handicap: g.handicap,
      result: g.result,
      drawnUpDown: g.drawnUpDown,
    };
    allPublishedGames.push(publicGame);
    const arr = gamesByRound.get(publicGame.round) ?? [];
    arr.push(publicGame);
    gamesByRound.set(publicGame.round, arr);
  }

  const rounds: PublicRound[] = publishedRoundRows.map((r) => ({
    roundNumber: r.round_number,
    publishedAt: r.published_at,
    games: gamesByRound.get(r.round_number) ?? [],
  }));

  const maxPublished = rounds.reduce((m, r) => Math.max(m, r.roundNumber), 0);
  const effectiveConfig = resolveEffectiveConfig(finalPlayers, tournament.config, maxPublished);
  const rawStandings = computeStandings(
    finalPlayers,
    allPublishedGames,
    effectiveConfig,
    maxPublished,
  );
  const standings: PublicStandingEntry[] = rawStandings.map((entry) => ({
    ...entry,
    player: toPublicPlayer(entry.player),
  }));

  const safePublicResultsUrl = normalizeSafePublicUrl(tournament.config.publicResultsUrl);

  return {
    slug: tournament.slug,
    name: tournament.config.name,
    location: tournament.config.location,
    country: tournament.config.country,
    startDate: tournament.config.startDate,
    endDate: tournament.config.endDate,
    online: tournament.config.online,
    totalRounds: tournament.config.totalRounds,
    publishedRound: maxPublished,
    system: tournament.config.system,
    useDeclaredRank: tournament.config.useDeclaredRank,
    evenKomi: tournament.config.handicap.evenKomi,
    handicapKomi: tournament.config.handicap.handicapKomi,
    ...(safePublicResultsUrl ? { publicResultsUrl: safePublicResultsUrl } : {}),
    timeSystem: tournament.config.timeSystem,
    placementCriteria: tournament.config.placementCriteria,
    players: finalPlayers.map(toPublicPlayer),
    rounds,
    standings,
    updatedAt: tournament.publicUpdatedAt,
  };
}
