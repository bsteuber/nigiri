import { exportOpenGothaXml } from '../../../../../../engine/formats/opengotha.ts';
import { resolveEffectiveConfig } from '../../../../../../engine/macmahon.ts';
import { getDb } from '../../../../../../server/db.ts';
import { handleApiError } from '../../../../../../server/http.ts';
import {
  listPlayers,
  listRoundsWithGames,
  requireTournamentAccess,
} from '../../../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ params, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    const players = listPlayers(db, tournament.id);
    const rounds = listRoundsWithGames(db, tournament.id);
    const games = rounds.flatMap((r) => r.games);
    const effectiveConfig = resolveEffectiveConfig(players, tournament.config, rounds.length);

    const xml = exportOpenGothaXml(players, games, effectiveConfig);
    return new Response(xml, {
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Content-Disposition': `attachment; filename="${tournament.slug}.xml"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
};
