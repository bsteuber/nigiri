import { json } from '@sveltejs/kit';
import type { PresetId, TournamentConfig } from '../../../engine/types.ts';
import { getDb } from '../../../server/db.ts';
import { handleApiError, readJsonBody } from '../../../server/http.ts';
import {
  createTournament,
  listTournamentsForUser,
  ServiceError,
} from '../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ locals }) => {
  if (!locals.user) {
    return json({ error: 'unauthorized', message: 'Authentication required' }, { status: 401 });
  }
  const tournaments = listTournamentsForUser(getDb(), locals.user);
  return json({ tournaments });
};

export const POST: RequestHandler = async ({ request, locals }) => {
  try {
    if (!locals.user) {
      throw new ServiceError(401, 'unauthorized', 'Authentication required');
    }
    const body = await readJsonBody<{
      name?: string;
      slug?: string;
      preset?: PresetId;
      location?: string;
      country?: string;
      startDate?: string;
      endDate?: string;
      totalRounds?: number;
      configOverrides?: Partial<TournamentConfig>;
    }>(request);

    const tournament = createTournament(getDb(), locals.user, {
      name: String(body.name ?? ''),
      slug: body.slug ? String(body.slug) : undefined,
      preset: body.preset,
      location: body.location !== undefined ? String(body.location) : undefined,
      country: body.country !== undefined ? String(body.country) : undefined,
      startDate: body.startDate !== undefined ? String(body.startDate) : undefined,
      endDate: body.endDate !== undefined ? String(body.endDate) : undefined,
      totalRounds: body.totalRounds !== undefined ? Number(body.totalRounds) : undefined,
      configOverrides: body.configOverrides,
    });
    return json({ tournament }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
};
