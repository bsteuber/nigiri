import { json } from '@sveltejs/kit';
import { getDb } from '../../../../../../../server/db.ts';
import { handleApiError, readJsonBody } from '../../../../../../../server/http.ts';
import { swapDraftPlayers } from '../../../../../../../server/rounds.ts';
import { requireTournamentAccess, ServiceError } from '../../../../../../../server/tournaments.ts';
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
      gameAId?: string;
      seatA?: 'white' | 'black';
      gameBId?: string;
      seatB?: 'white' | 'black';
      clearResults?: boolean;
      expectedDrawId?: string;
      expectedVersion?: number;
    }>(request);

    const round = swapDraftPlayers(db, tournament, roundNumber, locals.user!, {
      gameAId: String(body.gameAId ?? ''),
      seatA: body.seatA === 'black' ? 'black' : 'white',
      gameBId: String(body.gameBId ?? ''),
      seatB: body.seatB === 'black' ? 'black' : 'white',
      clearResults: body.clearResults === true,
      expectedDrawId: body.expectedDrawId !== undefined ? String(body.expectedDrawId) : undefined,
      expectedVersion: body.expectedVersion !== undefined ? Number(body.expectedVersion) : undefined,
    });
    return json({ round });
  } catch (err) {
    return handleApiError(err);
  }
};
