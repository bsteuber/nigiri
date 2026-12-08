import type { Database } from 'bun:sqlite';
import { nowIso, randomId } from './db.ts';

export const SESSION_COOKIE_NAME = 'nigiri_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 256;
// Generous DoS cap on login so legacy >256-char passwords still authenticate while blocking huge payloads
const MAX_LOGIN_PASSWORD_LENGTH = 4096;

// Prevent concurrent requests for the same single-use token from queueing redundant Argon2 hashes
const inFlightInviteTokenHashes = new Set<string>();
const inFlightResetTokenHashes = new Set<string>();

// Precomputed dummy Argon2id hash for timing-safe failed login checks
let dummyHashPromise: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = Bun.password.hash('nigiri-timing-dummy-password', {
      algorithm: 'argon2id',
    });
  }
  return dummyHashPromise;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
}

export type InviteKind = 'signup' | 'co_td';
export type TournamentRole = 'owner' | 'td';

export interface InviteSummary {
  id: string;
  kind: InviteKind;
  email: string | null;
  tournamentId: string | null;
  tournamentSlug: string | null;
  tournamentName: string | null;
  expiresAt: string;
}

export interface PendingInvite {
  id: string;
  email: string | null;
  createdAt: string;
  expiresAt: string;
  createdByName: string | null;
}

export interface PasswordResetSummary {
  id: string;
  userId: string;
  email: string;
  name: string;
  expiresAt: string;
}

export function generateSecureToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString('base64url');
}

export function hashToken(token: string): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(token);
  return hasher.digest('hex');
}

export async function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, { algorithm: 'argon2id' });
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return Bun.password.verify(password, hash);
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function validateEmail(email: string): boolean {
  const clean = normalizeEmail(email);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) && clean.length <= 254;
}

