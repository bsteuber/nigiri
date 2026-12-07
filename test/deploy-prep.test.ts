import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseBackupArgs, runOnlineBackup } from '../scripts/backup-db.ts';
import {
  AuthError,
  createInvite,
  getInviteByToken,
  listPendingAdminInvites,
  redeemInviteNewUser,
  revokeAdminInvite,
} from '../src/server/auth.ts';
import { openDatabase } from '../src/server/db.ts';
import {
  formatRedactedError,
  getInviteBaseOrigin,
  isSameOriginMutation,
  isSecureRequest,
  parseAllowedOrigins,
  redactInviteSecrets,
} from '../src/server/http.ts';
import { publicSseHub } from '../src/server/sse.ts';

describe('Multi-origin CSRF & proxy origin helpers', () => {
  const multiEnv = {
    TRUST_PROXY: '1',
    ALLOWED_ORIGINS: 'https://nigiri.example.com, https://turniere.example.de/, https://tournaments.example.eu',
    NODE_ENV: 'production',
  };

  test('parses and normalizes ALLOWED_ORIGINS and fails closed on invalid or empty config', () => {
    expect(parseAllowedOrigins({})).toBeNull();
    const allowed = parseAllowedOrigins(multiEnv);
    expect(allowed).not.toBeNull();
    expect([...allowed!]).toEqual([
      'https://nigiri.example.com',
      'https://turniere.example.de',
      'https://tournaments.example.eu',
    ]);

    expect([...parseAllowedOrigins({ ALLOWED_ORIGINS: 'https://nigiri.example.com:443,http://127.0.0.1:80' })!]).toEqual([
      'https://nigiri.example.com',
      'http://127.0.0.1',
    ]);

    expect(() => parseAllowedOrigins({ ALLOWED_ORIGINS: '' })).toThrow();
    expect(() => parseAllowedOrigins({ ALLOWED_ORIGINS: '   ' })).toThrow();
    expect(() => parseAllowedOrigins({ ALLOWED_ORIGINS: 'not-a-url' })).toThrow();
    expect(() => parseAllowedOrigins({ ALLOWED_ORIGINS: ',,,' })).toThrow();
    expect(() => parseAllowedOrigins({ ALLOWED_ORIGINS: 'https://ok.example,' })).toThrow();
    expect(() => parseAllowedOrigins({ ALLOWED_ORIGINS: 'https://ok.example/path' })).toThrow();
    expect(() => parseAllowedOrigins({ ALLOWED_ORIGINS: 'https://ok.example?x=1' })).toThrow();
    expect(() => parseAllowedOrigins({ ALLOWED_ORIGINS: 'https://user:pass@ok.example' })).toThrow();
    expect(() => parseAllowedOrigins({ ALLOWED_ORIGINS: 'https://ok.example,ftp://bad.example' })).toThrow();
    expect(() => parseAllowedOrigins({ ORIGIN: '' })).toThrow();
    expect(() => parseAllowedOrigins({ ORIGIN: '   ' })).toThrow();
    expect(() => parseAllowedOrigins({ ORIGIN: 'invalid-origin' })).toThrow();
    expect(() => parseAllowedOrigins({ ORIGIN: 'https://ok.example/sub' })).toThrow();
  });

  test('allows same-origin mutations on each configured host and blocks cross-domain or spoofed hosts', () => {
    const makeReq = (headers: Record<string, string>) =>
      new Request('http://127.0.0.1:8798/api/tournaments', { method: 'POST', headers });
    const internalUrl = new URL('http://127.0.0.1:8798/api/tournaments');

    // Valid same-origin on each configured domain
    for (const host of ['nigiri.example.com', 'turniere.example.de', 'tournaments.example.eu']) {
      expect(
        isSameOriginMutation(
          makeReq({
            origin: `https://${host}`,
            'x-forwarded-proto': 'https',
            'x-forwarded-host': host,
          }),
          internalUrl,
          multiEnv,
        ),
      ).toBe(true);
    }

    // Cross-domain between two allowed domains must be rejected
    expect(
      isSameOriginMutation(
        makeReq({
          origin: 'https://turniere.example.de',
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'tournaments.example.eu',
        }),
        internalUrl,
        multiEnv,
      ),
    ).toBe(false);

    // Unlisted origin rejected
    expect(
      isSameOriginMutation(
        makeReq({
          origin: 'https://evil.example',
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'nigiri.example.com',
        }),
        internalUrl,
        multiEnv,
      ),
    ).toBe(false);

    // Spoofed forwarded host without Origin rejected in multi-origin mode
    expect(
      isSameOriginMutation(
        makeReq({
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'evil.example',
        }),
        internalUrl,
        multiEnv,
      ),
    ).toBe(false);

    // Cross-site sec-fetch-site without Origin rejected
    expect(
      isSameOriginMutation(
        makeReq({
          'sec-fetch-site': 'cross-site',
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'turniere.example.de',
        }),
        internalUrl,
        multiEnv,
      ),
    ).toBe(false);
  });

  test('getInviteBaseOrigin uses trusted forwarded host and ignores spoofed host', () => {
    const internalUrl = new URL('http://127.0.0.1:8798/api/admin/invites');
    const legit = new Request(internalUrl, {
      headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'turniere.example.de' },
    });
    expect(getInviteBaseOrigin(legit, internalUrl, multiEnv)).toBe('https://turniere.example.de');

    const spoofed = new Request(internalUrl, {
      headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'phishing.example' },
    });
    expect(getInviteBaseOrigin(spoofed, internalUrl, multiEnv)).toBe('https://nigiri.example.com');
  });

  test('isSecureRequest handles multi-origin https and loopback dev cleanly', () => {
    const internalUrl = new URL('http://127.0.0.1:8798/api/auth/login');
    expect(isSecureRequest(new Request(internalUrl), internalUrl, multiEnv)).toBe(true);
    expect(
      isSecureRequest(new Request(internalUrl), internalUrl, {
        ORIGIN: 'http://127.0.0.1:8798',
        NODE_ENV: 'production',
      }),
    ).toBe(false);
  });

  test('redactInviteSecrets and formatRedactedError scrub invite bearer tokens from paths, queries, and nested errors', () => {
    expect(redactInviteSecrets('/invite?token=super-secret-token-123&lang=de')).toBe(
      '/invite?token=REDACTED&lang=de',
    );
    expect(redactInviteSecrets('/api/auth/invite?%74oken=super-secret-token-456')).toBe(
      '/api/auth/invite?%74oken=REDACTED',
    );
    expect(redactInviteSecrets('/invite/legacy-secret-token-123')).toBe('/invite/REDACTED');
    expect(
      redactInviteSecrets('Failed GET https://nigiri.example.com/invite?token=tok_abc123#top'),
    ).toBe('Failed GET https://nigiri.example.com/invite?token=REDACTED#top');

    const rootCause = new Error(
      'could not load https://nigiri.example.com/api/auth/invite?token=nested_tok_999',
    );
    const wrapped = new Error('request /invite?token=outer_tok_888 crashed', { cause: rootCause });
    const formatted = formatRedactedError(wrapped);
    expect(formatted).toContain('/invite?token=REDACTED');
    expect(formatted).toContain('/api/auth/invite?token=REDACTED');
    expect(formatted).not.toContain('outer_tok_888');
    expect(formatted).not.toContain('nested_tok_999');
  });
});

