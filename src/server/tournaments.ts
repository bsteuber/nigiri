import type { Database } from 'bun:sqlite';
import { importPlayersCsv } from '../engine/formats/csv.ts';
import { importOpenGothaXml } from '../engine/formats/opengotha.ts';
import { resolveEffectiveConfig } from '../engine/macmahon.ts';
import { createTournamentConfig } from '../engine/presets.ts';
import { MAX_RANK, MIN_RANK, rankToRating } from '../engine/rank.ts';
import { computeStandings, validatePlacementCriteria } from '../engine/scoring.ts';
import type {
  Game,
  GameResult,
  PairConstraint,
  PairingWarning,
  Player,
  PresetId,
  RegistrationStatus,
  StandingEntry,
  TournamentConfig,
} from '../engine/types.ts';
import {
  type AuthUser,
  canAccessTournament,
  getTournamentRole,
  listPendingCoTdInvites,
  type PendingInvite,
  type TournamentRole,
} from './auth.ts';
import {
  getTournamentLifecycleStatus,
  type TournamentLifecycleStatus,
} from '../lib/lifecycle.ts';
import { parseIsoDate } from '../lib/format.ts';
import { logAudit, nowIso, randomId } from './db.ts';
import { getEgdStatus, matchEgdPlayer, normalizeEgdToken } from './egd.ts';
import { publicSseHub } from './sse.ts';

export class ServiceError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface TournamentRow {
  id: string;
  slug: string;
  name: string;
  preset: PresetId;
  config: TournamentConfig;
  publishedRound: number;
  publicUpdatedAt: string;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredPlayer extends Player {
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface StoredGame extends Game {
  version: number;
  updatedAt: string;
}

export interface StoredRound {
  roundNumber: number;
  drawId: string;
  version: number;
  status: 'draft' | 'published';
  warnings: PairingWarning[];
  stats: Record<string, unknown> | null;
  publishedAt: string | null;
  games: StoredGame[];
}

export interface StoredConstraint extends PairConstraint {
  id: string;
  createdAt: string;
}

export interface AuditEntry {
  id: number;
  userId: string | null;
  userName: string | null;
  action: string;
  details: unknown;
  createdAt: string;
}

export function slugify(input: string): string {
  return input
    .replace(/ß/g, 'ss')
    .replace(/ä/gi, 'ae')
    .replace(/ö/gi, 'oe')
    .replace(/ü/gi, 'ue')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export function validateSlug(slug: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length >= 2 && slug.length <= 80;
}

const VALID_PRESETS = new Set<PresetId>(['classic-macmahon', 'egf-macmahon', 'swiss']);

export function parsePreset(raw: unknown): PresetId {
  if (typeof raw === 'string' && VALID_PRESETS.has(raw as PresetId)) {
    return raw as PresetId;
  }
  return 'egf-macmahon';
}

interface RawTournamentDb {
  id: string;
  slug: string;
  name: string;
  preset: string;
  config_json: string;
  published_round: number;
  public_updated_at: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

const MAX_ABS_KOMI = 100;

function parseStoredKomi(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || Math.abs(raw) > MAX_ABS_KOMI) return null;
    const rounded = Math.round(raw * 2) / 2 + 0;
    return Number.isFinite(rounded) ? rounded : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || Math.abs(n) > MAX_ABS_KOMI) return null;
    const rounded = Math.round(n * 2) / 2 + 0;
    return Number.isFinite(rounded) ? rounded : null;
  }
  return null;
}

function validateKomiInput(raw: unknown, fieldName: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || Math.abs(raw) > MAX_ABS_KOMI) {
    throw new ServiceError(
      400,
      'invalid_komi',
      `${fieldName} must be a finite number between -${MAX_ABS_KOMI} and ${MAX_ABS_KOMI}`,
    );
  }
  const rounded = Math.round(raw * 2) / 2 + 0;
  if (!Number.isFinite(rounded)) {
    throw new ServiceError(400, 'invalid_komi', `${fieldName} must be a finite number`);
  }
  return rounded;
}

