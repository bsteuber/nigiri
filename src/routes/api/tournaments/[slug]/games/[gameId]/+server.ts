import { json } from '@sveltejs/kit';
import type { GameResult } from '../../../../../../engine/types.ts';
import { getDb } from '../../../../../../server/db.ts';
import { handleApiError, readJsonBody } from '../../../../../../server/http.ts';
import { updateGame, type UpdateGamePatch } from '../../../../../../server/rounds.ts';
import { requireTournamentAccess, ServiceError } from '../../../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const PATCH: RequestHandler = async ({ params, request, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    const body = await readJsonBody<Record<string, unknown>>(request);

    if (body.komi !== undefined) {
      throw new ServiceError(
        400,
        'invalid_patch',
        'Komi is configured at the tournament level in Settings and cannot be edited per game',
      );
    }

    const patch: UpdateGamePatch = {};
    if (body.result !== undefined) patch.result = String(body.result) as GameResult;
    if (body.expectedVersion !== undefined) patch.expectedVersion = Number(body.expectedVersion);
    if (body.locked !== undefined) patch.locked = body.locked === true;
    if (body.handicap !== undefined) patch.handicap = Number(body.handicap);
    if (body.swapColors !== undefined) patch.swapColors = body.swapColors === true;

    const game = updateGame(db, tournament, params.gameId, locals.user!, patch);
    return json({ game });
  } catch (err) {
    return handleApiError(err);
  }
};
