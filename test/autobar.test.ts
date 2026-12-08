import { describe, expect, test } from 'bun:test';
import { computeHandicap } from '../src/engine/handicap.ts';
import { importOpenGothaXml, exportOpenGothaXml } from '../src/engine/formats/opengotha.ts';
import { computeAutoMmBar, resolveEffectiveConfig } from '../src/engine/macmahon.ts';
import { pairRound } from '../src/engine/pairer.ts';
import { createTournamentConfig } from '../src/engine/presets.ts';
import { computeStandings } from '../src/engine/scoring.ts';
import type { Player } from '../src/engine/types.ts';
import { openDatabase } from '../src/server/db.ts';
import { createInvite, redeemInviteNewUser } from '../src/server/auth.ts';
import { getPublicTournamentState } from '../src/server/public.ts';
import { generateDraftRound, publishRound, undoRound } from '../src/server/rounds.ts';
import {
  addPlayer,
  createTournament,
  getFullTdTournamentState,
  getTournamentById,
  updateTournamentSettings,
} from '../src/server/tournaments.ts';

function makePlayer(
  id: string,
  rank: number,
  rating = Math.max(100, 2100 + rank * 100),
  overrides: Partial<Player> = {},
): Player {
  return {
    id,
    lastName: `Player${id}`,
    firstName: 'Test',
    rank,
    rating,
    country: 'DE',
    club: `C${id}`,
    status: 'final',
    ...overrides,
  };
}

