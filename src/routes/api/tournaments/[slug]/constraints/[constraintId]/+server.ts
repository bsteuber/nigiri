import { json } from '@sveltejs/kit';
import { getDb } from '../../../../../../server/db.ts';
import { handleApiError } from '../../../../../../server/http.ts';
import {
  deletePairConstraint,
  requireTournamentAccess,
} from '../../../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const DELETE: RequestHandler = ({ params, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    deletePairConstraint(db, tournament, params.constraintId, locals.user!);
    return json({ ok: true });
  } catch (err) {
    return handleApiError(err);
  }
};
