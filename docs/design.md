# Nigiri — Design & Architecture

Open-source Go tournament pairing, venue check-in, and live public publishing web application (Apache-2.0).

## Stack & Deployment

- **Runtime:** Bun + TypeScript + SvelteKit + `bun:sqlite` (WAL mode, online backups via `VACUUM INTO`).
- **Hosting:** Self-hosted standalone Node/Bun server (`build/index.js`) behind any TLS-terminating reverse proxy (e.g. Caddy or Nginx).
- **UI Languages:** German (`DE`) and English (`EN`).
- **Auth:** Invite-only TD accounts via single-use invite links (bootstrapped via CLI; any logged-in TD can invite new TDs) + email/password (`Bun.password` Argon2id) + CLI-generated single-use password reset links (`/reset-password`) + 256-bit random session cookies (SHA-256 hashed in SQLite) + owner-managed per-tournament co-TD invites. Zero SMTP/OAuth dependencies and no global admin override across tournaments.

## Multi-Tournament Data Model

Multiple tournaments live side-by-side by URL slug:
- `/t/<slug>` — Authenticated TD desk (check-in, pairings, results, exports, settings)
- `/p/<slug>` — Public mobile/QR view (confirmed players, published pairings, live standings)
- `/embed/<slug>` — Lightweight club website `<iframe>` widget (auto-updating via SSE, cross-origin auto-resize)

Core entities:
- `users`, `sessions`, `password_resets`, `invites`
- `tournaments` (slug, metadata, time system, preset/pairing/placement/handicap JSON config, `published_round`)
- `tournament_directors` (tournament ↔ user `owner` | `td` access; owners manage team invites, roles, and deletion; all non-sole-owner directors can leave)
- `players` (`preliminary` | `final`, EGD PIN, rank, GoR, club, country, `mm_adjust`, `supergroup`, `participating_rounds` bitmask/array, `previous_order`)
- `rounds` (`draft` | `published`, `published_at`)
- `games` (round, table, white, black, handicap, result, `drawn_up_down`, `locked`, version/updated_at for optimistic concurrency)
- `pair_constraints` (`forbidden` | `unwanted` player pairs)
- `audit_log` (round undo & TD edits)
- `egd_players` (local SQLite mirror of the European Go Database, refreshed lazily at most once per 24h when a TD opens the desk)

## Publishing & Offline Semantics

- **Live immediately:** Confirmed (`final`) player list and entered game results appear immediately on `/p/<slug>` and `/embed/<slug>` as soon as saved/synced.
- **Explicit publish gate:** Newly generated round pairings stay hidden in `draft` until the TD inspects/adjusts them and clicks **Publish Round X**.
- **Offline resilience:** Internet is assumed for running the pairing draw. Venue check-ins and round result entries queue locally in IndexedDB while offline and auto-sync when connectivity returns (with optimistic version conflict detection). One-click OpenGotha `.xml` export provides an offline venue safety net at any time.

## Pairing & Scoring Engine (`src/engine/`)

Pure TypeScript module with zero DOM/DB/network dependencies, split into two decoupled layers:

1. **Matching kernel (`src/engine/mwpm.ts`):**
   - `solveMaxWeightMatching(nodeCount, edges, options)` — exact Edmonds primal-dual blossom algorithm using exact safe-integer dual arithmetic (no floating-point slack drift).
   - **EGC-scale performance gate:** Pairs 1,500 active players in ≤ 200 ms with provable global optimality. For large fields (`n > 150`), `pairRound` solves an initial sparse candidate graph and runs exact LP dual pricing (delayed column generation) over all omitted edges until zero dual-violating edges remain (falling back to the complete graph if needed). If pure TS ever exceeds budget, the kernel interface allows swapping in a Rust→WASM Blossom V solver without touching cost logic.

