import { json } from '@sveltejs/kit';
import { parseRank } from '../../../../../../engine/rank.ts';
import { getDb } from '../../../../../../server/db.ts';
import { handleApiError, readJsonBody } from '../../../../../../server/http.ts';
import {
  deletePlayer,
  requireTournamentAccess,
  ServiceError,
  updatePlayer,
  type UpdatePlayerPatch,
} from '../../../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const PATCH: RequestHandler = async ({ params, request, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    const body = await readJsonBody<Record<string, unknown>>(request);

    const patch: UpdatePlayerPatch = {};
    if (body.lastName !== undefined) patch.lastName = String(body.lastName);
    if (body.firstName !== undefined) patch.firstName = String(body.firstName);
    if (body.rank !== undefined) {
      if (typeof body.rank === 'string') {
        try {
          patch.rank = parseRank(body.rank);
        } catch {
          throw new ServiceError(400, 'invalid_rank', `Invalid rank "${body.rank}"`);
        }
      } else {
        patch.rank = Number(body.rank);
      }
    }
    if (body.rating !== undefined) patch.rating = Number(body.rating);
    if (body.country !== undefined) patch.country = String(body.country);
    if (body.club !== undefined) patch.club = String(body.club);
    if (body.egdPin !== undefined) patch.egdPin = body.egdPin === null ? null : String(body.egdPin);
    if (body.status !== undefined) {
      patch.status = body.status === 'final' ? 'final' : 'preliminary';
    }
    if (body.mmAdjust !== undefined) patch.mmAdjust = Number(body.mmAdjust);
    if (body.supergroup !== undefined) patch.supergroup = Boolean(body.supergroup);
    if (body.participatingRounds !== undefined) {
      patch.participatingRounds = Array.isArray(body.participatingRounds)
        ? body.participatingRounds.map(Number)
        : null;
    }
    if (body.previousOrder !== undefined) {
      patch.previousOrder =
        body.previousOrder === null
          ? null
          : typeof body.previousOrder === 'number'
            ? body.previousOrder
            : Number.NaN;
    }
    if (body.expectedVersion !== undefined) {
      patch.expectedVersion = Number(body.expectedVersion);
    }

    const player = updatePlayer(db, tournament, params.playerId, locals.user!, patch);
    return json({ player });
  } catch (err) {
    return handleApiError(err);
  }
};

export const DELETE: RequestHandler = ({ params, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    deletePlayer(db, tournament, params.playerId, locals.user!);
    return json({ ok: true });
  } catch (err) {
    return handleApiError(err);
  }
};
