import { json } from '@sveltejs/kit';
import { getDb } from '../../../../../server/db.ts';
import { handleApiError, readJsonBody } from '../../../../../server/http.ts';
import {
  addPairConstraint,
  requireTournamentAccess,
} from '../../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ params, request, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    const body = await readJsonBody<{
      playerA?: string;
      playerB?: string;
      kind?: 'forbidden' | 'unwanted';
    }>(request);
    const constraint = addPairConstraint(
      db,
      tournament,
      locals.user!,
      String(body.playerA ?? ''),
      String(body.playerB ?? ''),
      body.kind === 'unwanted' ? 'unwanted' : 'forbidden',
    );
    return json({ constraint }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
};
