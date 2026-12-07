import type { Database } from 'bun:sqlite';
import { MAX_RANK, MIN_RANK, parseRank } from '../engine/rank.ts';
import { getMeta, nowIso, setMeta } from './db.ts';

export const EGD_ALLWORLD_URL =
  'https://www.europeangodatabase.eu/EGD/EGD_2_0/downloads/allworld_lp.html';
export const EGD_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_EGD_USER_AGENT =
  'Nigiri-Go-Tournament/0.1 (+https://github.com/bsteuber/nigiri)';

export function resolveEgdUserAgent(
  env: Record<string, string | undefined> = process.env,
): string {
  const configured = env.NIGIRI_EGD_USER_AGENT?.trim();
  return configured ? configured : DEFAULT_EGD_USER_AGENT;
}
export const EGD_RETRY_COOLDOWN_MS = 10 * 60 * 1000;

export interface EgdPlayerRecord {
  pin: string;
  lastName: string;
  firstName: string;
  country: string;
  club: string;
  grade: string;
  rank: number;
  gor: number;
  lastAppearance: string;
}

export interface EgdSyncStatus {
  playerCount: number;
  lastSyncAt: string | null;
  lastModified: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  isStale: boolean;
  syncing: boolean;
}

export interface EgdSyncResult {
  status: 'updated' | 'not_modified' | 'error';
  playerCount: number;
  lastSyncAt: string | null;
  error?: string;
}

export function normalizeEgdToken(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number.parseInt(n, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function cleanNamePart(part: string): string {
  const decoded = decodeHtmlEntities(part).trim();
  if (decoded === '_' || decoded === '-') return decoded;
  return decoded.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
}

const LINE_WITH_CLUB_RE =
  /^\s*(\d{8})\s+(.+?)\s+([A-Za-z]{2})\s+(\S+)\s+(\d{1,2}[kdpKDP])\s+\S+\s+(-?\d+)\s+\d+(?:\s+(\S+))?\s*$/;
const LINE_NO_CLUB_RE =
  /^\s*(\d{8})\s+(.+?)\s+([A-Za-z]{2})\s+(\d{1,2}[kdpKDP])\s+\S+\s+(-?\d+)\s+\d+(?:\s+(\S+))?\s*$/;

function parseEgdGradeToClampedRank(grade: string): number | null {
  try {
    return parseRank(grade);
  } catch {
    // EGD lists beginner grades below 30k (e.g. 31k..50k); preserve raw grade and clamp pairing rank to MIN_RANK
    const m = grade.trim().toLowerCase().match(/^(\d{1,2})([kdp])$/);
    if (!m) return null;
    const val = Number.parseInt(m[1]!, 10);
    const unit = m[2]!;
    if (unit === 'k' && val >= 1 && val <= 99) return Math.max(MIN_RANK, -val);
    if (unit === 'd' && val >= 1 && val <= 9) return val - 1;
    if (unit === 'p' && val >= 1 && val <= 9) return Math.min(MAX_RANK, 8 + val);
    return null;
  }
}

export interface EgdParseStats {
  records: EgdPlayerRecord[];
  pinLinesSeen: number;
  skippedPinLines: number;
}

/**
 * Parse the official EGD `allworld_lp.html` text into structured player records with coverage stats.
 */
export function parseEgdAllWorldHtmlWithStats(html: string): EgdParseStats {
  const records: EgdPlayerRecord[] = [];
  let pinLinesSeen = 0;
  let skippedPinLines = 0;
  const lines = html.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.length < 25) continue;
    const trimmedStart = line.trimStart();
    const firstCh = trimmedStart.charCodeAt(0);
    if (firstCh < 48 || firstCh > 57) continue;
    if (/^\d{8}\s/.test(trimmedStart)) {
      pinLinesSeen++;
    }

    let pin: string;
    let rawName: string;
    let country: string;
    let club: string;
    let grade: string;
    let gorStr: string;
    let lastApp: string;

    const m1 = LINE_WITH_CLUB_RE.exec(line);
    if (m1) {
      pin = m1[1]!;
      rawName = m1[2]!;
      country = m1[3]!.toUpperCase();
      club = m1[4]!;
      grade = m1[5]!.toLowerCase();
      gorStr = m1[6]!;
      lastApp = m1[7] ?? '';
    } else {
      const m2 = LINE_NO_CLUB_RE.exec(line);
      if (!m2) {
        if (/^\d{8}\s/.test(trimmedStart)) skippedPinLines++;
        continue;
      }
      pin = m2[1]!;
      rawName = m2[2]!;
      country = m2[3]!.toUpperCase();
      club = '';
      grade = m2[4]!.toLowerCase();
      gorStr = m2[5]!;
      lastApp = m2[6] ?? '';
    }

    const rank = parseEgdGradeToClampedRank(grade);
    if (rank === null) {
      skippedPinLines++;
      continue;
    }

    const gor = Number.parseInt(gorStr, 10);
    if (!Number.isFinite(gor)) {
      skippedPinLines++;
      continue;
    }

    const nameTokens = rawName.trim().split(/\s+/);
    const lastName = cleanNamePart(nameTokens[0] ?? '');
    const firstName = cleanNamePart(nameTokens.slice(1).join(' '));
    const cleanClub = club === 'XXXX' || club === '----' ? '' : club;

    records.push({
      pin,
      lastName,
      firstName,
      country,
      club: cleanClub,
      grade,
      rank,
      gor,
      lastAppearance: lastApp,
    });
  }

  return { records, pinLinesSeen, skippedPinLines };
}

