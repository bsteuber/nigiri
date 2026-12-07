import { json } from '@sveltejs/kit';
import { getDb } from '../../../../../../server/db.ts';
import { handleApiError, readJsonBody } from '../../../../../../server/http.ts';
import {
  importXmlIntoTournament,
  requireTournamentAccess,
  ServiceError,
} from '../../../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ params, request, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    const body = await readJsonBody<{
      xml?: string;
      replaceExisting?: boolean;
      importConfig?: boolean;
      preserveRegistrationStatus?: boolean;
      publishCompletedRounds?: boolean;
    }>(request);
    const xmlText = String(body.xml ?? '');
    if (!xmlText.trim()) {
      throw new ServiceError(400, 'empty_xml', 'XML content is empty');
    }
    const summary = importXmlIntoTournament(db, tournament, locals.user!, xmlText, {
      replaceExisting: body.replaceExisting === true,
      importConfig: body.importConfig !== false,
      preserveRegistrationStatus: body.preserveRegistrationStatus === true,
      publishCompletedRounds: body.publishCompletedRounds === true,
    });
    return json(summary);
  } catch (err) {
    return handleApiError(err);
  }
};
