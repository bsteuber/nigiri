import { json, type Handle, type HandleServerError } from '@sveltejs/kit';
import { getSessionUser, SESSION_COOKIE_NAME } from './server/auth.ts';
import { getDb } from './server/db.ts';
import {
  formatRedactedError,
  isSameOriginMutation,
  parseAllowedOrigins,
  redactInviteSecrets,
} from './server/http.ts';
import { detectLang } from './server/lang.ts';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const CO_TD_INVITE_PATH_RE = /^\/api\/tournaments\/[^/]+\/invites(?:\/|$)/;

function safeDecodePathname(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

function isApiRequest(routeId: string | null, pathname: string): boolean {
  if (routeId?.startsWith('/api/')) return true;
  return pathname.startsWith('/api/') || safeDecodePathname(pathname).startsWith('/api/');
}

function isInviteSensitiveRequest(routeId: string | null, pathname: string): boolean {
  if (
    routeId === '/invite' ||
    routeId === '/reset-password' ||
    routeId === '/api/auth/invite' ||
    routeId === '/api/auth/reset-password' ||
    routeId?.startsWith('/api/invites') ||
    routeId?.startsWith('/api/tournaments/[slug]/invites')
  ) {
    return true;
  }
  for (const candidate of [pathname, safeDecodePathname(pathname)]) {
    if (
      candidate === '/invite' ||
      candidate.startsWith('/invite/') ||
      candidate === '/reset-password' ||
      candidate.startsWith('/reset-password/') ||
      candidate === '/api/auth/invite' ||
      candidate.startsWith('/api/auth/invite/') ||
      candidate === '/api/auth/reset-password' ||
      candidate.startsWith('/api/auth/reset-password/') ||
      candidate === '/api/invites' ||
      candidate.startsWith('/api/invites/') ||
      CO_TD_INVITE_PATH_RE.test(candidate)
    ) {
      return true;
    }
  }
  return false;
}

// Fail fast at module load if ALLOWED_ORIGINS / ORIGIN is configured with invalid values.
parseAllowedOrigins();

export const handle: Handle = async ({ event, resolve }) => {
  const pathname = event.url.pathname;
  const routeId = event.route.id;

  if (
    isApiRequest(routeId, pathname) &&
    MUTATING_METHODS.has(event.request.method.toUpperCase())
  ) {
    if (!isSameOriginMutation(event.request, event.url)) {
      return json(
        { error: 'cross_site_forbidden', message: 'Cross-site mutation requests are forbidden' },
        { status: 403 },
      );
    }
  }

  // Let /api/health own its own DB probe so DB-open failures return structured 503 instead of 500.
  if (routeId === '/api/health') {
    event.locals.user = null;
    event.locals.lang = 'en';
  } else {
    const db = getDb();
    const token = event.cookies.get(SESSION_COOKIE_NAME);
    event.locals.user = getSessionUser(db, token);
    event.locals.lang = detectLang({
      queryLang: event.url.searchParams.get('lang'),
      cookieLang: event.cookies.get('nigiri_lang'),
      acceptLanguage: event.request.headers.get('accept-language'),
      host: event.request.headers.get('x-forwarded-host') || event.url.hostname,
    });
  }

  const response = await resolve(event, {
    transformPageChunk: ({ html }) => html.replace('%nigiri.lang%', event.locals.lang),
  });

  response.headers.set('X-Content-Type-Options', 'nosniff');

  // Protect invite bearer tokens from leaking via Referer headers or caches.
  if (isInviteSensitiveRequest(routeId, pathname)) {
    response.headers.set('Referrer-Policy', 'no-referrer');
    response.headers.set('Cache-Control', 'no-store');
  } else {
    response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  }

  // Allow /embed/* to be embedded in club websites via <iframe>; protect TD/auth pages.
  if (!routeId?.startsWith('/embed/')) {
    response.headers.set('X-Frame-Options', 'SAMEORIGIN');
  }

  return response;
};

export const handleError: HandleServerError = ({ error, event, status, message }) => {
  const safePath = redactInviteSecrets(event.url.pathname);
  const safeErr = formatRedactedError(error);
  console.error(`[nigiri error] ${event.request.method} ${safePath} (${status}): ${safeErr}`);
  return {
    message: status === 404 ? 'Not Found' : message || 'Internal Error',
  };
};