describe('Preset defaults, family avoidance & Auto Top Bar', () => {
  test('EGF and Classic MacMahon presets default to floor 30k, autoBar=true, and family avoidance', () => {
    const egf = createTournamentConfig('egf-macmahon');
    expect(egf.macmahon.mmFloor).toBe(-30);
    expect(egf.macmahon.autoBar).toBe(true);
    expect(egf.geo.avoidSameFamily).toBe(true);

    const classic = createTournamentConfig('classic-macmahon');
    expect(classic.macmahon.mmFloor).toBe(-30);
    expect(classic.macmahon.autoBar).toBe(true);
    expect(classic.geo.avoidSameFamily).toBe(true);

    const swiss = createTournamentConfig('swiss');
    expect(swiss.macmahon.autoBar).toBe(false);

    // Explicit mmBar override disables autoBar unless explicitly kept true
    const manual = createTournamentConfig('egf-macmahon', {
      macmahon: { mmFloor: -30, mmBar: 2, supergroupEnabled: false },
    });
    expect(manual.macmahon.mmBar).toBe(2);
    expect(manual.macmahon.autoBar).toBe(false);
  });

  test('EGF preset avoids pairing same-family players even when all four share the same club or have mismatched clubs', () => {
    const baseCfg = createTournamentConfig('egf-macmahon', {
      macmahon: { mmFloor: -30, mmBar: 0, autoBar: false, supergroupEnabled: false },
      main: {
        ...createTournamentConfig('egf-macmahon').main,
        seedSystem1: 'split_and_slip', // deterministic: 1 vs 3, 2 vs 4
      },
    });
    // All 4 players share club "Chem"; siblings are ranks 1 & 3 by rating so split_and_slip would pair them!
    const sameClubPlayers: Player[] = [
      makePlayer('1', -5, 1640, { lastName: 'Weber', firstName: 'Anna', club: 'Chem' }),
      makePlayer('2', -5, 1630, { lastName: 'Klein', firstName: 'Carl', club: 'Chem' }),
      makePlayer('3', -5, 1620, { lastName: 'Weber', firstName: 'Ben', club: 'Chem' }),
      makePlayer('4', -5, 1610, { lastName: 'Bauer', firstName: 'Dora', club: 'Chem' }),
    ];

    // Control: with avoidSameFamily=false, deterministic split_and_slip pairs #1 Weber with #3 Weber
    const withoutFamily = pairRound(
      sameClubPlayers,
      [],
      { ...baseCfg, geo: { ...baseCfg.geo, avoidSameFamily: false } },
      1,
    );
    const controlPairedSiblings = withoutFamily.games.some(
      (g) =>
        (g.whiteId === '1' && g.blackId === '3') ||
        (g.whiteId === '3' && g.blackId === '1'),
    );
    expect(controlPairedSiblings).toBe(true);

    // With EGF default avoidSameFamily=true, siblings in the same club are separated!
    const withFamily = pairRound(sameClubPlayers, [], baseCfg, 1);
    const siblingsPaired = withFamily.games.some(
      (g) =>
        (g.whiteId === '1' && g.blackId === '3') ||
        (g.whiteId === '3' && g.blackId === '1'),
    );
    expect(siblingsPaired).toBe(false);

    // Siblings with mismatched/blank club fields are also separated
    const mismatchedClubPlayers: Player[] = [
      makePlayer('1', -5, 1640, { lastName: 'Weber', firstName: 'Anna', club: 'C' }),
      makePlayer('2', -5, 1630, { lastName: 'Klein', firstName: 'Carl', club: 'Dres' }),
      makePlayer('3', -5, 1620, { lastName: 'Weber', firstName: 'Ben', club: '' }),
      makePlayer('4', -5, 1610, { lastName: 'Bauer', firstName: 'Dora', club: 'Leip' }),
    ];
    const withMismatched = pairRound(mismatchedClubPlayers, [], baseCfg, 1);
    const mismatchedSiblingsPaired = withMismatched.games.some(
      (g) =>
        (g.whiteId === '1' && g.blackId === '3') ||
        (g.whiteId === '3' && g.blackId === '1'),
    );
    expect(mismatchedSiblingsPaired).toBe(false);
  });

  test('Auto Top Bar picks tight whole-rank bar on regional field and keeps Brno-style 17p clump intact', () => {
    // 1) Regional Chemnitz-like 5-round field: 12 players >= 1d, 20 players >= 1k, 40 total
    const regional: Player[] = [
      makePlayer('r1', 5),
      makePlayer('r2', 4),
      ...Array.from({ length: 4 }, (_, i) => makePlayer(`d3_${i}`, 2)),
      ...Array.from({ length: 6 }, (_, i) => makePlayer(`d1_${i}`, 0)), // 12 total >= 1d
      ...Array.from({ length: 8 }, (_, i) => makePlayer(`k1_${i}`, -1)), // 20 total >= 1k
      ...Array.from({ length: 20 }, (_, i) => makePlayer(`k5_${i}`, -5 - (i % 6))),
    ];
    const cfg5 = createTournamentConfig('egf-macmahon', { totalRounds: 5 });
    const regAuto = computeAutoMmBar(regional, cfg5);
    expect(regAuto.mmBar).toBe(0); // 1d (12 players, exact target)
    expect(regAuto.topGroupCount).toBe(12);
    expect(regAuto.suggestSupergroup).toBe(false);

    // 2) Brno-like 5-round field: 2x 7d, 15x 6d (= 17 players >= 6d), 15x 5d, 15x 4d
    const brno: Player[] = [
      ...Array.from({ length: 2 }, (_, i) => makePlayer(`d7_${i}`, 6)),
      ...Array.from({ length: 15 }, (_, i) => makePlayer(`d6_${i}`, 5)),
      ...Array.from({ length: 15 }, (_, i) => makePlayer(`d5_${i}`, 4)),
      ...Array.from({ length: 15 }, (_, i) => makePlayer(`d4_${i}`, 3)),
    ];
    const brnoAuto = computeAutoMmBar(brno, cfg5);
    expect(brnoAuto.mmBar).toBe(5); // 6d — all 17 stay together, never split by rating
    expect(brnoAuto.topGroupCount).toBe(17);
    expect(brnoAuto.suggestSupergroup).toBe(false);

    // 3) Overflow Grand Prix: 3x 7d, 25x 6d (= 28 players >= 6d > 24 overflowWarn in 5R)
    const grandPrix: Player[] = [
      ...Array.from({ length: 3 }, (_, i) => makePlayer(`g7_${i}`, 6)),
      ...Array.from({ length: 25 }, (_, i) => makePlayer(`g6_${i}`, 5)),
      ...Array.from({ length: 20 }, (_, i) => makePlayer(`g5_${i}`, 4)),
    ];
    const gpAuto = computeAutoMmBar(grandPrix, cfg5);
    expect(gpAuto.mmBar).toBe(5);
    expect(gpAuto.topGroupCount).toBe(28);
    expect(gpAuto.suggestSupergroup).toBe(true);

    // 4) 3-round tournament: tighter target 8
    const cfg3 = createTournamentConfig('egf-macmahon', { totalRounds: 3 });
    const r3Auto = computeAutoMmBar(regional, cfg3);
    expect(r3Auto.mmBar).toBe(2); // 3d (6 players, within [6, 8])
    expect(r3Auto.topGroupCount).toBe(6);

    // 5) Small 10-player club event scales down cleanly
    const small: Player[] = [
      makePlayer('s1', -1),
      makePlayer('s2', -2),
      makePlayer('s3', -3),
      makePlayer('s4', -3),
      makePlayer('s5', -4),
      makePlayer('s6', -6),
      makePlayer('s7', -8),
      makePlayer('s8', -10),
      makePlayer('s9', -12),
      makePlayer('s10', -15),
    ];
    const smallAuto = computeAutoMmBar(small, cfg5);
    expect(smallAuto.topGroupCount).toBeGreaterThanOrEqual(4);
    expect(smallAuto.topGroupCount).toBeLessThanOrEqual(7);

    // 6) Zero confirmed players falls back to preset bar, or previews preliminary when requested
    const prelimOnly = [makePlayer('p1', -4, 1700, { status: 'preliminary' }), makePlayer('p2', -6, 1500, { status: 'preliminary' })];
    const noFinal = computeAutoMmBar(prelimOnly, cfg5);
    expect(noFinal.mmBar).toBe(cfg5.macmahon.mmBar);
    expect(noFinal.topGroupCount).toBe(0);
    const prelimPreview = computeAutoMmBar(prelimOnly, cfg5, { fallbackToPreliminary: true });
    expect(prelimPreview.usedPreliminary).toBe(true);
    expect(prelimPreview.topGroupCount).toBeGreaterThan(0);
  });

  test('Handicap inside top group is always even when bar drops below rankThreshold, while dan games stay even when bar rises', () => {
    const cfg = createTournamentConfig('egf-macmahon'); // rankThreshold = 0 (1d), correction = 1
    const p1k = makePlayer('a', -1);
    const p4k = makePlayer('b', -4);
    const p7k = makePlayer('c', -7);
    const p10k = makePlayer('d', -10);

    // Bar dropped to 4k (-4): 1k vs 4k are both in top group -> 0 handicap (useMMS false & true, even after wins)
    expect(
      computeHandicap(p1k, p4k, 26, 26, 'macmahon', { ...cfg.handicap, useMMS: false }, true, -4),
    ).toBe(0);
    expect(
      computeHandicap(p1k, p4k, 28, 26, 'macmahon', cfg.handicap, true, -4),
    ).toBe(0);
    // Player manually adjusted below the bar (mmAdjust = -3 -> 23 MMS) is outside top group under useMMS=true
    expect(
      computeHandicap(p4k, { ...p4k, id: 'b2', mmAdjust: -3 }, 26, 23, 'macmahon', cfg.handicap, true, -4),
    ).toBe(2);
    // Below bar: 7k vs 10k still gets normal handicap (diff 3 - correction 1 = 2)
    expect(
      computeHandicap(p7k, p10k, 23, 20, 'macmahon', cfg.handicap, true, -4),
    ).toBe(2);

    // Bar risen to 5d (4): 1d vs 3d below bar STILL plays even because rankThreshold is 1d (0)
    const p3d = makePlayer('e', 2);
    const p1d = makePlayer('f', 0);
    expect(
      computeHandicap(p3d, p1d, 32, 30, 'macmahon', cfg.handicap, true, 4),
    ).toBe(0);
  });

  test('Auto Top Bar freezes on Round 1 generation, stays frozen on late check-ins, and unlocks on Round 1 undo', async () => {
    const db = openDatabase(':memory:');
    try {
      const inv = createInvite(db, { kind: 'signup' });
      const { user } = await redeemInviteNewUser(db, inv.token, {
        email: 'td@autobar.local',
        name: 'TD',
        password: 'password-autobar-123',
      });

      // Omitting preset must default to egf-macmahon with autoBar=true
      const tr = createTournament(db, user, { name: 'Kyu Club Open', slug: 'kyu-club-open', totalRounds: 5 });
      expect(tr.preset).toBe('egf-macmahon');
      expect(tr.config.macmahon.autoBar).toBe(true);

      // Add 10 kyu players (2k..10k) -> Auto Bar drops below 1d into kyu ranks
      const kyuRanks = [-2, -2, -3, -3, -4, -4, -6, -7, -9, -10];
      kyuRanks.forEach((rk, i) => {
        addPlayer(db, tr, user, {
          lastName: `Kyu${i + 1}`,
          firstName: 'Player',
          rank: rk,
          rating: 2100 + rk * 100,
          club: `CL${i}`,
          status: 'final',
        });
      });

      const tdBefore = getFullTdTournamentState(db, getTournamentById(db, tr.id)!);
      const expectedBar = computeAutoMmBar(tdBefore.players, tdBefore.tournament.config).mmBar;
      expect(expectedBar).toBeLessThan(0); // dropped into kyu ranks!
      expect(tdBefore.standings[0]!.mmBase).toBe(expectedBar + 30);

      const pubBefore = getPublicTournamentState(db, tr.slug)!;
      expect(pubBefore.standings[0]!.mmBase).toBe(expectedBar + 30);

      // Generate Round 1 -> freezes expectedBar into persisted config_json
      const r1 = generateDraftRound(db, getTournamentById(db, tr.id)!, user);
      const afterR1 = getTournamentById(db, tr.id)!;
      expect(afterR1.config.macmahon.mmBar).toBe(expectedBar);
      expect(afterR1.config.macmahon.autoBar).toBe(true);

      // Every game between two top-group kyu players in Round 1 must be even (0 handicap)
      const byId = new Map(tdBefore.players.map((p) => [p.id, p]));
      for (const g of r1.games) {
        if (!g.blackId) continue;
        const w = byId.get(g.whiteId)!;
        const b = byId.get(g.blackId)!;
        if (w.rank >= expectedBar && b.rank >= expectedBar) {
          expect(g.handicap).toBe(0);
        }
      }

      // Late 5d check-ins while Round 1 is still DRAFT MUST NOT shift the frozen TD bar,
      // while published-only views (public state & published-only print walllist) agree on roundCount=0
      for (let i = 0; i < 6; i++) {
        addPlayer(db, afterR1, user, {
          lastName: `LateDan${i}`,
          firstName: 'Strong',
          rank: 4, // 5d
          rating: 2500,
          club: `LD${i}`,
          status: 'final',
        });
      }
      const tdDuringR1 = getFullTdTournamentState(db, getTournamentById(db, tr.id)!);
      expect(tdDuringR1.tournament.config.macmahon.mmBar).toBe(expectedBar);
      // Even the late 5d players are clamped to the frozen bar while Round 1 exists
      const lateStanding = tdDuringR1.standings.find((s) => s.player.lastName === 'LateDan0')!;
      expect(lateStanding.mmBase).toBe(expectedBar + 30);

      // Published-only consistency while Round 1 is in draft (roundCount = 0)
      const pubDuringDraft = getPublicTournamentState(db, tr.slug)!;
      const printPublishedCfg = resolveEffectiveConfig(
        tdDuringR1.players.filter((p) => p.status === 'final'),
        tdDuringR1.tournament.config,
        0,
      );
      const printPublishedStandings = computeStandings(
        tdDuringR1.players.filter((p) => p.status === 'final'),
        [],
        printPublishedCfg,
        0,
      );
      expect(pubDuringDraft.standings[0]!.mmBase).toBe(printPublishedStandings[0]!.mmBase);

      // Publish Round 1 -> both published views now match the frozen bar,
      // and applying preset defaults or stale settings saves MUST preserve the frozen bar!
      publishRound(db, getTournamentById(db, tr.id)!, 1, user);
      const pubAfterPublish = getPublicTournamentState(db, tr.slug)!;
      expect(pubAfterPublish.standings[0]!.mmBase).toBe(expectedBar + 30);

      const afterPresetApply = updateTournamentSettings(db, getTournamentById(db, tr.id)!, user, {
        preset: 'egf-macmahon',
        applyPresetDefaults: true,
      });
      expect(afterPresetApply.config.macmahon.mmBar).toBe(expectedBar);
      expect(getPublicTournamentState(db, tr.slug)!.standings[0]!.mmBase).toBe(expectedBar + 30);

      // Stale pre-Round-1 tournament snapshot passed to a name-only save MUST NOT restore the pre-Round-1 bar!
      const afterStaleSnapshotSave = updateTournamentSettings(db, tr, user, {
        name: 'Kyu Club Open (Renamed)',
      });
      expect(afterStaleSnapshotSave.config.macmahon.mmBar).toBe(expectedBar);

      // Combined payload (applyPresetDefaults + stale config.macmahon.mmBar) MUST NOT bypass the freeze!
      const afterCombinedPresetSave = updateTournamentSettings(db, afterStaleSnapshotSave, user, {
        preset: 'egf-macmahon',
        applyPresetDefaults: true,
        config: {
          macmahon: {
            mmFloor: -30,
            mmBar: 0,
            supergroupEnabled: false,
          },
        },
      });
      expect(afterCombinedPresetSave.config.macmahon.mmBar).toBe(expectedBar);
      expect(afterCombinedPresetSave.config.macmahon.autoBar).toBe(true);

      // Stale settings form trying to write mmBar=0 while autoBar=true keeps frozen bar
      const afterStaleSave = updateTournamentSettings(db, afterCombinedPresetSave, user, {
        config: {
          macmahon: {
            ...afterCombinedPresetSave.config.macmahon,
            mmBar: 0,
            autoBar: true,
          },
        },
      });
      expect(afterStaleSave.config.macmahon.mmBar).toBe(expectedBar);

      // Raising mmFloor above frozen bar while autoBar=true is rejected instead of mutating mmBar
      expect(() =>
        updateTournamentSettings(db, afterStaleSave, user, {
          config: {
            macmahon: {
              ...afterStaleSave.config.macmahon,
              mmFloor: 0,
              autoBar: true,
            },
          },
        }),
      ).toThrow(/frozen Round 1 top-group bar/i);

      // Undo Round 1 -> Auto Bar unlocks and immediately recomputes with the 5d players!
      undoRound(db, getTournamentById(db, tr.id)!, 1, user);
      const tdAfterUndo = getFullTdTournamentState(db, getTournamentById(db, tr.id)!);
      const newBar = computeAutoMmBar(tdAfterUndo.players, tdAfterUndo.tournament.config).mmBar;
      expect(newBar).toBeGreaterThan(expectedBar);
      const lateAfterUndo = tdAfterUndo.standings.find((s) => s.player.lastName === 'LateDan0')!;
      expect(lateAfterUndo.mmBase).toBe(newBar + 30);

      // OpenGotha XML roundtrip preserves explicit mmBar with autoBar=false,
      // and missing/malformed genMMBar also stays manual (autoBar=false)
      const xml = exportOpenGothaXml(tdAfterUndo.players, [], {
        ...afterR1.config,
        macmahon: { ...afterR1.config.macmahon, mmBar: 2, autoBar: false },
      });
      const imported = importOpenGothaXml(xml);
      expect(imported.config.macmahon.mmBar).toBe(2);
      expect(imported.config.macmahon.autoBar).toBe(false);

      const importedMissingBar = importOpenGothaXml(xml.replace(/genMMBar="[^"]*"/g, ''));
      expect(importedMissingBar.config.macmahon.autoBar).toBe(false);
    } finally {
      db.close();
    }
  });
});
