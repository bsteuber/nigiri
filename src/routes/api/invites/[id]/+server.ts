import { json } from '@sveltejs/kit';
import { AuthError, revokeSignupInvite } from '../../../../server/auth.ts';
import { getDb } from '../../../../server/db.ts';
import { handleApiError } from '../../../../server/http.ts';
import type { RequestHandler } from './$types';

export const DELETE: RequestHandler = ({ params, locals }) => {
  try {
    if (!locals.user) {
      throw new AuthError(401, 'unauthorized', 'Authentication required');
    }
    const revoked = revokeSignupInvite(getDb(), params.id, locals.user.id);
    if (!revoked) {
      throw new AuthError(404, 'invite_not_found', 'Pending invite not found');
    }
    return json({ ok: true, id: params.id });
  } catch (err) {
    return handleApiError(err);
  }
};
