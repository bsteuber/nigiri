# Nigiri

- Keep `src/engine/` pure TypeScript with zero DOM, network, or database dependencies. Expose matching through `solveMaxWeightMatching` so the solver kernel stays swappable.
- Use Bun (`bun:sqlite`, `Bun.password` Argon2id, `bun test`) and keep runtime dependencies minimal.
- Never reference closed-source pairing software authors by name anywhere in code, presets, UI copy, comments, or docs; use neutral format names (`Classic MacMahon`, `EGF Standard`, `Swiss`, `ScoreX`).
- Never decompile or inspect closed-source tournament software binaries; rely on public EGF/DGoB rules, Apache-2.0 Pairgoth references, and black-box output comparisons.
- Keep confirmed player lists and entered results live on public/embed views, and keep generated round pairings hidden in draft until explicitly published.
- Verify changes with `bun test` and `bun run typecheck` (and `bun run bench` when touching `src/engine/mwpm.ts` or `src/engine/pairer.ts`).
- Architecture, scoring rules, and milestones live in [docs/design.md](docs/design.md).
