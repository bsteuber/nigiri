# Nigiri

Open-source web application for Go (Baduk / Weiqi) tournament pairing, venue check-in, A4 print sheets, and live public results.

## Features

- **Exact pairing engine (`src/engine/`):** Pure TypeScript Edmonds maximum-weight matching (exact integer dual arithmetic) supporting MacMahon (EGF Standard & Classic MacMahon with Auto Top Bar, Supergroup, handicap reduction, family/club/country avoidance) and Swiss formats, plus manual overrides and locked games.
- **Scoring & GoR preview:** MMS, ScoreX, NBW, SOS/SOS-1/SOS-2/SOSOS/SODOS, SOSW family, iterative EGF Direct Comparison (`EGFDC`), and 2021 EGF GoR impact estimates.
- **Live publishing with explicit draft gate:** Confirmed players and entered game results update live on `/p/<slug>` and `/embed/<slug>` (via Server-Sent Events with cross-origin iframe auto-resize), while newly drawn round pairings stay hidden in `draft` until explicitly published.
- **Offline-resilient TD desk:** Local EGD mirror (`allworld_lp.html`, refreshed lazily at most once per 24h), IndexedDB offline queue for venue check-ins and results with optimistic concurrency conflict handling, CSV & OpenGotha XML import, EGD `.h9`/`.h<n>` & OpenGotha XML export, and A4 printable pairing sheets (with QR footer) and walllists.
- **Invite-only auth:** Argon2id password hashing (`Bun.password`), SHA-256 hashed session & single-use invite tokens, per-tournament co-TD invites, and German (`DE`) / English (`EN`) UI.

## Quickstart

Requires [Bun](https://bun.sh/).

```bash
bun install

# Create the initial Tournament Director invite link
bun run create-invite --email td@example.org

# Start the development server
bun run dev
```

Open the printed invite link in your browser to create your TD account. Any logged-in TD can invite additional TDs from the web dashboard.

## Commands

```bash
bun run dev                    # Development server
bun run build                  # Production build (SvelteKit adapter-node -> build/)
bun run start                  # Run production build (bun build/index.js)
bun test                       # Run test suite
bun run typecheck              # svelte-check + tsc --noEmit
bun run bench                  # 1,500-player pairing benchmark
bun run create-invite -- --help
bun run create-password-reset -- --help
```

## Self-Hosting

Build the app with `bun run build` and run `bun build/index.js` behind a TLS-terminating reverse proxy (Caddy, Nginx, etc.).

To bootstrap the first production account, pass the public URL and database path explicitly (otherwise the CLI defaults to `NIGIRI_BASE_URL` / `http://localhost:5173`):

```bash
bun run create-invite --base-url https://nigiri.example.com --db /var/lib/nigiri/nigiri.db
```

To issue a single-use password reset link for an existing account (zero SMTP):

```bash
bun run create-password-reset --email td@example.org --base-url https://nigiri.example.com --db /var/lib/nigiri/nigiri.db
```

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | Bind address (set `127.0.0.1` behind a local reverse proxy) |
| `PORT` | `3000` | HTTP listen port |
| `NIGIRI_DB_PATH` | `data/nigiri.db` | Path to the SQLite database (WAL mode) |
| `NIGIRI_BACKUP_DIR` | `<db-dir>/backups` | Default output directory for `scripts/backup-db.ts` |
| `NIGIRI_BASE_URL` | `http://localhost:5173` | Default base URL for `scripts/create-invite.ts` (overridden by `--base-url`) |
| `ALLOWED_ORIGINS` | — | Comma-separated list of allowed public origins (e.g. `https://nigiri.example.com`), enforced for CSRF and web-generated invite links |
| `ORIGIN` | — | Single-origin alternative to `ALLOWED_ORIGINS` (recommended for single-domain installs) |
| `TRUST_PROXY` | — | Set to `1` when behind a trusted reverse proxy that overwrites `X-Forwarded-Proto` and `X-Forwarded-Host` |
| `PROTOCOL_HEADER` | — | Forwarded protocol header for SvelteKit adapter-node (set `x-forwarded-proto` with `TRUST_PROXY=1`) |
| `HOST_HEADER` | — | Forwarded host header for SvelteKit adapter-node (set `x-forwarded-host` with `TRUST_PROXY=1`) |
| `ADDRESS_HEADER` | — | Trusted client IP header overwritten by your proxy (e.g. `x-nigiri-client-ip`) for per-IP login rate limiting |
| `SHUTDOWN_TIMEOUT` | `10` | Graceful shutdown timeout in seconds (drains active SSE streams) |
| `NIGIRI_EGD_USER_AGENT` | `Nigiri-Go-Tournament/0.1 (+https://github.com/bsteuber/nigiri)` | Custom `User-Agent` sent when syncing the EGD player list |
| `NIGIRI_DISABLE_AUTO_EGD` | — | Set to `1` to disable automatic background EGD refreshes |

### Reverse Proxy Notes

- **Forwarded headers:** When `TRUST_PROXY=1` is enabled (required for multi-origin `ALLOWED_ORIGINS`), Nigiri reads `X-Forwarded-Proto` and `X-Forwarded-Host` directly, plus the configured `ADDRESS_HEADER`. Ensure your reverse proxy overwrites all three headers on every request so clients cannot spoof them. For single-domain installs, setting `ORIGIN` is also sufficient.
- **Invite & reset token log redaction:** Single-use invite and password-reset links use `/invite?token=<token>` and `/reset-password?token=<token>`. Configure your reverse proxy to redact the `token` query parameter (including percent-encoded forms) in access and error logs, and scrub `Cookie`/`Set-Cookie` headers. Nigiri sets `Referrer-Policy: no-referrer` and `Cache-Control: no-store` on invite and reset routes and redacts tokens from its own error logs.
- **SSE streaming:** `/api/public/<slug>/events` streams `text/event-stream`. Disable proxy response buffering for that endpoint while keeping client-disconnect cancellation enabled.
- **Backups:** Run `bun run scripts/backup-db.ts --db <db-path> --out-dir <backup-dir> --keep-days 30` on a timer/cron for atomic online SQLite backups (`VACUUM INTO`).

## Documentation

See [docs/design.md](docs/design.md) for architecture, pairing engine specifications, and data model details.

## License

Apache-2.0 — see [LICENSE](LICENSE).