describe('Admin invite management & validation', () => {
  test('lists pending admin invites, validates inputs, and revokes unused invites', async () => {
    const db = openDatabase(':memory:');
    try {
      const inv1 = createInvite(db, {
        kind: 'admin',
        email: 'tester@example.com',
        grantAdmin: false,
        expiresInDays: 14,
      });
      const inv2 = createInvite(db, {
        kind: 'admin',
        grantAdmin: true,
        expiresInDays: 7,
      });

      expect(() =>
        createInvite(db, { kind: 'admin', email: 'not-an-email', expiresInDays: 7 }),
      ).toThrow(AuthError);
      expect(() => createInvite(db, { kind: 'admin', expiresInDays: 0 })).toThrow(AuthError);
      expect(() => createInvite(db, { kind: 'admin', expiresInDays: 91 })).toThrow(AuthError);

      const pending = listPendingAdminInvites(db);
      expect(pending.length).toBe(2);
      expect(pending.some((p) => p.id === inv1.id && p.email === 'tester@example.com' && !p.grantAdmin)).toBe(true);
      expect(pending.some((p) => p.id === inv2.id && p.email === null && p.grantAdmin)).toBe(true);

      // Revoking inv1 invalidates its token and removes it from pending list
      expect(revokeAdminInvite(db, inv1.id)).toBe(true);
      expect(revokeAdminInvite(db, inv1.id)).toBe(false);
      expect(getInviteByToken(db, inv1.token)).toBeNull();
      expect(listPendingAdminInvites(db).length).toBe(1);

      // Redeeming inv2 removes it from pending list and cannot be revoked afterwards
      await redeemInviteNewUser(db, inv2.token, {
        email: 'admin@example.com',
        name: 'Admin User',
        password: 'super-secure-password',
      });
      expect(listPendingAdminInvites(db).length).toBe(0);
      expect(revokeAdminInvite(db, inv2.id)).toBe(false);
    } finally {
      db.close();
    }
  });
});

