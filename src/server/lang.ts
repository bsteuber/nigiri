import type { Lang } from '../lib/i18n.ts';

function parseLangTag(raw: string | null | undefined): Lang | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === 'de' || v === 'en') return v;
  return null;
}

/**
 * Parse HTTP Accept-Language header by q-weight priority and return the highest-ranked
 * supported language (`de` or `en`), or null if neither is requested.
 */
export function parseAcceptLanguage(header: string | null | undefined): Lang | null {
  if (!header) return null;
  const candidates: Array<{ lang: Lang; q: number; order: number }> = [];
  const parts = header.split(',');

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!.trim();
    if (!part) continue;
    const segments = part.split(';');
    const tag = segments[0]!.trim().toLowerCase();
    const primary = tag.split('-')[0];
    if (primary !== 'de' && primary !== 'en') continue;

    let q = 1;
    let validQ = true;
    for (let j = 1; j < segments.length; j++) {
      const param = segments[j]!.trim().toLowerCase();
      if (param.startsWith('q=')) {
        const parsed = Number.parseFloat(param.slice(2));
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
          validQ = false;
        } else {
          q = parsed;
        }
      }
    }
    if (!validQ || q <= 0) continue;
    candidates.push({ lang: primary, q, order: i });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => (b.q !== a.q ? b.q - a.q : a.order - b.order));
  return candidates[0]!.lang;
}

/**
 * Domain default used only when neither an explicit preference nor Accept-Language chooses de/en.
 */
export function defaultLangForHost(hostHeader: string | null | undefined): Lang {
  if (!hostHeader) return 'en';
  const firstHost = hostHeader.split(',')[0]!.trim().toLowerCase();
  const hostname = firstHost.replace(/:\d+$/, '').replace(/\.$/, '');
  if (hostname === 'de' || hostname.endsWith('.de')) return 'de';
  return 'en';
}

export interface DetectLangInput {
  queryLang?: string | null;
  cookieLang?: string | null;
  acceptLanguage?: string | null;
  host?: string | null;
}

/**
 * Language precedence:
 * 1. Explicit `?lang=` query override
 * 2. Explicit `nigiri_lang` cookie (user's manual toggle)
 * 3. Browser `Accept-Language` header (works across embeds too)
 * 4. Hostname fallback (`*.de` -> `de`, otherwise `en`)
 */
export function detectLang(input: DetectLangInput): Lang {
  return (
    parseLangTag(input.queryLang) ??
    parseLangTag(input.cookieLang) ??
    parseAcceptLanguage(input.acceptLanguage) ??
    defaultLangForHost(input.host)
  );
}
