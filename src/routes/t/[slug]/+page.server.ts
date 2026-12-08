import { error, redirect } from '@sveltejs/kit';
import { getDb } from '../../../server/db.ts';
import { maybeTriggerEgdRefresh } from '../../../server/egd.ts';
import {
  getFullTdTournamentState,
  requireTournamentAccess,
  ServiceError,
} from '../../../server/tournaments.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ params, locals, url }) => {
  if (!locals.user) {
    throw redirect(302, '/login');
  }
  const db = getDb();
  try {
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    maybeTriggerEgdRefresh(db);
    return {
      initialState: getFullTdTournamentState(db, tournament, locals.user),
      origin: url.origin,
    };
  } catch (err) {
    if (err instanceof ServiceError) {
      throw error(err.status, err.message);
    }
    throw err;
  }
};
