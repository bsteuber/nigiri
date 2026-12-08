# Presets, Scoring & Pairing Reference

Concise reference for Nigiri's format presets, half-point / absent-round scoring semantics, and conscious differences from OpenGotha and Apache-2.0 Pairgoth. The user-facing DE/EN version is served in-app at `/guide` ([src/routes/guide/+page.svelte](../src/routes/guide/+page.svelte)).

## Preset Parameters (`src/engine/presets.ts`)

| Parameter | `egf-macmahon` (default) | `classic-macmahon` | `swiss` (German Swiss) |
| --- | --- | --- | --- |
| `system` | `macmahon` | `macmahon` | `swiss` |
| `placementCriteria` | `MMS`, `EGFDC`, `SOSMM1`, `RATING`, `LOTTERY` | `SCOREX`, `SOSM`, `SOSOSM` | `NBW`, `SOSW`, `SOSOSW` |
| `pairingPlacementCriteria` | `MMS`, `SOSM`, `RATING` | `MMS`, `SOSM`, `SOSOSM` | R1–2: `NBW` → `PREV`/`RATING`; R3+: `NBW`, `SOSW`, `SOSOSW`, `PREV`/`RATING` |
| Visible standings columns | `MMS`, `SOS-1`, `GoR`, `NBW` | `ScoreX`, `MMS`, `SOS`, `SOSOS`, `NBW` | `NBW`, `SOS`, `SOSOS` |
| `mmsValueAbsent` / `nbwValueAbsent` | `0.5` / `0` | `0.5` / `0` | `0` / `0` |
| `roundDownScore` | `true` | `false` | `false` |
| `sosValueAbsentUseBase` | `true` | `true` | `true` |
| `macmahon.autoBar` | `true` (fallback `1d`, floor `30k`) | `true` (fallback `1k`, floor `30k`) | `false` |
| `handicap` | `useMMS`, below `min(1d, mmBar)`, `-1`, cap `9` | `useMMS`, below `min(1k, mmBar)`, `-2`, cap `9` | disabled (`ceiling: 0`) |
| Komi (`evenKomi` / `handicapKomi`) | `6.5` / `0.5` | `6.5` / `0.5` | `6.5` / `0.5` |
| In-group seeding | R1–2 `split_and_random` (`RATING`), R3+ `split_and_slip` | R1–2 `split_and_random` (`RATING`), R3+ `split_and_slip` | R1–2 `split_and_slip` (`PREV` → `RATING`), R3+ `split_and_fold` (`PREV` → `RATING`) |
| DUDD (upper / lower) | `middle` / `middle` | `middle` / `middle` | R1–2 `middle` / `middle`, R3+ `top` / `bottom` (DGoB) |
| Geo / family avoidance | Club (3), Country (1), Family (`true`); disabled above bar or `1d` | Club (3), Country (1), Family (`true`); disabled above bar or `1d` | disabled |
| `useDeclaredRank` | `true` | `true` | `true` |

## Absent Rounds, Byes, Jigo & Rounding (`src/engine/scoring.ts`)

