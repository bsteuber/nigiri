import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  canAccessTournament,
  createInvite,
  deleteSession,
  getInviteByToken,
  getSessionUser,
  hashToken,
  loginWithPassword,
  redeemCoTdInviteForExistingUser,
  redeemInviteNewUser,
} from '../src/server/auth.ts';
import { openDatabase } from '../src/server/db.ts';
import { createTournament } from '../src/server/tournaments.ts';

describe('SQLite WAL persistence & Argon2id invite auth', () => {
  test('opens file DB in WAL mode with all required schema tables', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nigiri-db-'));
    const dbPath = join(dir, 'test.db');
    const db = openDatabase(dbPath);
    try {
      const mode = db.query<{ journal_mode: string }, []>('PRAGMA journal_mode;').get();
      expect(mode?.journal_mode.toLowerCase()).toBe('wal');

      const tables = db
        .query<{ name: string }, []>(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
        )
        .all()
        .map((r) => r.name);

      for (const required of [
        'meta',
        'users',
        'sessions',
        'password_resets',
        'invites',
        'tournaments',
        'tournament_directors',
        'players',
        'rounds',
        'games',
        'pair_constraints',
        'audit_log',
        'egd_players',
      ]) {
        expect(tables).toContain(required);
      }
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('admin CLI mints single-use invite, Argon2id hashes password, stores SHA-256 session hash only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nigiri-cli-'));
    const dbPath = join(dir, 'cli.db');
    try {
      const proc = Bun.spawn(
        [
          'bun',
          'run',
          'scripts/create-invite.ts',
          '--email',
          'td@example.org',
          '--base-url',
          'https://nigiri.example.com',
          '--db',
          dbPath,
        ],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      const stdout = await new Response(proc.stdout).text();
      const exitCode = await proc.exited;
      expect(exitCode).toBe(0);

      const urlMatch = stdout.match(/https:\/\/nigiri\.example\.com\/invite\?token=([A-Za-z0-9_-]+)/);
      expect(urlMatch).not.toBeNull();
      const token = urlMatch![1]!;

      const db = openDatabase(dbPath);
      try {
        // Raw invite token is not stored in SQLite
        const rawInDb = db
          .query<{ id: string }, [string]>('SELECT id FROM invites WHERE token_hash = ?')
          .get(token);
        expect(rawInDb).toBeNull();

        const preview = getInviteByToken(db, token);
        expect(preview?.kind).toBe('signup');
        expect(preview?.email).toBe('td@example.org');

        // Wrong email rejected
        await expect(
          redeemInviteNewUser(db, token, {
            email: 'other@example.org',
            name: 'Intruder',
            password: 'correct-horse-battery',
          }),
        ).rejects.toThrow(/different email/i);

        // Short password rejected
        await expect(
          redeemInviteNewUser(db, token, {
            email: 'td@example.org',
            name: 'Anna TD',
            password: 'short',
          }),
        ).rejects.toThrow(/at least 10/i);

        // Valid redemption succeeds
        const res = await redeemInviteNewUser(db, token, {
          email: 'TD@example.org',
          name: 'Anna TD',
          password: 'super-secure-go-password',
        });
        expect(res.user.email).toBe('td@example.org');
        expect(res.sessionToken.length).toBeGreaterThanOrEqual(40); // 256-bit base64url

        // Password stored as Argon2id hash
        const userRow = db
          .query<{ password_hash: string }, [string]>(
            'SELECT password_hash FROM users WHERE id = ?',
          )
          .get(res.user.id);
        expect(userRow?.password_hash.startsWith('$argon2id$')).toBe(true);

        // Session stored as SHA-256 hash, never raw
        const rawSession = db
          .query<{ token_hash: string }, [string]>(
            'SELECT token_hash FROM sessions WHERE token_hash = ?',
          )
          .get(res.sessionToken);
        expect(rawSession).toBeNull();
        const hashedSession = db
          .query<{ token_hash: string }, [string]>(
            'SELECT token_hash FROM sessions WHERE token_hash = ?',
          )
          .get(hashToken(res.sessionToken));
        expect(hashedSession).not.toBeNull();

        // Session lookup & logout
        expect(getSessionUser(db, res.sessionToken)?.id).toBe(res.user.id);
        deleteSession(db, res.sessionToken);
        expect(getSessionUser(db, res.sessionToken)).toBeNull();

        // Single-use invite cannot be reused
        expect(getInviteByToken(db, token)).toBeNull();
        await expect(
          redeemInviteNewUser(db, token, {
            email: 'td@example.org',
            name: 'Reuse',
            password: 'super-secure-go-password',
          }),
        ).rejects.toThrow(/invalid, expired, or already used/i);

        // Password login works & rejects wrong password
        const badLogin = await loginWithPassword(db, 'td@example.org', 'wrong-password');
        expect(badLogin).toBeNull();
        const goodLogin = await loginWithPassword(db, 'td@example.org', 'super-secure-go-password');
        expect(goodLogin?.user.id).toBe(res.user.id);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('co-TD invites grant scoped access to one tournament for new and existing TDs', async () => {
    const db = openDatabase(':memory:');
    try {
      const ownerInv = createInvite(db, { kind: 'signup' });
      const { user: owner } = await redeemInviteNewUser(db, ownerInv.token, {
        email: 'owner@example.org',
        name: 'Owner',
        password: 'owner-password-123',
      });

      const t1 = createTournament(db, owner, { name: 'Pincer 2027', slug: 'pincer-2027' });
      const t2 = createTournament(db, owner, { name: 'Other Cup', slug: 'other-cup' });

      // Co-TD invite redeemed by new account
      const coInv1 = createInvite(db, {
        kind: 'co_td',
        tournamentId: t1.id,
        createdBy: owner.id,
      });
      const co1 = await redeemInviteNewUser(db, coInv1.token, {
        email: 'cotd1@example.org',
        name: 'Co-TD One',
        password: 'cotd-password-123',
      });
      expect(co1.tournamentSlug).toBe('pincer-2027');
      expect(canAccessTournament(db, t1.id, co1.user)).toBe(true);
      expect(canAccessTournament(db, t2.id, co1.user)).toBe(false);

      // Co-TD invite redeemed by already-existing user
      const otherInv = createInvite(db, { kind: 'signup' });
      const { user: existingTd } = await redeemInviteNewUser(db, otherInv.token, {
        email: 'existing@example.org',
        name: 'Existing TD',
        password: 'existing-password-123',
      });
      expect(canAccessTournament(db, t1.id, existingTd)).toBe(false);

      const coInv2 = createInvite(db, {
        kind: 'co_td',
        tournamentId: t1.id,
        email: 'existing@example.org',
        createdBy: owner.id,
      });
      const joined = redeemCoTdInviteForExistingUser(db, coInv2.token, existingTd);
      expect(joined.tournamentSlug).toBe('pincer-2027');
      expect(canAccessTournament(db, t1.id, existingTd)).toBe(true);
      expect(canAccessTournament(db, t2.id, existingTd)).toBe(false);
    } finally {
      db.close();
    }
  });
});
