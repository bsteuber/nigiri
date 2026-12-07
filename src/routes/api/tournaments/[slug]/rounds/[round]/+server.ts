import { json } from '@sveltejs/kit';
import { getDb } from '../../../../../../server/db.ts';
import { handleApiError } from '../../../../../../server/http.ts';
import { undoRound } from '../../../../../../server/rounds.ts';
import { requireTournamentAccess, ServiceError } from '../../../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const DELETE: RequestHandler = async ({ params, request, url, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    const roundNumber = Number.parseInt(params.round, 10);
    if (!Number.isFinite(roundNumber) || roundNumber < 1) {
      throw new ServiceError(400, 'invalid_round', 'Invalid round number');
    }
    let expectedDrawId = url.searchParams.get('drawId') ?? undefined;
    const versionParam = url.searchParams.get('version');
    let expectedVersion = versionParam !== null ? Number(versionParam) : undefined;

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

    const result = undoRound(db, tournament, roundNumber, locals.user!, {
      expectedDrawId,
      expectedVersion,
    });
    return json({ ok: true, publishedRound: result.publishedRound });
  } catch (err) {
    return handleApiError(err);
  }
};
