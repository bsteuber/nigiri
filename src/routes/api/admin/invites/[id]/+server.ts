import { json } from '@sveltejs/kit';
import { AuthError, revokeAdminInvite } from '../../../../../server/auth.ts';
import { getDb } from '../../../../../server/db.ts';
import { handleApiError } from '../../../../../server/http.ts';
import type { RequestHandler } from './$types';

export const DELETE: RequestHandler = ({ params, locals }) => {
  try {
    if (!locals.user) {
      throw new AuthError(401, 'unauthorized', 'Authentication required');
    }
    if (!locals.user.isAdmin) {
      throw new AuthError(403, 'forbidden', 'Admin privileges required');
    }
    const revoked = revokeAdminInvite(getDb(), params.id);
    if (!revoked) {
      throw new AuthError(404, 'invite_not_found', 'Pending invite not found');
    }
    return json({ ok: true, id: params.id });
  } catch (err) {
    return handleApiError(err);
  }
};
