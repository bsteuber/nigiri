import { json } from '@sveltejs/kit';
import {
  loginWithPassword,
  normalizeEmail,
  serializeSessionCookie,
} from '../../../../server/auth.ts';
import { getDb } from '../../../../server/db.ts';
import { handleApiError, isSecureRequest, readJsonBody } from '../../../../server/http.ts';
import type { RequestHandler } from './$types';

const RATE_WINDOW_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS_PER_KEY = 10;
const MAX_CONCURRENT_VERIFIES = 4;

const attemptsByKey = new Map<string, number[]>();
let activeVerifies = 0;

function checkAndRecordRateLimit(key: string): boolean {
  const now = Date.now();
  const cutoff = now - RATE_WINDOW_MS;
  const arr = (attemptsByKey.get(key) ?? []).filter((ts) => ts > cutoff);
  if (arr.length >= MAX_ATTEMPTS_PER_KEY) {
    attemptsByKey.set(key, arr);
    return false;
  }
  arr.push(now);
  attemptsByKey.set(key, arr);
  if (attemptsByKey.size > 2000) {
    for (const [k, v] of attemptsByKey) {
      if (v.every((ts) => ts <= cutoff)) attemptsByKey.delete(k);
    }
  }
  return true;
}

export const POST: RequestHandler = async ({ request, url, getClientAddress }) => {
  try {
    const body = await readJsonBody<{ email?: string; password?: string }>(request);
    const email = normalizeEmail(String(body.email ?? ''));
    const password = String(body.password ?? '');

    let clientIp = 'unknown';
    try {
      clientIp = getClientAddress();
    } catch {
      // fallback in non-socket environments
    }

    if (
      !checkAndRecordRateLimit(`ip:${clientIp}`) ||
      (email && !checkAndRecordRateLimit(`email:${email}`))
    ) {
      return json(
        { error: 'rate_limited', message: 'Too many login attempts. Please wait a few minutes.' },
        { status: 429 },
      );
    }

    if (activeVerifies >= MAX_CONCURRENT_VERIFIES) {
      return json(
        { error: 'server_busy', message: 'Authentication server is busy. Please retry shortly.' },
        { status: 503 },
      );
    }

    activeVerifies++;
    let res;
    try {
      const db = getDb();
      res = await loginWithPassword(db, email, password);
    } finally {
      activeVerifies--;
    }

    if (!res) {
      return json(
        { error: 'invalid_credentials', message: 'Invalid email or password' },
        { status: 401 },
      );
    }
    const secure = isSecureRequest(request, url);
    return json(
      { user: res.user },
      {
        headers: {
          'Set-Cookie': serializeSessionCookie(res.sessionToken, secure),
        },
      },
    );
  } catch (err) {
    return handleApiError(err);
  }
};
