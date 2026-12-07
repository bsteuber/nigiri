import { json } from '@sveltejs/kit';
import {
  deleteSession,
  serializeClearSessionCookie,
  SESSION_COOKIE_NAME,
} from '../../../../server/auth.ts';
import { getDb } from '../../../../server/db.ts';
import { isSecureRequest } from '../../../../server/http.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = ({ cookies, request, url }) => {
  const token = cookies.get(SESSION_COOKIE_NAME);
  deleteSession(getDb(), token);
  const secure = isSecureRequest(request, url);
  return json(
    { ok: true },
    {
      headers: {
        'Set-Cookie': serializeClearSessionCookie(secure),
      },
    },
  );
};
