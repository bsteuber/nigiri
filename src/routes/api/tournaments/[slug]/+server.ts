import { json } from '@sveltejs/kit';
import type { PresetId, TournamentConfig } from '../../../../engine/types.ts';
import { getDb } from '../../../../server/db.ts';
import { maybeTriggerEgdRefresh } from '../../../../server/egd.ts';
import { handleApiError, readJsonBody } from '../../../../server/http.ts';
import {
  deleteTournament,
  getFullTdTournamentState,
  requireTournamentAccess,
  updateTournamentSettings,
} from '../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ params, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    // Lazy 24h stale-while-revalidate EGD mirror check when TD opens tournament
    maybeTriggerEgdRefresh(db);
    return json(getFullTdTournamentState(db, tournament, locals.user!), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return handleApiError(err);
  }
};

export const PATCH: RequestHandler = async ({ params, request, locals }) => {
  try {
    const db = getDb();
    requireTournamentAccess(db, params.slug, locals.user);
    const body = await readJsonBody<{
      name?: string;
      preset?: PresetId;
      applyPresetDefaults?: boolean;
      config?: Partial<TournamentConfig>;
    }>(request);
    // Re-read after awaiting request body so concurrent Round 1 freezes are observed
    const freshTournament = requireTournamentAccess(db, params.slug, locals.user);
    const updated = updateTournamentSettings(db, freshTournament, locals.user!, body);
    return json({ tournament: updated });
  } catch (err) {
    return handleApiError(err);
  }
};

export const DELETE: RequestHandler = ({ params, url, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    const confirmSlug = url.searchParams.get('confirmSlug') ?? undefined;
    deleteTournament(db, tournament, locals.user!, { confirmSlug });
    return json({ ok: true });
  } catch (err) {
    return handleApiError(err);
  }
};
