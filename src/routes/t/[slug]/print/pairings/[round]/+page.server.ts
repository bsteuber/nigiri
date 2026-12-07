import { error, redirect } from '@sveltejs/kit';
import { getDb } from '../../../../../../server/db.ts';
import {
  listPlayers,
  listRoundsWithGames,
  requireTournamentAccess,
  ServiceError,
} from '../../../../../../server/tournaments.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ params, locals, url }) => {
  if (!locals.user) {
    throw redirect(302, '/login');
  }
  const db = getDb();
  try {
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    const roundNumber = Number.parseInt(params.round, 10);
    const rounds = listRoundsWithGames(db, tournament.id);
    const round = rounds.find((r) => r.roundNumber === roundNumber);
    if (!round) {
      throw error(404, `Round ${params.round} not found`);
    }
    const players = listPlayers(db, tournament.id);
    return { tournament, round, players, origin: url.origin };
  } catch (err) {
    if (err instanceof ServiceError) {
      throw error(err.status, err.message);
    }
    throw err;
  }
};
