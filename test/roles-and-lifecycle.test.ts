import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { parseCreateInviteArgs } from '../scripts/create-invite.ts';
import { parsePasswordResetArgs } from '../scripts/create-password-reset.ts';
import { formatDateRange } from '../src/lib/format.ts';
import {
  getTdStateLifecycleStatus,
  getTournamentLifecycleStatus,
  isPastCompletedRound,
  isRoundComplete,
} from '../src/lib/lifecycle.ts';
import {
  AuthError,
  canAccessTournament,
  createInvite,
  createPasswordReset,
  createSession,
  getInviteByToken,
  getPasswordResetByToken,
  getSessionUser,
  getTournamentRole,
  hashPassword,
  hashToken,
  listPendingCoTdInvites,
  loginWithPassword,
  redeemCoTdInviteForExistingUser,
  redeemInviteNewUser,
  redeemPasswordReset,
  revokeCoTdInvite,
} from '../src/server/auth.ts';
import { migrateDatabase, openDatabase } from '../src/server/db.ts';
import {
  addPlayer,
  createTournament,
  deleteTournament,
  getFullTdTournamentState,
  getTournamentById,
  listTournamentsForUser,
  removeDirector,
  requireTournamentOwner,
  ServiceError,
  updateDirectorRole,
  updateTournamentSettings,
} from '../src/server/tournaments.ts';
import { generateDraftRound, publishRound, updateGame } from '../src/server/rounds.ts';

async function createUser(db: Database, email: string, name: string, password = 'password-12345') {
  const inv = createInvite(db, { kind: 'signup', email });
  const { user, sessionToken } = await redeemInviteNewUser(db, inv.token, {
    email,
    name,
    password,
  });
  return { user, sessionToken };
}