function mapTournamentRow(row: RawTournamentDb): TournamentRow {
  const rawConfig = JSON.parse(row.config_json) as TournamentConfig;
  const rawHandicap = rawConfig.handicap ?? ({} as TournamentConfig['handicap']);
  const config: TournamentConfig = {
    ...rawConfig,
    startDate: typeof rawConfig.startDate === 'string' ? rawConfig.startDate : '',
    endDate: typeof rawConfig.endDate === 'string' ? rawConfig.endDate : '',
    handicap: {
      ...rawHandicap,
      evenKomi: parseStoredKomi(rawHandicap.evenKomi) ?? 6.5,
      handicapKomi: parseStoredKomi(rawHandicap.handicapKomi) ?? 0.5,
    },
  };
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    preset: parsePreset(row.preset),
    config,
    publishedRound: row.published_round,
    publicUpdatedAt: row.public_updated_at || row.created_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface RawPlayerDb {
  id: string;
  last_name: string;
  first_name: string;
  rank: number;
  rating: number;
  country: string;
  club: string;
  egd_pin: string | null;
  status: RegistrationStatus;
  mm_adjust: number;
  supergroup: number;
  participating_rounds_json: string | null;
  previous_order: number | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export function mapPlayerRow(row: RawPlayerDb): StoredPlayer {
  const partRounds = row.participating_rounds_json
    ? (JSON.parse(row.participating_rounds_json) as number[])
    : undefined;
  return {
    id: row.id,
    lastName: row.last_name,
    firstName: row.first_name,
    rank: row.rank,
    rating: row.rating,
    country: row.country,
    club: row.club,
    egdPin: row.egd_pin ?? undefined,
    status: row.status,
    mmAdjust: row.mm_adjust !== 0 ? row.mm_adjust : undefined,
    supergroup: row.supergroup === 1 ? true : undefined,
    participatingRounds: partRounds,
    previousOrder: row.previous_order ?? undefined,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface RawGameDb {
  id: string;
  round_number: number;
  table_number: number;
  white_id: string;
  black_id: string | null;
  handicap: number;
  result: GameResult;
  drawn_up_down: number;
  locked: number;
  version: number;
  updated_at: string;
}

export function mapGameRow(row: RawGameDb): StoredGame {
  return {
    id: row.id,
    round: row.round_number,
    table: row.table_number,
    whiteId: row.white_id,
    blackId: row.black_id,
    handicap: row.handicap,
    result: row.result,
    drawnUpDown: (row.drawn_up_down === 1 ? 1 : row.drawn_up_down === -1 ? -1 : 0) as -1 | 0 | 1,
    locked: row.locked === 1,
    version: row.version,
    updatedAt: row.updated_at,
  };
}

export function getTournamentBySlug(db: Database, slug: string): TournamentRow | null {
  const row = db
    .query<RawTournamentDb, [string]>('SELECT * FROM tournaments WHERE slug = ?')
    .get(slug);
  return row ? mapTournamentRow(row) : null;
}

export function getTournamentById(db: Database, id: string): TournamentRow | null {
  const row = db
    .query<RawTournamentDb, [string]>('SELECT * FROM tournaments WHERE id = ?')
    .get(id);
  return row ? mapTournamentRow(row) : null;
}

export function requireTournamentAccess(
  db: Database,
  slug: string,
  user: AuthUser | null,
): TournamentRow {
  if (!user) {
    throw new ServiceError(401, 'unauthorized', 'Authentication required');
  }
  const tournament = getTournamentBySlug(db, slug);
  if (!tournament) {
    throw new ServiceError(404, 'not_found', 'Tournament not found');
  }
  if (!canAccessTournament(db, tournament.id, user)) {
    throw new ServiceError(403, 'forbidden', 'You do not have director access to this tournament');
  }
  return tournament;
}

export function assertTournamentDirector(
  db: Database,
  tournamentId: string,
  userId: string,
): TournamentRole {
  const role = getTournamentRole(db, tournamentId, userId);
  if (!role) {
    throw new ServiceError(403, 'forbidden', 'You do not have director access to this tournament');
  }
  return role;
}

export function requireTournamentOwner(
  db: Database,
  slug: string,
  user: AuthUser | null,
): TournamentRow {
  const tournament = requireTournamentAccess(db, slug, user);
  const role = getTournamentRole(db, tournament.id, user!.id);
  if (role !== 'owner') {
    throw new ServiceError(403, 'owner_required', 'Only a tournament owner can perform this action');
  }
  return tournament;
}

export interface TournamentListEntry extends TournamentRow {
  playerCount: number;
  confirmedCount: number;
  currentRound: number;
  myRole: TournamentRole;
  lifecycleStatus: TournamentLifecycleStatus;
}

export function listTournamentsForUser(db: Database, user: AuthUser): TournamentListEntry[] {
  const rows = db
    .query<
      RawTournamentDb & {
        player_count: number;
        confirmed_count: number;
        max_round: number;
        published_round_count: number;
        draft_round_count: number;
        published_game_count: number;
        unknown_published_games: number;
        my_role: TournamentRole;
      },
      [string]
    >(
      `SELECT t.*,
              td.role AS my_role,
              (SELECT COUNT(*) FROM players p WHERE p.tournament_id = t.id) AS player_count,
              (SELECT COUNT(*) FROM players p WHERE p.tournament_id = t.id AND p.status = 'final') AS confirmed_count,
              COALESCE((SELECT MAX(r.round_number) FROM rounds r WHERE r.tournament_id = t.id), 0) AS max_round,
              (SELECT COUNT(*) FROM rounds r WHERE r.tournament_id = t.id AND r.status = 'published') AS published_round_count,
              (SELECT COUNT(*) FROM rounds r WHERE r.tournament_id = t.id AND r.status = 'draft') AS draft_round_count,
              (SELECT COUNT(*) FROM games g
               JOIN rounds r ON r.tournament_id = g.tournament_id AND r.round_number = g.round_number
               WHERE g.tournament_id = t.id AND r.status = 'published') AS published_game_count,
              (SELECT COUNT(*) FROM games g
               JOIN rounds r ON r.tournament_id = g.tournament_id AND r.round_number = g.round_number
               WHERE g.tournament_id = t.id AND r.status = 'published'
                 AND g.black_id IS NOT NULL AND g.result = 'unknown') AS unknown_published_games
       FROM tournaments t
       JOIN tournament_directors td ON td.tournament_id = t.id
       WHERE td.user_id = ?
       ORDER BY t.updated_at DESC`,
    )
    .all(user.id);

  return rows.map((r) => {
    const mapped = mapTournamentRow(r);
    return {
      ...mapped,
      playerCount: r.player_count,
      confirmedCount: r.confirmed_count,
      currentRound: r.max_round,
      myRole: r.my_role,
      lifecycleStatus: getTournamentLifecycleStatus({
        totalRounds: mapped.config.totalRounds,
        publishedRoundCount: r.published_round_count,
        draftRoundCount: r.draft_round_count,
        publishedGameCount: r.published_game_count,
        unknownPublishedGames: r.unknown_published_games,
        endDate: mapped.config.endDate,
        updatedAt: mapped.updatedAt,
      }),
    };
  });
}

function sanitizePublicResultsUrl(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new ServiceError(400, 'invalid_public_url', 'Live results URL must be a string');
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ServiceError(
      400,
      'invalid_public_url',
      'Live results URL must be a valid http:// or https:// URL',
    );
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ServiceError(
      400,
      'invalid_public_url',
      'Live results URL must use http:// or https://',
    );
  }
  if (parsed.username || parsed.password) {
    throw new ServiceError(
      400,
      'invalid_public_url',
      'Live results URL must not contain credentials',
    );
  }
  const serialized = parsed.toString();
  if (serialized.length > 300) {
    throw new ServiceError(
      400,
      'invalid_public_url',
      'Live results URL is too long (max 300 chars after URL encoding)',
    );
  }
  return serialized;
}

function sanitizeIsoDate(raw: unknown, fieldName: string): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw new ServiceError(400, 'invalid_date', `${fieldName} must be an ISO date string (YYYY-MM-DD)`);
  }
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (!parseIsoDate(trimmed)) {
    throw new ServiceError(400, 'invalid_date', `${fieldName} must be a valid YYYY-MM-DD date`);
  }
  return trimmed;
}

function sanitizeConfig(config: TournamentConfig): TournamentConfig {
  const totalRounds = Math.max(1, Math.min(20, Math.round(config.totalRounds || 5)));
  const mmFloor = Math.max(MIN_RANK, Math.min(MAX_RANK, Math.round(config.macmahon.mmFloor)));
  const mmBar = Math.max(mmFloor, Math.min(MAX_RANK, Math.round(config.macmahon.mmBar)));
  const ceiling = Math.max(0, Math.min(9, Math.round(config.handicap.ceiling)));
  const correction = Math.max(0, Math.min(9, Math.round(config.handicap.correction)));
  const rankThreshold = Math.max(
    MIN_RANK,
    Math.min(MAX_RANK, Math.round(config.handicap.rankThreshold)),
  );
  const evenKomi = validateKomiInput(config.handicap.evenKomi, 'evenKomi');
  const handicapKomi = validateKomiInput(config.handicap.handicapKomi, 'handicapKomi');
  const startDate = sanitizeIsoDate(config.startDate, 'startDate');
  const endDate = sanitizeIsoDate(config.endDate, 'endDate');
  const critErr = validatePlacementCriteria(config.placementCriteria);
  if (critErr) {
    throw new ServiceError(400, 'invalid_criteria', critErr);
  }
  if (config.pairingPlacementCriteria) {
    const pairCritErr = validatePlacementCriteria(config.pairingPlacementCriteria);
    if (pairCritErr) {
      throw new ServiceError(400, 'invalid_pairing_criteria', pairCritErr);
    }
  }
  const publicResultsUrl = sanitizePublicResultsUrl(config.publicResultsUrl);
  const { publicResultsUrl: _ignoredPublicUrl, ...restConfig } = config;
  return {
    ...restConfig,
    name: (typeof config.name === 'string' ? config.name : '').trim() || 'Go Tournament',
    location: (typeof config.location === 'string' ? config.location : '').trim(),
    country:
      (typeof config.country === 'string' ? config.country : 'DE').trim().toUpperCase().slice(0, 2) ||
      'DE',
    startDate,
    endDate,
    totalRounds,
    useDeclaredRank: config.useDeclaredRank !== false,
    ...(publicResultsUrl ? { publicResultsUrl } : {}),
    macmahon: {
      ...config.macmahon,
      mmFloor,
      mmBar,
      autoBar: config.system === 'macmahon' ? Boolean(config.macmahon.autoBar) : false,
    },
    handicap: {
      ...config.handicap,
      ceiling,
      correction,
      rankThreshold,
      evenKomi,
      handicapKomi,
    },
  };
}

export function createTournament(
  db: Database,
  user: AuthUser,
  input: {
    name: string;
    slug?: string;
    preset?: PresetId;
    location?: string;
    country?: string;
    startDate?: string;
    endDate?: string;
    totalRounds?: number;
    configOverrides?: Partial<TournamentConfig>;
  },
): TournamentRow {
  const name = (input.name ?? '').trim();
  if (name.length < 2 || name.length > 140) {
    throw new ServiceError(400, 'invalid_name', 'Tournament name must be between 2 and 140 characters');
  }
  const slug = (input.slug ? slugify(input.slug) : slugify(name)) || `tournament-${Date.now()}`;
  if (!validateSlug(slug)) {
    throw new ServiceError(400, 'invalid_slug', 'Slug must contain lowercase letters, numbers, and hyphens');
  }

  const existing = db.query<{ id: string }, [string]>('SELECT id FROM tournaments WHERE slug = ?').get(slug);
  if (existing) {
    throw new ServiceError(409, 'slug_taken', `Tournament URL slug "${slug}" is already in use`);
  }

  const preset = parsePreset(input.preset);
  const config = sanitizeConfig(
    createTournamentConfig(preset, {
      ...input.configOverrides,
      name,
      ...(input.location !== undefined ? { location: input.location } : {}),
      ...(input.country !== undefined ? { country: input.country } : {}),
      ...(input.startDate !== undefined ? { startDate: input.startDate } : {}),
      ...(input.endDate !== undefined ? { endDate: input.endDate } : {}),
      ...(input.totalRounds !== undefined ? { totalRounds: input.totalRounds } : {}),
    }),
  );

  const id = randomId('trn');
  const now = nowIso();

  const tx = db.transaction(() => {
    db.query(
      `INSERT INTO tournaments (id, slug, name, preset, config_json, published_round, public_updated_at, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    ).run(id, slug, config.name, preset, JSON.stringify(config), now, user.id, now, now);

    db.query(
      `INSERT INTO tournament_directors (tournament_id, user_id, role, created_at)
       VALUES (?, ?, 'owner', ?)`,
    ).run(id, user.id, now);

    logAudit(db, id, user.id, 'tournament_created', { slug, preset, name: config.name });
  });
  tx.immediate();

  return getTournamentById(db, id)!;
}

export function updateTournamentSettings(
  db: Database,
  tournament: TournamentRow,
  user: AuthUser,
  patch: {
    name?: string;
    preset?: PresetId;
    applyPresetDefaults?: boolean;
    config?: Partial<TournamentConfig>;
  },
): TournamentRow {
  let updatedSlug = tournament.slug;
  let updatedPublishedRound = tournament.publishedRound;

  const tx = db.transaction(() => {
    const current = getTournamentById(db, tournament.id);
    if (!current) {
      throw new ServiceError(404, 'not_found', 'Tournament not found');
    }
    if (!getTournamentRole(db, current.id, user.id)) {
      throw new ServiceError(403, 'forbidden', 'You do not have director access to this tournament');
    }
    updatedSlug = current.slug;
    updatedPublishedRound = current.publishedRound;

    const roundInfoRow = db
      .query<{ c: number; max_round: number }, [string]>(
        'SELECT COUNT(*) AS c, COALESCE(MAX(round_number), 0) AS max_round FROM rounds WHERE tournament_id = ?',
      )
      .get(current.id);
    const hasRounds = (roundInfoRow?.c ?? 0) > 0;
    const maxExistingRound = roundInfoRow?.max_round ?? 0;
    const frozenBar = current.config.macmahon.mmBar;

    const nextPreset = patch.preset ? parsePreset(patch.preset) : current.preset;
    let merged: TournamentConfig;

    if (patch.applyPresetDefaults && patch.preset) {
      merged = createTournamentConfig(nextPreset, {
        name: patch.name ?? current.config.name,
        location: current.config.location,
        country: current.config.country,
        startDate: current.config.startDate,
        endDate: current.config.endDate,
        online: current.config.online,
        totalRounds: current.config.totalRounds,
        timeSystem: current.config.timeSystem,
        ...(current.config.publicResultsUrl
          ? { publicResultsUrl: current.config.publicResultsUrl }
          : {}),
        ...patch.config,
      });
    } else {
      const c = patch.config ?? {};
      merged = {
        ...current.config,
        ...c,
        name: patch.name ?? c.name ?? current.config.name,
        timeSystem: { ...current.config.timeSystem, ...(c.timeSystem ?? {}) },
        macmahon: { ...current.config.macmahon, ...(c.macmahon ?? {}) },
        base: { ...current.config.base, ...(c.base ?? {}) },
        main: { ...current.config.main, ...(c.main ?? {}) },
        secondary: { ...current.config.secondary, ...(c.secondary ?? {}) },
        geo: { ...current.config.geo, ...(c.geo ?? {}) },
        handicap: { ...current.config.handicap, ...(c.handicap ?? {}) },
      };
    }

    if (hasRounds && current.config.system === 'macmahon' && merged.system === 'macmahon') {
      const explicitlyDisablingAutoBar = patch.config?.macmahon?.autoBar === false;
      const autoBarActive =
        Boolean(merged.macmahon.autoBar) ||
        (Boolean(patch.applyPresetDefaults) &&
          Boolean(current.config.macmahon.autoBar) &&
          !explicitlyDisablingAutoBar);

      if (autoBarActive) {
        const requestedFloor = Math.max(
          MIN_RANK,
          Math.min(MAX_RANK, Math.round(merged.macmahon.mmFloor)),
        );
        if (requestedFloor > frozenBar) {
          throw new ServiceError(
            400,
            'invalid_macmahon_floor',
            'Lower floor cannot exceed the frozen Round 1 top-group bar while Auto Bar is enabled',
          );
        }
        merged = {
          ...merged,
          macmahon: {
            ...merged.macmahon,
            autoBar: true,
            mmBar: frozenBar,
            mmFloor: Math.min(requestedFloor, frozenBar),
          },
        };
      } else if (patch.applyPresetDefaults && patch.config?.macmahon?.mmBar === undefined) {
        merged = {
          ...merged,
          macmahon: {
            ...merged.macmahon,
            mmBar: frozenBar,
            mmFloor: Math.min(merged.macmahon.mmFloor, frozenBar),
          },
        };
      }
    }

    const sanitized = sanitizeConfig(merged);
    if (maxExistingRound > 0 && sanitized.totalRounds < maxExistingRound) {
      throw new ServiceError(
        400,
        'invalid_total_rounds',
        `Total rounds cannot be less than existing Round ${maxExistingRound}`,
      );
    }
    const now = nowIso();

    db.query(
      `UPDATE tournaments SET name = ?, preset = ?, config_json = ?, public_updated_at = ?, updated_at = ? WHERE id = ?`,
    ).run(sanitized.name, nextPreset, JSON.stringify(sanitized), now, now, current.id);

    logAudit(db, current.id, user.id, 'settings_updated', {
      preset: nextPreset,
      name: sanitized.name,
      system: sanitized.system,
    });
  });

  tx.immediate();
  publicSseHub.broadcast(updatedSlug, 'tournament_updated', updatedPublishedRound);
  return getTournamentById(db, tournament.id)!;
}

export function deleteTournament(
  db: Database,
  tournament: TournamentRow,
  user: AuthUser,
  options?: { confirmSlug?: string },
): void {
  const tx = db.transaction(() => {
    const current = getTournamentById(db, tournament.id);
    if (!current) {
      throw new ServiceError(404, 'not_found', 'Tournament not found');
    }
    const role = getTournamentRole(db, current.id, user.id);
    if (role !== 'owner') {
      throw new ServiceError(403, 'owner_required', 'Only a tournament owner can delete it');
    }
    if (current.publishedRound > 0 && options?.confirmSlug !== current.slug) {
      throw new ServiceError(
        409,
        'confirmation_required',
        'Type the tournament URL slug to confirm deleting a tournament with published rounds',
        { publishedRound: current.publishedRound },
      );
    }
    db.query('DELETE FROM tournaments WHERE id = ?').run(current.id);
  });
  tx.immediate();
}

export function listPlayers(db: Database, tournamentId: string): StoredPlayer[] {
  const rows = db
    .query<RawPlayerDb, [string]>(
      `SELECT * FROM players WHERE tournament_id = ?
       ORDER BY rank DESC, rating DESC, last_name COLLATE NOCASE ASC, first_name COLLATE NOCASE ASC`,
    )
    .all(tournamentId);
  return rows.map(mapPlayerRow);
}

export function getPlayerById(
  db: Database,
  tournamentId: string,
  playerId: string,
): StoredPlayer | null {
  const row = db
    .query<RawPlayerDb, [string, string]>(
      'SELECT * FROM players WHERE tournament_id = ? AND id = ?',
    )
    .get(tournamentId, playerId);
  return row ? mapPlayerRow(row) : null;
}

function normalizeParticipatingRounds(
  rounds: number[] | null | undefined,
  totalRounds: number,
): number[] | undefined {
  if (!rounds) return undefined;
  const clean = Array.from(
    new Set(
      rounds
        .map((r) => Math.round(r))
        .filter((r) => Number.isFinite(r) && r >= 1 && r <= totalRounds),
    ),
  ).sort((a, b) => a - b);
  if (clean.length === totalRounds) return undefined;
  return clean;
}

export interface AddPlayerInput {
  lastName: string;
  firstName: string;
  rank: number;
  rating?: number;
  country?: string;
  club?: string;
  egdPin?: string;
  status?: RegistrationStatus;
  mmAdjust?: number;
  supergroup?: boolean;
  participatingRounds?: number[] | null;
  previousOrder?: number | null;
}

function parseStrictPreviousOrder(value: number | null | undefined): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 999_999) {
    throw new ServiceError(400, 'invalid_seed', 'Seed must be a positive integer (1–999999)');
  }
  return value;
}

export function addPlayer(
  db: Database,
  tournament: TournamentRow,
  user: AuthUser,
  input: AddPlayerInput,
): StoredPlayer {
  const lastName = (input.lastName ?? '').trim();
  const firstName = (input.firstName ?? '').trim();
  if (!lastName && !firstName) {
    throw new ServiceError(400, 'invalid_player', 'Player name is required');
  }
  const rank = Math.max(MIN_RANK, Math.min(MAX_RANK, Math.round(input.rank)));
  const rating =
    input.rating !== undefined && Number.isFinite(input.rating)
      ? Math.round(input.rating)
      : rankToRating(rank);
  const country = (input.country || tournament.config.country || 'DE')
    .trim()
    .toUpperCase()
    .slice(0, 2);
  const club = (input.club ?? '').trim().slice(0, 32);
  const pinDigits = (input.egdPin ?? '').replace(/\D/g, '');
  const egdPin = pinDigits.length === 8 ? pinDigits : null;
  const status: RegistrationStatus = input.status === 'final' ? 'final' : 'preliminary';
  const mmAdjust = Math.max(-20, Math.min(20, Math.round(input.mmAdjust ?? 0)));
  const supergroup = input.supergroup ? 1 : 0;
  const partRounds = normalizeParticipatingRounds(
    input.participatingRounds,
    tournament.config.totalRounds,
  );
  const previousOrder = parseStrictPreviousOrder(input.previousOrder);

  const id = randomId('pl');
  const now = nowIso();

  const tx = db.transaction(() => {
    assertTournamentDirector(db, tournament.id, user.id);
    db.query(
      `INSERT INTO players
        (id, tournament_id, last_name, first_name, rank, rating, country, club, egd_pin, status,
         mm_adjust, supergroup, participating_rounds_json, previous_order, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    ).run(
      id,
      tournament.id,
      lastName,
      firstName,
      rank,
      rating,
      country,
      club,
      egdPin,
      status,
      mmAdjust,
      supergroup,
      partRounds !== undefined ? JSON.stringify(partRounds) : null,
      previousOrder,
      now,
      now,
    );

    logAudit(db, tournament.id, user.id, 'player_added', {
      playerId: id,
      name: `${lastName} ${firstName}`.trim(),
      status,
    });

    if (status === 'final') {
      db.query('UPDATE tournaments SET public_updated_at = ?, updated_at = ? WHERE id = ?').run(
        now,
        now,
        tournament.id,
      );
    }
  });
  tx.immediate();

  if (status === 'final') {
    publicSseHub.broadcast(tournament.slug, 'players_updated', tournament.publishedRound);
  }

  return getPlayerById(db, tournament.id, id)!;
}

export interface UpdatePlayerPatch {
  lastName?: string;
  firstName?: string;
  rank?: number;
  rating?: number;
  country?: string;
  club?: string;
  egdPin?: string | null;
  status?: RegistrationStatus;
  mmAdjust?: number;
  supergroup?: boolean;
  participatingRounds?: number[] | null;
  previousOrder?: number | null;
  expectedVersion?: number;
}

export function updatePlayer(
  db: Database,
  tournament: TournamentRow,
  playerId: string,
  user: AuthUser,
  patch: UpdatePlayerPatch,
): StoredPlayer {
  const existing = getPlayerById(db, tournament.id, playerId);
  if (!existing) {
    throw new ServiceError(404, 'not_found', 'Player not found');
  }
  if (patch.expectedVersion !== undefined && existing.version !== patch.expectedVersion) {
    throw new ServiceError(
      409,
      'version_conflict',
      'Player record was modified by another session',
      { currentPlayer: existing },
    );
  }

  const lastName = patch.lastName !== undefined ? patch.lastName.trim() : existing.lastName;
  const firstName = patch.firstName !== undefined ? patch.firstName.trim() : existing.firstName;
  if (!lastName && !firstName) {
    throw new ServiceError(400, 'invalid_player', 'Player name cannot be empty');
  }
  const rank =
    patch.rank !== undefined
      ? Math.max(MIN_RANK, Math.min(MAX_RANK, Math.round(patch.rank)))
      : existing.rank;
  const rating =
    patch.rating !== undefined && Number.isFinite(patch.rating)
      ? Math.round(patch.rating)
      : existing.rating;
  const country =
    patch.country !== undefined
      ? patch.country.trim().toUpperCase().slice(0, 2) || 'DE'
      : existing.country;
  const club = patch.club !== undefined ? patch.club.trim().slice(0, 32) : existing.club;
  let egdPin: string | null = existing.egdPin ?? null;
  if (patch.egdPin !== undefined) {
    if (patch.egdPin === null || patch.egdPin.trim() === '') {
      egdPin = null;
    } else {
      const digits = patch.egdPin.replace(/\D/g, '');
      egdPin = digits.length === 8 ? digits : null;
    }
  }
  const status: RegistrationStatus =
    patch.status !== undefined
      ? patch.status === 'final'
        ? 'final'
        : 'preliminary'
      : existing.status;

  if (existing.status === 'final' && status === 'preliminary') {
    const hasGames = db
      .query<{ c: number }, [string, string, string]>(
        'SELECT COUNT(*) AS c FROM games WHERE tournament_id = ? AND (white_id = ? OR black_id = ?)',
      )
      .get(tournament.id, playerId, playerId);
    if ((hasGames?.c ?? 0) > 0) {
      throw new ServiceError(
        409,
        'player_has_games',
        'Cannot demote a player who already has paired games to preliminary. Toggle future round participation instead.',
      );
    }
  }
  const mmAdjust =
    patch.mmAdjust !== undefined
      ? Math.max(-20, Math.min(20, Math.round(patch.mmAdjust)))
      : (existing.mmAdjust ?? 0);
  const supergroup =
    patch.supergroup !== undefined ? (patch.supergroup ? 1 : 0) : existing.supergroup ? 1 : 0;

  let partRoundsJson: string | null =
    existing.participatingRounds !== undefined ? JSON.stringify(existing.participatingRounds) : null;
  if (patch.participatingRounds !== undefined) {
    const normalized = normalizeParticipatingRounds(
      patch.participatingRounds,
      tournament.config.totalRounds,
    );
    partRoundsJson = normalized !== undefined ? JSON.stringify(normalized) : null;
  }

  const previousOrder =
    patch.previousOrder !== undefined
      ? parseStrictPreviousOrder(patch.previousOrder)
      : (existing.previousOrder ?? null);

  const now = nowIso();
  const tx = db.transaction(() => {
    assertTournamentDirector(db, tournament.id, user.id);
    const res = db
      .query(
        `UPDATE players
         SET last_name = ?, first_name = ?, rank = ?, rating = ?, country = ?, club = ?, egd_pin = ?,
             status = ?, mm_adjust = ?, supergroup = ?, participating_rounds_json = ?, previous_order = ?,
             version = version + 1, updated_at = ?
         WHERE tournament_id = ? AND id = ? AND version = ?`,
      )
      .run(
        lastName,
        firstName,
        rank,
        rating,
        country,
        club,
        egdPin,
        status,
        mmAdjust,
        supergroup,
        partRoundsJson,
        previousOrder,
        now,
        tournament.id,
        playerId,
        existing.version,
      );

    if (res.changes !== 1) {
      const fresh = getPlayerById(db, tournament.id, playerId);
      throw new ServiceError(
        409,
        'version_conflict',
        'Player record was modified concurrently',
        { currentPlayer: fresh },
      );
    }

    logAudit(db, tournament.id, user.id, 'player_updated', {
      playerId,
      statusChanged: existing.status !== status ? `${existing.status}->${status}` : undefined,
    });

    if (existing.status === 'final' || status === 'final') {
      db.query('UPDATE tournaments SET public_updated_at = ?, updated_at = ? WHERE id = ?').run(
        now,
        now,
        tournament.id,
      );
    }
  });
  tx.immediate();

  if (existing.status === 'final' || status === 'final') {
    publicSseHub.broadcast(tournament.slug, 'players_updated', tournament.publishedRound);
  }

  return getPlayerById(db, tournament.id, playerId)!;
}

export function deletePlayer(
  db: Database,
  tournament: TournamentRow,
  playerId: string,
  user: AuthUser,
): void {
  let wasFinal = false;
  const tx = db.transaction(() => {
    assertTournamentDirector(db, tournament.id, user.id);
    const existing = getPlayerById(db, tournament.id, playerId);
    if (!existing) {
      throw new ServiceError(404, 'not_found', 'Player not found');
    }
    const hasGames = db
      .query<{ c: number }, [string, string, string]>(
        'SELECT COUNT(*) AS c FROM games WHERE tournament_id = ? AND (white_id = ? OR black_id = ?)',
      )
      .get(tournament.id, playerId, playerId);
    if ((hasGames?.c ?? 0) > 0) {
      throw new ServiceError(
        409,
        'player_has_games',
        'Cannot delete a player who already has games. Mark them absent for remaining rounds instead.',
      );
    }

    db.query('DELETE FROM players WHERE tournament_id = ? AND id = ?').run(tournament.id, playerId);
    logAudit(db, tournament.id, user.id, 'player_deleted', {
      playerId,
      name: `${existing.lastName} ${existing.firstName}`.trim(),
    });

    if (existing.status === 'final') {
      wasFinal = true;
      const now = nowIso();
      db.query('UPDATE tournaments SET public_updated_at = ?, updated_at = ? WHERE id = ?').run(
        now,
        now,
        tournament.id,
      );
    }
  });
  tx.immediate();

  if (wasFinal) {
    publicSseHub.broadcast(tournament.slug, 'players_updated', tournament.publishedRound);
  }
}

export interface CsvImportSummary {
  importedCount: number;
  skippedDuplicates: number;
  matchedEgdCount: number;
  errors: Array<{ rowNumber: number; message: string }>;
}

export function importCsvIntoTournament(
  db: Database,
  tournament: TournamentRow,
  user: AuthUser,
  csvText: string,
  options: { allowFinalStatus?: boolean } = {},
): CsvImportSummary {
  // Pass empty defaultCountry so we can distinguish an explicitly supplied CSV country from a blank cell
  const parsed = importPlayersCsv(csvText, {
    defaultCountry: '',
    defaultStatus: 'preliminary',
  });

  const existingPlayers = listPlayers(db, tournament.id);
  const existingPins = new Set(existingPlayers.map((p) => p.egdPin).filter(Boolean) as string[]);
  const existingNamesWithoutPin = new Set(
    existingPlayers
      .filter((p) => !p.egdPin)
      .map((p) => `${normalizeEgdToken(p.lastName)}|${normalizeEgdToken(p.firstName)}`),
  );
  const existingAllNames = new Set(
    existingPlayers.map((p) => `${normalizeEgdToken(p.lastName)}|${normalizeEgdToken(p.firstName)}`),
  );

  let importedCount = 0;
  let skippedDuplicates = 0;
  let matchedEgdCount = 0;
  let anyFinalImported = false;
  const now = nowIso();

  const tx = db.transaction(() => {
    assertTournamentDirector(db, tournament.id, user.id);
    const stmt = db.prepare(
      `INSERT INTO players
        (id, tournament_id, last_name, first_name, rank, rating, country, club, egd_pin, status,
         mm_adjust, supergroup, participating_rounds_json, previous_order, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, 1, ?, ?)`,
    );

    for (const p of parsed.players) {
      const explicitCountry = p.country.trim().toUpperCase();
      const egdMatch = matchEgdPlayer(db, {
        egdPin: p.egdPin,
        lastName: p.lastName,
        firstName: p.firstName,
        country: explicitCountry || undefined,
        club: p.club,
        rank: p.rank,
      });

      const resolvedPin = p.egdPin ?? egdMatch?.pin;
      const nameKey = `${normalizeEgdToken(p.lastName)}|${normalizeEgdToken(p.firstName)}`;
      // Explicit distinct PINs disambiguate players who share the same name
      const isDuplicate = resolvedPin
        ? existingPins.has(resolvedPin) || existingNamesWithoutPin.has(nameKey)
        : existingAllNames.has(nameKey);
      if (isDuplicate) {
        skippedDuplicates++;
        continue;
      }

      let rating = p.rating;
      let club = p.club;
      let country = explicitCountry;
      if (egdMatch) {
        matchedEgdCount++;
        if (rating === rankToRating(p.rank)) {
          rating = egdMatch.gor;
        }
        if (!club && egdMatch.club) club = egdMatch.club;
        if (!country && egdMatch.country && egdMatch.country !== 'XX') country = egdMatch.country;
      }
      if (!country) country = tournament.config.country || 'DE';

      const partRounds = normalizeParticipatingRounds(
        p.participatingRounds,
        tournament.config.totalRounds,
      );
      const status: RegistrationStatus =
        options.allowFinalStatus && p.status === 'final' ? 'final' : 'preliminary';

      const previousOrder =
        p.previousOrder !== undefined &&
        Number.isInteger(p.previousOrder) &&
        p.previousOrder >= 1 &&
        p.previousOrder <= 999_999
          ? p.previousOrder
          : null;

      stmt.run(
        randomId('pl'),
        tournament.id,
        p.lastName,
        p.firstName,
        p.rank,
        rating,
        country,
        club,
        resolvedPin ?? null,
        status,
        partRounds !== undefined ? JSON.stringify(partRounds) : null,
        previousOrder,
        now,
        now,
      );

      if (resolvedPin) existingPins.add(resolvedPin);
      else existingNamesWithoutPin.add(nameKey);
      existingAllNames.add(nameKey);
      importedCount++;
      if (status === 'final') anyFinalImported = true;
    }

    if (anyFinalImported) {
      db.query('UPDATE tournaments SET public_updated_at = ?, updated_at = ? WHERE id = ?').run(
        now,
        now,
        tournament.id,
      );
    }

    logAudit(db, tournament.id, user.id, 'csv_imported', {
      importedCount,
      skippedDuplicates,
      matchedEgdCount,
      errorCount: parsed.errors.length,
    });
  });

  tx.immediate();

  if (anyFinalImported) {
    publicSseHub.broadcast(tournament.slug, 'players_updated', tournament.publishedRound);
  }

  return {
    importedCount,
    skippedDuplicates,
    matchedEgdCount,
    errors: parsed.errors,
  };
}

export interface XmlImportSummary {
  importedPlayers: number;
  importedRounds: number;
  importedGames: number;
  matchedEgdCount: number;
  warnings: string[];
}

function parseXmlTagAttrs(tagBody: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tagBody)) !== null) {
    attrs[m[1]!] = m[2] !== undefined ? m[2] : (m[3] ?? '');
  }
  return attrs;
}

