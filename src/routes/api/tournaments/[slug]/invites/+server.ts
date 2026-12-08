import { json } from '@sveltejs/kit';
import { AuthError, createInvite, listPendingCoTdInvites } from '../../../../../server/auth.ts';
import { getDb, logAudit } from '../../../../../server/db.ts';
import { getInviteBaseOrigin, handleApiError, readJsonBody } from '../../../../../server/http.ts';
import { requireTournamentOwner } from '../../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ params, locals }) => {
  try {
    const db = getDb();
    const tournament = requireTournamentOwner(db, params.slug, locals.user);
    return json({ invites: listPendingCoTdInvites(db, tournament.id) });
  } catch (err) {
    return handleApiError(err);
  }
};

export const POST: RequestHandler = async ({ params, request, url, locals }) => {
  try {
    const db = getDb();
    requireTournamentOwner(db, params.slug, locals.user);
    const body = await readJsonBody<{ email?: unknown; expiresInDays?: unknown }>(request);

    if (body.email !== undefined && body.email !== null && typeof body.email !== 'string') {
      throw new AuthError(400, 'invalid_email', 'Email must be a string');
    }
    let expiresInDays = 7;
    if (body.expiresInDays !== undefined && body.expiresInDays !== null) {
      if (typeof body.expiresInDays !== 'number') {
        throw new AuthError(400, 'invalid_expiry', 'expiresInDays must be an integer');
      }
      expiresInDays = body.expiresInDays;
    }

    const email = typeof body.email === 'string' && body.email.trim() ? body.email.trim() : null;

    // Atomically re-check owner role after reading request body and create the invite
    const createTx = db.transaction(() => {
      const tournament = requireTournamentOwner(db, params.slug, locals.user);
      const invite = createInvite(db, {
        kind: 'co_td',
        tournamentId: tournament.id,
        email,
        createdBy: locals.user!.id,
        expiresInDays,
      });
      logAudit(db, tournament.id, locals.user!.id, 'co_td_invite_created', {
        inviteId: invite.id,
        email,
        expiresAt: invite.expiresAt,
      });
      return invite;
    });
    const invite = createTx.immediate();

    const origin = getInviteBaseOrigin(request, url);
    return json(
      {
        id: invite.id,
        inviteUrl: `${origin}/invite?token=${encodeURIComponent(invite.token)}`,
        token: invite.token,
        email: email ? email.toLowerCase() : null,
        expiresAt: invite.expiresAt,
      },
      { status: 201 },
    );
  } catch (err) {
    return handleApiError(err);
  }
};
