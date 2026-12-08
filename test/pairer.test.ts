import { describe, expect, test } from 'bun:test';
import {
  createTournamentConfig,
  evaluateRoundWarnings,
  pairKey,
  pairRound,
  parseRank,
  rankToRating,
  type Game,
  type PairConstraint,
  type Player,
} from '../src/engine/index.ts';

function buildRoster(ranks: string[], clubs?: string[]): Player[] {
  return ranks.map((r, i) => {
    const rank = parseRank(r);
    return {
      id: `p${i + 1}`,
      lastName: `Last${String(i + 1).padStart(3, '0')}`,
      firstName: `First${i + 1}`,
      rank,
      rating: rankToRating(rank) + (ranks.length - i),
      country: 'DE',
      club: clubs ? clubs[i % clubs.length]! : `C${String((i % 8) + 1).padStart(2, '0')}`,
      status: 'final',
    };
  });
}

describe('pairRound (MacMahon & Swiss)', () => {
  test('pairs 5 rounds of Classic MacMahon with zero rematches, correct handicaps, and even top group', () => {
    const ranks = [
      '6d', '5d', '4d', '4d', '3d', '2d', '1d', '1k',
      '2k', '3k', '5k', '6k', '8k', '10k', '12k', '15k',
    ];
    const players = buildRoster(ranks);
    const config = createTournamentConfig('classic-macmahon', {
      totalRounds: 5,
      macmahon: { mmFloor: -20, mmBar: -1, supergroupEnabled: false },
      handicap: { useMMS: true, rankThreshold: -1, correction: 2, ceiling: 9, evenKomi: 6.5, handicapKomi: 0.5 },
    });

    const seenPairs = new Set<string>();
    const allGames: Game[] = [];

    for (let r = 1; r <= 5; r++) {
      const res = pairRound(players, allGames, config, r);
      expect(res.games.length).toBe(8);
      expect(res.warnings.filter((w) => w.code === 'REMATCH')).toHaveLength(0);

      for (const g of res.games) {
        expect(g.blackId).not.toBeNull();
        const pk = pairKey(g.whiteId, g.blackId!);
        expect(seenPairs.has(pk)).toBe(false);
        seenPairs.add(pk);

        // Top group players (ranks >= -1) must never have handicap against each other
        const w = players.find((p) => p.id === g.whiteId)!;
        const b = players.find((p) => p.id === g.blackId)!;
        if (w.rank >= -1 && b.rank >= -1) {
          expect(g.handicap).toBe(0);
        }

        // Simulate deterministic outcomes
        g.result = (g.table + r) % 2 === 0 ? 'white' : 'black';
      }
      allGames.push(...res.games);
    }
  });

  test('Swiss Round 1 respects split-and-slip seeding (1 vs n/2+1)', () => {
    const players = buildRoster(['5d', '4d', '3d', '2d', '1d', '1k', '2k', '3k']);
    const config = createTournamentConfig('swiss', { totalRounds: 4 });
    const res = pairRound(players, [], config, 1);

    expect(res.games.length).toBe(4);
    const pairedIds = res.games.map((g) => [g.whiteId, g.blackId!].sort().join('-')).sort();
    // 1-5, 2-6, 3-7, 4-8
    expect(pairedIds).toEqual(['p1-p5', 'p2-p6', 'p3-p7', 'p4-p8']);
  });

  test('German Swiss R1–2 uses Kreuzpaarung (split-and-slip) by seed list with middle/middle DUDD', () => {
    // 10 players: explicit previousOrder reverses GoR order so we verify PREV overrides RATING.
    // Seed order: p10 (#1), p9 (#2), p8 (#3), p7 (#4), p6 (#5), p5 (#6), p4 (#7), p3 (#8), p2 (#9), p1 (#10).
    const players = buildRoster(['5d', '5d', '4d', '4d', '3d', '3d', '2d', '2d', '1d', '1d']).map(
      (p, idx, arr) => ({ ...p, previousOrder: arr.length - idx }),
    );
    const config = createTournamentConfig('swiss', { totalRounds: 5 });

    // Round 1: 1-6 (p10-p5), 2-7 (p9-p4), 3-8 (p8-p3), 4-9 (p7-p2), 5-10 (p6-p1)
    const r1 = pairRound(players, [], config, 1);
    const r1Pairs = r1.games.map((g) => [g.whiteId, g.blackId!].sort().join('-')).sort();
    expect(r1Pairs).toEqual(['p1-p6', 'p10-p5', 'p2-p7', 'p3-p8', 'p4-p9']);

    // Odd-group R2 middle/middle check: winners = #1,#2,#3,#4,#10 (p10,p9,p8,p7,p1), losers = #5,#6,#7,#8,#9 (p6,p5,p4,p3,p2).
    // Middle of winners is #3 (p8), middle of losers is #7 (p4) — they did not meet in R1.
    const winnersR1 = new Set(['p10', 'p9', 'p8', 'p7', 'p1']);
    const r1Finished: Game[] = r1.games.map((g) => ({
      ...g,
      result: winnersR1.has(g.whiteId) ? 'white' : 'black',
    }));
    const r2 = pairRound(players, r1Finished, config, 2);
    expect(r2.games.length).toBe(5);
    expect(r2.warnings.filter((w) => w.code === 'REMATCH')).toHaveLength(0);
    const crossGame = r2.games.find(
      (g) => winnersR1.has(g.whiteId) !== winnersR1.has(g.blackId!),
    )!;
    expect([crossGame.whiteId, crossGame.blackId!].sort()).toEqual(['p4', 'p8']);

    // R2 ignores R1 SOSW differences from an absentee so seed order stays pure in R2.
    // p1 (#1) sat out R1 (NBW=0, SOSW=0); p5 (#5) and p6 (#6) lost R1 (NBW=0, SOSW=1).
    // Ordered by seed [p1, p5, p6], middle is p5; if SOSW had sorted p1 last, middle would be p6.
    const sixPlayers = buildRoster(['4d', '4d', '3d', '3d', '2d', '2d']);
    sixPlayers[0]!.participatingRounds = [2, 3, 4, 5];
    const r1WithAbsent: Game[] = [
      { id: 'g1', round: 1, table: 1, whiteId: 'p2', blackId: 'p5', handicap: 0, result: 'white' },
      { id: 'g2', round: 1, table: 2, whiteId: 'p3', blackId: 'p6', handicap: 0, result: 'white' },
      { id: 'b1', round: 1, table: 0, whiteId: 'p4', blackId: null, handicap: 0, result: 'white' },
    ];
    const r2Abs = pairRound(sixPlayers, r1WithAbsent, config, 2);
    const r2AbsCross = r2Abs.games.find((g) => {
      const winners = new Set(['p2', 'p3', 'p4']);
      return winners.has(g.whiteId) !== winners.has(g.blackId!);
    })!;
    expect([r2AbsCross.whiteId, r2AbsCross.blackId!].sort()).toEqual(['p3', 'p5']);
  });

  test('German Swiss R3+ uses Faltpaarung (1–4, 2–3 by SOS) and DGoB top/bottom DUDD', () => {
    const config = createTournamentConfig('swiss', { totalRounds: 5 });

    // Part A: Even 4-player top group (NBW=2) ordered [p1 (SOSW=2), p2 (SOSW=1), p3 (SOSW=1), p4 (SOSW=0)]
    // Faltpaarung (split_and_fold) pairs 1-4 (p1-p4) and 2-3 (p2-p3), unlike split_and_slip (p1-p3, p2-p4).
    const players12 = buildRoster(Array.from({ length: 12 }, () => '3d'));
    const foldPrior: Game[] = [
      { id: 'f1', round: 1, table: 1, whiteId: 'p1', blackId: 'p5', handicap: 0, result: 'white' },
      { id: 'f2', round: 1, table: 2, whiteId: 'p2', blackId: 'p7', handicap: 0, result: 'white' },
      { id: 'f3', round: 1, table: 3, whiteId: 'p3', blackId: 'p10', handicap: 0, result: 'white' },
      { id: 'f4', round: 1, table: 4, whiteId: 'p4', blackId: 'p6', handicap: 0, result: 'white' },
      { id: 'f5', round: 1, table: 5, whiteId: 'p9', blackId: 'p8', handicap: 0, result: 'white' },
      { id: 'f6', round: 1, table: 6, whiteId: 'p11', blackId: 'p12', handicap: 0, result: 'white' },
      { id: 'f7', round: 2, table: 1, whiteId: 'p1', blackId: 'p9', handicap: 0, result: 'white' },
      { id: 'f8', round: 2, table: 2, whiteId: 'p2', blackId: 'p8', handicap: 0, result: 'white' },
      { id: 'f9', round: 2, table: 3, whiteId: 'p3', blackId: 'p11', handicap: 0, result: 'white' },
      { id: 'f10', round: 2, table: 4, whiteId: 'p4', blackId: 'p12', handicap: 0, result: 'white' },
      { id: 'f11', round: 2, table: 5, whiteId: 'p5', blackId: 'p6', handicap: 0, result: 'white' },
      { id: 'f12', round: 2, table: 6, whiteId: 'p7', blackId: 'p10', handicap: 0, result: 'white' },
    ];
    const r3Fold = pairRound(players12, foldPrior, config, 3);
    const topGroupIds = new Set(['p1', 'p2', 'p3', 'p4']);
    const topPairs = r3Fold.games
      .filter((g) => topGroupIds.has(g.whiteId) && topGroupIds.has(g.blackId!))
      .map((g) => [g.whiteId, g.blackId!].sort().join('-'))
      .sort();
    expect(topPairs).toEqual(['p1-p4', 'p2-p3']);

    // Part B: Odd score groups in R3 (3 at NBW=2, 4 at NBW=1, 3 at NBW=0) -> DGoB top/bottom DUDD:
    //   NBW=2: [p1 (SOSW=2, top), p2 (SOSW=1), p3 (SOSW=0)]
    //   NBW=1: [p5 (SOSW=3, top), p4 (SOSW=2), p6 (SOSW=2), p7 (SOSW=1, bottom)]
    //   NBW=0: [p8 (SOSW=3), p9 (SOSW=3), p10 (SOSW=3, lowest GoR, bottom)]
    // Expected: p1 drawn down vs p7 drawn up; p5 drawn down vs p10 drawn up; remaining in-group pairs.
    const players10 = buildRoster(Array.from({ length: 10 }, () => '2d'));
    const duddPrior: Game[] = [
      { id: 'd1', round: 1, table: 1, whiteId: 'p1', blackId: 'p4', handicap: 0, result: 'white' },
      { id: 'd2', round: 1, table: 2, whiteId: 'p2', blackId: 'p5', handicap: 0, result: 'white' },
      { id: 'd3', round: 1, table: 3, whiteId: 'p3', blackId: 'p8', handicap: 0, result: 'white' },
      { id: 'd4', round: 1, table: 4, whiteId: 'p6', blackId: 'p9', handicap: 0, result: 'white' },
      { id: 'd5', round: 1, table: 5, whiteId: 'p7', blackId: 'p10', handicap: 0, result: 'white' },
      { id: 'd6', round: 2, table: 1, whiteId: 'p1', blackId: 'p6', handicap: 0, result: 'white' },
      { id: 'd7', round: 2, table: 2, whiteId: 'p2', blackId: 'p9', handicap: 0, result: 'white' },
      { id: 'd8', round: 2, table: 3, whiteId: 'p3', blackId: 'p10', handicap: 0, result: 'white' },
      { id: 'd9', round: 2, table: 4, whiteId: 'p4', blackId: 'p8', handicap: 0, result: 'white' },
      { id: 'd10', round: 2, table: 5, whiteId: 'p5', blackId: 'p7', handicap: 0, result: 'white' },
    ];
    const r3Dudd = pairRound(players10, duddPrior, config, 3);
    const r3DuddPairs = r3Dudd.games.map((g) => [g.whiteId, g.blackId!].sort().join('-')).sort();
    expect(r3DuddPairs).toEqual(['p1-p7', 'p10-p5', 'p2-p3', 'p4-p6', 'p8-p9']);

    // Custom previousOrder also determines Swiss bye (weakest seed gets R1 bye)
    const fiveSeeded = buildRoster(['3d', '3d', '3d', '3d', '3d']).map((p, i) => ({
      ...p,
      previousOrder: [3, 5, 1, 4, 2][i]!,
    }));
    const r1Bye = pairRound(fiveSeeded, [], config, 1);
    expect(r1Bye.byePlayerId).toBe('p2'); // seed #5
  });

  test('German Swiss keeps 0.5 jigo players in their own pairing group and sparse DUDD handles blocked slices', () => {
    const config = createTournamentConfig('swiss', { totalRounds: 5 });

    // 8 players: 2 decisive games + 2 jigos in R1 -> NBW groups are {1.0: p1,p2}, {0.5: p3,p4,p5,p6}, {0.0: p7,p8}
    const players8 = buildRoster(['3d', '3d', '3d', '3d', '3d', '3d', '3d', '3d']);
    const r1Jigos: Game[] = [
      { id: 'j1', round: 1, table: 1, whiteId: 'p1', blackId: 'p7', handicap: 0, result: 'white' },
      { id: 'j2', round: 1, table: 2, whiteId: 'p2', blackId: 'p8', handicap: 0, result: 'white' },
      { id: 'j3', round: 1, table: 3, whiteId: 'p3', blackId: 'p5', handicap: 0, result: 'jigo' },
      { id: 'j4', round: 1, table: 4, whiteId: 'p4', blackId: 'p6', handicap: 0, result: 'jigo' },
    ];
    const r2 = pairRound(players8, r1Jigos, config, 2);
    const scoreOf = new Map<string, number>([
      ['p1', 1], ['p2', 1],
      ['p3', 0.5], ['p4', 0.5], ['p5', 0.5], ['p6', 0.5],
      ['p7', 0], ['p8', 0],
    ]);
    for (const g of r2.games) {
      expect(scoreOf.get(g.whiteId)).toBe(scoreOf.get(g.blackId!));
    }
    expect(r2.warnings.filter((w) => w.code === 'REMATCH')).toHaveLength(0);

    // 158-player R3 German Swiss sparse-vs-dense regression: two 79-player groups (NBW=1 vs NBW=0 via R1+R2),
    // forbidding the preferred top 20 of upper vs bottom 20 of lower.
    const players158 = buildRoster(Array.from({ length: 158 }, () => '1d'));
    const prior158: Game[] = [];
    // R1: p1..p79 beat p80..p158 (so p1..p79 have 1 win, p80..p158 have 0 wins; all played once).
    for (let i = 0; i < 79; i++) {
      prior158.push({
        id: `s1-${i}`,
        round: 1,
        table: i + 1,
        whiteId: players158[i]!.id,
        blackId: players158[i + 79]!.id,
        handicap: 0,
        result: 'white',
      });
    }
    const constraints: PairConstraint[] = [];
    for (let u = 0; u < 20; u++) {
      for (let l = 138; l < 158; l++) {
        constraints.push({
          playerA: players158[u]!.id,
          playerB: players158[l]!.id,
          kind: 'forbidden',
        });
      }
    }
    const sparseR3 = pairRound(players158, prior158, config, 3, { constraints });
    const denseR3 = pairRound(players158, prior158, config, 3, { constraints, forceExactDense: true });
    expect(sparseR3.stats.usedSparseBand).toBe(true);
    expect(sparseR3.warnings).toHaveLength(0);
    expect(denseR3.warnings).toHaveLength(0);

    const upperSet = new Set(players158.slice(0, 79).map((p) => p.id));
    const findCross = (games: Game[]) =>
      games.find((g) => upperSet.has(g.whiteId) !== upperSet.has(g.blackId!))!;
    const sparseCross = findCross(sparseR3.games);
    const denseCross = findCross(denseR3.games);
    const sparseFloatIds = [sparseCross.whiteId, sparseCross.blackId!];
    const denseFloatIds = [denseCross.whiteId, denseCross.blackId!];
    // Both dense and sparse should float an optimal boundary candidate (either p1 down or p158 up)
    expect(
      denseFloatIds.includes('p1') || denseFloatIds.includes('p158'),
    ).toBe(true);
    expect(
      sparseFloatIds.includes('p1') || sparseFloatIds.includes('p158'),
    ).toBe(true);

    // Exhaustive block on the first 20 float candidates on BOTH sides across ALL opposite-group players:
    // sparse must still advance past the blocked 20 to pair p21 with p138 (matching dense).
    const fullBlockConstraints: PairConstraint[] = [];
    for (let u = 0; u < 20; u++) {
      for (let l = 79; l < 158; l++) {
        fullBlockConstraints.push({
          playerA: players158[u]!.id,
          playerB: players158[l]!.id,
          kind: 'forbidden',
        });
      }
    }
    for (let l = 138; l < 158; l++) {
      for (let u = 20; u < 79; u++) {
        fullBlockConstraints.push({
          playerA: players158[u]!.id,
          playerB: players158[l]!.id,
          kind: 'forbidden',
        });
      }
    }
    const sparseBlocked = pairRound(players158, prior158, config, 3, {
      constraints: fullBlockConstraints,
    });
    const denseBlocked = pairRound(players158, prior158, config, 3, {
      constraints: fullBlockConstraints,
      forceExactDense: true,
    });
    const sparseBlockedCross = findCross(sparseBlocked.games);
    const denseBlockedCross = findCross(denseBlocked.games);
    expect([denseBlockedCross.whiteId, denseBlockedCross.blackId!].sort()).toEqual(['p138', 'p21']);
    expect([sparseBlockedCross.whiteId, sparseBlockedCross.blackId!].sort()).toEqual(['p138', 'p21']);
  });

  test('assigns bye to lowest eligible player without repeating byes, and honors manual bye', () => {
    const players = buildRoster(['4d', '2d', '1k', '5k', '12k']);
    const config = createTournamentConfig('classic-macmahon', { totalRounds: 3 });

    // Round 1: p5 (12k) should get the bye
    const r1 = pairRound(players, [], config, 1);
    expect(r1.byePlayerId).toBe('p5');
    expect(r1.warnings.filter((w) => w.code === 'DOUBLE_BYE')).toHaveLength(0);
    for (const g of r1.games) {
      if (g.blackId !== null) g.result = 'white';
    }

    // Round 2: p5 must NOT get a second bye
    const r2 = pairRound(players, r1.games, config, 2);
    expect(r2.byePlayerId).not.toBe('p5');
    expect(r2.warnings.filter((w) => w.code === 'DOUBLE_BYE')).toHaveLength(0);

    // Manual bye override
    const rManual = pairRound(players, [], config, 1, { manualByePlayerId: 'p2' });
    expect(rManual.byePlayerId).toBe('p2');
  });

  test('inverts colors on forced rematches (EGF rule)', () => {
    // 2 players playing 2 rounds -> forced rematch in R2 must invert colors
    const players = buildRoster(['2d', '2d']);
    const config = createTournamentConfig('swiss', { totalRounds: 2 });

    const r1 = pairRound(players, [], config, 1);
    expect(r1.games.length).toBe(1);
    const g1 = r1.games[0]!;
    g1.result = 'white';

    const r2 = pairRound(players, [g1], config, 2);
    expect(r2.games.length).toBe(1);
    const g2 = r2.games[0]!;
    expect(r2.warnings.some((w) => w.code === 'REMATCH')).toBe(true);
    expect(g2.whiteId).toBe(g1.blackId!);
    expect(g2.blackId).toBe(g1.whiteId);
  });

  test('respects forbidden/unwanted constraints, locked games, preliminary status, and per-round participation', () => {
    const players = buildRoster(['3d', '3d', '3d', '3d', '3d', '3d']);
    // Make p6 preliminary (should be ignored) and p5 skip Round 1 (leaving 4 active players)
    players[5]!.status = 'preliminary';
    players[4]!.participatingRounds = [2, 3];

    const config = createTournamentConfig('swiss', { totalRounds: 3 });

    // Forbid p1-p3 (which would otherwise be paired by split-and-slip in 4-player Swiss)
    const constraints: PairConstraint[] = [{ playerA: 'p1', playerB: 'p3', kind: 'forbidden' }];
    const r1 = pairRound(players, [], config, 1, { constraints });
    expect(r1.games.length).toBe(2);
    for (const g of r1.games) {
      expect([g.whiteId, g.blackId]).not.toContain('p5');
      expect([g.whiteId, g.blackId]).not.toContain('p6');
      expect(pairKey(g.whiteId, g.blackId!)).not.toBe(pairKey('p1', 'p3'));
    }

    // Locked game test: lock p1 vs p4 on table 1 -> remaining players p2 vs p3 get table 2
    const locked: Game[] = [
      {
        id: 'locked-1',
        round: 1,
        table: 1,
        whiteId: 'p1',
        blackId: 'p4',
        handicap: 0,
        result: 'unknown',
        locked: true,
      },
    ];
    const rLocked = pairRound(players, [], config, 1, { lockedGames: locked });
    expect(rLocked.games.length).toBe(2);
    expect(rLocked.games[0]!.table).toBe(1);
    expect(rLocked.games[0]!.whiteId).toBe('p1');
    expect(rLocked.games[0]!.blackId).toBe('p4');
    expect(rLocked.games[1]!.table).toBe(2);
    expect([rLocked.games[1]!.whiteId, rLocked.games[1]!.blackId].sort()).toEqual(['p2', 'p3']);
  });

  test('sparse column generation matches exact complete-graph global optimum on large MacMahon and Swiss fields', () => {
    const rankCycle = ['5d', '4d', '3d', '2d', '1d', '1k', '2k', '4k', '6k', '8k', '10k', '12k', '15k', '18k'];
    const countries = ['DE', 'FR', 'PL', 'NL', 'CZ', 'UK'];
    const clubs = ['Berl', 'Chem', 'Dres', 'Pari', 'Wars', 'Amst'];
    const players: Player[] = Array.from({ length: 200 }, (_, i) => {
      const rank = parseRank(rankCycle[i % rankCycle.length]!);
      return {
        id: `p${i + 1}`,
        lastName: i % 5 === 0 ? `Fam${i % 25}` : `Last${String(i + 1).padStart(3, '0')}`,
        firstName: `First${i + 1}`,
        rank,
        rating: rankToRating(rank) + ((i * 37) % 80) - 40,
        country: i % 3 === 0 ? 'DE' : countries[i % countries.length]!,
        club: i % 4 === 0 ? 'Berl' : clubs[i % clubs.length]!,
        status: 'final',
      };
    });

    // Multi-round MacMahon (covers split_and_random R1-R2, split_and_slip R3, DUDD float compensation, geo/family, constraints)
    const mmConfig = createTournamentConfig('egf-macmahon', {
      totalRounds: 4,
      macmahon: { mmFloor: -20, mmBar: 1, autoBar: false, supergroupEnabled: false },
      geo: {
        avoidSameGeo: 1e11,
        preferMMSDiffRatherThanSameCountry: 1,
        preferMMSDiffRatherThanSameClub: 3,
        mainClubAdjustment: true,
        mainClubDetectionThreshold: 0.2,
        avoidSameFamily: true,
      },
    });
    const constraints: PairConstraint[] = [
      { playerA: 'p1', playerB: 'p2', kind: 'forbidden' },
      { playerA: 'p3', playerB: 'p4', kind: 'unwanted' },
    ];
    const mmPrior: Game[] = [];
    for (let r = 1; r <= 4; r++) {
      const sparse = pairRound(players, mmPrior, mmConfig, r, { constraints });
      const dense = pairRound(players, mmPrior, mmConfig, r, { constraints, forceExactDense: true });

      expect(sparse.stats.usedSparseBand).toBe(true);
      expect(dense.stats.usedSparseBand).toBe(false);
      expect(sparse.games.length).toBe(100);
      expect(sparse.stats.totalWeight).toBe(dense.stats.totalWeight);
      expect(sparse.warnings.filter((w) => w.code === 'REMATCH')).toHaveLength(0);

      for (const g of dense.games) {
        if (g.blackId !== null) {
          g.result = (g.table * 31 + r * 17) % 2 === 0 ? 'white' : 'black';
        }
      }
      mmPrior.push(...dense.games);
    }

    // Multi-round German Swiss (covers split_and_slip R1-R2, split_and_fold R3, top/bottom DUDD)
    const swissConfig = createTournamentConfig('swiss', { totalRounds: 3 });
    const swissPrior: Game[] = [];
    for (let r = 1; r <= 3; r++) {
      const sparse = pairRound(players, swissPrior, swissConfig, r);
      const dense = pairRound(players, swissPrior, swissConfig, r, { forceExactDense: true });
      expect(sparse.stats.usedSparseBand).toBe(true);
      expect(sparse.stats.totalWeight).toBe(dense.stats.totalWeight);
      for (const g of dense.games) {
        if (g.blackId !== null) {
          g.result = (g.table * 19 + r * 13) % 2 === 0 ? 'white' : 'black';
        }
      }
      swissPrior.push(...dense.games);
    }

    // Non-deterministic randomWeight uses order-independent seeded hash so sparse and dense match exact optimum
    const randConfig = createTournamentConfig('egf-macmahon', {
      totalRounds: 3,
      base: {
        nx1: 0.5,
        dupWeight: 5e14,
        randomWeight: 1e9,
        deterministic: false,
        colorBalanceWeight: 1e3,
        unwantedPenalty: 5e11,
      },
      macmahon: { mmFloor: -20, mmBar: 1, autoBar: false, supergroupEnabled: false },
    });
    const sparseRand = pairRound(players, [], randConfig, 1, { randomSeed: 4242 });
    const denseRand = pairRound(players, [], randConfig, 1, { randomSeed: 4242, forceExactDense: true });
    expect(sparseRand.stats.usedSparseBand).toBe(true);
    expect(sparseRand.stats.totalWeight).toBe(denseRand.stats.totalWeight);

    // Regression: non-32-bit score groups (e.g. nbwValueAbsent=2^31 with roundDownScore=false) must not truncate
    const hugeAbsentConfig = createTournamentConfig('swiss', {
      totalRounds: 3,
      main: {
        ...swissConfig.main,
        roundDownScore: false,
        nbwValueAbsent: 2 ** 31,
      },
    });
    const r1WithAbsentees = swissPrior.filter((g) => g.round === 1).slice(0, 99);
    const sparseHuge = pairRound(players, r1WithAbsentees, hugeAbsentConfig, 2);
    const denseHuge = pairRound(players, r1WithAbsentees, hugeAbsentConfig, 2, { forceExactDense: true });
    expect(sparseHuge.stats.totalWeight).toBe(denseHuge.stats.totalWeight);

    // Regression: player IDs containing NUL ('\0') must still honor forbidden/unwanted/rematch constraints
    const nulPlayers = buildRoster(['2d', '2d', '2d', '2d']).map((p, i) => ({
      ...p,
      id: i === 0 ? 'a\0b' : i === 1 ? 'c' : p.id,
    }));
    const nulConstraints: PairConstraint[] = [
      { playerA: 'a\0b', playerB: 'c', kind: 'forbidden' },
    ];
    const nulR1 = pairRound(nulPlayers, [], swissConfig, 1, { constraints: nulConstraints });
    expect(nulR1.warnings.filter((w) => w.code === 'FORBIDDEN_BROKEN')).toHaveLength(0);
    for (const g of nulR1.games) {
      expect(new Set([g.whiteId, g.blackId])).not.toEqual(new Set(['a\0b', 'c']));
    }

    // Regression: fractional handicap cap (-0.5) + correction (0.5) keeps 1d vs 1k even for color-balance bonus
    const fracPlayers = buildRoster(['1d', '1k', '1d', '1k']);
    const fracConfig = createTournamentConfig('classic-macmahon', {
      totalRounds: 3,
      macmahon: { mmFloor: -20, mmBar: 0, autoBar: false, supergroupEnabled: false },
      handicap: { useMMS: false, rankThreshold: -0.5, correction: 0.5, ceiling: 9, evenKomi: 6.5, handicapKomi: 0.5 },
      main: {
        ...mmConfig.main,
        scoreWeight: 0,
        drawUpDownWeight: 0,
        seedingWeight: 0,
      },
      geo: {
        ...mmConfig.geo,
        avoidSameGeo: 0,
      },
      base: {
        ...mmConfig.base,
        colorBalanceWeight: 1000,
      },
    });
    const fracPrior: Game[] = [
      { id: 'f1', round: 1, table: 1, whiteId: 'p1', blackId: 'p3', handicap: 0, result: 'white' },
      { id: 'f2', round: 1, table: 2, whiteId: 'p2', blackId: 'p4', handicap: 0, result: 'white' },
    ];
    // After R1: p1(+1,1d) and p4(-1,1k) have opposite color balances; with cap -0.5 & correction 0.5 they are even (hd=0)
    const fracR2 = pairRound(fracPlayers, fracPrior, fracConfig, 2);
    const fracPairs = fracR2.games.map((g) => [g.whiteId, g.blackId!].sort().join('-')).sort();
    expect(fracPairs).toEqual(['p1-p4', 'p2-p3']);
  });

  test('bye selection avoids forcing a forbidden pair and locked-bye invariants are enforced', () => {
    // 3 players: A is lowest-ranked, B-C is forbidden -> must give bye to B or C so no forbidden pair is forced
    const players = buildRoster(['3d', '2d', '10k']); // p1=3d, p2=2d, p3=10k
    const config = createTournamentConfig('classic-macmahon', { totalRounds: 3 });
    const constraints: PairConstraint[] = [{ playerA: 'p1', playerB: 'p2', kind: 'forbidden' }];

    const r1 = pairRound(players, [], config, 1, { constraints });
    expect(r1.warnings.filter((w) => w.code === 'FORBIDDEN_BROKEN')).toHaveLength(0);
    expect(r1.byePlayerId === 'p1' || r1.byePlayerId === 'p2').toBe(true);

    // Stale manualByePlayerId must NOT bypass the forbidden-aware bye search
    const rStale = pairRound(players, [], config, 1, { constraints, manualByePlayerId: 'nonexistent-id' });
    expect(rStale.warnings.filter((w) => w.code === 'FORBIDDEN_BROKEN')).toHaveLength(0);
    expect(rStale.byePlayerId === 'p1' || rStale.byePlayerId === 'p2').toBe(true);

    // 3 players with 1 locked bye -> pairs remaining 2 and reports byePlayerId
    const lockedBye: Game = {
      id: 'locked-bye',
      round: 1,
      table: 0,
      whiteId: 'p3',
      blackId: null,
      handicap: 0,
      result: 'white',
      locked: true,
    };
    const rLockedBye = pairRound(players, [], config, 1, { lockedGames: [lockedBye] });
    expect(rLockedBye.byePlayerId).toBe('p3');
    expect(rLockedBye.games.length).toBe(2);

    // 4 players with 1 locked bye -> leaves 3 unlocked players -> must throw instead of silently omitting a player
    const fourPlayers = buildRoster(['3d', '2d', '1d', '10k']);
    expect(() => pairRound(fourPlayers, [], config, 1, { lockedGames: [lockedBye] })).toThrow();
  });

  test('sparse pruning widens cleanly to avoid unwanted pairs and handles non-contiguous score groups', () => {
    const players = buildRoster(Array.from({ length: 152 }, () => '1d'));
    const config = createTournamentConfig('swiss', { totalRounds: 3 });
    // First find who p1 gets paired with naturally, then mark that pair unwanted
    const baseline = pairRound(players, [], config, 1);
    const p1Game = baseline.games.find((g) => g.whiteId === 'p1' || g.blackId === 'p1')!;
    const naturalOpp = p1Game.whiteId === 'p1' ? p1Game.blackId! : p1Game.whiteId;

    const rUnwanted = pairRound(players, [], config, 1, {
      constraints: [{ playerA: 'p1', playerB: naturalOpp, kind: 'unwanted' }],
    });
    expect(rUnwanted.warnings.filter((w) => w.code === 'UNWANTED_PAIRED')).toHaveLength(0);

    // Non-contiguous score groups via rating-first pairing criteria
    const customConfig = createTournamentConfig('swiss', {
      totalRounds: 3,
      pairingPlacementCriteria: ['RATING', 'NBW'],
    });
    const r1Games: Game[] = [];
    for (let i = 0; i < 152; i += 2) {
      r1Games.push({
        id: `r1-${i}`,
        round: 1,
        table: i / 2 + 1,
        whiteId: players[i]!.id,
        blackId: players[i + 1]!.id,
        handicap: 0,
        result: (i / 2) % 2 === 0 ? 'white' : 'black',
      });
    }
    const r2 = pairRound(players, r1Games, customConfig, 2);
    expect(r2.games.length).toBe(76);
    expect(r2.warnings.filter((w) => w.code === 'REMATCH')).toHaveLength(0);
  });

  test('emits REMATCH with prior rounds and DOUBLE_BYE even for locked games and evaluateRoundWarnings', () => {
    const players = buildRoster(['3d', '3d', '2d', '2d', '1d']);
    const config = createTournamentConfig('classic-macmahon', { totalRounds: 3 });

    const r1Games: Game[] = [
      { id: 'r1-1', round: 1, table: 1, whiteId: 'p1', blackId: 'p2', handicap: 0, result: 'white' },
      { id: 'r1-2', round: 1, table: 2, whiteId: 'p3', blackId: 'p4', handicap: 0, result: 'black' },
      { id: 'r1-bye', round: 1, table: 0, whiteId: 'p5', blackId: null, handicap: 0, result: 'white' },
    ];

    const lockedGames: Game[] = [
      { id: 'r2-1', round: 2, table: 1, whiteId: 'p2', blackId: 'p1', handicap: 0, result: 'unknown', locked: true },
      { id: 'r2-bye', round: 2, table: 0, whiteId: 'p5', blackId: null, handicap: 0, result: 'white', locked: true },
    ];

    const r2 = pairRound(players, r1Games, config, 2, { lockedGames });
    const rematch = r2.warnings.find((w) => w.code === 'REMATCH');
    expect(rematch).toBeDefined();
    expect(rematch!.table).toBe(1);
    expect(rematch!.previousRounds).toEqual([1]);
    expect(new Set(rematch!.playerIds)).toEqual(new Set(['p1', 'p2']));

    const doubleBye = r2.warnings.find((w) => w.code === 'DOUBLE_BYE');
    expect(doubleBye).toBeDefined();
    expect(doubleBye!.table).toBe(0);
    expect(doubleBye!.playerIds).toEqual(['p5']);

    const constraints: PairConstraint[] = [
      { playerA: 'p3', playerB: 'p4', kind: 'forbidden' },
    ];
    const manualWarnings = evaluateRoundWarnings(
      [
        { id: 'r2-1', round: 2, table: 1, whiteId: 'p1', blackId: 'p2', handicap: 0, result: 'unknown' },
        { id: 'r2-2', round: 2, table: 2, whiteId: 'p3', blackId: 'p4', handicap: 0, result: 'unknown' },
        { id: 'r2-bye', round: 2, table: 0, whiteId: 'p5', blackId: null, handicap: 0, result: 'white' },
      ],
      players,
      r1Games,
      config,
      2,
      constraints,
    );
    expect(manualWarnings.filter((w) => w.code === 'REMATCH')).toHaveLength(2);
    expect(manualWarnings.some((w) => w.code === 'FORBIDDEN_BROKEN' && w.table === 2)).toBe(true);
    expect(manualWarnings.some((w) => w.code === 'DOUBLE_BYE' && w.playerIds[0] === 'p5')).toBe(true);
  });

  test('never emits score-gap warnings for sparse MacMahon ranks and flags incomplete prior rounds', () => {
    const config = createTournamentConfig('classic-macmahon', { totalRounds: 3 });
    config.macmahon.autoBar = false;
    config.macmahon.mmBar = 0; // 1d
    config.macmahon.mmFloor = -30; // 30k

    // Deliberately wide 10-stone rank gaps below the bar
    const players = buildRoster(['1d', '10k', '20k', '30k']);

    const r1 = pairRound(players, [], config, 1);
    expect(r1.warnings).toHaveLength(0);

    // Pair Round 2 while Round 1 Board 2 still has result === 'unknown'
    const r1WithUnknown: Game[] = r1.games.map((g) => ({
      ...g,
      result: g.table === 1 ? 'white' : 'unknown',
    }));
    const r2Incomplete = pairRound(players, r1WithUnknown, config, 2);
    const incompleteWarning = r2Incomplete.warnings.find((w) => w.code === 'INCOMPLETE_PRIOR_ROUND');
    expect(incompleteWarning).toBeDefined();
    expect(incompleteWarning!.incompleteRounds).toEqual([
      { roundNumber: 1, openCount: 1, tables: [2] },
    ]);

    // Once Round 1 is fully recorded, no INCOMPLETE_PRIOR_ROUND warning is emitted
    const r1Complete: Game[] = r1.games.map((g) => ({ ...g, result: 'white' }));
    const r2Complete = pairRound(players, r1Complete, config, 2);
    expect(r2Complete.warnings.filter((w) => w.code === 'INCOMPLETE_PRIOR_ROUND')).toHaveLength(0);
    expect(r2Complete.warnings).toHaveLength(0);
  });
});