/**
 * Parse the official EGD `allworld_lp.html` text into structured player records.
 */
export function parseEgdAllWorldHtml(html: string): EgdPlayerRecord[] {
  return parseEgdAllWorldHtmlWithStats(html).records;
}

/**
 * Replace all rows in `egd_players` and sync metadata atomically so concurrent searches never see partial data.
 */
export function replaceEgdPlayers(
  db: Database,
  records: ReadonlyArray<EgdPlayerRecord>,
  metaUpdate?: { lastSyncAt?: string; lastModified?: string | null; clearError?: boolean },
): number {
  const tx = db.transaction(() => {
    db.exec('DELETE FROM egd_players');
    const stmt = db.prepare(
      `INSERT OR REPLACE INTO egd_players
        (pin, last_name, first_name, norm_last, norm_first, country, club, grade, rank, gor, last_appearance)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of records) {
      stmt.run(
        r.pin,
        r.lastName,
        r.firstName,
        normalizeEgdToken(r.lastName),
        normalizeEgdToken(r.firstName),
        r.country,
        r.club,
        r.grade,
        r.rank,
        r.gor,
        r.lastAppearance,
      );
    }
    const countRow = db.query<{ c: number }, []>('SELECT COUNT(*) AS c FROM egd_players').get();
    const count = countRow?.c ?? 0;
    setMeta(db, 'egd_player_count', String(count));
    if (metaUpdate?.lastSyncAt) setMeta(db, 'egd_last_sync_at', metaUpdate.lastSyncAt);
    if (metaUpdate?.lastModified) setMeta(db, 'egd_last_modified', metaUpdate.lastModified);
    if (metaUpdate?.clearError) setMeta(db, 'egd_last_error', '');
    return count;
  });

  return tx();
}

const inflightRefreshes = new WeakMap<Database, Promise<EgdSyncResult>>();

export function getEgdStatus(db: Database, nowMs: number = Date.now()): EgdSyncStatus {
  const countStr = getMeta(db, 'egd_player_count');
  let playerCount = countStr ? Number.parseInt(countStr, 10) : Number.NaN;
  if (!Number.isFinite(playerCount)) {
    const row = db.query<{ c: number }, []>('SELECT COUNT(*) AS c FROM egd_players').get();
    playerCount = row?.c ?? 0;
  }
  const lastSyncAt = getMeta(db, 'egd_last_sync_at');
  const lastModified = getMeta(db, 'egd_last_modified');
  const lastAttemptAt = getMeta(db, 'egd_last_attempt_at');
  const lastError = getMeta(db, 'egd_last_error');
  const lastSyncMs = lastSyncAt ? Date.parse(lastSyncAt) : 0;
  const isStale = !lastSyncAt || !Number.isFinite(lastSyncMs) || nowMs - lastSyncMs > EGD_REFRESH_INTERVAL_MS;

  return {
    playerCount,
    lastSyncAt,
    lastModified,
    lastAttemptAt,
    lastError: lastError || null,
    isStale,
    syncing: inflightRefreshes.has(db),
  };
}

export async function refreshEgdMirror(
  db: Database,
  options: {
    fetchImpl?: typeof fetch;
    url?: string;
    force?: boolean;
    timeoutMs?: number;
  } = {},
): Promise<EgdSyncResult> {
  const existing = inflightRefreshes.get(db);
  if (existing) return existing;

  const task = (async (): Promise<EgdSyncResult> => {
    const fetchFn = options.fetchImpl ?? fetch;
    const url = options.url ?? EGD_ALLWORLD_URL;
    const attemptIso = nowIso();
    setMeta(db, 'egd_last_attempt_at', attemptIso);

    const headers: Record<string, string> = {
      'User-Agent': resolveEgdUserAgent(),
      'Accept-Encoding': 'gzip, deflate',
    };
    const statusBefore = getEgdStatus(db);
    if (statusBefore.lastModified && statusBefore.playerCount > 0 && !options.force) {
      headers['If-Modified-Since'] = statusBefore.lastModified;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 25_000);
    try {
      const res = await fetchFn(url, { headers, signal: controller.signal });
      if (res.status === 304) {
        const syncedAt = nowIso();
        setMeta(db, 'egd_last_sync_at', syncedAt);
        setMeta(db, 'egd_last_error', '');
        return {
          status: 'not_modified',
          playerCount: statusBefore.playerCount,
          lastSyncAt: syncedAt,
        };
      }
      if (!res.ok) {
        const err = `HTTP ${res.status} ${res.statusText}`;
        setMeta(db, 'egd_last_error', err);
        return {
          status: 'error',
          playerCount: statusBefore.playerCount,
          lastSyncAt: statusBefore.lastSyncAt,
          error: err,
        };
      }

      const text = await res.text();
      const { records: parsed, pinLinesSeen, skippedPinLines } = parseEgdAllWorldHtmlWithStats(text);
      if (parsed.length === 0 || (pinLinesSeen >= 20 && skippedPinLines / pinLinesSeen > 0.05)) {
        const err = `EGD parse coverage too low (${parsed.length}/${pinLinesSeen} parsed); keeping cached mirror`;
        setMeta(db, 'egd_last_error', err);
        return {
          status: 'error',
          playerCount: statusBefore.playerCount,
          lastSyncAt: statusBefore.lastSyncAt,
          error: err,
        };
      }

      const syncedAt = nowIso();
      const lm = res.headers.get('last-modified');
      const count = replaceEgdPlayers(db, parsed, {
        lastSyncAt: syncedAt,
        lastModified: lm,
        clearError: true,
      });

      return {
        status: 'updated',
        playerCount: count,
        lastSyncAt: syncedAt,
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      try {
        setMeta(db, 'egd_last_error', msg);
      } catch {
        // Ignore if database was closed during shutdown
      }
      return {
        status: 'error',
        playerCount: statusBefore.playerCount,
        lastSyncAt: statusBefore.lastSyncAt,
        error: msg,
      };
    } finally {
      clearTimeout(timeout);
      inflightRefreshes.delete(db);
    }
  })();

  inflightRefreshes.set(db, task);
  return task;
}

/**
 * Lazy 24h stale-while-revalidate trigger when a TD opens a tournament.
 * Returns the background refresh promise if started, or null if skipped.
 */
export function maybeTriggerEgdRefresh(
  db: Database,
  options: { fetchImpl?: typeof fetch; url?: string; nowMs?: number } = {},
): Promise<EgdSyncResult> | null {
  if (process.env.NIGIRI_DISABLE_AUTO_EGD === '1' && !options.fetchImpl) {
    return null;
  }
  const nowMs = options.nowMs ?? Date.now();
  const status = getEgdStatus(db, nowMs);
  if (!status.isStale || status.syncing) return null;

  if (status.lastAttemptAt) {
    const attemptMs = Date.parse(status.lastAttemptAt);
    if (Number.isFinite(attemptMs) && nowMs - attemptMs < EGD_RETRY_COOLDOWN_MS) {
      return null;
    }
  }

  return refreshEgdMirror(db, {
    fetchImpl: options.fetchImpl,
    url: options.url,
  });
}

interface EgdRow {
  pin: string;
  last_name: string;
  first_name: string;
  country: string;
  club: string;
  grade: string;
  rank: number;
  gor: number;
  last_appearance: string;
}

function mapRow(r: EgdRow): EgdPlayerRecord {
  return {
    pin: r.pin,
    lastName: r.last_name,
    firstName: r.first_name,
    country: r.country,
    club: r.club,
    grade: r.grade,
    rank: r.rank,
    gor: r.gor,
    lastAppearance: r.last_appearance,
  };
}

function upperPrefixBound(prefix: string): string {
  return `${prefix}\uffff`;
}

/**
 * Fast (<20ms) B-tree indexed search across local EGD mirror by PIN, surname, firstname, or both.
 */
export function searchEgdPlayers(db: Database, rawQuery: string, limit = 20): EgdPlayerRecord[] {
  const q = rawQuery.trim();
  if (!q) return [];
  const cap = Math.max(1, Math.min(50, limit));

  // Pure digit query -> PIN prefix search
  if (/^\d{2,8}$/.test(q)) {
    const rows = db
      .query<EgdRow, [string, string, number]>(
        `SELECT pin, last_name, first_name, country, club, grade, rank, gor, last_appearance
         FROM egd_players
         WHERE pin >= ? AND pin < ?
         ORDER BY pin ASC
         LIMIT ?`,
      )
      .all(q, upperPrefixBound(q), cap);
    return rows.map(mapRow);
  }

  const norm = normalizeEgdToken(q);
  if (!norm) return [];
  const tokens = norm.split(' ').filter(Boolean);

  if (tokens.length === 1) {
    const t = tokens[0]!;
    const hi = upperPrefixBound(t);
    const rows = db
      .query<EgdRow, [string, string, string, string, number]>(
        `SELECT * FROM (
           SELECT pin, last_name, first_name, country, club, grade, rank, gor, last_appearance
           FROM egd_players
           WHERE norm_last >= ? AND norm_last < ?
           UNION
           SELECT pin, last_name, first_name, country, club, grade, rank, gor, last_appearance
           FROM egd_players
           WHERE norm_first >= ? AND norm_first < ?
         )
         ORDER BY gor DESC
         LIMIT ?`,
      )
      .all(t, hi, t, hi, cap);
    return rows.map(mapRow);
  }

  const t1 = tokens[0]!;
  const t1Hi = upperPrefixBound(t1);
  const t2 = tokens.slice(1).join(' ');
  const t2Hi = upperPrefixBound(t2);
  const fullPrefix = norm;
  const fullHi = upperPrefixBound(fullPrefix);

  const rows = db
    .query<EgdRow, [string, string, string, string, string, string, string, string, string, string, number]>(
      `SELECT * FROM (
         SELECT pin, last_name, first_name, country, club, grade, rank, gor, last_appearance
         FROM egd_players
         WHERE norm_last >= ? AND norm_last < ? AND norm_first >= ? AND norm_first < ?
         UNION
         SELECT pin, last_name, first_name, country, club, grade, rank, gor, last_appearance
         FROM egd_players
         WHERE norm_first >= ? AND norm_first < ? AND norm_last >= ? AND norm_last < ?
         UNION
         SELECT pin, last_name, first_name, country, club, grade, rank, gor, last_appearance
         FROM egd_players
         WHERE norm_last >= ? AND norm_last < ?
       )
       ORDER BY gor DESC
       LIMIT ?`,
    )
    .all(t1, t1Hi, t2, t2Hi, t1, t1Hi, t2, t2Hi, fullPrefix, fullHi, cap);

  return rows.map(mapRow);
}

/**
 * Automatic high-confidence match against local EGD mirror for CSV/XML import.
 * Respects explicit 8-digit PINs (never falls through to name matching if a supplied PIN is missing),
 * and does not auto-assign when supplied country contradicts the matched EGD record.
 */
export function matchEgdPlayer(
  db: Database,
  candidate: {
    egdPin?: string;
    lastName: string;
    firstName: string;
    country?: string;
    club?: string;
    rank?: number;
  },
): EgdPlayerRecord | null {
  if (candidate.egdPin && /^\d{8}$/.test(candidate.egdPin)) {
    const exact = db
      .query<EgdRow, [string]>(
        `SELECT pin, last_name, first_name, country, club, grade, rank, gor, last_appearance
         FROM egd_players WHERE pin = ?`,
      )
      .get(candidate.egdPin);
    return exact ? mapRow(exact) : null;
  }

  const nl = normalizeEgdToken(candidate.lastName);
  const nf = normalizeEgdToken(candidate.firstName);
  if (!nl || !nf) return null;

  const rows = db
    .query<EgdRow, [string, string]>(
      `SELECT pin, last_name, first_name, country, club, grade, rank, gor, last_appearance
       FROM egd_players
       WHERE norm_last = ? AND norm_first = ?
       ORDER BY gor DESC`,
    )
    .all(nl, nf);

  if (rows.length === 0) return null;

  const targetCountry = (candidate.country ?? '').trim().toUpperCase();
  const targetClub = (candidate.club ?? '').trim().toLowerCase();

  if (rows.length === 1) {
    const only = rows[0]!;
    // Reject contradictory country evidence
    if (targetCountry && only.country && only.country.toUpperCase() !== 'XX' && only.country.toUpperCase() !== targetCountry) {
      return null;
    }
    return mapRow(only);
  }

  // Disambiguate multiple same-name players by country / club / rank proximity
  let filtered = rows;
  if (targetCountry) {
    const byCo = filtered.filter((r) => r.country.toUpperCase() === targetCountry);
    if (byCo.length === 1) return mapRow(byCo[0]!);
    if (byCo.length === 0) return null;
    filtered = byCo;
  }
  if (targetClub) {
    const byClub = filtered.filter((r) => r.club.toLowerCase() === targetClub);
    if (byClub.length === 1) return mapRow(byClub[0]!);
    if (byClub.length > 0) filtered = byClub;
  }
  if (candidate.rank !== undefined) {
    const byRank = filtered.filter((r) => Math.abs(r.rank - candidate.rank!) <= 3);
    if (byRank.length === 1) return mapRow(byRank[0]!);
  }
  return null;
}
