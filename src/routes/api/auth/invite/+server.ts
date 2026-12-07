import { json } from '@sveltejs/kit';
import {
  AuthError,
  getInviteByToken,
  redeemCoTdInviteForExistingUser,
  redeemInviteNewUser,
  serializeSessionCookie,
} from '../../../../server/auth.ts';
import { getDb } from '../../../../server/db.ts';
import { handleApiError, isSecureRequest, readJsonBody } from '../../../../server/http.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ url }) => {
  try {
    const token = url.searchParams.get('token')?.trim() ?? '';
    const invite = token ? getInviteByToken(getDb(), token) : null;
    if (!invite) {
      return json(
        { error: 'invalid_invite', message: 'Invite link is invalid, expired, or already used' },
        { status: 404 },
      );
    }
    return json({ invite });
  } catch (err) {
    return handleApiError(err);
  }
};

export const POST: RequestHandler = async ({ request, url, locals }) => {
  try {
    const db = getDb();
    const body = await readJsonBody<{
      token?: unknown;
      mode?: 'existing' | 'register';
      email?: string;
      name?: string;
      password?: string;
    }>(request);

    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (!token) {
      throw new AuthError(400, 'invalid_invite', 'Invite token is required');
    }

    if (body.mode === 'existing' && locals.user) {
      const result = redeemCoTdInviteForExistingUser(db, token, locals.user);
      return json({ user: locals.user, tournamentSlug: result.tournamentSlug });
    }

    const result = await redeemInviteNewUser(db, token, {
      email: String(body.email ?? ''),
      name: String(body.name ?? ''),
      password: String(body.password ?? ''),
    });
    const secure = isSecureRequest(request, url);
    return json(
      { user: result.user, tournamentSlug: result.tournamentSlug },
      {
        status: 201,
        headers: {
          'Set-Cookie': serializeSessionCookie(result.sessionToken, secure),
        },
      },
    );
  } catch (err) {
    return handleApiError(err);
  }
};