function validateRawXmlRoundAttrs(xmlText: string, maxAllowedRound: number): void {
  const checkBoundedInt = (raw: string | undefined, label: string, max: number) => {
    if (raw === undefined || !/^[1-9]\d*$/.test(raw.trim())) {
      throw new ServiceError(400, 'invalid_xml_round', `XML contains invalid ${label} "${raw ?? ''}"`);
    }
    const n = Number(raw.trim());
    if (!Number.isSafeInteger(n) || n < 1 || n > max) {
      throw new ServiceError(
        400,
        'invalid_xml_round',
        `XML contains out-of-range ${label} "${raw.trim()}" (supported: 1..${max})`,
      );
    }
  };

  for (const m of xmlText.matchAll(/<Game\s+([^>]*?)\/?>/g)) {
    const attrs = parseXmlTagAttrs(m[1]!);
    checkBoundedInt(attrs.roundNumber, 'roundNumber', maxAllowedRound);
    checkBoundedInt(attrs.tableNumber, 'tableNumber', 100_000);
  }
  for (const m of xmlText.matchAll(/<ByePlayer\s+([^>]*?)\/?>/g)) {
    const attrs = parseXmlTagAttrs(m[1]!);
    checkBoundedInt(attrs.roundNumber, 'bye roundNumber', maxAllowedRound);
  }
}

