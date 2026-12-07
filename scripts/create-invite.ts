#!/usr/bin/env bun
import { createInvite } from '../src/server/auth.ts';
import { DEFAULT_DB_PATH, openDatabase } from '../src/server/db.ts';

function parseArgs(argv: string[]) {
  let email: string | undefined;
  let baseUrl = process.env.NIGIRI_BASE_URL || 'http://localhost:5173';
  let dbPath = process.env.NIGIRI_DB_PATH || DEFAULT_DB_PATH;
  let days = 7;
  let isAdmin = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--email' && argv[i + 1]) {
      email = argv[++i];
    } else if (arg === '--base-url' && argv[i + 1]) {
      baseUrl = argv[++i]!;
    } else if (arg === '--db' && argv[i + 1]) {
      dbPath = argv[++i]!;
    } else if (arg === '--days' && argv[i + 1]) {
      days = Number.parseInt(argv[++i]!, 10) || 7;
    } else if (arg === '--admin') {
      isAdmin = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: bun run scripts/create-invite.ts [options]

Options:
  --email <addr>       Optional: lock invite to a specific email address
  --days <n>           Validity in days (default: 7)
  --admin              Grant global admin privileges to the invited account
  --base-url <url>     Base URL for the invite link (default: NIGIRI_BASE_URL or http://localhost:5173)
  --db <path>          SQLite database path (default: NIGIRI_DB_PATH or data/nigiri.db)
`);
      process.exit(0);
    }
  }

  return { email, baseUrl: baseUrl.replace(/\/+$/, ''), dbPath, days, isAdmin };
}

const opts = parseArgs(process.argv.slice(2));
const db = openDatabase(opts.dbPath);

try {
  const invite = createInvite(db, {
    kind: 'admin',
    email: opts.email ?? null,
    grantAdmin: opts.isAdmin,
    expiresInDays: opts.days,
  });

  const url = `${opts.baseUrl}/invite?token=${encodeURIComponent(invite.token)}`;
  console.log('');
  console.log('Nigiri single-use TD invite created:');
  console.log(`  Invite URL : ${url}`);
  console.log(`  Email lock : ${opts.email ?? '(any email)'}`);
  console.log(`  Role       : ${opts.isAdmin ? 'Admin TD' : 'Tournament Director'}`);
  console.log(`  Expires at : ${invite.expiresAt}`);
  console.log(`  Database   : ${opts.dbPath}`);
  console.log('');
} finally {
  db.close();
}
