import { json } from '@sveltejs/kit';
import { getDb } from '../../../../server/db.ts';
import { getPublicTournamentState } from '../../../../server/public.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ params }) => {
  const data = getPublicTournamentState(getDb(), params.slug);
  if (!data) {
    return json({ error: 'not_found', message: 'Tournament not found' }, { status: 404 });
  }
  return json(data, {
    headers: {
      'Cache-Control': 'no-store',
    },
  });
};