export function importXmlIntoTournament(
  db: Database,
  tournament: TournamentRow,
  user: AuthUser,
  xmlText: string,
  options: {
    replaceExisting?: boolean;
    importConfig?: boolean;
    preserveRegistrationStatus?: boolean;
    publishCompletedRounds?: boolean;
  } = {},
): XmlImportSummary {
  const parsed = importOpenGothaXml(xmlText);
  if (parsed.players.length === 0) {
    throw new ServiceError(400, 'invalid_xml', 'No <Player> entries found in OpenGotha XML file');
  }

  const nextConfig = options.importConfig
    ? sanitizeConfig({ ...parsed.config, name: tournament.config.name })
    : tournament.config;

  const maxAllowedRound = Math.min(20, Math.max(nextConfig.totalRounds, 1));
  // Validate raw XML roundNumber/tableNumber strings BEFORE relying on parser defaults (which coerce 0/1.5/garbage to 1)
  validateRawXmlRoundAttrs(xmlText, maxAllowedRound);

  const extraWarnings: string[] = [...parsed.warnings];

  // Validate round numbers, seats, and tables BEFORE starting any DB transaction
  const gamesByRound = new Map<number, Game[]>();
  const playersPerRound = new Map<number, Set<string>>();
  const tablesPerRound = new Map<number, Set<number>>();
  let maxGameRound = 0;

  for (const g of parsed.games) {
    if (!Number.isInteger(g.round) || g.round < 1 || g.round > maxAllowedRound) {
      throw new ServiceError(
        400,
        'invalid_xml_round',
        `XML contains out-of-range round number ${g.round} (supported: 1..${maxAllowedRound})`,
      );
    }
    if (g.round > maxGameRound) maxGameRound = g.round;

    const seenPlayers = playersPerRound.get(g.round) ?? new Set<string>();
    if (seenPlayers.has(g.whiteId) || (g.blackId !== null && seenPlayers.has(g.blackId))) {
      throw new ServiceError(
        400,
        'invalid_xml_duplicate_seat',
        `XML contains a player paired twice in round ${g.round}`,
      );
    }
    seenPlayers.add(g.whiteId);
    if (g.blackId !== null) seenPlayers.add(g.blackId);
    playersPerRound.set(g.round, seenPlayers);

    if (g.blackId !== null) {
      const seenTables = tablesPerRound.get(g.round) ?? new Set<number>();
      if (!Number.isInteger(g.table) || g.table < 1 || seenTables.has(g.table)) {
        throw new ServiceError(
          400,
          'invalid_xml_duplicate_table',
          `XML contains invalid or duplicate table number ${g.table} in round ${g.round}`,
        );
      }
      seenTables.add(g.table);
      tablesPerRound.set(g.round, seenTables);
    }

    const arr = gamesByRound.get(g.round) ?? [];
    arr.push(g);
    gamesByRound.set(g.round, arr);
  }

  for (let r = 1; r <= maxGameRound; r++) {
    if (!gamesByRound.has(r)) {
      extraWarnings.push(`Round ${r} has no games in imported XML`);
    }
  }

  const existingRounds =
    db
      .query<{ c: number }, [string]>('SELECT COUNT(*) AS c FROM rounds WHERE tournament_id = ?')
      .get(tournament.id)?.c ?? 0;
  const existingPlayers =
    db
      .query<{ c: number }, [string]>('SELECT COUNT(*) AS c FROM players WHERE tournament_id = ?')
      .get(tournament.id)?.c ?? 0;

  if ((existingRounds > 0 || existingPlayers > 0) && !options.replaceExisting) {
    throw new ServiceError(
      409,
      'tournament_not_empty',
      'Tournament already has players or rounds. Pass replaceExisting=true to overwrite.',
    );
  }

  let matchedEgdCount = 0;
  const now = nowIso();
  const idMap = new Map<string, string>();
  const finalStatusByOldId = new Map<string, boolean>();
  const partRoundsByOldId = new Map<string, number[] | undefined>();
  let publishedRound = 0;
  const configChanged = JSON.stringify(nextConfig) !== JSON.stringify(tournament.config);
  let anyPublicChange = existingRounds > 0 || existingPlayers > 0 || configChanged;

  const tx = db.transaction(() => {
    assertTournamentDirector(db, tournament.id, user.id);
    db.query('DELETE FROM games WHERE tournament_id = ?').run(tournament.id);
    db.query('DELETE FROM rounds WHERE tournament_id = ?').run(tournament.id);
    db.query('DELETE FROM pair_constraints WHERE tournament_id = ?').run(tournament.id);
    db.query('DELETE FROM players WHERE tournament_id = ?').run(tournament.id);

    const pStmt = db.prepare(
      `INSERT INTO players
        (id, tournament_id, last_name, first_name, rank, rating, country, club, egd_pin, status,
         mm_adjust, supergroup, participating_rounds_json, previous_order, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 1, ?, ?)`,
    );

    // Players appearing in games when publishCompletedRounds is requested must be final
    const preserveStatus = Boolean(options.preserveRegistrationStatus || options.publishCompletedRounds);

    for (const p of parsed.players) {
      const newId = randomId('pl');
      idMap.set(p.id, newId);
      const egdMatch = matchEgdPlayer(db, {
        egdPin: p.egdPin,
        lastName: p.lastName,
        firstName: p.firstName,
        country: p.country,
        club: p.club,
        rank: p.rank,
      });
      if (egdMatch) matchedEgdCount++;
      const pin = p.egdPin ?? egdMatch?.pin ?? null;
      const rating = egdMatch && p.rating === rankToRating(p.rank) ? egdMatch.gor : p.rating;
      const partRounds = normalizeParticipatingRounds(
        p.participatingRounds,
        nextConfig.totalRounds,
      );
      const status: RegistrationStatus =
        preserveStatus && p.status === 'final' ? 'final' : 'preliminary';
      finalStatusByOldId.set(p.id, status === 'final');
      partRoundsByOldId.set(p.id, partRounds);
      if (status === 'final') anyPublicChange = true;

      const xmlPrevOrder =
        p.previousOrder !== undefined &&
        Number.isInteger(p.previousOrder) &&
        p.previousOrder >= 1 &&
        p.previousOrder <= 999_999
          ? p.previousOrder
          : null;

      pStmt.run(
        newId,
        tournament.id,
        p.lastName,
        p.firstName,
        p.rank,
        rating,
        p.country,
        p.club || egdMatch?.club || '',
        pin,
        status,
        p.mmAdjust ?? 0,
        partRounds !== undefined ? JSON.stringify(partRounds) : null,
        xmlPrevOrder,
        now,
        now,
      );
    }

    const rStmt = db.prepare(
      `INSERT INTO rounds (tournament_id, round_number, draw_id, version, status, warnings_json, stats_json, published_at, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, '[]', NULL, ?, ?, ?)`,
    );
    const gStmt = db.prepare(
      `INSERT INTO games
        (id, tournament_id, round_number, table_number, white_id, black_id, handicap, result, drawn_up_down, locked, version, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 1, ?)`,
    );

    // By default ALL imported rounds land in 'draft' so TD must explicitly review & publish.
    // Only when publishCompletedRounds=true do contiguous fully-completed rounds with final, participating players publish.
    let canStillPublish = Boolean(options.publishCompletedRounds);
    const isEligibleInRound = (oldPlayerId: string, r: number): boolean => {
      if (finalStatusByOldId.get(oldPlayerId) !== true) return false;
      const pr = partRoundsByOldId.get(oldPlayerId);
      return pr === undefined || pr.includes(r);
    };

    for (let r = 1; r <= maxGameRound; r++) {
      const rGames = gamesByRound.get(r) ?? [];
      const allCompleted =
        rGames.length > 0 &&
        rGames.every(
          (g) =>
            (g.blackId === null || g.result !== 'unknown') &&
            isEligibleInRound(g.whiteId, r) &&
            (g.blackId === null || isEligibleInRound(g.blackId, r)),
        );
      const isPublished = canStillPublish && allCompleted;
      if (!isPublished) canStillPublish = false;
      if (isPublished) {
        publishedRound = r;
        anyPublicChange = true;
      }

      rStmt.run(
        tournament.id,
        r,
        randomId('drw'),
        isPublished ? 'published' : 'draft',
        isPublished ? now : null,
        now,
        now,
      );

      for (const g of rGames) {
        const wId = idMap.get(g.whiteId);
        const bId = g.blackId ? idMap.get(g.blackId) : null;
        if (!wId || (g.blackId && !bId)) continue;
        gStmt.run(
          randomId('gm'),
          tournament.id,
          r,
          g.table,
          wId,
          bId ?? null,
          g.handicap,
          g.result,
          now,
        );
      }
    }

    const nextPreset: PresetId = options.importConfig
      ? nextConfig.system === 'swiss'
        ? 'swiss'
        : !nextConfig.main.roundDownScore || nextConfig.placementCriteria[0] === 'SCOREX'
          ? 'classic-macmahon'
          : 'egf-macmahon'
      : tournament.preset;

    if (anyPublicChange) {
      db.query(
        `UPDATE tournaments SET preset = ?, config_json = ?, published_round = ?, public_updated_at = ?, updated_at = ? WHERE id = ?`,
      ).run(nextPreset, JSON.stringify(nextConfig), publishedRound, now, now, tournament.id);
    } else {
      db.query(
        `UPDATE tournaments SET preset = ?, config_json = ?, published_round = ?, updated_at = ? WHERE id = ?`,
      ).run(nextPreset, JSON.stringify(nextConfig), publishedRound, now, tournament.id);
    }

    logAudit(db, tournament.id, user.id, 'xml_imported', {
      importedPlayers: parsed.players.length,
      importedRounds: maxGameRound,
      importedGames: parsed.games.length,
      matchedEgdCount,
      publishedRound,
    });
  });

  tx.immediate();
  if (anyPublicChange) {
    publicSseHub.broadcast(tournament.slug, 'tournament_updated', publishedRound);
  }

  return {
    importedPlayers: parsed.players.length,
    importedRounds: maxGameRound,
    importedGames: parsed.games.length,
    matchedEgdCount,
    warnings: extraWarnings,
  };
}

