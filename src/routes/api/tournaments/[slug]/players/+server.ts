import { json } from '@sveltejs/kit';
import { parseRank } from '../../../../../engine/rank.ts';
import { getDb } from '../../../../../server/db.ts';
import { handleApiError, readJsonBody } from '../../../../../server/http.ts';
import {
  addPlayer,
  listPlayers,
  requireTournamentAccess,
  ServiceError,
} from '../../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ params, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    return json({ players: listPlayers(db, tournament.id) });
  } catch (err) {
    return handleApiError(err);
  }
};

export const POST: RequestHandler = async ({ params, request, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    const body = await readJsonBody<{
      lastName?: string;
      firstName?: string;
      rank?: number | string;
      rating?: number;
      country?: string;
      club?: string;
      egdPin?: string;
      status?: 'preliminary' | 'final';
      mmAdjust?: number;
      supergroup?: boolean;
      participatingRounds?: number[] | null;
      previousOrder?: number | null;
    }>(request);

    let rankNum: number;
    if (typeof body.rank === 'string') {
      try {
        rankNum = parseRank(body.rank);
      } catch {
        throw new ServiceError(400, 'invalid_rank', `Invalid rank "${body.rank}"`);
      }
    } else if (typeof body.rank === 'number' && Number.isFinite(body.rank)) {
      rankNum = body.rank;
    } else {
      throw new ServiceError(400, 'invalid_rank', 'Rank is required');
    }

    const player = addPlayer(db, tournament, locals.user!, {
      lastName: String(body.lastName ?? ''),
      firstName: String(body.firstName ?? ''),
      rank: rankNum,
      rating: body.rating !== undefined ? Number(body.rating) : undefined,
      country: body.country !== undefined ? String(body.country) : undefined,
      club: body.club !== undefined ? String(body.club) : undefined,
      egdPin: body.egdPin !== undefined ? String(body.egdPin) : undefined,
      status: body.status,
      mmAdjust: body.mmAdjust !== undefined ? Number(body.mmAdjust) : undefined,
      supergroup: body.supergroup,
      participatingRounds: body.participatingRounds,
      previousOrder:
        body.previousOrder === undefined || body.previousOrder === null
          ? body.previousOrder
          : typeof body.previousOrder === 'number'
            ? body.previousOrder
            : Number.NaN,
    });
    return json({ player }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
};
