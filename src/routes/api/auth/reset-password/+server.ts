import { json } from '@sveltejs/kit';
import {
  AuthError,
  getPasswordResetByToken,
  redeemPasswordReset,
  serializeSessionCookie,
} from '../../../../server/auth.ts';
import { getDb } from '../../../../server/db.ts';
import { handleApiError, isSecureRequest, readJsonBody } from '../../../../server/http.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ url }) => {
  try {
    const token = url.searchParams.get('token')?.trim() ?? '';
    const reset = token ? getPasswordResetByToken(getDb(), token) : null;
    if (!reset) {
      return json(
        {
          error: 'invalid_reset',
          message: 'Password reset link is invalid, expired, or already used',
        },
        { status: 404 },
      );
    }
    return json({ reset });
  } catch (err) {
    return handleApiError(err);
  }
};

export const POST: RequestHandler = async ({ request, url }) => {
  try {
    const body = await readJsonBody<{ token?: unknown; password?: unknown }>(request);
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (!token) {
      throw new AuthError(400, 'invalid_reset', 'Reset token is required');
    }
    if (typeof body.password !== 'string') {
      throw new AuthError(400, 'weak_password', 'Password is required');
    }

    const result = await redeemPasswordReset(getDb(), token, body.password);
    const secure = isSecureRequest(request, url);
    return json(
      { user: result.user },
      {
        status: 200,
        headers: {
          'Set-Cookie': serializeSessionCookie(result.sessionToken, secure),
        },
      },
    );
  } catch (err) {
    return handleApiError(err);
  }
};