describe('Graceful SSE shutdown & SQLite online backup', () => {
  test('publicSseHub.beginShutdown drains active streams and refuses new ones', () => {
    try {
      let closedCount = 0;
      const unsub = publicSseHub.subscribe('shutdown-test', () => {});
      const unreg = publicSseHub.registerCloser(() => {
        closedCount += 1;
        unsub();
      });
      expect(publicSseHub.subscriberCount('shutdown-test')).toBe(1);
      expect(publicSseHub.activeConnectionCount()).toBeGreaterThanOrEqual(1);

      publicSseHub.beginShutdown();
      expect(publicSseHub.isShuttingDown()).toBe(true);
      expect(closedCount).toBe(1);
      expect(publicSseHub.subscriberCount('shutdown-test')).toBe(0);
      expect(publicSseHub.activeConnectionCount()).toBe(0);

      // Late subscriber/closer arriving during shutdown is immediately drained
      let lateClosed = 0;
      publicSseHub.subscribe('shutdown-test', () => {});
      publicSseHub.registerCloser(() => {
        lateClosed += 1;
      });
      expect(publicSseHub.subscriberCount('shutdown-test')).toBe(0);
      expect(lateClosed).toBe(1);
      unreg();
    } finally {
      publicSseHub.resetShutdownForTesting();
    }
  });

  test('parseBackupArgs rejects unknown options and honors NIGIRI_BACKUP_DIR and --keep-days', () => {
    const parsed = parseBackupArgs(['--keep-days', '90'], {
      NIGIRI_DB_PATH: '/tmp/test-nigiri.db',
      NIGIRI_BACKUP_DIR: '/tmp/test-backups',
    });
    expect(parsed.dbPath).toBe('/tmp/test-nigiri.db');
    expect(parsed.outDir).toBe('/tmp/test-backups');
    expect(parsed.keepDays).toBe(90);

    expect(() => parseBackupArgs(['--retain-days', '90'], {})).toThrow(/Unknown option/);
    expect(() => parseBackupArgs(['--keep-days', '0'], {})).toThrow(/positive integer/);
    expect(() => parseBackupArgs(['--keep-days', '30days'], {})).toThrow(/positive integer/);
    expect(() => parseBackupArgs(['--db'], {})).toThrow(/Missing value/);
    expect(() => parseBackupArgs(['--out-dir', '--keep-days', '30'], {})).toThrow(/Missing value/);
    expect(() => parseBackupArgs(['--db', '--out-dir', '/tmp/backups'], {})).toThrow(/Missing value/);
  });

  test('runOnlineBackup publishes atomically with 0600 perms, leaves no temp files, and prunes expired backups', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nigiri-backup-test-'));
    try {
      const dbPath = join(dir, 'nigiri.db');
      const outDir = join(dir, 'backups');
      const db = openDatabase(dbPath);
      db.query(
        `INSERT INTO users (id, email, name, password_hash, is_admin, created_at)
         VALUES ('usr_1', 'td@example.com', 'Backup TD', 'hash', 1, '2026-12-07T00:00:00Z')`,
      ).run();

      // Seed an expired fake backup (40 days old) and a recent one
      const { backupPath: firstPath } = runOnlineBackup(dbPath, outDir, 30);
      const stalePath = join(outDir, 'nigiri-20250101T000000Z.db');
      writeFileSync(stalePath, 'stale');
      const oldDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
      utimesSync(stalePath, oldDate, oldDate);

      // Run a second backup in the same second: must allocate a distinct filename without overwriting firstPath
      const res = runOnlineBackup(dbPath, outDir, 30);
      expect(res.backupPath).not.toBe(firstPath);
      expect(res.pruned).toBe(1);
      expect(statSync(res.backupPath).mode & 0o777).toBe(0o600);
      expect(statSync(firstPath).mode & 0o777).toBe(0o600);

      const verifyDb = new Database(res.backupPath, { readonly: true });
      const row = verifyDb.query<{ email: string }, []>('SELECT email FROM users WHERE id = "usr_1"').get();
      verifyDb.close();
      expect(row?.email).toBe('td@example.com');

      // Failure AFTER VACUUM INTO creates the temp file must still clean up the temp file
      const { existsSync, readdirSync } = require('node:fs') as typeof import('node:fs');
      let seenTmpPath = '';
      expect(() =>
        runOnlineBackup(dbPath, outDir, 30, (tmpPath) => {
          seenTmpPath = tmpPath;
          expect(existsSync(tmpPath)).toBe(true);
          throw new Error('simulated publish failure');
        }),
      ).toThrow('simulated publish failure');
      expect(seenTmpPath).toContain('.tmp');
      expect(existsSync(seenTmpPath)).toBe(false);
      expect(readdirSync(outDir).some((f) => f.endsWith('.tmp'))).toBe(false);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
