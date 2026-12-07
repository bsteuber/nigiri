import { error } from '@sveltejs/kit';
import { getDb } from '../../../../../../server/db.ts';
import { getPublicTournamentState } from '../../../../../../server/public.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ params, url }) => {
  const pub = getPublicTournamentState(getDb(), params.slug);
  if (!pub) {
    throw error(404, 'Tournament not found');
  }
  const roundNumber = Number.parseInt(params.round, 10);
  const round = pub.rounds.find((r) => r.roundNumber === roundNumber);
  if (!round) {
    throw error(404, `Round ${params.round} not found`);
  }
  return { pub, round, origin: url.origin };
};
