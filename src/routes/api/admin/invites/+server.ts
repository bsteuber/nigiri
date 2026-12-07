import { json } from '@sveltejs/kit';
import { AuthError, createInvite, listPendingAdminInvites } from '../../../../server/auth.ts';
import { getDb } from '../../../../server/db.ts';
import { getInviteBaseOrigin, handleApiError, readJsonBody } from '../../../../server/http.ts';
import type { RequestHandler } from './$types';

function requireAdmin(user: App.Locals['user']): NonNullable<App.Locals['user']> {
  if (!user) {
    throw new AuthError(401, 'unauthorized', 'Authentication required');
  }
  if (!user.isAdmin) {
    throw new AuthError(403, 'forbidden', 'Admin privileges required');
  }
  return user;
}

export const GET: RequestHandler = ({ locals }) => {
  try {
    requireAdmin(locals.user);
    return json({ invites: listPendingAdminInvites(getDb()) });
  } catch (err) {
    return handleApiError(err);
  }
};

export const POST: RequestHandler = async ({ request, url, locals }) => {
  try {
    const admin = requireAdmin(locals.user);
    const body = await readJsonBody<{
      email?: unknown;
      grantAdmin?: unknown;
      expiresInDays?: unknown;
    }>(request);

    if (body.email !== undefined && body.email !== null && typeof body.email !== 'string') {
      throw new AuthError(400, 'invalid_email', 'Email must be a string');
    }
    if (body.grantAdmin !== undefined && typeof body.grantAdmin !== 'boolean') {
      throw new AuthError(400, 'invalid_grant_admin', 'grantAdmin must be a boolean');
    }
    let expiresInDays = 14;
    if (body.expiresInDays !== undefined && body.expiresInDays !== null) {
      if (typeof body.expiresInDays !== 'number') {
        throw new AuthError(400, 'invalid_expiry', 'expiresInDays must be an integer');
      }
      expiresInDays = body.expiresInDays;
    }

    const email = typeof body.email === 'string' && body.email.trim() ? body.email.trim() : null;
    const grantAdmin = body.grantAdmin === true;

    const db = getDb();
    const invite = createInvite(db, {
      kind: 'admin',
      email,
      grantAdmin,
      createdBy: admin.id,
      expiresInDays,
    });

    const origin = getInviteBaseOrigin(request, url);
    return json(
      {
        id: invite.id,
        inviteUrl: `${origin}/invite?token=${encodeURIComponent(invite.token)}`,
        email: email ? email.toLowerCase() : null,
        grantAdmin,
        expiresAt: invite.expiresAt,
      },
      { status: 201 },
    );
  } catch (err) {
    return handleApiError(err);
  }
};
