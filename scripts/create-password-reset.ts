#!/usr/bin/env bun
import { createPasswordReset } from '../src/server/auth.ts';
import { DEFAULT_DB_PATH, openDatabase } from '../src/server/db.ts';

export interface PasswordResetArgs {
  email: string;
  baseUrl: string;
  dbPath: string;
  hours: number;
  help: boolean;
}

export function parsePasswordResetArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): PasswordResetArgs {
  let email = '';
  let baseUrl = env.NIGIRI_BASE_URL || 'http://localhost:5173';
  let dbPath = env.NIGIRI_DB_PATH || DEFAULT_DB_PATH;
  let hours = 24;
  let help = false;

  const takeValue = (flag: string, idx: number): string => {
    const next = argv[idx + 1];
    if (!next || next.startsWith('-')) {
      throw new Error(`Missing value for ${flag}`);
    }
    return next;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--email') {
      email = takeValue(arg, i);
      i++;
    } else if (arg === '--base-url') {
      baseUrl = takeValue(arg, i);
      i++;
    } else if (arg === '--db') {
      dbPath = takeValue(arg, i);
      i++;
    } else if (arg === '--hours') {
      const raw = takeValue(arg, i);
      i++;
      if (!/^\d+$/.test(raw)) {
        throw new Error(`--hours must be an integer between 1 and 168 (got "${raw}")`);
      }
      hours = Number.parseInt(raw, 10);
      if (hours < 1 || hours > 168) {
        throw new Error(`--hours must be an integer between 1 and 168 (got "${raw}")`);
      }
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!help && !email.trim()) {
    throw new Error('--email <addr> is required');
  }

  return {
    email: email.trim(),
    baseUrl: baseUrl.replace(/\/+$/, ''),
    dbPath,
    hours,
    help,
  };
}

function printHelp() {
  console.log(`Usage: bun run scripts/create-password-reset.ts --email <addr> [options]

Options:
  --email <addr>       Required: email address of the existing account
  --hours <n>          Validity in hours (1-168, default: 24)
  --base-url <url>     Base URL for the reset link (default: NIGIRI_BASE_URL or http://localhost:5173)
  --db <path>          SQLite database path (default: NIGIRI_DB_PATH or data/nigiri.db)
`);
}

if (import.meta.main) {
  let opts: PasswordResetArgs;
  try {
    opts = parsePasswordResetArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    printHelp();
    process.exit(1);
  }
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  const db = openDatabase(opts.dbPath);
  try {
    const reset = createPasswordReset(db, {
      email: opts.email,
      expiresInHours: opts.hours,
    });

    const url = `${opts.baseUrl}/reset-password?token=${encodeURIComponent(reset.token)}`;
    console.log('');
    console.log('Nigiri single-use password reset link created:');
    console.log(`  Reset URL  : ${url}`);
    console.log(`  Account    : ${reset.user.name} <${reset.user.email}>`);
    console.log(`  Expires at : ${reset.expiresAt}`);
    console.log(`  Database   : ${opts.dbPath}`);
    console.log('');
  } finally {
    db.close();
  }
}