export function listPairConstraints(db: Database, tournamentId: string): StoredConstraint[] {
  const rows = db
    .query<
      { id: string; player_a: string; player_b: string; kind: 'forbidden' | 'unwanted'; created_at: string },
      [string]
    >('SELECT id, player_a, player_b, kind, created_at FROM pair_constraints WHERE tournament_id = ? ORDER BY created_at DESC')
    .all(tournamentId);
  return rows.map((r) => ({
    id: r.id,
    playerA: r.player_a,
    playerB: r.player_b,
    kind: r.kind,
    createdAt: r.created_at,
  }));
}

export function addPairConstraint(
  db: Database,
  tournament: TournamentRow,
  user: AuthUser,
  playerAId: string,
  playerBId: string,
  kind: 'forbidden' | 'unwanted',
): StoredConstraint {
  if (!playerAId || !playerBId || playerAId === playerBId) {
    throw new ServiceError(400, 'invalid_constraint', 'Select two distinct players');
  }
  if (kind !== 'forbidden' && kind !== 'unwanted') {
    throw new ServiceError(400, 'invalid_constraint', 'Constraint kind must be forbidden or unwanted');
  }
  const pA = getPlayerById(db, tournament.id, playerAId);
  const pB = getPlayerById(db, tournament.id, playerBId);
  if (!pA || !pB) {
    throw new ServiceError(404, 'not_found', 'One or both players were not found in this tournament');
  }

  const [a, b] = playerAId < playerBId ? [playerAId, playerBId] : [playerBId, playerAId];
  const id = randomId('con');
  const now = nowIso();

  const tx = db.transaction(() => {
    assertTournamentDirector(db, tournament.id, user.id);
    db.query(
      `INSERT INTO pair_constraints (id, tournament_id, player_a, player_b, kind, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(tournament_id, player_a, player_b) DO UPDATE SET kind = excluded.kind`,
    ).run(id, tournament.id, a, b, kind, now);

    logAudit(db, tournament.id, user.id, 'constraint_set', { playerA: a, playerB: b, kind });
  });
  tx.immediate();

  const saved = db
    .query<
      { id: string; player_a: string; player_b: string; kind: 'forbidden' | 'unwanted'; created_at: string },
      [string, string, string]
    >('SELECT id, player_a, player_b, kind, created_at FROM pair_constraints WHERE tournament_id = ? AND player_a = ? AND player_b = ?')
    .get(tournament.id, a, b)!;

  return {
    id: saved.id,
    playerA: saved.player_a,
    playerB: saved.player_b,
    kind: saved.kind,
    createdAt: saved.created_at,
  };
}

