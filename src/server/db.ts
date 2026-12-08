import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const DEFAULT_DB_PATH = process.env.NIGIRI_DB_PATH || 'data/nigiri.db';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS password_resets (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);

CREATE TABLE IF NOT EXISTS tournaments (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  preset TEXT NOT NULL,
  config_json TEXT NOT NULL,
  published_round INTEGER NOT NULL DEFAULT 0,
  public_updated_at TEXT NOT NULL DEFAULT '',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tournament_directors (
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'td' CHECK(role IN ('owner', 'td')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (tournament_id, user_id)
);

CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK(kind IN ('signup', 'co_td')),
  tournament_id TEXT REFERENCES tournaments(id) ON DELETE CASCADE,
  email TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  used_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invites_tournament ON invites(tournament_id);
CREATE INDEX IF NOT EXISTS idx_invites_creator ON invites(created_by, kind);

CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  last_name TEXT NOT NULL,
  first_name TEXT NOT NULL,
  rank INTEGER NOT NULL,
  rating INTEGER NOT NULL,
  country TEXT NOT NULL DEFAULT 'DE',
  club TEXT NOT NULL DEFAULT '',
  egd_pin TEXT,
  status TEXT NOT NULL DEFAULT 'preliminary' CHECK(status IN ('preliminary', 'final')),
  mm_adjust INTEGER NOT NULL DEFAULT 0,
  supergroup INTEGER NOT NULL DEFAULT 0,
  participating_rounds_json TEXT,
  previous_order INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_players_tournament_status ON players(tournament_id, status);
CREATE INDEX IF NOT EXISTS idx_players_tournament_pin ON players(tournament_id, egd_pin);

CREATE TABLE IF NOT EXISTS rounds (
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  round_number INTEGER NOT NULL,
  draw_id TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'published')),
  warnings_json TEXT NOT NULL DEFAULT '[]',
  stats_json TEXT,
  published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tournament_id, round_number)
);

CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  round_number INTEGER NOT NULL,
  table_number INTEGER NOT NULL,
  white_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  black_id TEXT REFERENCES players(id) ON DELETE CASCADE,
  handicap INTEGER NOT NULL DEFAULT 0,
  result TEXT NOT NULL DEFAULT 'unknown',
  drawn_up_down INTEGER NOT NULL DEFAULT 0,
  locked INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tournament_id, round_number) REFERENCES rounds(tournament_id, round_number) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_games_tournament_round ON games(tournament_id, round_number, table_number);

CREATE TABLE IF NOT EXISTS pair_constraints (
  id TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  player_a TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  player_b TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('forbidden', 'unwanted')),
  created_at TEXT NOT NULL,
  UNIQUE (tournament_id, player_a, player_b)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  details_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_tournament ON audit_log(tournament_id, id DESC);

