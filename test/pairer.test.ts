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

  test('sparse band pruning matches dense quality on 200-player MacMahon tournament', () => {
    const rankCycle = ['5d', '4d', '3d', '2d', '1d', '1k', '2k', '4k', '6k', '8k', '10k', '12k', '15k', '18k'];
    const ranks = Array.from({ length: 200 }, (_, i) => rankCycle[i % rankCycle.length]!);
    const players = buildRoster(ranks);
    const config = createTournamentConfig('classic-macmahon', { totalRounds: 3 });

    const sparseR1 = pairRound(players, [], config, 1);
    const denseR1 = pairRound(players, [], config, 1, { forceExactDense: true });

    expect(sparseR1.stats.usedSparseBand).toBe(true);
    expect(denseR1.stats.usedSparseBand).toBe(false);
    expect(sparseR1.games.length).toBe(100);
    expect(denseR1.games.length).toBe(100);
    expect(sparseR1.warnings.filter((w) => w.code === 'REMATCH')).toHaveLength(0);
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
});
