import { error, redirect } from '@sveltejs/kit';
import { resolveEffectiveConfig } from '../../../../../engine/macmahon.ts';
import { computeStandings } from '../../../../../engine/scoring.ts';
import { getDb } from '../../../../../server/db.ts';
import {
  listPlayers,
  listRoundsWithGames,
  requireTournamentAccess,
  ServiceError,
} from '../../../../../server/tournaments.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ params, url, locals }) => {
  if (!locals.user) {
    throw redirect(302, '/login');
  }
  const db = getDb();
  try {
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    const players = listPlayers(db, tournament.id).filter((p) => p.status === 'final');
    const allRounds = listRoundsWithGames(db, tournament.id);
    const includeDraft = url.searchParams.get('includeDraft') === '1';
    const selectedRounds = includeDraft
      ? allRounds
      : allRounds.filter((r) => r.status === 'published');
    const hasDraftIncluded = includeDraft && allRounds.some((r) => r.status === 'draft');
    const roundCount = selectedRounds.reduce((m, r) => Math.max(m, r.roundNumber), 0);
    const games = selectedRounds.flatMap((r) => r.games);
    const effectiveConfig = resolveEffectiveConfig(players, tournament.config, roundCount);
    const standings = computeStandings(players, games, effectiveConfig, roundCount);
    return { tournament, standings, roundCount, hasDraftIncluded, origin: url.origin };
  } catch (err) {
    if (err instanceof ServiceError) {
      throw error(err.status, err.message);
    }
    throw err;
  }
};