- **Win / forfeit win:** `+1` to `wins` (`MMS`, `ScoreX`, `NBW`). Opponent's score (handicap-adjusted `oppMMS ± handicap` in MacMahon) feeds `SOS`.
- **Bye (odd field):** `+1` to `wins`; adds own `mmBase` to MacMahon `SOS` (`0` in Swiss) and `0` to `SOSOS` (matching OpenGotha/Pairgoth).
- **Absent (opted out):** adds `mmsValueAbsent` (`0.5` in MacMahon) to raw `MMS`, `0` to `ScoreX`, `nbwValueAbsent` (`0`) to `NBW`. Adds own `mmBase` to own `SOS` and `mmBase * throughRound` to own `SOSOS` (matching OpenGotha/Pairgoth).
- **Jigo (draw):** `+0.5` to `wins`.
- **`roundDownScore` effect:**
  - `egf-macmahon` (`true`): follows the official EGF Tournament System Rules blanket floor (*"a player's accumulated values are rounded down; this also affects all tiebreakers"*). 1 absent round gives `+0` to `MMS` and opponents' `SOS`; 2 absent rounds give `+1`. A single jigo is likewise floored (EGF Rules of Play assume half-point komi or tie-break color rules).
  - `classic-macmahon` (`false`): preserves `.5` in `MMS` (so opponents' `SOS` receives `29.5`) and preserves `.5` jigo in `ScoreX`, while absent rounds give `+0` in `ScoreX`. Pairing score groups still always integer-floor via `Math.floor(mainScore + 1e-6)`, avoiding isolated `.5` score groups.
  - `swiss` (`false`, `nbwValueAbsent: 0`): absent rounds give `0`, byes give `+1`, and real jigos stay `+0.5` in standings, opponents' `SOSW`, and pairing groups (half-point group units so `0.5` players pair among themselves rather than merging with `0`).
- **Display columns (`buildDisplayCriteria`):** strips `NONE`, `EGFDC`, `PREV`, `LOTTERY`; ensures `NBW` is present; inserts `MMS` immediately after `SCOREX` when `SCOREX` is present and `MMS` is not. Used consistently across `StandingsTable.svelte`, `PrintWalllistSheet.svelte`, and `src/engine/formats/egf.ts`.

## Conscious Differences from OpenGotha & Pairgoth

- **Auto Top Bar (`src/engine/macmahon.ts`):** automatically selects a whole-rank `mmBar` before Round 1 (without splitting a rank group by rating) and freezes it when Round 1 is generated.
- **Handicap threshold cap (`src/engine/handicap.ts`):** caps pseudo-ranks at `min(rankThreshold, mmBar)` in MacMahon so top-group games stay even even when Auto Top Bar lowers `mmBar`.
- **Same-family avoidance (`src/engine/pairer.ts`):** enabled by default (`avoidSameFamily: true`) in both MacMahon presets and applied across clubs too (Pairgoth defaults `false` and suppresses only the club component within the same club).
- **Bye tie-break & forbidden fallback (`src/engine/pairer.ts`):** breaks equal-score bye ties by weakest effective rank first in MacMahon (and weakest `previousOrder` seed, then rank/GoR in German Swiss), not alphabetical order, and iterates through subsequent bye candidates if the first choice would force a broken `forbidden` pair.
- **Declared rank default:** `useDeclaredRank: true` matches OpenGotha (opt-in "Pair by rating" toggle); Pairgoth defaults to rating-derived rank.
- **Large-field exact column generation (`src/engine/pairer.ts`):** exact complete graph for `n <= 150`; above 150, solves an initial sparse candidate graph (with DUDD float-compensation priority and top opposite-half `split_and_random` candidates) and iteratively adds any omitted edges violating Edmonds' exact LP duals until strong duality certifies a provable global optimum over the complete graph (falling back to dense complete-graph matching if duals overflow safe integers or exceed sparse limits).
- **German Swiss (`swiss` preset):** replaces uniform split-and-slip with DGoB championship pairing: Rounds 1–2 use `split_and_slip` (Kreuzpaarung) ordered by `NBW` + seed list (`previousOrder` falling back to `RATING`) with weighted `middle`/`middle` odd-group DUDD; Round 3+ switches to `split_and_fold` (Faltpaarung) ordered by `NBW → SOSW → SOSOSW` + seed list with weighted `top`/`bottom` odd-group DUDD (highest SOS preferred to float down, lowest SOS preferred to float up, subject to prior-float compensation, rematch avoidance, and in-group seeding). Custom seeds (`1..999999`) can be entered per player or imported via CSV (`seed`/`setzplatz`), and round-trip through OpenGotha XML via `<Player previousOrder="..."/>` (note: OpenGotha's XML schema only carries a single DUDD pair, so Nigiri exports `TOP`/`BOT` for R3+).
- **`CUSSM` (`src/engine/scoring.ts`):** sums round-by-round `MMS` (matching OpenGotha; Pairgoth sums raw wins).
- **Matches OpenGotha / Pairgoth identically:** integer-floored pairing score groups (`floor(mainScore)`), raw `MMS` in-group ordering (`29.5 > 29.0`), `Math.round(mms)` for MMS-based handicap, `2 * mms` bye weight, and raw `whiteMain > blackMain` for `drawnUpDown` (so half-up/half-down games in `Classic MacMahon` also discourage repeating the same draw direction).
