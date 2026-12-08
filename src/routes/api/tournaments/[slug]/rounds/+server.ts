import { json } from '@sveltejs/kit';
import type { IncompletePriorRoundInfo } from '../../../../../engine/types.ts';
import { getDb } from '../../../../../server/db.ts';
import { handleApiError, readJsonBody } from '../../../../../server/http.ts';
import { generateDraftRound } from '../../../../../server/rounds.ts';
import { requireTournamentAccess } from '../../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

function parseConfirmedIncompleteRounds(raw: unknown): IncompletePriorRoundInfo[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const parsed: IncompletePriorRoundInfo[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const roundNumber = Number(r.roundNumber);
    const openCount = Number(r.openCount);
    if (!Number.isInteger(roundNumber) || roundNumber < 1) continue;
    if (!Number.isInteger(openCount) || openCount < 0) continue;
    const tables = Array.isArray(r.tables)
      ? r.tables.map(Number).filter((t) => Number.isInteger(t) && t > 0)
      : undefined;
    parsed.push({
      roundNumber,
      openCount,
      ...(tables && tables.length > 0 ? { tables } : {}),
    });
  }
  return parsed;
}

export const POST: RequestHandler = async ({ params, request, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    const body = await readJsonBody<{
      manualByePlayerId?: string;
      randomSeed?: number;
      expectedRoundNumber?: number;
      allowIncompletePriorRounds?: boolean;
      confirmedIncompleteRounds?: unknown;
    }>(request).catch(() => ({
      manualByePlayerId: undefined,
      randomSeed: undefined,
      expectedRoundNumber: undefined,
      allowIncompletePriorRounds: undefined,
      confirmedIncompleteRounds: undefined,
    }));

    const expectedRoundNumber =
      body.expectedRoundNumber !== undefined && Number.isInteger(Number(body.expectedRoundNumber))
        ? Number(body.expectedRoundNumber)
        : undefined;

    const round = generateDraftRound(db, tournament, locals.user!, {
      manualByePlayerId: body.manualByePlayerId ? String(body.manualByePlayerId) : undefined,
      randomSeed: body.randomSeed !== undefined ? Number(body.randomSeed) : undefined,
      expectedRoundNumber,
      allowIncompletePriorRounds: body.allowIncompletePriorRounds === true,
      confirmedIncompleteRounds: parseConfirmedIncompleteRounds(body.confirmedIncompleteRounds),
    });
    return json({ round }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
};