export function deletePairConstraint(
  db: Database,
  tournament: TournamentRow,
  constraintId: string,
  user: AuthUser,
): void {
  const tx = db.transaction(() => {
    assertTournamentDirector(db, tournament.id, user.id);
    const res = db
      .query('DELETE FROM pair_constraints WHERE tournament_id = ? AND id = ?')
      .run(tournament.id, constraintId);
    if (res.changes === 0) {
      throw new ServiceError(404, 'not_found', 'Pair constraint not found');
    }
    logAudit(db, tournament.id, user.id, 'constraint_deleted', { constraintId });
  });
  tx.immediate();
}

export function listRoundsWithGames(db: Database, tournamentId: string): StoredRound[] {
  const roundRows = db
    .query<
      {
        round_number: number;
        draw_id: string;
        version: number;
        status: 'draft' | 'published';
        warnings_json: string;
        stats_json: string | null;
        published_at: string | null;
      },
      [string]
    >(
      `SELECT round_number, draw_id, version, status, warnings_json, stats_json, published_at
       FROM rounds WHERE tournament_id = ? ORDER BY round_number ASC`,
    )
    .all(tournamentId);

  const gameRows = db
    .query<RawGameDb, [string]>(
      `SELECT * FROM games WHERE tournament_id = ?
       ORDER BY round_number ASC, CASE WHEN table_number = 0 THEN 999999 ELSE table_number END ASC`,
    )
    .all(tournamentId);

  const gamesByRound = new Map<number, StoredGame[]>();
  for (const row of gameRows) {
    const arr = gamesByRound.get(row.round_number) ?? [];
    arr.push(mapGameRow(row));
    gamesByRound.set(row.round_number, arr);
  }

  return roundRows.map((r) => ({
    roundNumber: r.round_number,
    drawId: r.draw_id,
    version: r.version,
    status: r.status,
    warnings: JSON.parse(r.warnings_json || '[]') as PairingWarning[],
    stats: r.stats_json ? (JSON.parse(r.stats_json) as Record<string, unknown>) : null,
    publishedAt: r.published_at,
    games: gamesByRound.get(r.round_number) ?? [],
  }));
}

