import { error } from '@sveltejs/kit';
import { getDb } from '../../../../../server/db.ts';
import { getPublicTournamentState } from '../../../../../server/public.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ params, url }) => {
  const pub = getPublicTournamentState(getDb(), params.slug);
  if (!pub) {
    throw error(404, 'Tournament not found');
  }
  return { pub, origin: url.origin };
};