2. **Unified parametrized EGF/OpenGotha cost & scoring model (`src/engine/scoring.ts`, `src/engine/handicap.ts`, `src/engine/pairer.ts`):**
   - **Base criteria:** avoid duplicate games (`5e14`), forbidden/unwanted pair constraints, optional deterministic/random noise, color balance (`1e3` on even games; rematch color inversion per EGF rules).
   - **Main criteria:** concave score-difference minimization (`1e11`), draw-up/draw-down (`DUDD`) compensation (`1e8`), in-group seeding (`SPLIT_AND_SLIP`, `SPLIT_AND_FOLD`, `SPLIT_AND_RANDOM`, with configurable round threshold).
   - **Secondary criteria:** geographical avoidance (same club / same country / optional host-club relaxation / same family), gated above the MacMahon bar, rank threshold, or win threshold.
   - **Handicap:** `MMS` or `RANK` basis, ceiling/bar (`rankThreshold`, no handicap above bar), configurable `correction` (`-1`, `-2`, etc.), cap `0..9`.
   - **Bye selection:** lowest eligible score who has not yet received a bye (plus manual TD override).
   - **Scoring & tie-breaks:** `MMS` (with configurable `mmsValueAbsent`, default `0.5`), `ScoreX` (`0` for absent), `NBW`, handicap-adjusted `SOS` / `SOS-1` / `SOS-2` / `SOSOS` / `SODOS`, wins-based `SOSW` family, `CUSS`, iterative `EGFDC` (EGF Direct Comparison: breaks ties only when every player in the tied subgroup played the same number of games within that subgroup), `RATING`, `RANK`, `PREV`, deterministic `LOTTERY`.
   - **Manual overrides:** TD-locked games are respected and remaining players are paired around them.

### Named Presets

Detailed preset parameters, half-point / absent-round rules, and conscious differences from OpenGotha and Pairgoth are documented in [docs/presets-and-pairing.md](presets-and-pairing.md) and served in-app at `/guide`.

- **`egf-macmahon`** (default): Official EGF tie-break order (`MMS → EGFDC → SOS-1 → RATING → LOTTERY`), `roundDownScore: true`, Auto Top Bar, family/club avoidance, separate pairing vs. standings criteria supported.
- **`classic-macmahon`**: MacMahon pairing on `MMS` (`0.5` absent, `roundDownScore: false`, floored integer pairing groups), standings on `ScoreX → SOS → SOSOS` (with `MMS` displayed alongside `ScoreX`), below-bar handicap reduction (`-2` default, cap 9), Auto Top Bar + optional Supergroup.
- **`swiss`**: Standard Swiss (`NBW → SOSW → SOSOSW`), even games, split-and-slip seeding.

## Interoperability & Print Views

- **Local EGD mirror:** On-demand (~1.5 MB gzip) sync of the EGD player list (`allworld_lp.html` with `If-Modified-Since`) triggered lazily in the background when a TD opens a tournament if older than 24 hours, plus a manual Refresh button. Cached in SQLite for instant walk-in lookup even with flaky venue Wi-Fi.
- **Imports:** Pre-registration CSV import + OpenGotha `.xml` import. Imported players land as `preliminary`, auto-matched to the local EGD mirror.
- **Exports:** Official EGD `.h9` / `.h<correction>` result file (direct EGD upload) + OpenGotha `.xml`.
- **A4 Print Views:** Clean `@media print` A4-formatted pairing sheets (with table numbers, handicaps, pen check-boxes for wall result recording, and live-results QR footer) and A4 walllists/standings tables.

## Roadmap

- **Implemented (M1):** Pure TS pairing/scoring engine + 1,500-player benchmark gate; SvelteKit + Bun + SQLite app; invite-only TD auth; MacMahon & Swiss presets with Auto Top Bar; CSV/XML import, check-in & local EGD walk-in search; offline-queued check-in/results; draft/publish pairings + live confirmed list & results; A4 printable pairing sheets & walllists with QR footer; embed widget with auto-resize & public QR view; `.h9` & OpenGotha XML exports; 2021 EGF GoR impact preview; DE/EN UI.
- **Planned (M2+):** Round-Robin (incl. auto-switch at ≤6 entrants), Pair Go & Teams, additional national championship presets, optional Beamer/TV wall view.