export function createSession(db: Database, userId: string): { token: string; expiresAt: string } {
  const token = generateSecureToken();
  const tokenHash = hashToken(token);
  const now = nowIso();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  db.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`,
  ).run(tokenHash, userId, expiresAt, now);
  return { token, expiresAt };
}

export function getSessionUser(db: Database, rawToken: string | undefined | null): AuthUser | null {
  if (!rawToken) return null;
  const tokenHash = hashToken(rawToken);
  const now = nowIso();
  const row = db
    .query<{ id: string; email: string; name: string; expires_at: string }, [string]>(
      `SELECT u.id, u.email, u.name, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(tokenHash);
  if (!row) return null;
  if (row.expires_at <= now) {
    db.query('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  return {
    id: row.id,
    email: row.email,
    name: row.name,
  };
}

export function deleteSession(db: Database, rawToken: string | undefined | null): void {
  if (!rawToken) return;
  const tokenHash = hashToken(rawToken);
  db.query('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

export class AuthError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function createInvite(
  db: Database,
  options: {
    kind: InviteKind;
    tournamentId?: string | null;
    email?: string | null;
    createdBy?: string | null;
    expiresInDays?: number;
  },
): { id: string; token: string; expiresAt: string } {
  const id = randomId('inv');
  const token = generateSecureToken();
  const tokenHash = hashToken(token);
  const rawDays = options.expiresInDays ?? 7;
  if (!Number.isInteger(rawDays) || rawDays < 1 || rawDays > 90) {
    throw new AuthError(
      400,
      'invalid_expiry',
      'Invite expiration must be an integer between 1 and 90 days',
    );
  }
  const expiresAt = new Date(Date.now() + rawDays * 24 * 60 * 60 * 1000).toISOString();
  const rawEmail = options.email?.trim() ?? '';
  const email = rawEmail ? normalizeEmail(rawEmail) : null;
  if (email && !validateEmail(email)) {
    throw new AuthError(400, 'invalid_email', 'Please enter a valid email address');
  }
  if (options.kind === 'co_td' && !options.tournamentId) {
    throw new Error('co_td invite requires tournamentId');
  }
  db.query(
    `INSERT INTO invites (id, token_hash, kind, tournament_id, email, created_by, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    tokenHash,
    options.kind,
    options.tournamentId ?? null,
    email,
    options.createdBy ?? null,
    expiresAt,
    nowIso(),
  );
  return { id, token, expiresAt };
}

export function listPendingSignupInvitesForUser(db: Database, userId: string): PendingInvite[] {
  const now = nowIso();
  const rows = db
    .query<
      {
        id: string;
        email: string | null;
        created_at: string;
        expires_at: string;
        created_by_name: string | null;
      },
      [string, string]
    >(
      `SELECT i.id, i.email, i.created_at, i.expires_at,
              u.name AS created_by_name
       FROM invites i
       LEFT JOIN users u ON u.id = i.created_by
       WHERE i.kind = 'signup' AND i.created_by = ? AND i.used_at IS NULL AND i.expires_at > ?
       ORDER BY i.created_at DESC`,
    )
    .all(userId, now);
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    createdByName: r.created_by_name,
  }));
}

export function revokeSignupInvite(db: Database, inviteId: string, userId: string): boolean {
  const res = db
    .query(
      `DELETE FROM invites WHERE id = ? AND kind = 'signup' AND created_by = ? AND used_at IS NULL`,
    )
    .run(inviteId, userId);
  return res.changes === 1;
}

export function listPendingCoTdInvites(db: Database, tournamentId: string): PendingInvite[] {
  const now = nowIso();
  const rows = db
    .query<
      {
        id: string;
        email: string | null;
        created_at: string;
        expires_at: string;
        created_by_name: string | null;
      },
      [string, string]
    >(
      `SELECT i.id, i.email, i.created_at, i.expires_at,
              u.name AS created_by_name
       FROM invites i
       LEFT JOIN users u ON u.id = i.created_by
       WHERE i.kind = 'co_td' AND i.tournament_id = ? AND i.used_at IS NULL AND i.expires_at > ?
       ORDER BY i.created_at DESC`,
    )
    .all(tournamentId, now);
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    createdByName: r.created_by_name,
  }));
}

export function revokeCoTdInvite(db: Database, tournamentId: string, inviteId: string): boolean {
  const res = db
    .query(
      `DELETE FROM invites WHERE id = ? AND tournament_id = ? AND kind = 'co_td' AND used_at IS NULL`,
    )
    .run(inviteId, tournamentId);
  return res.changes === 1;
}

export function getInviteByToken(db: Database, rawToken: string): InviteSummary | null {
  if (!rawToken) return null;
  const tokenHash = hashToken(rawToken);
  const now = nowIso();
  const row = db
    .query<
      {
        id: string;
        kind: InviteKind;
        email: string | null;
        tournament_id: string | null;
        tournament_slug: string | null;
        tournament_name: string | null;
        expires_at: string;
        used_at: string | null;
      },
      [string]
    >(
      `SELECT i.id, i.kind, i.email, i.tournament_id,
              t.slug AS tournament_slug, t.name AS tournament_name,
              i.expires_at, i.used_at
       FROM invites i
       LEFT JOIN tournaments t ON t.id = i.tournament_id
       WHERE i.token_hash = ?`,
    )
    .get(tokenHash);
  if (!row || row.used_at !== null || row.expires_at <= now) return null;
  return {
    id: row.id,
    kind: row.kind,
    email: row.email,
    tournamentId: row.tournament_id,
    tournamentSlug: row.tournament_slug,
    tournamentName: row.tournament_name,
    expiresAt: row.expires_at,
  };
}

export async function redeemInviteNewUser(
  db: Database,
  rawToken: string,
  input: { email: string; name: string; password: string },
): Promise<{ user: AuthUser; sessionToken: string; tournamentSlug: string | null }> {
  const email = normalizeEmail(input.email);
  const name = input.name.trim();
  if (!validateEmail(email)) {
    throw new AuthError(400, 'invalid_email', 'Please enter a valid email address');
  }
  if (name.length < 1 || name.length > 120) {
    throw new AuthError(400, 'invalid_name', 'Please enter your name');
  }
  if (input.password.length < MIN_PASSWORD_LENGTH) {
    throw new AuthError(
      400,
      'weak_password',
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters`,
    );
  }
  if (input.password.length > MAX_PASSWORD_LENGTH) {
    throw new AuthError(
      400,
      'password_too_long',
      `Password must be at most ${MAX_PASSWORD_LENGTH} characters`,
    );
  }

  // Validate invite before hashing password so invalid tokens fail fast
  const preview = getInviteByToken(db, rawToken);
  if (!preview) {
    throw new AuthError(404, 'invalid_invite', 'Invite link is invalid, expired, or already used');
  }
  if (preview.email && preview.email !== email) {
    throw new AuthError(403, 'email_mismatch', 'This invite is restricted to a different email address');
  }

  const tokenHash = hashToken(rawToken);
  if (inFlightInviteTokenHashes.has(tokenHash)) {
    throw new AuthError(409, 'invite_in_progress', 'This invite is already being redeemed');
  }
  inFlightInviteTokenHashes.add(tokenHash);
  let passwordHash: string;
  try {
    passwordHash = await hashPassword(input.password);
  } catch (err) {
    inFlightInviteTokenHashes.delete(tokenHash);
    throw err;
  }
  const userId = randomId('usr');
  const now = nowIso();

  try {
    const tx = db.transaction(() => {
      const invite = db
        .query<
          {
            id: string;
            kind: InviteKind;
            email: string | null;
            tournament_id: string | null;
            expires_at: string;
            used_at: string | null;
          },
          [string]
        >(
          `SELECT id, kind, email, tournament_id, expires_at, used_at
           FROM invites WHERE token_hash = ?`,
        )
        .get(tokenHash);

      if (!invite || invite.used_at !== null || invite.expires_at <= now) {
        throw new AuthError(404, 'invalid_invite', 'Invite link is invalid, expired, or already used');
      }
      if (invite.email && invite.email !== email) {
        throw new AuthError(
          403,
          'email_mismatch',
          'This invite is restricted to a different email address',
        );
      }

      const existingUser = db
        .query<{ id: string }, [string]>('SELECT id FROM users WHERE email = ?')
        .get(email);
      if (existingUser) {
        throw new AuthError(409, 'email_exists', 'An account with this email already exists');
      }

      db.query(
        `INSERT INTO users (id, email, name, password_hash, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(userId, email, name, passwordHash, now);

      const updated = db
        .query(`UPDATE invites SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL`)
        .run(now, userId, invite.id);
      if (updated.changes !== 1) {
        throw new AuthError(409, 'invite_used', 'Invite link has already been used');
      }

      let tournamentSlug: string | null = null;
      if (invite.kind === 'co_td' && invite.tournament_id) {
        db.query(
          `INSERT OR IGNORE INTO tournament_directors (tournament_id, user_id, role, created_at)
           VALUES (?, ?, 'td', ?)`,
        ).run(invite.tournament_id, userId, now);
        const tRow = db
          .query<{ slug: string }, [string]>('SELECT slug FROM tournaments WHERE id = ?')
          .get(invite.tournament_id);
        tournamentSlug = tRow?.slug ?? null;
      }

      const session = createSession(db, userId);
      return {
        user: { id: userId, email, name },
        sessionToken: session.token,
        tournamentSlug,
      };
    });

    return tx.immediate();
  } finally {
    inFlightInviteTokenHashes.delete(tokenHash);
  }
}

export function redeemCoTdInviteForExistingUser(
  db: Database,
  rawToken: string,
  user: AuthUser,
): { tournamentSlug: string } {
  const tokenHash = hashToken(rawToken);
  const now = nowIso();

  const tx = db.transaction(() => {
    const invite = db
      .query<
        {
          id: string;
          kind: InviteKind;
          email: string | null;
          tournament_id: string | null;
          expires_at: string;
          used_at: string | null;
        },
        [string]
      >(
        `SELECT id, kind, email, tournament_id, expires_at, used_at
         FROM invites WHERE token_hash = ?`,
      )
      .get(tokenHash);

    if (!invite || invite.used_at !== null || invite.expires_at <= now) {
      throw new AuthError(404, 'invalid_invite', 'Invite link is invalid, expired, or already used');
    }
    if (invite.kind !== 'co_td' || !invite.tournament_id) {
      throw new AuthError(400, 'not_co_td_invite', 'This invite is for registering a new TD account');
    }
    if (invite.email && invite.email !== normalizeEmail(user.email)) {
      throw new AuthError(
        403,
        'email_mismatch',
        'This invite is restricted to a different email address',
      );
    }

    const updated = db
      .query(`UPDATE invites SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL`)
      .run(now, user.id, invite.id);
    if (updated.changes !== 1) {
      throw new AuthError(409, 'invite_used', 'Invite link has already been used');
    }

    db.query(
      `INSERT OR IGNORE INTO tournament_directors (tournament_id, user_id, role, created_at)
       VALUES (?, ?, 'td', ?)`,
    ).run(invite.tournament_id, user.id, now);

    const tRow = db
      .query<{ slug: string }, [string]>('SELECT slug FROM tournaments WHERE id = ?')
      .get(invite.tournament_id);
    if (!tRow) {
      throw new AuthError(404, 'tournament_not_found', 'Tournament not found');
    }
    return { tournamentSlug: tRow.slug };
  });

  return tx();
}

export function createPasswordReset(
  db: Database,
  options: { email: string; expiresInHours?: number },
): { id: string; token: string; user: AuthUser; expiresAt: string } {
  const email = normalizeEmail(options.email ?? '');
  if (!validateEmail(email)) {
    throw new AuthError(400, 'invalid_email', 'Please enter a valid email address');
  }
  const rawHours = options.expiresInHours ?? 24;
  if (!Number.isInteger(rawHours) || rawHours < 1 || rawHours > 168) {
    throw new AuthError(
      400,
      'invalid_expiry',
      'Reset link expiration must be an integer between 1 and 168 hours',
    );
  }
  const userRow = db
    .query<{ id: string; email: string; name: string }, [string]>(
      'SELECT id, email, name FROM users WHERE email = ?',
    )
    .get(email);
  if (!userRow) {
    throw new AuthError(404, 'user_not_found', `No account found with email "${email}"`);
  }

  const id = randomId('rst');
  const token = generateSecureToken();
  const tokenHash = hashToken(token);
  const now = nowIso();
  const expiresAt = new Date(Date.now() + rawHours * 60 * 60 * 1000).toISOString();

  db.query(
    `INSERT INTO password_resets (id, token_hash, user_id, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(id, tokenHash, userRow.id, expiresAt, now);

  return {
    id,
    token,
    user: { id: userRow.id, email: userRow.email, name: userRow.name },
    expiresAt,
  };
}

export function getPasswordResetByToken(
  db: Database,
  rawToken: string,
): PasswordResetSummary | null {
  if (!rawToken) return null;
  const tokenHash = hashToken(rawToken);
  const now = nowIso();
  const row = db
    .query<
      {
        id: string;
        user_id: string;
        email: string;
        name: string;
        expires_at: string;
        used_at: string | null;
      },
      [string]
    >(
      `SELECT r.id, r.user_id, u.email, u.name, r.expires_at, r.used_at
       FROM password_resets r
       JOIN users u ON u.id = r.user_id
       WHERE r.token_hash = ?`,
    )
    .get(tokenHash);
  if (!row || row.used_at !== null || row.expires_at <= now) return null;
  return {
    id: row.id,
    userId: row.user_id,
    email: row.email,
    name: row.name,
    expiresAt: row.expires_at,
  };
}

export async function redeemPasswordReset(
  db: Database,
  rawToken: string,
  newPassword: string,
): Promise<{ user: AuthUser; sessionToken: string }> {
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    throw new AuthError(
      400,
      'weak_password',
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters`,
    );
  }
  if (newPassword.length > MAX_PASSWORD_LENGTH) {
    throw new AuthError(
      400,
      'password_too_long',
      `Password must be at most ${MAX_PASSWORD_LENGTH} characters`,
    );
  }
  const preview = getPasswordResetByToken(db, rawToken);
  if (!preview) {
    throw new AuthError(
      404,
      'invalid_reset',
      'Password reset link is invalid, expired, or already used',
    );
  }

  const tokenHash = hashToken(rawToken);
  if (inFlightResetTokenHashes.has(tokenHash)) {
    throw new AuthError(409, 'reset_in_progress', 'This password reset link is already being processed');
  }
  inFlightResetTokenHashes.add(tokenHash);
  let passwordHash: string;
  try {
    passwordHash = await hashPassword(newPassword);
  } catch (err) {
    inFlightResetTokenHashes.delete(tokenHash);
    throw err;
  }
  const now = nowIso();

  try {
    const tx = db.transaction(() => {
      const row = db
        .query<
          {
            id: string;
            user_id: string;
            email: string;
            name: string;
            expires_at: string;
            used_at: string | null;
          },
          [string]
        >(
          `SELECT r.id, r.user_id, u.email, u.name, r.expires_at, r.used_at
           FROM password_resets r
           JOIN users u ON u.id = r.user_id
           WHERE r.token_hash = ?`,
        )
        .get(tokenHash);

      if (!row || row.used_at !== null || row.expires_at <= now) {
        throw new AuthError(
          404,
          'invalid_reset',
          'Password reset link is invalid, expired, or already used',
        );
      }

      const updated = db
        .query(`UPDATE password_resets SET used_at = ? WHERE id = ? AND used_at IS NULL`)
        .run(now, row.id);
      if (updated.changes !== 1) {
        throw new AuthError(409, 'reset_used', 'Password reset link has already been used');
      }

      db.query('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, row.user_id);
      // Invalidate all existing sessions and any other pending reset links for this user
      db.query('DELETE FROM sessions WHERE user_id = ?').run(row.user_id);
      db.query('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL').run(
        now,
        row.user_id,
      );

      const session = createSession(db, row.user_id);
      return {
        user: { id: row.user_id, email: row.email, name: row.name },
        sessionToken: session.token,
      };
    });

    return tx.immediate();
  } finally {
    inFlightResetTokenHashes.delete(tokenHash);
  }
}

export async function loginWithPassword(
  db: Database,
  emailRaw: string,
  password: string,
): Promise<{ user: AuthUser; sessionToken: string } | null> {
  if (password.length > MAX_LOGIN_PASSWORD_LENGTH) {
    await verifyPassword(password.slice(0, MAX_PASSWORD_LENGTH), await getDummyHash());
    return null;
  }

  const email = normalizeEmail(emailRaw);
  const row = db
    .query<{ id: string; email: string; name: string; password_hash: string }, [string]>(
      'SELECT id, email, name, password_hash FROM users WHERE email = ?',
    )
    .get(email);

  if (!row) {
    await verifyPassword(password, await getDummyHash());
    return null;
  }

  const ok = await verifyPassword(password, row.password_hash);
  if (!ok) return null;

  // Atomically verify the password hash did not change (e.g., via concurrent password reset) before issuing a session
  const issueSession = db.transaction(() => {
    const current = db
      .query<{ id: string; email: string; name: string; password_hash: string }, [string]>(
        'SELECT id, email, name, password_hash FROM users WHERE id = ?',
      )
      .get(row.id);
    if (!current || current.password_hash !== row.password_hash) {
      return null;
    }
    const session = createSession(db, current.id);
    return {
      user: {
        id: current.id,
        email: current.email,
        name: current.name,
      },
      sessionToken: session.token,
    };
  });

  return issueSession.immediate();
}

export function getTournamentRole(
  db: Database,
  tournamentId: string,
  userId: string,
): TournamentRole | null {
  const row = db
    .query<{ role: TournamentRole }, [string, string]>(
      'SELECT role FROM tournament_directors WHERE tournament_id = ? AND user_id = ?',
    )
    .get(tournamentId, userId);
  return row ? row.role : null;
}

export function canAccessTournament(db: Database, tournamentId: string, user: AuthUser): boolean {
  return getTournamentRole(db, tournamentId, user.id) !== null;
}

export function serializeSessionCookie(token: string, secure: boolean): string {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function serializeClearSessionCookie(secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}
