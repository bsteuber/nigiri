import type { Lang } from './i18n.ts';

const EN_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

interface ParsedIsoDate {
  year: number;
  month: number;
  day: number;
}

export function parseIsoDate(raw: unknown): ParsedIsoDate | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Format numeric standing scores with locale-aware decimal separator
 * (comma in German, dot in English), omitting trailing `.0`.
 */
export function formatScore(n: number, lang: Lang): string {
  if (!Number.isFinite(n)) return '—';
  const rounded = Math.round(n * 10) / 10;
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  if (Number.isInteger(normalized)) return String(normalized);
  const fixed = normalized.toFixed(1);
  return lang === 'de' ? fixed.replace('.', ',') : fixed;
}

/**
 * Format a tournament start/end ISO date pair for German or English headers.
 * Examples:
 * - DE: `20.02.2027`, `20.–21.02.2027`, `30.01.–01.02.2027`, `31.12.2026–02.01.2027`
 * - EN: `20 Feb 2027`, `20–21 Feb 2027`, `30 Jan–1 Feb 2027`, `31 Dec 2026–2 Jan 2027`
 */
export function formatDateRange(
  startDate: unknown,
  endDate: unknown,
  lang: Lang,
): string {
  const sTrim = typeof startDate === 'string' ? startDate.trim() : '';
  const eTrim = typeof endDate === 'string' ? endDate.trim() : '';
  if (!sTrim && !eTrim) return '';

  const formatSingle = (raw: string): string => {
    const parsed = parseIsoDate(raw);
    if (!parsed) return raw;
    if (lang === 'de') {
      return `${pad2(parsed.day)}.${pad2(parsed.month)}.${parsed.year}`;
    }
    return `${parsed.day} ${EN_MONTHS[parsed.month - 1]} ${parsed.year}`;
  };

  if (!sTrim) return formatSingle(eTrim);
  if (!eTrim || eTrim === sTrim) return formatSingle(sTrim);

  const s = parseIsoDate(sTrim);
  const e = parseIsoDate(eTrim);

  if (!s || !e) {
    return `${formatSingle(sTrim)} – ${formatSingle(eTrim)}`;
  }

  if (lang === 'de') {
    if (s.year === e.year && s.month === e.month) {
      return `${pad2(s.day)}.–${pad2(e.day)}.${pad2(e.month)}.${e.year}`;
    }
    if (s.year === e.year) {
      return `${pad2(s.day)}.${pad2(s.month)}.–${pad2(e.day)}.${pad2(e.month)}.${e.year}`;
    }
    return `${pad2(s.day)}.${pad2(s.month)}.${s.year}–${pad2(e.day)}.${pad2(e.month)}.${e.year}`;
  }

  if (s.year === e.year && s.month === e.month) {
    return `${s.day}–${e.day} ${EN_MONTHS[e.month - 1]} ${e.year}`;
  }
  if (s.year === e.year) {
    return `${s.day} ${EN_MONTHS[s.month - 1]}–${e.day} ${EN_MONTHS[e.month - 1]} ${e.year}`;
  }
  return `${s.day} ${EN_MONTHS[s.month - 1]} ${s.year}–${e.day} ${EN_MONTHS[e.month - 1]} ${e.year}`;
}
