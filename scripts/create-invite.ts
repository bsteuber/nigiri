#!/usr/bin/env bun
import { createInvite } from '../src/server/auth.ts';
import { DEFAULT_DB_PATH, openDatabase } from '../src/server/db.ts';

export interface CreateInviteArgs {
  email?: string;
  baseUrl: string;
  dbPath: string;
  days: number;
  help: boolean;
}

export function parseCreateInviteArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): CreateInviteArgs {
  let email: string | undefined;
  let baseUrl = env.NIGIRI_BASE_URL || 'http://localhost:5173';
  let dbPath = env.NIGIRI_DB_PATH || DEFAULT_DB_PATH;
  let days = 7;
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
    } else if (arg === '--days') {
      const raw = takeValue(arg, i);
      i++;
      if (!/^\d+$/.test(raw)) {
        throw new Error(`--days must be an integer between 1 and 90 (got "${raw}")`);
      }
      days = Number.parseInt(raw, 10);
      if (days < 1 || days > 90) {
        throw new Error(`--days must be an integer between 1 and 90 (got "${raw}")`);
      }
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return { email, baseUrl: baseUrl.replace(/\/+$/, ''), dbPath, days, help };
}

function printHelp() {
  console.log(`Usage: bun run scripts/create-invite.ts [options]

Options:
  --email <addr>       Optional: lock invite to a specific email address
  --days <n>           Validity in days (1-90, default: 7)
  --base-url <url>     Base URL for the invite link (default: NIGIRI_BASE_URL or http://localhost:5173)
  --db <path>          SQLite database path (default: NIGIRI_DB_PATH or data/nigiri.db)
`);
}

if (import.meta.main) {
  let opts: CreateInviteArgs;
  try {
    opts = parseCreateInviteArgs(process.argv.slice(2));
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
    const invite = createInvite(db, {
      kind: 'signup',
      email: opts.email ?? null,
      expiresInDays: opts.days,
    });

    const url = `${opts.baseUrl}/invite?token=${encodeURIComponent(invite.token)}`;
    console.log('');
    console.log('Nigiri single-use TD invite created:');
    console.log(`  Invite URL : ${url}`);
    console.log(`  Email lock : ${opts.email ?? '(any email)'}`);
    console.log(`  Expires at : ${invite.expiresAt}`);
    console.log(`  Database   : ${opts.dbPath}`);
    console.log('');
  } finally {
    db.close();
  }
}
