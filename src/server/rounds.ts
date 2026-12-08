import type { Database } from 'bun:sqlite';
import { computeHandicap } from '../engine/handicap.ts';
import { resolveEffectiveConfig } from '../engine/macmahon.ts';
import { evaluateRoundWarnings, pairRound } from '../engine/pairer.ts';
import { computeHistory } from '../engine/scoring.ts';
import type { GameResult, IncompletePriorRoundInfo, PairingWarning } from '../engine/types.ts';
import { findIncompletePublishedRounds, isHighSeverityWarningCode } from '../lib/warnings.ts';
import type { AuthUser } from './auth.ts';
import { logAudit, nowIso, randomId } from './db.ts';
import { publicSseHub } from './sse.ts';
import {
  assertTournamentDirector,
  getTournamentById,
  listPairConstraints,
  listPlayers,
  listRoundsWithGames,
  mapGameRow,
  ServiceError,
  type StoredGame,
  type StoredPlayer,
  type StoredRound,
  type TournamentRow,
} from './tournaments.ts';

const VALID_RESULTS = new Set<GameResult>([
  'unknown',
  'white',
  'black',
  'jigo',
  'both_win',
  'both_lose',
  'white_by_default',
  'black_by_default',
]);

export interface ExpectedRoundGuard {
  expectedDrawId?: string;
  expectedVersion?: number;
}

/** Invert color-dependent game result when flipping White and Black on the same matchup. */
export function invertColorResult(r: GameResult): GameResult {
  if (r === 'white') return 'black';
  if (r === 'black') return 'white';
  if (r === 'white_by_default') return 'black_by_default';
  if (r === 'black_by_default') return 'white_by_default';
  return r;
}

function getRound(db: Database, tournamentId: string, roundNumber: number): StoredRound | null {
  const all = listRoundsWithGames(db, tournamentId);
  return all.find((r) => r.roundNumber === roundNumber) ?? null;
}

function assertRoundGuard(target: StoredRound, guard?: ExpectedRoundGuard): void {
  if (!guard) return;
  if (
    (guard.expectedDrawId !== undefined && target.drawId !== guard.expectedDrawId) ||
    (guard.expectedVersion !== undefined && target.version !== guard.expectedVersion)
  ) {
    throw new ServiceError(
      409,
      'round_conflict',
      `Round ${target.roundNumber} was modified by another TD session. Refresh and inspect the current draw before continuing.`,
      { currentRound: target },
    );
  }
}

function validateRoundRoster(
  roundNumber: number,
  games: ReadonlyArray<StoredGame>,
  players: ReadonlyArray<StoredPlayer>,
): void {
  const byId = new Map(players.map((p) => [p.id, p]));
  const seen = new Set<string>();
  for (const g of games) {
    const seats = g.blackId !== null ? [g.whiteId, g.blackId] : [g.whiteId];
    for (const pid of seats) {
      const p = byId.get(pid);
      if (!p) {
        throw new ServiceError(
          409,
          'invalid_round_roster',
          `Round ${roundNumber} references a player who no longer exists`,
        );
      }
      if (p.status !== 'final') {
        throw new ServiceError(
          409,
          'invalid_round_roster',
          `Player ${p.lastName} ${p.firstName} is not confirmed (final) and cannot be in Round ${roundNumber}`,
        );
      }
      if (p.participatingRounds !== undefined && !p.participatingRounds.includes(roundNumber)) {
        throw new ServiceError(
          409,
          'invalid_round_roster',
          `Player ${p.lastName} ${p.firstName} is marked absent for Round ${roundNumber}`,
        );
      }
      if (seen.has(pid)) {
        throw new ServiceError(
          409,
          'invalid_round_roster',
          `Player ${p.lastName} ${p.firstName} appears more than once in Round ${roundNumber}`,
        );
      }
      seen.add(pid);
    }
  }
}

function getGame(db: Database, tournamentId: string, gameId: string): StoredGame | null {
  const row = db
    .query<
      {
        id: string;
        round_number: number;
        table_number: number;
        white_id: string;
        black_id: string | null;
        handicap: number;
        result: GameResult;
        drawn_up_down: number;
        locked: number;
        version: number;
        updated_at: string;
      },
      [string, string]
    >('SELECT * FROM games WHERE tournament_id = ? AND id = ?')
    .get(tournamentId, gameId);
  return row ? mapGameRow(row) : null;
}

function isIncompleteConfirmationStale(
  current: ReadonlyArray<IncompletePriorRoundInfo>,
  confirmed: ReadonlyArray<IncompletePriorRoundInfo>,
): boolean {
  const confirmedByRound = new Map(confirmed.map((r) => [r.roundNumber, r]));
  for (const r of current) {
    const c = confirmedByRound.get(r.roundNumber);
    if (!c) return true;
    if (r.openCount > c.openCount) return true;
    if (r.tables && r.tables.length > 0) {
      if (!c.tables || c.tables.length === 0) return true;
      const confirmedTables = new Set(c.tables);
      for (const table of r.tables) {
        if (!confirmedTables.has(table)) return true;
      }
    }
  }
  return false;
}

