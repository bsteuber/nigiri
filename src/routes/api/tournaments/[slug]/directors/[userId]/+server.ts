import { json } from '@sveltejs/kit';
import type { TournamentRole } from '../../../../../../server/auth.ts';
import { getDb } from '../../../../../../server/db.ts';
import { handleApiError, readJsonBody } from '../../../../../../server/http.ts';
import {
  removeDirector,
  requireTournamentAccess,
  requireTournamentOwner,
  ServiceError,
  updateDirectorRole,
} from '../../../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const PATCH: RequestHandler = async ({ params, request, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentOwner(db, params.slug, locals.user);
    const body = await readJsonBody<{ role?: unknown }>(request);
    if (body.role !== 'owner' && body.role !== 'td') {
      throw new ServiceError(400, 'invalid_role', 'Role must be owner or td');
    }
    const directors = updateDirectorRole(
      db,
      tournament,
      locals.user!,
      params.userId,
      body.role as TournamentRole,
    );
    return json({ directors });
  } catch (err) {
    return handleApiError(err);
  }
};

export const DELETE: RequestHandler = ({ params, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    const result = removeDirector(db, tournament, locals.user!, params.userId);
    return json({ ok: true, ...result });
  } catch (err) {
    return handleApiError(err);
  }
};
