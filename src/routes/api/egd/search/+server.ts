import { json } from '@sveltejs/kit';
import { getDb } from '../../../../server/db.ts';
import { searchEgdPlayers } from '../../../../server/egd.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ url, locals }) => {
  if (!locals.user) {
    return json({ error: 'unauthorized', message: 'Authentication required' }, { status: 401 });
  }
  const q = url.searchParams.get('q') ?? '';
  const limit = Number.parseInt(url.searchParams.get('limit') ?? '20', 10) || 20;
  const started = performance.now();
  const players = searchEgdPlayers(getDb(), q, limit);
  const elapsedMs = Math.round((performance.now() - started) * 100) / 100;
  return json({ players, elapsedMs });
};
