import { json } from '@sveltejs/kit';
import { getDb } from '../../../../../../../server/db.ts';
import { handleApiError, readJsonBody } from '../../../../../../../server/http.ts';
import { repairUnlockedGames } from '../../../../../../../server/rounds.ts';
import {
  requireTournamentAccess,
  ServiceError,
} from '../../../../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ params, request, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    const roundNumber = Number.parseInt(params.round, 10);
    if (!Number.isFinite(roundNumber) || roundNumber < 1) {
      throw new ServiceError(400, 'invalid_round', 'Invalid round number');
    }
    const body = await readJsonBody<{
      playerId?: string;
      discardResults?: boolean;
      expectedDrawId?: string;
      expectedVersion?: number;
    }>(request);
    const playerId = String(body.playerId ?? '');
    if (!playerId) {
      throw new ServiceError(400, 'invalid_player', 'playerId is required');
    }

    const round = repairUnlockedGames(db, tournament, roundNumber, locals.user!, {
      manualByePlayerId: playerId,
      unlockExistingBye: true,
      discardResults: body.discardResults === true,
      expectedDrawId: body.expectedDrawId !== undefined ? String(body.expectedDrawId) : undefined,
      expectedVersion: body.expectedVersion !== undefined ? Number(body.expectedVersion) : undefined,
    });
    return json({ round });
  } catch (err) {
    return handleApiError(err);
  }
};
