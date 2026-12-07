import { json } from '@sveltejs/kit';
import { getDb } from '../../../../../../server/db.ts';
import { handleApiError, readJsonBody } from '../../../../../../server/http.ts';
import {
  importCsvIntoTournament,
  requireTournamentAccess,
  ServiceError,
} from '../../../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ params, request, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    const body = await readJsonBody<{ csv?: string; allowFinalStatus?: boolean }>(request);
    const csvText = String(body.csv ?? '');
    if (!csvText.trim()) {
      throw new ServiceError(400, 'empty_csv', 'CSV content is empty');
    }
    const summary = importCsvIntoTournament(db, tournament, locals.user!, csvText, {
      allowFinalStatus: body.allowFinalStatus === true,
    });
    return json(summary);
  } catch (err) {
    return handleApiError(err);
  }
};