describe('Derived tournament & round lifecycle', () => {
  const baseNow = Date.parse('2026-06-20T12:00:00.000Z');

  test('detects setup, in_progress, and finished (all rounds complete)', () => {
    expect(
      getTournamentLifecycleStatus(
        {
          totalRounds: 5,
          publishedRoundCount: 0,
          publishedGameCount: 0,
          unknownPublishedGames: 0,
          endDate: '2026-05-01',
          updatedAt: '2026-05-01T10:00:00.000Z',
        },
        baseNow,
      ),
    ).toBe('setup');

    // All rounds published, 1 game still unknown -> still in_progress
    expect(
      getTournamentLifecycleStatus(
        {
          totalRounds: 3,
          publishedRoundCount: 3,
          publishedGameCount: 12,
          unknownPublishedGames: 1,
          endDate: '2026-06-20',
          updatedAt: '2026-06-20T11:00:00.000Z',
        },
        baseNow,
      ),
    ).toBe('in_progress');

    // All rounds published and all non-bye games have results -> finished immediately
    expect(
      getTournamentLifecycleStatus(
        {
          totalRounds: 3,
          publishedRoundCount: 3,
          publishedGameCount: 12,
          unknownPublishedGames: 0,
          endDate: '2026-06-21',
          updatedAt: '2026-06-20T11:59:00.000Z',
        },
        baseNow,
      ),
    ).toBe('finished');
  });

  test('marks old idle partial tournament finished only when BOTH endDate and updatedAt are >7 days old', () => {
    // Old endDate (forgotten default date), but updated 10 minutes ago -> NOT finished
    expect(
      getTournamentLifecycleStatus(
        {
          totalRounds: 5,
          publishedRoundCount: 2,
          publishedGameCount: 10,
          unknownPublishedGames: 2,
          endDate: '2026-06-01',
          updatedAt: '2026-06-20T11:50:00.000Z',
        },
        baseNow,
      ),
    ).toBe('in_progress');

    // Old endDate AND idle >7 days -> finished
    expect(
      getTournamentLifecycleStatus(
        {
          totalRounds: 5,
          publishedRoundCount: 2,
          publishedGameCount: 10,
          unknownPublishedGames: 2,
          endDate: '2026-06-10',
          updatedAt: '2026-06-10T18:00:00.000Z',
        },
        baseNow,
      ),
    ).toBe('finished');

    // Invalid/empty/non-string endDate never throws or falsely finishes an incomplete tournament
    expect(
      getTournamentLifecycleStatus(
        {
          totalRounds: 5,
          publishedRoundCount: 1,
          publishedGameCount: 4,
          unknownPublishedGames: 1,
          endDate: '',
          updatedAt: '2025-01-01T00:00:00.000Z',
        },
        baseNow,
      ),
    ).toBe('in_progress');
    expect(
      getTournamentLifecycleStatus(
        {
          totalRounds: 5,
          publishedRoundCount: 1,
          publishedGameCount: 4,
          unknownPublishedGames: 1,
          endDate: 20250101,
          updatedAt: '2025-01-01T00:00:00.000Z',
        },
        baseNow,
      ),
    ).toBe('in_progress');

    // Impossible calendar dates like 2026-02-30 are rejected rather than normalized
    expect(
      getTournamentLifecycleStatus(
        {
          totalRounds: 5,
          publishedRoundCount: 1,
          publishedGameCount: 4,
          unknownPublishedGames: 1,
          endDate: '2026-02-30',
          updatedAt: '2025-01-01T00:00:00.000Z',
        },
        baseNow,
      ),
    ).toBe('in_progress');
    expect(formatDateRange(20260620, null, 'en')).toBe('');

    // Open draft round prevents finished status even if publishedRoundCount >= totalRounds
    expect(
      getTournamentLifecycleStatus(
        {
          totalRounds: 1,
          publishedRoundCount: 1,
          draftRoundCount: 1,
          publishedGameCount: 4,
          unknownPublishedGames: 0,
          endDate: '2026-06-21',
          updatedAt: '2026-06-20T11:59:00.000Z',
        },
        baseNow,
      ),
    ).toBe('in_progress');
  });

  test('isPastCompletedRound locks completed earlier rounds but keeps incomplete or latest rounds open', () => {
    const r1Done = {
      roundNumber: 1,
      status: 'published' as const,
      games: [
        { blackId: 'p2', result: 'white' as const },
        { blackId: null, result: 'unknown' as const },
      ],
    };
    const r1Incomplete = {
      roundNumber: 1,
      status: 'published' as const,
      games: [{ blackId: 'p2', result: 'unknown' as const }],
    };
    const r2Draft = {
      roundNumber: 2,
      status: 'draft' as const,
      games: [{ blackId: 'p2', result: 'white' as const }],
    };

    expect(isRoundComplete(r1Done)).toBe(true);
    expect(isRoundComplete(r1Incomplete)).toBe(false);
    expect(isRoundComplete(r2Draft)).toBe(false);

    // Earlier completed round locks once Round 2 exists
    expect(isPastCompletedRound(r1Done, 2)).toBe(true);
    // Latest round never triggers past-round lock
    expect(isPastCompletedRound(r1Done, 1)).toBe(false);
    // Earlier round with an adjourned/unknown game stays unlocked
    expect(isPastCompletedRound(r1Incomplete, 2)).toBe(false);
  });

  test('listTournamentsForUser and TD desk lifecycle agree across setup, draft, in_progress, and finished, and guard totalRounds/dates', async () => {
    const db = openDatabase(':memory:');
    try {
      const { user } = await createUser(db, 'td@example.org', 'Alice');
      const t = createTournament(db, user, {
        name: 'Mini Cup',
        slug: 'mini-cup',
        totalRounds: 2,
      });
      addPlayer(db, t, user, { lastName: 'One', firstName: 'A', rank: 0, status: 'final' });
      addPlayer(db, t, user, { lastName: 'Two', firstName: 'B', rank: 0, status: 'final' });

      const expectAgree = (expected: 'setup' | 'in_progress' | 'finished') => {
        const dash = listTournamentsForUser(db, user)[0]!.lifecycleStatus;
        const desk = getTdStateLifecycleStatus(
          getFullTdTournamentState(db, getTournamentById(db, t.id)!, user),
        );
        expect(dash).toBe(expected);
        expect(desk).toBe(expected);
      };

      expectAgree('setup');

      const r1 = generateDraftRound(db, t, user);
      expectAgree('setup');

      publishRound(db, t, 1, user, { expectedDrawId: r1.drawId, expectedVersion: r1.version });
      expectAgree('in_progress');

      updateGame(db, t, r1.games[0]!.id, user, {
        result: 'white',
        expectedVersion: r1.games[0]!.version,
      });
      expectAgree('in_progress');

      // Generate R2 draft -> cannot reduce totalRounds below 2
      const r2 = generateDraftRound(db, getTournamentById(db, t.id)!, user);
      expect(() =>
        updateTournamentSettings(db, getTournamentById(db, t.id)!, user, {
          config: { totalRounds: 1 },
        }),
      ).toThrow(/Round 2/);
      expect(() =>
        updateTournamentSettings(db, getTournamentById(db, t.id)!, user, {
          config: { endDate: 20260620 as unknown as string },
        }),
      ).toThrow(/date/i);
      expect(() =>
        updateTournamentSettings(db, getTournamentById(db, t.id)!, user, {
          config: { endDate: '2026-02-30' },
        }),
      ).toThrow(/date/i);
      expectAgree('in_progress');

      publishRound(db, getTournamentById(db, t.id)!, 2, user, {
        expectedDrawId: r2.drawId,
        expectedVersion: r2.version,
      });
      expectAgree('in_progress');

      updateGame(db, getTournamentById(db, t.id)!, r2.games[0]!.id, user, {
        result: 'black',
        expectedVersion: r2.games[0]!.version,
      });
      expectAgree('finished');

      // Stale TournamentRow with higher totalRounds cannot generate an extra round after totalRounds is lowered
      const staleWithMoreRounds = {
        ...getTournamentById(db, t.id)!,
        config: { ...getTournamentById(db, t.id)!.config, totalRounds: 5 },
      };
      expect(() => generateDraftRound(db, staleWithMoreRounds, user)).toThrow(/configured for 2 rounds/);

      // Deleting a tournament with published rounds requires confirmSlug
      expect(() => deleteTournament(db, getTournamentById(db, t.id)!, user)).toThrow(
        /confirm/i,
      );
      deleteTournament(db, getTournamentById(db, t.id)!, user, { confirmSlug: 'mini-cup' });
      expect(listTournamentsForUser(db, user)).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('Per-tournament roles (owner vs td) and tenant isolation', () => {
  test('enforces owner-only management, last-owner guard, leave, and tenant isolation', async () => {
    const db = openDatabase(':memory:');
    try {
      const { user: owner } = await createUser(db, 'owner@example.org', 'Owner');
      const { user: coTd } = await createUser(db, 'cotd@example.org', 'CoTD');
      const { user: outsider } = await createUser(db, 'outsider@example.org', 'Outsider');

      const t = createTournament(db, owner, { name: 'Berlin Open', slug: 'berlin-open' });

      // Outsider cannot see or access owner's tournament
      expect(listTournamentsForUser(db, outsider)).toEqual([]);
      expect(canAccessTournament(db, t.id, outsider)).toBe(false);

      // Owner creates co-TD invite, lists pending, and can revoke
      const revInv = createInvite(db, {
        kind: 'co_td',
        tournamentId: t.id,
        email: 'never@example.org',
        createdBy: owner.id,
      });
      expect(listPendingCoTdInvites(db, t.id).length).toBe(1);
      expect(revokeCoTdInvite(db, t.id, revInv.id)).toBe(true);
      expect(listPendingCoTdInvites(db, t.id).length).toBe(0);
      expect(getInviteByToken(db, revInv.token)).toBeNull();

      // Invite coTd and verify role & visibility
      const coInv = createInvite(db, {
        kind: 'co_td',
        tournamentId: t.id,
        email: coTd.email,
        createdBy: owner.id,
      });
      redeemCoTdInviteForExistingUser(db, coInv.token, coTd);
      expect(getTournamentRole(db, t.id, coTd.id)).toBe('td');

      const ownerState = getFullTdTournamentState(db, t, owner);
      const coTdState = getFullTdTournamentState(db, t, coTd);
      expect(ownerState.myRole).toBe('owner');
      expect(coTdState.myRole).toBe('td');
      expect(coTdState.pendingInvites).toEqual([]);
      // Audit log never leaks owner-only invite details to non-owner TDs
      db.query(
        `INSERT INTO audit_log (tournament_id, user_id, action, details_json, created_at)
         VALUES (?, ?, 'co_td_invite_created', ?, ?)`,
      ).run(t.id, owner.id, JSON.stringify({ email: 'secret@example.org' }), new Date().toISOString());
      expect(
        getFullTdTournamentState(db, t, owner).auditLog.some(
          (a) => a.action === 'co_td_invite_created',
        ),
      ).toBe(true);
      expect(
        getFullTdTournamentState(db, t, coTd).auditLog.some(
          (a) => a.action === 'co_td_invite_created',
        ),
      ).toBe(false);

      // Non-owner cannot pass requireTournamentOwner, promote, remove others, or delete
      expect(() => requireTournamentOwner(db, t.slug, coTd)).toThrow(ServiceError);
      expect(() => updateDirectorRole(db, t, coTd, coTd.id, 'owner')).toThrow(ServiceError);
      expect(() => removeDirector(db, t, coTd, owner.id)).toThrow(ServiceError);
      expect(() => deleteTournament(db, t, coTd)).toThrow(ServiceError);

      // Sole owner cannot demote or leave
      expect(() => updateDirectorRole(db, t, owner, owner.id, 'td')).toThrow(/at least one owner/i);
      expect(() => removeDirector(db, t, owner, owner.id)).toThrow(/at least one owner/i);

      // Promote coTd -> owner, then original owner CAN leave cleanly
      updateDirectorRole(db, t, owner, coTd.id, 'owner');
      expect(getTournamentRole(db, t.id, coTd.id)).toBe('owner');

      const left = removeDirector(db, t, owner, owner.id);
      expect(left.leftSelf).toBe(true);
      expect(canAccessTournament(db, t.id, owner)).toBe(false);
      expect(canAccessTournament(db, t.id, coTd)).toBe(true);

      // After removal, stale TournamentRow handles cannot write players or rounds
      expect(() =>
        addPlayer(db, t, owner, { lastName: 'Ghost', firstName: 'G', rank: 0, status: 'final' }),
      ).toThrow(ServiceError);

      // Now coTd is sole owner and can delete the tournament
      deleteTournament(db, t, coTd);
      expect(listTournamentsForUser(db, coTd)).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('CLI password reset & schema v3 -> v4 migration', () => {
  test('password reset hashes token, invalidates old sessions & other resets, and logs in with new password', async () => {
    const db = openDatabase(':memory:');
    try {
      const { user, sessionToken: oldSession1 } = await createUser(
        db,
        'forgot@example.org',
        'Forgot TD',
        'old-password-1234',
      );
      const oldSession2 = createSession(db, user.id).token;

      expect(() => createPasswordReset(db, { email: 'missing@example.org' })).toThrow(AuthError);
      expect(() => createPasswordReset(db, { email: user.email, expiresInHours: 0 })).toThrow(AuthError);
      expect(() => createPasswordReset(db, { email: user.email, expiresInHours: 200 })).toThrow(AuthError);

      const rst1 = createPasswordReset(db, { email: user.email, expiresInHours: 24 });
      const rst2 = createPasswordReset(db, { email: user.email, expiresInHours: 24 });

      // Raw token is never stored in DB
      const rawRow = db
        .query<{ id: string }, [string]>('SELECT id FROM password_resets WHERE token_hash = ?')
        .get(rst1.token);
      expect(rawRow).toBeNull();
      expect(getPasswordResetByToken(db, rst1.token)?.email).toBe('forgot@example.org');

      // Short password rejected without consuming token
      await expect(redeemPasswordReset(db, rst1.token, 'short')).rejects.toThrow(/at least 10/i);
      expect(getPasswordResetByToken(db, rst1.token)).not.toBeNull();

      // Valid reset succeeds, sets new Argon2id password, revokes old sessions & other reset links
      const redeemed = await redeemPasswordReset(db, rst1.token, 'new-strong-password-5678');
      expect(redeemed.user.id).toBe(user.id);
      expect(getSessionUser(db, oldSession1)).toBeNull();
      expect(getSessionUser(db, oldSession2)).toBeNull();
      expect(getSessionUser(db, redeemed.sessionToken)?.id).toBe(user.id);
      expect(getPasswordResetByToken(db, rst1.token)).toBeNull();
      expect(getPasswordResetByToken(db, rst2.token)).toBeNull();

      // Old password fails, new password succeeds, legacy >256-char password still authenticates, huge DoS payload rejected
      expect(await loginWithPassword(db, user.email, 'old-password-1234')).toBeNull();
      expect(await loginWithPassword(db, user.email, 'x'.repeat(5000))).toBeNull();
      const legacyLongPw = 'L'.repeat(300);
      const legacyLongHash = await hashPassword(legacyLongPw);
      db.query(
        `INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('usr_longpw', 'longpw@example.org', 'Long PW', ?, '2026-01-01T00:00:00Z')`,
      ).run(legacyLongHash);
      expect((await loginWithPassword(db, 'longpw@example.org', legacyLongPw))?.user.id).toBe(
        'usr_longpw',
      );
      const loginOk = await loginWithPassword(db, user.email, 'new-strong-password-5678');
      expect(loginOk?.user.id).toBe(user.id);

      // Concurrent login with old password racing a password reset never leaves an old-password session valid
      const rstRace = createPasswordReset(db, { email: user.email, expiresInHours: 1 });
      const [raceLogin, raceReset] = await Promise.all([
        loginWithPassword(db, user.email, 'new-strong-password-5678'),
        redeemPasswordReset(db, rstRace.token, 'post-race-password-9999'),
      ]);
      expect(raceReset.user.id).toBe(user.id);
      if (raceLogin) {
        // If login completed strictly before reset committed, reset must have deleted its session
        expect(getSessionUser(db, raceLogin.sessionToken)).toBeNull();
      }
      expect(getSessionUser(db, raceReset.sessionToken)?.id).toBe(user.id);
    } finally {
      db.close();
    }
  });

  test('migrates legacy v3 SQLite schema (is_admin, grant_admin, kind=admin) to v4 cleanly', () => {
    const db = new Database(':memory:');
    try {
      db.exec('PRAGMA foreign_keys = ON;');
      // Build legacy v3 tables
      db.exec(`
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL UNIQUE COLLATE NOCASE,
          name TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          is_admin INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE TABLE tournaments (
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
        CREATE TABLE invites (
          id TEXT PRIMARY KEY,
          token_hash TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL CHECK(kind IN ('admin', 'co_td')),
          grant_admin INTEGER NOT NULL DEFAULT 0,
          tournament_id TEXT REFERENCES tournaments(id) ON DELETE CASCADE,
          email TEXT,
          created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          expires_at TEXT NOT NULL,
          used_at TEXT,
          used_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL
        );
      `);
      db.query(
        `INSERT INTO users (id, email, name, password_hash, is_admin, created_at)
         VALUES ('usr_legacy', 'legacy@example.org', 'Legacy Admin', 'hash', 1, '2026-01-01T00:00:00Z')`,
      ).run();
      const legacyToken = 'legacy-invite-token-value';
      db.query(
        `INSERT INTO invites (id, token_hash, kind, grant_admin, tournament_id, email, created_by, expires_at, created_at)
         VALUES ('inv_legacy', ?, 'admin', 1, NULL, 'new@example.org', 'usr_legacy', '2099-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
      ).run(hashToken(legacyToken));

      migrateDatabase(db);

      // Users table no longer has is_admin; user row preserved
      const userCols = db
        .query<{ name: string }, []>('PRAGMA table_info(users)')
        .all()
        .map((c) => c.name);
      expect(userCols).not.toContain('is_admin');
      const user = db
        .query<{ email: string }, []>(`SELECT email FROM users WHERE id = 'usr_legacy'`)
        .get();
      expect(user?.email).toBe('legacy@example.org');

      // Legacy 'admin' invite migrated to 'signup' and still redeemable
      const invCols = db
        .query<{ name: string }, []>('PRAGMA table_info(invites)')
        .all()
        .map((c) => c.name);
      expect(invCols).not.toContain('grant_admin');
      const preview = getInviteByToken(db, legacyToken);
      expect(preview?.kind).toBe('signup');
      expect(preview?.email).toBe('new@example.org');

      // Running migrateDatabase a second time is idempotent
      migrateDatabase(db);
      expect(getInviteByToken(db, legacyToken)?.kind).toBe('signup');
    } finally {
      db.close();
    }
  });

  test('CLI argument parsers validate options and reject legacy --admin flag', () => {
    expect(() => parseCreateInviteArgs(['--admin'])).toThrow(/Unknown option/);
    expect(() => parseCreateInviteArgs(['--days', '0'])).toThrow(/between 1 and 90/);
    expect(parseCreateInviteArgs(['--email', 'a@b.de', '--days', '14']).days).toBe(14);

    expect(() => parsePasswordResetArgs([])).toThrow(/--email/);
    expect(() => parsePasswordResetArgs(['--email', 'a@b.de', '--hours', '200'])).toThrow(
      /between 1 and 168/,
    );
    expect(() => parsePasswordResetArgs(['--email', 'a@b.de', '--bad'])).toThrow(/Unknown option/);
    const parsedReset = parsePasswordResetArgs(['--email', 'a@b.de', '--hours', '12'], {
      NIGIRI_BASE_URL: 'https://nigiri.example.com/',
      NIGIRI_DB_PATH: '/var/lib/nigiri/nigiri.db',
    });
    expect(parsedReset.email).toBe('a@b.de');
    expect(parsedReset.hours).toBe(12);
    expect(parsedReset.baseUrl).toBe('https://nigiri.example.com');
    expect(parsedReset.dbPath).toBe('/var/lib/nigiri/nigiri.db');
  });
});
