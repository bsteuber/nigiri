import { json } from '@sveltejs/kit';
import { getDb } from '../../../../../server/db.ts';
import { handleApiError, readJsonBody } from '../../../../../server/http.ts';
import { generateDraftRound } from '../../../../../server/rounds.ts';
import { requireTournamentAccess } from '../../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ params, request, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    const body = await readJsonBody<{
      manualByePlayerId?: string;
      randomSeed?: number;
      allowIncompletePriorRounds?: boolean;
    }>(request).catch(() => ({
      manualByePlayerId: undefined,
      randomSeed: undefined,
      allowIncompletePriorRounds: undefined,
    }));

    const round = generateDraftRound(db, tournament, locals.user!, {
      manualByePlayerId: body.manualByePlayerId ? String(body.manualByePlayerId) : undefined,
      randomSeed: body.randomSeed !== undefined ? Number(body.randomSeed) : undefined,
      allowIncompletePriorRounds: body.allowIncompletePriorRounds === true,
    });
    return json({ round }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
};
