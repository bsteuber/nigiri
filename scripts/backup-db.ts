#!/usr/bin/env bun
import { Database } from 'bun:sqlite';
import { randomBytes } from 'node:crypto';
import { chmodSync, linkSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DEFAULT_DB_PATH } from '../src/server/db.ts';

export function parseBackupArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
) {
  let dbPath = env.NIGIRI_DB_PATH || DEFAULT_DB_PATH;
  let outDir = env.NIGIRI_BACKUP_DIR || '';
  let keepDays = 30;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--db') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) throw new Error('Missing value for --db');
      dbPath = val;
    } else if (arg === '--out-dir') {
      const val = argv[++i];
      if (!val || val.startsWith('-')) throw new Error('Missing value for --out-dir');
      outDir = val;
    } else if (arg === '--keep-days') {
      const val = argv[++i];
      if (!val || !/^\d+$/.test(val)) {
        throw new Error('--keep-days must be a positive integer');
      }
      keepDays = Number.parseInt(val, 10);
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: bun run scripts/backup-db.ts [options]

Options:
  --db <path>        Source SQLite DB path (default: NIGIRI_DB_PATH or data/nigiri.db)
  --out-dir <dir>    Backup output directory (default: NIGIRI_BACKUP_DIR or <db-dir>/backups)
  --keep-days <n>    Retention window in days (default: 30)
`);
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!Number.isInteger(keepDays) || keepDays < 1) {
    throw new Error('--keep-days must be a positive integer');
  }
  const resolvedDb = resolve(dbPath);
  const resolvedOut = outDir ? resolve(outDir) : resolve(resolvedDb, '..', 'backups');
  return { dbPath: resolvedDb, outDir: resolvedOut, keepDays };
}

export function publishBackupAtomically(tmpPath: string, outDir: string, stamp: string): string {
  for (let suffix = 0; suffix < 10_000; suffix += 1) {
    const candidate =
      suffix === 0
        ? join(outDir, `nigiri-${stamp}.db`)
        : join(outDir, `nigiri-${stamp}-${suffix}.db`);
    try {
      // POSIX link() is atomic and fails with EEXIST if candidate already exists (no overwrite).
      linkSync(tmpPath, candidate);
      return candidate;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EEXIST') continue;
      throw err;
    }
  }
  throw new Error(`Could not allocate unique backup filename for stamp ${stamp}`);
}

export function runOnlineBackup(
  dbPath: string,
  outDir: string,
  keepDays = 30,
  publishFn: (tmpPath: string, outDir: string, stamp: string) => string = publishBackupAtomically,
): {
  backupPath: string;
  pruned: number;
} {
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const tmpPath = join(outDir, `.nigiri-${stamp}-${randomBytes(6).toString('hex')}.tmp`);

  // Bun 1.4.2 requires explicit `readwrite: true` when `create: false` is set.
  const db = new Database(dbPath, { create: false, readwrite: true });
  let backupPath = '';
  try {
    db.exec('PRAGMA busy_timeout = 10000;');
    // Write to a private temp file in the same directory, then publish atomically without overwriting.
    db.query('VACUUM INTO ?').run(tmpPath);
    chmodSync(tmpPath, 0o600);
    backupPath = publishFn(tmpPath, outDir, stamp);
  } finally {
    rmSync(tmpPath, { force: true });
    db.close();
  }

  const cutoffMs = Date.now() - keepDays * 24 * 60 * 60 * 1000;
  let pruned = 0;
  for (const name of readdirSync(outDir)) {
    if (!/^nigiri-\d{8}T\d{6}Z(?:-\d+)?\.db$/.test(name)) continue;
    const full = join(outDir, name);
    if (full === backupPath) continue;
    try {
      const st = statSync(full);
      if (st.mtimeMs < cutoffMs) {
        rmSync(full, { force: true });
        pruned += 1;
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') continue;
      throw err;
    }
  }

  return { backupPath, pruned };
}

if (import.meta.main) {
  const opts = parseBackupArgs(process.argv.slice(2));
  const res = runOnlineBackup(opts.dbPath, opts.outDir, opts.keepDays);
  console.log(`Backup written: ${res.backupPath} (pruned ${res.pruned} old backup(s))`);
}