/**
 * Generate a new DRAFT round using the pure pairing engine (`src/engine/pairer.ts`).
 * Draft pairings are NEVER broadcast to public SSE and do NOT touch `public_updated_at`.
 */
export function generateDraftRound(
  db: Database,
  tournament: TournamentRow,
  user: AuthUser,
  options: {
    manualByePlayerId?: string;
    randomSeed?: number;
    expectedRoundNumber?: number;
    allowIncompletePriorRounds?: boolean;
    confirmedIncompleteRounds?: ReadonlyArray<IncompletePriorRoundInfo>;
  } = {},
): StoredRound {
  const rounds = listRoundsWithGames(db, tournament.id);
  const existingDraft = rounds.find((r) => r.status === 'draft');
  if (existingDraft) {
    throw new ServiceError(
      409,
      'draft_exists',
      `Round ${existingDraft.roundNumber} is still in draft. Publish or undo it before pairing the next round.`,
    );
  }

  const nextRound = rounds.reduce((m, r) => Math.max(m, r.roundNumber), 0) + 1;
  if (options.expectedRoundNumber !== undefined && nextRound !== options.expectedRoundNumber) {
    throw new ServiceError(
      409,
      'round_conflict',
      `Expected to pair Round ${options.expectedRoundNumber}, but the next round is Round ${nextRound}.`,
    );
  }
  if (nextRound > tournament.config.totalRounds) {
    throw new ServiceError(
      400,
      'max_rounds_reached',
      `Tournament is configured for ${tournament.config.totalRounds} rounds.`,
    );
  }

  const players = listPlayers(db, tournament.id);
  const activeConfirmed = players.filter(
    (p) =>
      p.status === 'final' &&
      (p.participatingRounds === undefined || p.participatingRounds.includes(nextRound)),
  );
  if (activeConfirmed.length < 2) {
    throw new ServiceError(
      400,
      'insufficient_players',
      `At least 2 confirmed (final) players participating in Round ${nextRound} are required to generate pairings.`,
    );
  }

  if (options.manualByePlayerId) {
    if (activeConfirmed.length % 2 === 0) {
      throw new ServiceError(
        400,
        'even_player_count',
        'Manual bye requires an odd number of active confirmed players',
      );
    }
    if (!activeConfirmed.some((p) => p.id === options.manualByePlayerId)) {
      throw new ServiceError(
        400,
        'invalid_manual_bye',
        'Selected manual bye player is not confirmed and participating in this round',
      );
    }
  }

  const incompletePriorRounds = findIncompletePublishedRounds(rounds, nextRound);
  if (
    incompletePriorRounds.length > 0 &&
    (!options.allowIncompletePriorRounds ||
      options.expectedRoundNumber !== nextRound ||
      options.confirmedIncompleteRounds === undefined ||
      isIncompleteConfirmationStale(incompletePriorRounds, options.confirmedIncompleteRounds))
  ) {
    const summary = incompletePriorRounds
      .map((r) => `Round ${r.roundNumber} (${r.openCount})`)
      .join(', ');
    throw new ServiceError(
      409,
      'incomplete_prior_rounds',
      `Unrecorded results remain in ${summary}. Confirm pairing anyway or enter them first.`,
      { incompleteRounds: incompletePriorRounds },
    );
  }

  const priorGames = rounds.flatMap((r) => r.games);
  const constraints = listPairConstraints(db, tournament.id);
  const shouldFreezeAutoBar =
    nextRound === 1 &&
    tournament.config.system === 'macmahon' &&
    Boolean(tournament.config.macmahon.autoBar);
  const pairingConfig = shouldFreezeAutoBar
    ? resolveEffectiveConfig(players, tournament.config, 0)
    : tournament.config;

  let result;
  try {
    result = pairRound(players, priorGames, pairingConfig, nextRound, {
      constraints,
      manualByePlayerId: options.manualByePlayerId,
      randomSeed: options.randomSeed,
    });
  } catch (e) {
    throw new ServiceError(
      400,
      'pairing_failed',
      e instanceof Error ? e.message : 'Failed to generate pairings',
    );
  }

  const now = nowIso();
  const drawId = randomId('drw');
  const tx = db.transaction(() => {
    assertTournamentDirector(db, tournament.id, user.id);
    const freshTournament = getTournamentById(db, tournament.id);
    if (!freshTournament) {
      throw new ServiceError(404, 'not_found', 'Tournament not found');
    }
    const freshRounds = listRoundsWithGames(db, tournament.id);
    const freshDraft = freshRounds.find((r) => r.status === 'draft');
    if (freshDraft) {
      throw new ServiceError(
        409,
        'draft_exists',
        `Round ${freshDraft.roundNumber} is still in draft. Publish or undo it before pairing the next round.`,
      );
    }
    const freshNextRound = freshRounds.reduce((m, r) => Math.max(m, r.roundNumber), 0) + 1;
    if (freshNextRound !== nextRound) {
      throw new ServiceError(
        409,
        'round_conflict',
        'Rounds changed concurrently while generating pairings. Please try again.',
      );
    }
    if (freshNextRound > freshTournament.config.totalRounds) {
      throw new ServiceError(
        400,
        'max_rounds_reached',
        `Tournament is configured for ${freshTournament.config.totalRounds} rounds.`,
      );
    }
    const freshIncompletePriorRounds = findIncompletePublishedRounds(freshRounds, freshNextRound);
    if (
      freshIncompletePriorRounds.length > 0 &&
      (!options.allowIncompletePriorRounds ||
        options.expectedRoundNumber !== freshNextRound ||
        options.confirmedIncompleteRounds === undefined ||
        isIncompleteConfirmationStale(
          freshIncompletePriorRounds,
          options.confirmedIncompleteRounds,
        ))
    ) {
      const summary = freshIncompletePriorRounds
        .map((r) => `Round ${r.roundNumber} (${r.openCount})`)
        .join(', ');
      throw new ServiceError(
        409,
        'incomplete_prior_rounds',
        `Unrecorded results remain in ${summary}. Confirm pairing anyway or enter them first.`,
        { incompleteRounds: freshIncompletePriorRounds },
      );
    }

    db.query(
      `INSERT INTO rounds (tournament_id, round_number, draw_id, version, status, warnings_json, stats_json, published_at, created_at, updated_at)
       VALUES (?, ?, ?, 1, 'draft', ?, ?, NULL, ?, ?)`,
    ).run(
      tournament.id,
      nextRound,
      drawId,
      JSON.stringify(result.warnings),
      JSON.stringify(result.stats),
      now,
      now,
    );

    const gStmt = db.prepare(
      `INSERT INTO games
        (id, tournament_id, round_number, table_number, white_id, black_id, handicap, result, drawn_up_down, locked, version, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    );

    for (const g of result.games) {
      const lockManualBye =
        g.blackId === null && options.manualByePlayerId && g.whiteId === options.manualByePlayerId
          ? 1
          : 0;
      gStmt.run(
        randomId('gm'),
        tournament.id,
        nextRound,
        g.table,
        g.whiteId,
        g.blackId,
        g.handicap,
        g.result,
        g.drawnUpDown ?? 0,
        lockManualBye,
        now,
      );
    }

    if (shouldFreezeAutoBar && freshTournament.config.system === 'macmahon') {
      const frozenConfig = {
        ...freshTournament.config,
        macmahon: {
          ...freshTournament.config.macmahon,
          mmBar: pairingConfig.macmahon.mmBar,
        },
      };
      db.query('UPDATE tournaments SET config_json = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(frozenConfig),
        now,
        tournament.id,
      );
    } else {
      db.query('UPDATE tournaments SET updated_at = ? WHERE id = ?').run(now, tournament.id);
    }
    logAudit(db, tournament.id, user.id, 'round_generated', {
      roundNumber: nextRound,
      drawId,
      gameCount: result.games.length,
      byePlayerId: result.byePlayerId,
      warningCount: result.warnings.length,
      ...(shouldFreezeAutoBar ? { frozenAutoBar: pairingConfig.macmahon.mmBar } : {}),
    });
  });

  tx.immediate();
  return getRound(db, tournament.id, nextRound)!;
}

/**
 * Explicit Publish Round X gate: validates roster & optimistic draw guard, exposes round to /p/<slug> and /embed/<slug>.
 */
export function publishRound(
  db: Database,
  tournament: TournamentRow,
  roundNumber: number,
  user: AuthUser,
  guard?: ExpectedRoundGuard,
): StoredRound {
  const now = nowIso();
  let nextPublishedRound = tournament.publishedRound;
  let actuallyPublished = false;

  const tx = db.transaction(() => {
    assertTournamentDirector(db, tournament.id, user.id);
    const rounds = listRoundsWithGames(db, tournament.id);
    const target = rounds.find((r) => r.roundNumber === roundNumber);
    if (!target) {
      throw new ServiceError(404, 'not_found', `Round ${roundNumber} does not exist`);
    }
    assertRoundGuard(target, guard);

    if (target.status === 'published') {
      return;
    }
    const earlierDraft = rounds.find((r) => r.roundNumber < roundNumber && r.status !== 'published');
    if (earlierDraft) {
      throw new ServiceError(
        409,
        'prior_round_draft',
        `Publish Round ${earlierDraft.roundNumber} before publishing Round ${roundNumber}`,
      );
    }

    const players = listPlayers(db, tournament.id);
    validateRoundRoster(roundNumber, target.games, players);

    const priorGames = rounds.filter((r) => r.roundNumber < roundNumber).flatMap((r) => r.games);
    const constraints = listPairConstraints(db, tournament.id);
    const warnings = evaluateRoundWarnings(
      target.games,
      players,
      priorGames,
      tournament.config,
      roundNumber,
      constraints,
    ).filter((w) => isHighSeverityWarningCode(w.code));

    nextPublishedRound = Math.max(tournament.publishedRound, roundNumber);
    db.query(
      `UPDATE rounds SET status = 'published', version = version + 1, warnings_json = ?, published_at = ?, updated_at = ?
       WHERE tournament_id = ? AND round_number = ?`,
    ).run(JSON.stringify(warnings), now, now, tournament.id, roundNumber);

    db.query(
      `UPDATE tournaments SET published_round = ?, public_updated_at = ?, updated_at = ? WHERE id = ?`,
    ).run(nextPublishedRound, now, now, tournament.id);

    logAudit(db, tournament.id, user.id, 'round_published', {
      roundNumber,
      drawId: target.drawId,
      gameCount: target.games.length,
    });
    actuallyPublished = true;
  });

  tx.immediate();
  if (actuallyPublished) {
    publicSseHub.broadcast(tournament.slug, 'round_published', nextPublishedRound);
  }
  return getRound(db, tournament.id, roundNumber)!;
}

/**
 * Undo the latest round (draft or published), validating optimistic draw guard and storing a full recoverable game snapshot in audit_log.
 */
export function undoRound(
  db: Database,
  tournament: TournamentRow,
  roundNumber: number,
  user: AuthUser,
  guard?: ExpectedRoundGuard,
): { publishedRound: number } {
  const now = nowIso();
  let wasPublished = false;
  let newPublishedRound = 0;

  const tx = db.transaction(() => {
    assertTournamentDirector(db, tournament.id, user.id);
    const rounds = listRoundsWithGames(db, tournament.id);
    const maxRound = rounds.reduce((m, r) => Math.max(m, r.roundNumber), 0);
    const target = rounds.find((r) => r.roundNumber === roundNumber);
    if (!target) {
      throw new ServiceError(404, 'not_found', `Round ${roundNumber} does not exist`);
    }
    if (roundNumber !== maxRound) {
      throw new ServiceError(
        409,
        'not_latest_round',
        `Only the latest round (Round ${maxRound}) can be undone`,
      );
    }
    assertRoundGuard(target, guard);

    wasPublished = target.status === 'published';

    db.query('DELETE FROM rounds WHERE tournament_id = ? AND round_number = ?').run(
      tournament.id,
      roundNumber,
    );
    const pubRow = db
      .query<{ m: number | null }, [string]>(
        `SELECT MAX(round_number) AS m FROM rounds WHERE tournament_id = ? AND status = 'published'`,
      )
      .get(tournament.id);
    newPublishedRound = pubRow?.m ?? 0;

    if (wasPublished) {
      db.query(
        'UPDATE tournaments SET published_round = ?, public_updated_at = ?, updated_at = ? WHERE id = ?',
      ).run(newPublishedRound, now, now, tournament.id);
    } else {
      db.query('UPDATE tournaments SET published_round = ?, updated_at = ? WHERE id = ?').run(
        newPublishedRound,
        now,
        tournament.id,
      );
    }

    // Store full recoverable round + games snapshot in audit_log inside the same transaction
    logAudit(db, tournament.id, user.id, 'round_undone', {
      roundNumber,
      drawId: target.drawId,
      wasPublished,
      publishedAt: target.publishedAt,
      games: target.games,
    });
  });

  tx.immediate();

  if (wasPublished) {
    publicSseHub.broadcast(tournament.slug, 'round_published', newPublishedRound);
  }
  return { publishedRound: newPublishedRound };
}

/**
 * Re-pair unlocked games in a DRAFT round, preserving locked games and optional manual bye.
 */
export function repairUnlockedGames(
  db: Database,
  tournament: TournamentRow,
  roundNumber: number,
  user: AuthUser,
  options: {
    manualByePlayerId?: string;
    randomSeed?: number;
    unlockExistingBye?: boolean;
    discardResults?: boolean;
    expectedDrawId?: string;
    expectedVersion?: number;
  } = {},
): StoredRound {
  const now = nowIso();

  const tx = db.transaction(() => {
    assertTournamentDirector(db, tournament.id, user.id);
    const rounds = listRoundsWithGames(db, tournament.id);
    const target = rounds.find((r) => r.roundNumber === roundNumber);
    if (!target) {
      throw new ServiceError(404, 'not_found', `Round ${roundNumber} does not exist`);
    }
    if (target.status !== 'draft') {
      throw new ServiceError(400, 'round_published', 'Only draft rounds can be re-paired');
    }
    assertRoundGuard(target, options);

    const unlockedWithResults = target.games.filter(
      (g) => !g.locked && g.blackId !== null && g.result !== 'unknown',
    );
    if (unlockedWithResults.length > 0 && !options.discardResults) {
      throw new ServiceError(
        409,
        'unlocked_games_have_results',
        `${unlockedWithResults.length} unlocked game(s) already have results. Lock them, clear their results, or confirm discarding them before re-pairing.`,
      );
    }

    const players = listPlayers(db, tournament.id);
    const activeConfirmed = players.filter(
      (p) =>
        p.status === 'final' &&
        (p.participatingRounds === undefined || p.participatingRounds.includes(roundNumber)),
    );

    let lockedGames = target.games.filter((g) => g.locked);
    if (options.unlockExistingBye || options.manualByePlayerId) {
      lockedGames = lockedGames.filter((g) => g.blackId !== null);
    }

    // Validate all locked games still contain confirmed, participating, disjoint players
    validateRoundRoster(roundNumber, lockedGames, players);

    if (options.manualByePlayerId) {
      const unlockedCount = activeConfirmed.length - lockedGames.reduce((acc, g) => acc + (g.blackId ? 2 : 1), 0);
      if (unlockedCount % 2 === 0) {
        throw new ServiceError(
          400,
          'even_player_count',
          'Manual bye requires an odd number of unlocked active confirmed players',
        );
      }
      if (!activeConfirmed.some((p) => p.id === options.manualByePlayerId)) {
        throw new ServiceError(
          400,
          'invalid_manual_bye',
          'Selected manual bye player is not confirmed and participating in this round',
        );
      }
      const inLocked = lockedGames.find(
        (g) => g.whiteId === options.manualByePlayerId || g.blackId === options.manualByePlayerId,
      );
      if (inLocked) {
        throw new ServiceError(
          409,
          'player_locked',
          'Unlock the game containing this player before assigning them the manual bye',
        );
      }
    }

    const priorGames = rounds.filter((r) => r.roundNumber < roundNumber).flatMap((r) => r.games);
    const constraints = listPairConstraints(db, tournament.id);

    let result;
    try {
      result = pairRound(players, priorGames, tournament.config, roundNumber, {
        lockedGames,
        constraints,
        manualByePlayerId: options.manualByePlayerId,
        randomSeed: options.randomSeed,
      });
    } catch (e) {
      throw new ServiceError(
        400,
        'repair_failed',
        e instanceof Error ? e.message : 'Failed to re-pair unlocked players',
      );
    }

    if (options.manualByePlayerId && result.byePlayerId !== options.manualByePlayerId) {
      throw new ServiceError(
        400,
        'invalid_manual_bye',
        'Could not assign manual bye to the requested player',
      );
    }

    const lockedIds = new Set(lockedGames.map((g) => g.id));

    if (options.unlockExistingBye || options.manualByePlayerId) {
      db.query(
        'DELETE FROM games WHERE tournament_id = ? AND round_number = ? AND (locked = 0 OR black_id IS NULL)',
      ).run(tournament.id, roundNumber);
    } else {
      db.query(
        'DELETE FROM games WHERE tournament_id = ? AND round_number = ? AND locked = 0',
      ).run(tournament.id, roundNumber);
    }

    const gStmt = db.prepare(
      `INSERT INTO games
        (id, tournament_id, round_number, table_number, white_id, black_id, handicap, result, drawn_up_down, locked, version, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    );

    for (const g of result.games) {
      if (lockedIds.has(g.id)) continue;
      // Lock explicit manual bye so subsequent re-pairs preserve the TD's bye choice
      const lockManualBye =
        g.blackId === null && options.manualByePlayerId && g.whiteId === options.manualByePlayerId
          ? 1
          : 0;
      gStmt.run(
        randomId('gm'),
        tournament.id,
        roundNumber,
        g.table,
        g.whiteId,
        g.blackId,
        g.handicap,
        g.result,
        g.drawnUpDown ?? 0,
        lockManualBye,
        now,
      );
    }

    const unlockedResultBoards = result.games.filter(
      (g) => !lockedIds.has(g.id) && g.blackId !== null,
    );
    const prevByePlayerId = target.games.find((g) => g.blackId === null)?.whiteId ?? null;
    const nextByePlayerId = result.games.find((g) => g.blackId === null)?.whiteId ?? null;
    const repairedAnyPairing =
      unlockedResultBoards.length > 0 || prevByePlayerId !== nextByePlayerId;
    const nextWarnings = repairedAnyPairing
      ? result.warnings
      : [
          ...result.warnings.filter((w) => w.code !== 'INCOMPLETE_PRIOR_ROUND'),
          ...target.warnings.filter(
            (w): w is PairingWarning => w.code === 'INCOMPLETE_PRIOR_ROUND',
          ),
        ];

    db.query(
      `UPDATE rounds SET version = version + 1, warnings_json = ?, stats_json = ?, updated_at = ?
       WHERE tournament_id = ? AND round_number = ?`,
    ).run(
      JSON.stringify(nextWarnings),
      JSON.stringify(result.stats),
      now,
      tournament.id,
      roundNumber,
    );

    logAudit(db, tournament.id, user.id, 'round_repaired', {
      roundNumber,
      lockedCount: lockedGames.length,
      manualByePlayerId: options.manualByePlayerId ?? null,
    });
  });

  tx.immediate();
  return getRound(db, tournament.id, roundNumber)!;
}

/**
 * Swap two players across tables (or with the bye, or flip colors in one table) in a DRAFT round.
 * Same-game color flips invert color-dependent results and draw-up/down sign.
 * Cross-table swaps reject games with existing results unless `clearResults: true`, and recompute handicap and draw-up/down.
 */
export function swapDraftPlayers(
  db: Database,
  tournament: TournamentRow,
  roundNumber: number,
  user: AuthUser,
  input: {
    gameAId: string;
    seatA: 'white' | 'black';
    gameBId: string;
    seatB: 'white' | 'black';
    clearResults?: boolean;
    expectedDrawId?: string;
    expectedVersion?: number;
  },
): StoredRound {
  const now = nowIso();

  const tx = db.transaction(() => {
    assertTournamentDirector(db, tournament.id, user.id);
    const rounds = listRoundsWithGames(db, tournament.id);
    const target = rounds.find((r) => r.roundNumber === roundNumber);
    if (!target) {
      throw new ServiceError(404, 'not_found', `Round ${roundNumber} does not exist`);
    }
    if (target.status !== 'draft') {
      throw new ServiceError(400, 'round_published', 'Players can only be swapped in a draft round');
    }
    assertRoundGuard(target, input);

    const gameA = target.games.find((g) => g.id === input.gameAId);
    const gameB = target.games.find((g) => g.id === input.gameBId);
    if (!gameA || !gameB) {
      throw new ServiceError(404, 'not_found', 'One or both games were not found in this round');
    }

    const playerA = input.seatA === 'white' ? gameA.whiteId : gameA.blackId;
    const playerB = input.seatB === 'white' ? gameB.whiteId : gameB.blackId;
    if (!playerA || !playerB) {
      throw new ServiceError(400, 'invalid_swap', 'Cannot swap an empty bye seat');
    }
    if (playerA === playerB) {
      return;
    }

    // Same game: pure color flip — invert color-dependent result and drawnUpDown sign
    if (gameA.id === gameB.id) {
      if (gameA.blackId === null) {
        throw new ServiceError(400, 'invalid_swap', 'Cannot swap colors on a bye');
      }
      const nextResult = invertColorResult(gameA.result);
      const nextDudd = -(gameA.drawnUpDown ?? 0);
      db.query(
        `UPDATE games SET white_id = ?, black_id = ?, result = ?, drawn_up_down = ?, version = version + 1, updated_at = ?
         WHERE tournament_id = ? AND id = ?`,
      ).run(gameA.blackId, gameA.whiteId, nextResult, nextDudd, now, tournament.id, gameA.id);

      const players = listPlayers(db, tournament.id).filter((p) => p.status === 'final');
      const priorGames = rounds.filter((r) => r.roundNumber < roundNumber).flatMap((r) => r.games);
      const updatedGames = target.games.map((g) =>
        g.id === gameA.id
          ? {
              ...g,
              whiteId: gameA.blackId!,
              blackId: gameA.whiteId,
              result: nextResult,
              drawnUpDown: nextDudd as -1 | 0 | 1,
            }
          : g,
      );
      const constraints = listPairConstraints(db, tournament.id);
      const preservedIncomplete = target.warnings.filter(
        (w): w is PairingWarning => w.code === 'INCOMPLETE_PRIOR_ROUND',
      );
      const warnings = [
        ...evaluateRoundWarnings(
          updatedGames,
          players,
          priorGames,
          tournament.config,
          roundNumber,
          constraints,
        ),
        ...preservedIncomplete,
      ];

      db.query(
        `UPDATE rounds SET version = version + 1, warnings_json = ?, updated_at = ? WHERE tournament_id = ? AND round_number = ?`,
      ).run(JSON.stringify(warnings), now, tournament.id, roundNumber);
      logAudit(db, tournament.id, user.id, 'draft_colors_swapped', {
        roundNumber,
        gameId: gameA.id,
      });
      return;
    }

    // Cross-table swap: protect against attaching an existing result to a different matchup
    const gameAHasResult = gameA.blackId !== null && gameA.result !== 'unknown';
    const gameBHasResult = gameB.blackId !== null && gameB.result !== 'unknown';
    if ((gameAHasResult || gameBHasResult) && !input.clearResults) {
      throw new ServiceError(
        409,
        'has_result',
        'Clear existing results on the affected boards before swapping players across tables.',
      );
    }

    const players = listPlayers(db, tournament.id).filter((p) => p.status === 'final');
    const priorGames = rounds.filter((r) => r.roundNumber < roundNumber).flatMap((r) => r.games);
    const history = computeHistory(players, priorGames, tournament.config, roundNumber - 1);

    const nextAWhite = input.seatA === 'white' ? playerB : gameA.whiteId;
    const nextABlack = input.seatA === 'black' ? playerB : gameA.blackId;
    const nextBWhite = input.seatB === 'white' ? playerA : gameB.whiteId;
    const nextBBlack = input.seatB === 'black' ? playerA : gameB.blackId;

    const recalcPair = (wId: string, bId: string | null) => {
      if (!bId) {
        return {
          whiteId: wId,
          blackId: null as string | null,
          handicap: 0,
          drawnUpDown: 0 as -1 | 0 | 1,
          result: 'white' as GameResult,
        };
      }
      const ew = history.entriesById.get(wId);
      const eb = history.entriesById.get(bId);
      const cfg = tournament.config;
      if (!ew || !eb) {
        return {
          whiteId: wId,
          blackId: bId,
          handicap: 0,
          drawnUpDown: 0 as -1 | 0 | 1,
          result: 'unknown' as GameResult,
        };
      }
      const hcWb = computeHandicap(
        ew.player,
        eb.player,
        ew.mms,
        eb.mms,
        cfg.system,
        cfg.handicap,
        cfg.useDeclaredRank,
        cfg.macmahon.mmBar,
      );
      const hcBw = computeHandicap(
        eb.player,
        ew.player,
        eb.mms,
        ew.mms,
        cfg.system,
        cfg.handicap,
        cfg.useDeclaredRank,
        cfg.macmahon.mmBar,
      );

      let finalW = wId;
      let finalB = bId;
      let handicap = 0;
      if (hcWb > 0) {
        handicap = hcWb;
      } else if (hcBw > 0) {
        finalW = bId;
        finalB = wId;
        handicap = hcBw;
      }

      const finalEw = history.entriesById.get(finalW)!;
      const finalEb = history.entriesById.get(finalB)!;
      const wMain = cfg.system === 'macmahon' ? finalEw.mms : finalEw.nbw;
      const bMain = cfg.system === 'macmahon' ? finalEb.mms : finalEb.nbw;
      const drawnUpDown: -1 | 0 | 1 = wMain > bMain ? 1 : wMain < bMain ? -1 : 0;

      return {
        whiteId: finalW,
        blackId: finalB,
        handicap,
        drawnUpDown,
        result: 'unknown' as GameResult,
      };
    };

    const updA = recalcPair(nextAWhite, nextABlack);
    const updB = recalcPair(nextBWhite, nextBBlack);

    db.query(
      `UPDATE games SET white_id = ?, black_id = ?, handicap = ?, result = ?, drawn_up_down = ?, version = version + 1, updated_at = ?
       WHERE tournament_id = ? AND id = ?`,
    ).run(
      updA.whiteId,
      updA.blackId,
      updA.handicap,
      updA.result,
      updA.drawnUpDown,
      now,
      tournament.id,
      gameA.id,
    );

    db.query(
      `UPDATE games SET white_id = ?, black_id = ?, handicap = ?, result = ?, drawn_up_down = ?, version = version + 1, updated_at = ?
       WHERE tournament_id = ? AND id = ?`,
    ).run(
      updB.whiteId,
      updB.blackId,
      updB.handicap,
      updB.result,
      updB.drawnUpDown,
      now,
      tournament.id,
      gameB.id,
    );

    const updatedGames = target.games.map((g) => {
      if (g.id === gameA.id) return { ...g, ...updA };
      if (g.id === gameB.id) return { ...g, ...updB };
      return g;
    });
    const constraints = listPairConstraints(db, tournament.id);
    const preservedIncomplete = target.warnings.filter(
      (w): w is PairingWarning => w.code === 'INCOMPLETE_PRIOR_ROUND',
    );
    const warnings = [
      ...evaluateRoundWarnings(
        updatedGames,
        players,
        priorGames,
        tournament.config,
        roundNumber,
        constraints,
      ),
      ...preservedIncomplete,
    ];

    db.query(
      `UPDATE rounds SET version = version + 1, warnings_json = ?, updated_at = ? WHERE tournament_id = ? AND round_number = ?`,
    ).run(JSON.stringify(warnings), now, tournament.id, roundNumber);

    logAudit(db, tournament.id, user.id, 'draft_players_swapped', {
      roundNumber,
      playerA,
      playerB,
      gameAId: gameA.id,
      gameBId: gameB.id,
      warningCount: warnings.length,
      rematchCount: warnings.filter((w) => w.code === 'REMATCH').length,
    });
  });

  tx.immediate();
  return getRound(db, tournament.id, roundNumber)!;
}

export interface UpdateGamePatch {
  result?: GameResult;
  expectedVersion?: number;
  locked?: boolean;
  handicap?: number;
  swapColors?: boolean;
}

/**
 * Update a game's result (with optimistic version conflict detection) or draft manual overrides
 * (lock/unlock, handicap, swapColors).
 * Broadcasts to public SSE and bumps `public_updated_at` ONLY when a PUBLISHED game's result changes.
 */
export function updateGame(
  db: Database,
  tournament: TournamentRow,
  gameId: string,
  user: AuthUser,
  patch: UpdateGamePatch,
): StoredGame {
  const existing = getGame(db, tournament.id, gameId);
  if (!existing) {
    throw new ServiceError(404, 'not_found', 'Game not found');
  }

  const roundRow = db
    .query<{ status: 'draft' | 'published' }, [string, number]>(
      'SELECT status FROM rounds WHERE tournament_id = ? AND round_number = ?',
    )
    .get(tournament.id, existing.round);
  if (!roundRow) {
    throw new ServiceError(404, 'not_found', 'Round not found');
  }

  if (patch.expectedVersion !== undefined && existing.version !== patch.expectedVersion) {
    throw new ServiceError(
      409,
      'version_conflict',
      'Game was updated by another session before this change synced',
      { currentGame: existing },
    );
  }

  const isStructuralEdit =
    patch.locked !== undefined ||
    patch.handicap !== undefined ||
    patch.swapColors === true;

  if (isStructuralEdit && roundRow.status !== 'draft') {
    throw new ServiceError(
      400,
      'round_published',
      'Lock, handicap, and color overrides are only editable while the round is in draft',
    );
  }

  if (patch.result !== undefined && !VALID_RESULTS.has(patch.result)) {
    throw new ServiceError(400, 'invalid_result', `Invalid game result "${patch.result}"`);
  }
  if (existing.blackId === null && patch.swapColors) {
    throw new ServiceError(400, 'invalid_swap', 'Cannot swap colors on a bye game');
  }

  let whiteId = existing.whiteId;
  let blackId = existing.blackId;
  let drawnUpDown = existing.drawnUpDown ?? 0;
  let result = patch.result ?? existing.result;

  if (patch.swapColors && blackId !== null) {
    whiteId = existing.blackId!;
    blackId = existing.whiteId;
    drawnUpDown = (-drawnUpDown) as -1 | 0 | 1;
    // If caller did not explicitly specify a new result, preserve the actual winner by flipping color-dependent result
    if (patch.result === undefined) {
      result = invertColorResult(existing.result);
    }
  }

  const handicap =
    patch.handicap !== undefined
      ? Math.max(0, Math.min(9, Math.round(patch.handicap)))
      : existing.handicap;

  const locked = patch.locked !== undefined ? (patch.locked ? 1 : 0) : existing.locked ? 1 : 0;
  const now = nowIso();

  const tx = db.transaction(() => {
    assertTournamentDirector(db, tournament.id, user.id);
    const res = db
      .query(
        `UPDATE games
         SET white_id = ?, black_id = ?, handicap = ?, result = ?, drawn_up_down = ?, locked = ?,
             version = version + 1, updated_at = ?
         WHERE tournament_id = ? AND id = ? AND version = ?`,
      )
      .run(
        whiteId,
        blackId,
        handicap,
        result,
        drawnUpDown,
        locked,
        now,
        tournament.id,
        gameId,
        existing.version,
      );

    if (res.changes !== 1) {
      const fresh = getGame(db, tournament.id, gameId);
      throw new ServiceError(
        409,
        'version_conflict',
        'Game was updated concurrently by another session',
        { currentGame: fresh },
      );
    }

    // Always bump round version on any game mutation (structural edit OR result entry)
    // so a stale TD desk cannot undo or publish over newly recorded results!
    db.query(
      `UPDATE rounds SET version = version + 1, updated_at = ? WHERE tournament_id = ? AND round_number = ?`,
    ).run(now, tournament.id, existing.round);

    if (roundRow.status === 'published' && patch.result !== undefined) {
      db.query('UPDATE tournaments SET public_updated_at = ?, updated_at = ? WHERE id = ?').run(
        now,
        now,
        tournament.id,
      );
    }

    logAudit(db, tournament.id, user.id, 'game_updated', {
      gameId,
      round: existing.round,
      table: existing.table,
      ...(patch.result !== undefined ? { result } : {}),
      ...(patch.locked !== undefined ? { locked: patch.locked } : {}),
      ...(patch.handicap !== undefined ? { handicap } : {}),
      ...(patch.swapColors ? { swapColors: true } : {}),
    });
  });

  tx.immediate();

  if (roundRow.status === 'published' && patch.result !== undefined) {
    publicSseHub.broadcast(tournament.slug, 'result_updated', tournament.publishedRound);
  }

  return getGame(db, tournament.id, gameId)!;
}
