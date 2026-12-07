import { json } from '@sveltejs/kit';
import { getDb } from '../../../server/db.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = () => {
  const timestamp = new Date().toISOString();
  try {
    const row = getDb()
      .query<{ value: string }, [string]>('SELECT value FROM meta WHERE key = ?')
      .get('schema_version');
    if (!row?.value) {
      return json({ ok: false, store: false, timestamp }, { status: 503 });
    }
    return json({ ok: true, store: true, timestamp });
  } catch {
    return json({ ok: false, store: false, timestamp }, { status: 503 });
  }
};
