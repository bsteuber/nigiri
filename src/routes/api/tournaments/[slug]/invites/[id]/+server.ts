import { json } from '@sveltejs/kit';
import { AuthError, revokeCoTdInvite } from '../../../../../../server/auth.ts';
import { getDb, logAudit } from '../../../../../../server/db.ts';
import { handleApiError } from '../../../../../../server/http.ts';
import { requireTournamentOwner } from '../../../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const DELETE: RequestHandler = ({ params, locals }) => {
  try {
    const db = getDb();
    const revokeTx = db.transaction(() => {
      const tournament = requireTournamentOwner(db, params.slug, locals.user);
      const revoked = revokeCoTdInvite(db, tournament.id, params.id);
      if (!revoked) {
        throw new AuthError(404, 'invite_not_found', 'Pending invite not found');
      }
      logAudit(db, tournament.id, locals.user!.id, 'co_td_invite_revoked', {
        inviteId: params.id,
      });
    });
    revokeTx.immediate();
    return json({ ok: true, id: params.id });
  } catch (err) {
    return handleApiError(err);
  }
};