export interface TournamentDirectorEntry {
  userId: string;
  name: string;
  email: string;
  role: TournamentRole;
}

export function listTournamentDirectors(
  db: Database,
  tournamentId: string,
): TournamentDirectorEntry[] {
  return db
    .query<TournamentDirectorEntry, [string]>(
      `SELECT u.id AS userId, u.name, u.email, td.role
       FROM tournament_directors td
       JOIN users u ON u.id = td.user_id
       WHERE td.tournament_id = ?
       ORDER BY CASE WHEN td.role = 'owner' THEN 0 ELSE 1 END ASC, u.name COLLATE NOCASE ASC`,
    )
    .all(tournamentId);
}

export function updateDirectorRole(
  db: Database,
  tournament: TournamentRow,
  actor: AuthUser,
  targetUserId: string,
  nextRole: TournamentRole,
): TournamentDirectorEntry[] {
  if (nextRole !== 'owner' && nextRole !== 'td') {
    throw new ServiceError(400, 'invalid_role', 'Role must be owner or td');
  }

  const tx = db.transaction(() => {
    const actorRole = getTournamentRole(db, tournament.id, actor.id);
    if (actorRole !== 'owner') {
      throw new ServiceError(403, 'owner_required', 'Only a tournament owner can change director roles');
    }

    const targetRole = getTournamentRole(db, tournament.id, targetUserId);
    if (!targetRole) {
      throw new ServiceError(404, 'director_not_found', 'Director not found in this tournament');
    }

    if (targetRole === 'owner' && nextRole === 'td') {
      const ownerCount =
        db
          .query<{ c: number }, [string]>(
            `SELECT COUNT(*) AS c FROM tournament_directors WHERE tournament_id = ? AND role = 'owner'`,
          )
          .get(tournament.id)?.c ?? 0;
      if (ownerCount <= 1) {
        throw new ServiceError(
          409,
          'last_owner',
          'A tournament must have at least one owner',
        );
      }
    }

    if (targetRole !== nextRole) {
      db.query(
        'UPDATE tournament_directors SET role = ? WHERE tournament_id = ? AND user_id = ?',
      ).run(nextRole, tournament.id, targetUserId);
      logAudit(db, tournament.id, actor.id, 'director_role_updated', {
        targetUserId,
        previousRole: targetRole,
        role: nextRole,
      });
    }

    return listTournamentDirectors(db, tournament.id);
  });

  return tx.immediate();
}

