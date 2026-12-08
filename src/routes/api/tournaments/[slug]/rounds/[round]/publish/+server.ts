import { json } from '@sveltejs/kit';
import { getDb } from '../../../../../../../server/db.ts';
import { handleApiError } from '../../../../../../../server/http.ts';
import { publishRound } from '../../../../../../../server/rounds.ts';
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
    let expectedDrawId: string | undefined;
    let expectedVersion: number | undefined;
    const rawText = await request.text();
    if (rawText.trim().length > 0) {
      const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
      if (!contentType.includes('application/json')) {
        throw new ServiceError(415, 'unsupported_media_type', 'Expected Content-Type: application/json');
      }
      let body: { expectedDrawId?: string; expectedVersion?: number };
      try {
        body = JSON.parse(rawText) as { expectedDrawId?: string; expectedVersion?: number };
      } catch {
        throw new ServiceError(400, 'invalid_json', 'Invalid JSON request body');
      }
      if (body.expectedDrawId !== undefined) expectedDrawId = String(body.expectedDrawId);
      if (body.expectedVersion !== undefined) expectedVersion = Number(body.expectedVersion);
    }
    const freshTournament = requireTournamentAccess(db, params.slug, locals.user);
    const round = publishRound(db, freshTournament, roundNumber, locals.user!, {
      expectedDrawId,
      expectedVersion,
    });
    return json({ round });
  } catch (err) {
    return handleApiError(err);
  }
};
