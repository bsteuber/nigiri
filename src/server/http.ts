import { json } from '@sveltejs/kit';
import { AuthError } from './auth.ts';
import { ServiceError } from './tournaments.ts';

function normalizeOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withoutTrailingSlash = trimmed.replace(/\/+$/, '');
  if (!/^https?:\/\/[^/?#]+$/i.test(withoutTrailingSlash)) return null;
  try {
    const parsed = new URL(withoutTrailingSlash);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username !== '' || parsed.password !== '') return null;
    if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function parseAllowedOrigins(
  env: Record<string, string | undefined> = process.env,
): Set<string> | null {
  if (env.ALLOWED_ORIGINS !== undefined) {
    const multi = env.ALLOWED_ORIGINS.trim();
    if (!multi) {
      throw new Error('ALLOWED_ORIGINS is set but empty');
    }
    const set = new Set<string>();
    for (const rawPart of multi.split(',')) {
      const part = rawPart.trim();
      if (!part) {
        throw new Error(`Empty entry in ALLOWED_ORIGINS: ${JSON.stringify(env.ALLOWED_ORIGINS)}`);
      }
      const normalized = normalizeOrigin(part);
      if (!normalized) {
        throw new Error(`Invalid origin in ALLOWED_ORIGINS: ${JSON.stringify(part)}`);
      }
      set.add(normalized);
    }
    return set;
  }
  if (env.ORIGIN !== undefined) {
    const single = env.ORIGIN.trim();
    if (!single) {
      throw new Error('ORIGIN is set but empty');
    }
    const normalized = normalizeOrigin(single);
    if (!normalized) {
      throw new Error(`Invalid ORIGIN configuration: ${JSON.stringify(single)}`);
    }
    return new Set([normalized]);
  }
  return null;
}

export function resolveEffectiveOrigin(
  request: Request,
  url: URL,
  env: Record<string, string | undefined> = process.env,
): string {
  if (env.TRUST_PROXY === '1') {
    const fwdProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    const fwdHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
    if ((fwdProto === 'http' || fwdProto === 'https') && fwdHost) {
      const normalized = normalizeOrigin(`${fwdProto}://${fwdHost}`);
      if (normalized) return normalized;
    }
  }
  return url.origin;
}

export function getInviteBaseOrigin(
  request: Request,
  url: URL,
  env: Record<string, string | undefined> = process.env,
): string {
  const effective = resolveEffectiveOrigin(request, url, env);
  const allowed = parseAllowedOrigins(env);
  if (!allowed) return effective;
  if (allowed.has(effective)) return effective;
  return allowed.values().next().value ?? effective;
}

export function isSameOriginMutation(
  request: Request,
  url: URL,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const allowed = parseAllowedOrigins(env);
  const hasMultiOrigin = Boolean(env.ALLOWED_ORIGINS?.trim());
  const effectiveOrigin = resolveEffectiveOrigin(request, url, env);
  const originHeader = request.headers.get('origin');

  if (originHeader !== null) {
    const normalizedHeader = normalizeOrigin(originHeader);
    if (!normalizedHeader) return false;
    if (allowed) {
      if (!allowed.has(normalizedHeader)) return false;
      if (hasMultiOrigin && normalizedHeader !== effectiveOrigin) return false;
      return true;
    }
    return normalizedHeader === effectiveOrigin;
  }

  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return false;
  }
  if (hasMultiOrigin && allowed && !allowed.has(effectiveOrigin)) {
    return false;
  }
  return true;
}

export function isSecureRequest(
  request: Request,
  url: URL,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const effective = resolveEffectiveOrigin(request, url, env);
  const allowed = parseAllowedOrigins(env);
  if (allowed) {
    if (
      effective.startsWith('http://127.0.0.1') ||
      effective.startsWith('http://localhost')
    ) {
      if (allowed.has(effective)) return false;
    }
    let allHttps = true;
    for (const o of allowed) {
      if (!o.startsWith('https://')) {
        allHttps = false;
        break;
      }
    }
    if (allHttps) return true;
  }
  if (effective.startsWith('https://') || url.protocol === 'https:') return true;
  if (
    effective.startsWith('http://127.0.0.1') ||
    effective.startsWith('http://localhost')
  ) {
    return false;
  }
  return env.NODE_ENV === 'production';
}

export async function readJsonBody<T = Record<string, unknown>>(request: Request): Promise<T> {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  if (!contentType.includes('application/json')) {
    throw new ServiceError(415, 'unsupported_media_type', 'Expected Content-Type: application/json');
  }
  try {
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new ServiceError(400, 'invalid_json', 'Expected JSON object request body');
    }
    return body as T;
  } catch (e) {
    if (e instanceof ServiceError) throw e;
    throw new ServiceError(400, 'invalid_json', 'Invalid JSON request body');
  }
}

const INVITE_PATH_TOKEN_RE = /(\/(?:api\/auth\/)?(?:invite|reset-password)\/)[^/?#\s'"<>]+/gi;
const INVITE_QUERY_TOKEN_RE =
  /([?&](?:t|%74)(?:o|%6f)(?:k|%6b)(?:e|%65)(?:n|%6e)=)[^&#\s'"<>]+/gi;

export function redactInviteSecrets(value: string): string {
  return value
    .replace(INVITE_PATH_TOKEN_RE, '$1REDACTED')
    .replace(INVITE_QUERY_TOKEN_RE, '$1REDACTED');
}

export function formatRedactedError(err: unknown, depth = 0): string {
  if (err instanceof Error) {
    const base = err.stack || `${err.name}: ${err.message}`;
    const cause =
      depth < 3 && 'cause' in err && err.cause !== undefined
        ? `\nCaused by: ${formatRedactedError(err.cause, depth + 1)}`
        : '';
    return redactInviteSecrets(`${base}${cause}`);
  }
  if (typeof err === 'string') {
    return redactInviteSecrets(err);
  }
  try {
    return redactInviteSecrets(JSON.stringify(err));
  } catch {
    return redactInviteSecrets(String(err));
  }
}

export function handleApiError(err: unknown): Response {
  if (err instanceof ServiceError) {
    return json(
      {
        error: err.code,
        message: err.message,
        ...(err.details ?? {}),
      },
      { status: err.status },
    );
  }
  if (err instanceof AuthError) {
    return json(
      {
        error: err.code,
        message: err.message,
      },
      { status: err.status },
    );
  }
  console.error('[nigiri api error]', formatRedactedError(err));
  return json(
    {
      error: 'internal_error',
      message: 'Internal server error',
    },
    { status: 500 },
  );
}
