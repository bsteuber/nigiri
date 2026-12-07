import { json } from '@sveltejs/kit';
import { getDb } from '../../../../server/db.ts';
import { getEgdStatus, refreshEgdMirror } from '../../../../server/egd.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ locals, url }) => {
  if (!locals.user) {
    return json({ error: 'unauthorized', message: 'Authentication required' }, { status: 401 });
  }
  const force = url.searchParams.get('force') === '1';
  const db = getDb();
  const result = await refreshEgdMirror(db, { force });
  return json({ result, status: getEgdStatus(db) });
};
