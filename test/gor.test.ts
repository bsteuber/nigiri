import { describe, expect, test } from 'bun:test';
import {
  clampGor,
  computeGameGorDelta,
  computeStandings,
  computeTournamentGorImpact,
  createTournamentConfig,
  egfBeta,
  egfBonus,
  egfClassWeight,
  egfCon,
  egfExpectedScore,
  egfHandicapOffset,
  parseRank,
  type Game,
  type Player,
} from '../src/engine/index.ts';

describe('2021 EGF GoR impact calculator', () => {
  test('computes exact official 2021 EGF formula primitives and clamping', () => {
    expect(clampGor(-1200)).toBe(-900);
    expect(clampGor(2000)).toBe(2000);
    expect(clampGor(3500)).toBe(3299);

    expect(egfClassWeight('A')).toBe(1.0);
    expect(egfClassWeight('B')).toBe(0.75);
    expect(egfClassWeight('C')).toBe(0.5);
    expect(egfClassWeight('D')).toBe(0.25);
    expect(egfClassWeight('X')).toBe(0);

    expect(egfBeta(2000)).toBeCloseTo(-7 * Math.log(1300), 10);
    expect(egfCon(2000)).toBeCloseTo(Math.pow(1300 / 200, 1.6), 10);
    expect(egfBonus(2000)).toBeCloseTo(Math.log(1 + Math.exp(300 / 80)) / 5, 10);

    // Clamping prevents NaN/Infinity at extremes
    expect(Number.isFinite(egfBeta(4000))).toBe(true);
    expect(Number.isFinite(egfCon(4000))).toBe(true);
    expect(Number.isFinite(egfBonus(-2000))).toBe(true);
  });

  test('computes equal opponents, upset win, and jigo deltas in Class A', () => {
    const evenWin: Game = {
      id: 'g1',
      round: 1,
      table: 1,
      whiteId: 'a',
      blackId: 'b',
      handicap: 0,
      result: 'white',
    };

    const win2000 = computeGameGorDelta(evenWin, 'a', 2000, 2000, 'A', 6.5);
    const loss2000 = computeGameGorDelta(evenWin, 'b', 2000, 2000, 'A', 6.5);
    expect(win2000.rated).toBe(true);
    expect(win2000.expectedScore).toBeCloseTo(0.5, 10);
    // con(2000) * 0.5 + bonus(2000) = 19.983031 * 0.5 + 0.754649 = 10.746165
    expect(win2000.delta).toBeCloseTo(10.7462, 4);
    // con(2000) * -0.5 + bonus(2000) = -9.236867
    expect(loss2000.delta).toBeCloseTo(-9.2369, 4);

    const drawGame: Game = { ...evenWin, result: 'jigo' };
    const draw2000 = computeGameGorDelta(drawGame, 'a', 2000, 2000, 'A', 6.5);
    expect(draw2000.rated).toBe(true);
    expect(draw2000.delta).toBeCloseTo(egfBonus(2000), 10);

    // Upset win: 1800 beats 2200
    const upsetGame: Game = { ...evenWin, result: 'black' };
    const upset = computeGameGorDelta(upsetGame, 'b', 1800, 2200, 'A', 6.5);
    const expectedSe = egfExpectedScore(1800, 2200, 'black', 0, 6.5);
    expect(expectedSe).toBeLessThan(0.15);
    expect(upset.rated).toBe(true);
    expect(upset.delta).toBeCloseTo(egfCon(1800) * (1 - expectedSe) + egfBonus(1800), 10);
    expect(upset.delta).toBeGreaterThan(22);
  });

  test('applies handicap and low-komi effective rating offsets to Black only for Se', () => {
    expect(egfHandicapOffset(0, 6.5)).toBe(0);
    expect(egfHandicapOffset(0, 1.5)).toBe(50);
    expect(egfHandicapOffset(0, 0.5)).toBe(50);
    expect(egfHandicapOffset(1, 0.5)).toBe(50);
    expect(egfHandicapOffset(2, 0.5)).toBe(150);
    expect(egfHandicapOffset(4, 0.5)).toBe(350);

    // 1850 Black vs 2000 White with H2 (offset +150 -> Black effective 2000) => Se = 0.5
    const seBlackH2 = egfExpectedScore(1850, 2000, 'black', 2, 0.5);
    const seWhiteH2 = egfExpectedScore(2000, 1850, 'white', 2, 0.5);
    expect(seBlackH2).toBeCloseTo(0.5, 10);
    expect(seWhiteH2).toBeCloseTo(0.5, 10);

    // Low-komi even game (komi 0.5): 1950 Black vs 2000 White -> Black effective 2000 => Se = 0.5
    expect(egfExpectedScore(1950, 2000, 'black', 0, 0.5)).toBeCloseTo(0.5, 10);

    // con() and bonus() still use the player's actual rating (1850), not effective rating (2000)
    const h2Game: Game = {
      id: 'h2',
      round: 1,
      table: 1,
      whiteId: 'w',
      blackId: 'b',
      handicap: 2,
      result: 'black',
    };
    const bDelta = computeGameGorDelta(h2Game, 'b', 1850, 2000, 'A', 0.5);
    expect(bDelta.delta).toBeCloseTo(egfCon(1850) * 0.5 + egfBonus(1850), 10);
  });

  test('scales linearly by EGF class A/B/C/D and disables Class X', () => {
    const g: Game = {
      id: 'g1',
      round: 1,
      table: 1,
      whiteId: 'w',
      blackId: 'b',
      handicap: 0,
      result: 'white',
    };
    const dA = computeGameGorDelta(g, 'w', 2100, 2050, 'A', 6.5);
    const dB = computeGameGorDelta(g, 'w', 2100, 2050, 'B', 6.5);
    const dC = computeGameGorDelta(g, 'w', 2100, 2050, 'C', 6.5);
    const dD = computeGameGorDelta(g, 'w', 2100, 2050, 'D', 6.5);
    const dX = computeGameGorDelta(g, 'w', 2100, 2050, 'X', 6.5);

    expect(dB.delta).toBeCloseTo(dA.delta * 0.75, 10);
    expect(dC.delta).toBeCloseTo(dA.delta * 0.5, 10);
    expect(dD.delta).toBeCloseTo(dA.delta * 0.25, 10);
    expect(dX).toEqual({ rated: false, delta: 0 });
  });

  test('excludes byes, forfeits, open games, and unrated players (rating <= 0)', () => {
    const base: Game = {
      id: 'g',
      round: 1,
      table: 1,
      whiteId: 'w',
      blackId: 'b',
      handicap: 0,
      result: 'white',
    };

    for (const result of [
      'unknown',
      'white_by_default',
      'black_by_default',
      'both_win',
      'both_lose',
    ] as const) {
      expect(computeGameGorDelta({ ...base, result }, 'w', 2000, 2000, 'A', 6.5)).toEqual({
        rated: false,
        delta: 0,
      });
    }

    // Bye
    expect(computeGameGorDelta({ ...base, blackId: null }, 'w', 2000, 2000, 'A', 6.5)).toEqual({
      rated: false,
      delta: 0,
    });

    // Zero or negative pre-tournament GoR
    expect(computeGameGorDelta(base, 'w', 0, 2000, 'A', 6.5)).toEqual({ rated: false, delta: 0 });
    expect(computeGameGorDelta(base, 'w', 2000, -100, 'A', 6.5)).toEqual({ rated: false, delta: 0 });
  });

  test('uses additive pre-tournament ratings across multiple rounds and populates StandingEntry', () => {
    const config = createTournamentConfig('classic-macmahon', {
      name: 'Rating Test Open',
      timeSystem: { type: 'fischer', mainTimeSeconds: 2700, incrementSeconds: 30 }, // Class A
      online: false,
      totalRounds: 3,
    });

    const players: Player[] = [
      { id: 'p1', lastName: 'Alpha', firstName: 'A', rank: parseRank('1k'), rating: 2000, country: 'DE', club: 'Chem', status: 'final' },
      { id: 'p2', lastName: 'Beta', firstName: 'B', rank: parseRank('1k'), rating: 2000, country: 'DE', club: 'Dres', status: 'final' },
      { id: 'p3', lastName: 'Gamma', firstName: 'C', rank: parseRank('1k'), rating: 2000, country: 'DE', club: 'Leip', status: 'final' },
    ];

    const games: Game[] = [
      { id: 'r1', round: 1, table: 1, whiteId: 'p1', blackId: 'p2', handicap: 0, result: 'white' },
      { id: 'r1b', round: 1, table: 0, whiteId: 'p3', blackId: null, handicap: 0, result: 'white' },
      { id: 'r2', round: 2, table: 1, whiteId: 'p1', blackId: 'p3', handicap: 0, result: 'white' },
      { id: 'r3', round: 3, table: 1, whiteId: 'p1', blackId: 'p2', handicap: 0, result: 'white_by_default' },
    ];

    const singleWin = computeGameGorDelta(games[0]!, 'p1', 2000, 2000, 'A', 6.5).delta;
    const impactMap = computeTournamentGorImpact(players, games, config, 3);
    const p1Impact = impactMap.get('p1')!;
    expect(p1Impact.ratedGames).toBe(2); // R3 forfeit excluded
    expect(p1Impact.totalDelta).toBeCloseTo(2 * singleWin, 10); // Strictly additive from pre-tournament 2000
    expect(p1Impact.estimatedRating).toBe(Math.round(2000 + 2 * singleWin));

    // Verify computeStandings populates structured roundCells and gorImpact consistently
    const standings = computeStandings(players, games, config, 3);
    const s1 = standings.find((s) => s.player.id === 'p1')!;
    expect(s1.roundCells).toHaveLength(3);
    expect(s1.roundCells[0]!.outcome).toBe('win');
    expect(s1.roundCells[0]!.forfeit).toBe(false);
    expect(s1.roundCells[0]!.gorDelta).toBeCloseTo(singleWin, 10);
    expect(s1.roundCells[2]!.outcome).toBe('win');
    expect(s1.roundCells[2]!.forfeit).toBe(true);
    expect(s1.roundCells[2]!.gorDelta).toBeNull();
    expect(s1.gorImpact?.totalDelta).toBeCloseTo(2 * singleWin, 10);

    // Changing tournament evenKomi to <= 1.5 dynamically applies the low-komi offset to existing games
    const lowKomiConfig = { ...config, handicap: { ...config.handicap, evenKomi: 0.5 } };
    const lowKomiWin = computeGameGorDelta(games[0]!, 'p1', 2000, 2000, 'A', 0.5).delta;
    expect(lowKomiWin).toBeGreaterThan(singleWin);
    const lowKomiStandings = computeStandings(players, games, lowKomiConfig, 3);
    expect(lowKomiStandings.find((s) => s.player.id === 'p1')!.gorImpact?.totalDelta).toBeCloseTo(
      2 * lowKomiWin,
      10,
    );
  });

  test('clamps estimatedRating into [-900, 3299] in both computeTournamentGorImpact and computeStandings', () => {
    const config = createTournamentConfig('classic-macmahon', {
      name: 'Boundary Stress Test',
      timeSystem: { type: 'fischer', mainTimeSeconds: 2700, incrementSeconds: 30 }, // Class A
      online: false,
      totalRounds: 20,
    });

    const players: Player[] = [
      { id: 'low', lastName: 'Low', firstName: 'L', rank: parseRank('20k'), rating: 1, country: 'DE', club: 'A', status: 'final' },
      { id: 'opp', lastName: 'Opp', firstName: 'O', rank: parseRank('20k'), rating: 1, country: 'DE', club: 'B', status: 'final' },
      { id: 'high', lastName: 'High', firstName: 'H', rank: parseRank('9d'), rating: 3299, country: 'DE', club: 'C', status: 'final' },
      { id: 'topOpp', lastName: 'Top', firstName: 'T', rank: parseRank('9d'), rating: 3299, country: 'DE', club: 'D', status: 'final' },
    ];

    const games: Game[] = [];
    for (let r = 1; r <= 20; r++) {
      // Low loses 20 Class-A games as Black at H9 -> huge negative delta
      games.push({
        id: `low-${r}`,
        round: r,
        table: 1,
        whiteId: 'opp',
        blackId: 'low',
        handicap: 9,
        result: 'white',
      });
      // High wins 20 Class-A games -> exceeds 3299 if unclamped
      games.push({
        id: `high-${r}`,
        round: r,
        table: 2,
        whiteId: 'high',
        blackId: 'topOpp',
        handicap: 0,
        result: 'white',
      });
    }

    const impactMap = computeTournamentGorImpact(players, games, config, 20);
    const standings = computeStandings(players, games, config, 20);

    const lowImpact = impactMap.get('low')!;
    const lowStanding = standings.find((s) => s.player.id === 'low')!.gorImpact!;
    expect(lowImpact.estimatedRating).toBe(-900);
    expect(lowStanding.estimatedRating).toBe(-900);
    expect(lowStanding).toEqual(lowImpact);

    const highImpact = impactMap.get('high')!;
    const highStanding = standings.find((s) => s.player.id === 'high')!.gorImpact!;
    expect(highImpact.estimatedRating).toBe(3299);
    expect(highStanding.estimatedRating).toBe(3299);
    expect(highStanding).toEqual(highImpact);
  });
});