CREATE TABLE IF NOT EXISTS egd_players (
  pin TEXT PRIMARY KEY,
  last_name TEXT NOT NULL,
  first_name TEXT NOT NULL,
  norm_last TEXT NOT NULL,
  norm_first TEXT NOT NULL,
  country TEXT NOT NULL,
  club TEXT NOT NULL,
  grade TEXT NOT NULL,
  rank INTEGER NOT NULL,
  gor INTEGER NOT NULL,
  last_appearance TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_egd_norm_last ON egd_players(norm_last, gor DESC);
CREATE INDEX IF NOT EXISTS idx_egd_norm_first ON egd_players(norm_first, gor DESC);
CREATE INDEX IF NOT EXISTS idx_egd_norm_pair ON egd_players(norm_last, norm_first);
`;

export function nowIso(): string {
  return new Date().toISOString();
}

export function randomId(prefix?: string): string {
  const id = crypto.randomUUID();
  return prefix ? `${prefix}_${id}` : id;
}

export function openDatabase(dbPath: string = DEFAULT_DB_PATH): Database {
  if (dbPath !== ':memory:') {
    const dir = dirname(dbPath);
    if (dir && dir !== '.') {
      mkdirSync(dir, { recursive: true });
    }
  }
  const db = new Database(dbPath, { create: true });
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA synchronous = NORMAL;');
  migrateDatabase(db);
  return db;
}

export function migrateDatabase(db: Database): void {
  const runMigration = db.transaction(() => {
    db.exec(SCHEMA_SQL);

    // Additive column migrations for existing databases
    const tournamentCols = new Set(
      db.query<{ name: string }, []>('PRAGMA table_info(tournaments)').all().map((c) => c.name),
    );
    if (!tournamentCols.has('public_updated_at')) {
      db.exec("ALTER TABLE tournaments ADD COLUMN public_updated_at TEXT NOT NULL DEFAULT ''");
      db.exec("UPDATE tournaments SET public_updated_at = updated_at WHERE public_updated_at = ''");
    }

    const roundCols = new Set(
      db.query<{ name: string }, []>('PRAGMA table_info(rounds)').all().map((c) => c.name),
    );
    if (!roundCols.has('draw_id')) {
      db.exec("ALTER TABLE rounds ADD COLUMN draw_id TEXT NOT NULL DEFAULT ''");
    }
    if (!roundCols.has('version')) {
      db.exec('ALTER TABLE rounds ADD COLUMN version INTEGER NOT NULL DEFAULT 1');
    }

    const gameCols = new Set(
      db.query<{ name: string }, []>('PRAGMA table_info(games)').all().map((c) => c.name),
    );
    if (gameCols.has('komi')) {
      db.exec('ALTER TABLE games DROP COLUMN komi');
    }

    // Schema v4: drop global admin privileges & migrate legacy 'admin' invites to 'signup'
    const userCols = new Set(
      db.query<{ name: string }, []>('PRAGMA table_info(users)').all().map((c) => c.name),
    );
    if (userCols.has('is_admin')) {
      db.exec('ALTER TABLE users DROP COLUMN is_admin');
    }

    const inviteCols = new Set(
      db.query<{ name: string }, []>('PRAGMA table_info(invites)').all().map((c) => c.name),
    );
    const invitesTableSql =
      db
        .query<{ sql: string | null }, []>(
          `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'invites'`,
        )
        .get()?.sql ?? '';
    if (inviteCols.has('grant_admin') || invitesTableSql.includes("'admin'")) {
      db.exec(`
        CREATE TABLE invites_v4 (
          id TEXT PRIMARY KEY,
          token_hash TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL CHECK(kind IN ('signup', 'co_td')),
          tournament_id TEXT REFERENCES tournaments(id) ON DELETE CASCADE,
          email TEXT,
          created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          expires_at TEXT NOT NULL,
          used_at TEXT,
          used_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL
        );
        INSERT INTO invites_v4
          (id, token_hash, kind, tournament_id, email, created_by, expires_at, used_at, used_by, created_at)
        SELECT id,
               token_hash,
               CASE WHEN kind = 'admin' THEN 'signup' ELSE kind END,
               tournament_id,
               email,
               created_by,
               expires_at,
               used_at,
               used_by,
               created_at
        FROM invites;
        DROP TABLE invites;
        ALTER TABLE invites_v4 RENAME TO invites;
        CREATE INDEX IF NOT EXISTS idx_invites_tournament ON invites(tournament_id);
        CREATE INDEX IF NOT EXISTS idx_invites_creator ON invites(created_by, kind);
      `);
    }

    const existing = db
      .query<{ value: string }, [string]>('SELECT value FROM meta WHERE key = ?')
      .get('schema_version');
    if (!existing || existing.value !== '4') {
      setMeta(db, 'schema_version', '4');
    }
  });

  runMigration.immediate();
}

export function getMeta(db: Database, key: string): string | null {
  const row = db
    .query<{ value: string }, [string]>('SELECT value FROM meta WHERE key = ?')
    .get(key);
  return row ? row.value : null;
}

export function setMeta(db: Database, key: string, value: string): void {
  const now = nowIso();
  db.query(
    `INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, now);
}

export function logAudit(
  db: Database,
  tournamentId: string,
  userId: string | null,
  action: string,
  details: unknown,
): void {
  db.query(
    `INSERT INTO audit_log (tournament_id, user_id, action, details_json, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(tournamentId, userId, action, JSON.stringify(details ?? {}), nowIso());
}

let singletonDb: Database | null = null;

export function getDb(): Database {
  if (!singletonDb) {
    singletonDb = openDatabase(process.env.NIGIRI_DB_PATH || DEFAULT_DB_PATH);
  }
  return singletonDb;
}

export function setDbForTesting(db: Database | null): void {
  singletonDb = db;
}

export function closeDb(): void {
  if (singletonDb) {
    singletonDb.close();
    singletonDb = null;
  }
}
