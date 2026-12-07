import { exportEgfH9 } from '../../../../../../engine/formats/egf.ts';
import { getDb } from '../../../../../../server/db.ts';
import { handleApiError } from '../../../../../../server/http.ts';
import {
  listPlayers,
  listRoundsWithGames,
  requireTournamentAccess,
  ServiceError,
} from '../../../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ params, url, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentAccess(db, params.slug, locals.user);
    const players = listPlayers(db, tournament.id).filter((p) => p.status === 'final');
    const publishedRounds = listRoundsWithGames(db, tournament.id).filter(
      (r) => r.status === 'published',
    );
    const maxPublished = publishedRounds.reduce((m, r) => Math.max(m, r.roundNumber), 0);

    const requestedParam = url.searchParams.get('throughRound');
    let throughRound = maxPublished;
    if (requestedParam !== null) {
      const requested = Number.parseInt(requestedParam, 10);
      if (!Number.isFinite(requested) || requested < 0 || requested > maxPublished) {
        throw new ServiceError(
          400,
          'unpublished_round',
          `Official EGD export only includes published rounds (1..${maxPublished}). Publish draft rounds first.`,
        );
      }
      throughRound = requested;
    }

    if (maxPublished === 0) {
      throw new ServiceError(
        400,
        'no_published_rounds',
        'No rounds have been published yet. Publish at least Round 1 before exporting an official EGD file.',
      );
    }

    const games = publishedRounds
      .filter((r) => r.roundNumber <= throughRound)
      .flatMap((r) => r.games);

    const incompleteCount = games.filter(
      (g) => g.blackId !== null && g.result === 'unknown',
    ).length;

    const dropUnplayed = url.searchParams.get('dropUnplayed') === '1';
    const exported = exportEgfH9(players, games, tournament.config, throughRound, {
      dropUnplayed,
    });

    return new Response(exported.content, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename="${exported.filename}"`,
        'Cache-Control': 'no-store',
        'X-Nigiri-Incomplete-Games': String(incompleteCount),
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
};
