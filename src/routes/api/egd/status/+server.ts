import { json } from '@sveltejs/kit';
import { getDb } from '../../../../server/db.ts';
import { getEgdStatus } from '../../../../server/egd.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ locals }) => {
  if (!locals.user) {
    return json({ error: 'unauthorized', message: 'Authentication required' }, { status: 401 });
  }
  return json({ status: getEgdStatus(getDb()) });
};