export function removeDirector(
  db: Database,
  tournament: TournamentRow,
  actor: AuthUser,
  targetUserId: string,
): { leftSelf: boolean; directors: TournamentDirectorEntry[] } {
  const tx = db.transaction(() => {
    const actorRole = getTournamentRole(db, tournament.id, actor.id);
    if (!actorRole) {
      throw new ServiceError(403, 'forbidden', 'You do not have director access to this tournament');
    }

    const isSelf = actor.id === targetUserId;
    if (!isSelf && actorRole !== 'owner') {
      throw new ServiceError(403, 'owner_required', 'Only a tournament owner can remove directors');
    }

    const targetRole = getTournamentRole(db, tournament.id, targetUserId);
    if (!targetRole) {
      throw new ServiceError(404, 'director_not_found', 'Director not found in this tournament');
    }

    if (targetRole === 'owner') {
      const ownerCount =
        db
          .query<{ c: number }, [string]>(
            `SELECT COUNT(*) AS c FROM tournament_directors WHERE tournament_id = ? AND role = 'owner'`,
          )
          .get(tournament.id)?.c ?? 0;
      if (ownerCount <= 1) {
        throw new ServiceError(
          409,
          'last_owner',
          'A tournament must have at least one owner',
        );
      }
    }

    db.query('DELETE FROM tournament_directors WHERE tournament_id = ? AND user_id = ?').run(
      tournament.id,
      targetUserId,
    );
    logAudit(db, tournament.id, actor.id, isSelf ? 'director_left' : 'director_removed', {
      targetUserId,
      previousRole: targetRole,
    });

    return {
      leftSelf: isSelf,
      directors: listTournamentDirectors(db, tournament.id),
    };
  });

  return tx.immediate();
}

export function listRecentAudit(db: Database, tournamentId: string, limit = 30): AuditEntry[] {
  const rows = db
    .query<
      {
        id: number;
        user_id: string | null;
        user_name: string | null;
        action: string;
        details_json: string;
        created_at: string;
      },
      [string, number]
    >(
      `SELECT a.id, a.user_id, u.name AS user_name, a.action, a.details_json, a.created_at
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.user_id
       WHERE a.tournament_id = ?
       ORDER BY a.id DESC
       LIMIT ?`,
    )
    .all(tournamentId, limit);

  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    userName: r.user_name,
    action: r.action,
    details: JSON.parse(r.details_json || '{}'),
    createdAt: r.created_at,
  }));
}

export interface FullTdTournamentState {
  tournament: TournamentRow;
  myRole: TournamentRole;
  players: StoredPlayer[];
  rounds: StoredRound[];
  constraints: StoredConstraint[];
  standings: StandingEntry[];
  directors: TournamentDirectorEntry[];
  pendingInvites: PendingInvite[];
  egdStatus: ReturnType<typeof getEgdStatus>;
  auditLog: AuditEntry[];
}

export function getFullTdTournamentState(
  db: Database,
  tournament: TournamentRow,
  user?: AuthUser,
): FullTdTournamentState {
  const players = listPlayers(db, tournament.id);
  const rounds = listRoundsWithGames(db, tournament.id);
  const constraints = listPairConstraints(db, tournament.id);
  const allGames = rounds.flatMap((r) => r.games);
  const maxRound = rounds.reduce((m, r) => Math.max(m, r.roundNumber), 0);
  const finalPlayers = players.filter((p) => p.status === 'final');
  const effectiveConfig = resolveEffectiveConfig(finalPlayers, tournament.config, maxRound);
  const standings = computeStandings(finalPlayers, allGames, effectiveConfig, maxRound);
  const myRole: TournamentRole = user
    ? getTournamentRole(db, tournament.id, user.id) ?? 'td'
    : 'td';

  const OWNER_ONLY_AUDIT_ACTIONS = new Set(['co_td_invite_created', 'co_td_invite_revoked']);
  const auditLog = listRecentAudit(db, tournament.id, 25).filter(
    (entry) => myRole === 'owner' || !OWNER_ONLY_AUDIT_ACTIONS.has(entry.action),
  );

  return {
    tournament,
    myRole,
    players,
    rounds,
    constraints,
    standings,
    directors: listTournamentDirectors(db, tournament.id),
    pendingInvites: myRole === 'owner' ? listPendingCoTdInvites(db, tournament.id) : [],
    egdStatus: getEgdStatus(db),
    auditLog,
  };
}
