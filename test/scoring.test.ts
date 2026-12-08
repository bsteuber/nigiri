import { describe, expect, test } from 'bun:test';
import {
  buildDisplayCriteria,
  computeMmBase,
  computeStandings,
  createTournamentConfig,
  formatRank,
  parseRank,
  rankToRating,
  validatePlacementCriteria,
  type Game,
  type Player,
} from '../src/engine/index.ts';

function makePlayer(id: string, rankStr: string, overrides: Partial<Player> = {}): Player {
  const rank = parseRank(rankStr);
  return {
    id,
    lastName: `Player${id}`,
    firstName: 'Test',
    rank,
    rating: rankToRating(rank),
    country: 'DE',
    club: 'Chem',
    status: 'final',
    ...overrides,
  };
}

describe('rank utilities', () => {
  test('parses and formats kyu, dan, and pro ranks', () => {
    expect(parseRank('30k')).toBe(-30);
    expect(parseRank('1 Kyu')).toBe(-1);
    expect(parseRank('1d')).toBe(0);
    expect(parseRank('6 Dan')).toBe(5);
    expect(parseRank('9d')).toBe(8);
    expect(parseRank('1p')).toBe(9);
    expect(parseRank('9p')).toBe(17);

    expect(formatRank(-30)).toBe('30k');
    expect(formatRank(-1, true)).toBe('1K');
    expect(formatRank(0, true)).toBe('1D');
    expect(formatRank(5)).toBe('6d');
    expect(formatRank(9)).toBe('1p');
  });
});

describe('MacMahon scoring, ScoreX, SOS, and EGFDC', () => {
  test('distinguishes MMS (0.5 for absent) from ScoreX (0 for absent) and supports Supergroup', () => {
    const config = createTournamentConfig('classic-macmahon', {
      macmahon: { mmFloor: -20, mmBar: -1, supergroupEnabled: true },
    });
    const p1 = makePlayer('1', '4d', { supergroup: true });
    const p2 = makePlayer('2', '1k');
    const p3 = makePlayer('3', '5k');

    // mmBar = -1 -> base = -1 + 30 = 29; supergroup adds +1 -> 30
    expect(computeMmBase(p1, config)).toBe(30);
    expect(computeMmBase(p2, config)).toBe(29);
    expect(computeMmBase(p3, config)).toBe(25);

    const games: Game[] = [
      // Round 1: p1 beats p2; p3 misses round 1
      { id: 'g1', round: 1, table: 1, whiteId: '1', blackId: '2', handicap: 0, result: 'white' },
    ];
    const standings = computeStandings([p1, p2, p3], games, config, 1);
    const s3 = standings.find((s) => s.player.id === '3')!;
    expect(s3.mms).toBe(25.5); // 25 + 0.5 absent
    expect(s3.scoreX).toBe(25); // 25 + 0 for absent
  });

  test('computes handicap-adjusted SOS, SOS-1, and SOS-2 accurately', () => {
    const config = createTournamentConfig('egf-macmahon', {
      macmahon: { mmFloor: -20, mmBar: 0, supergroupEnabled: false },
      main: { ...createTournamentConfig('egf-macmahon').main, roundDownScore: false },
    });
    const a = makePlayer('A', '1d'); // base 30
    const b = makePlayer('B', '4k'); // base 26
    const c = makePlayer('C', '1d'); // base 30
    const d = makePlayer('D', '1d'); // base 30

    const games: Game[] = [
      // R1: A (W) vs B (B) with H=3, A wins
      { id: 'g1', round: 1, table: 1, whiteId: 'A', blackId: 'B', handicap: 3, result: 'white' },
      // R1: C vs D even, C wins
      { id: 'g2', round: 1, table: 2, whiteId: 'C', blackId: 'D', handicap: 0, result: 'white' },
      // R2: A vs C even, A wins
      { id: 'g3', round: 2, table: 1, whiteId: 'A', blackId: 'C', handicap: 0, result: 'white' },
      // R2: B vs D even, D wins
      { id: 'g4', round: 2, table: 2, whiteId: 'D', blackId: 'B', handicap: 0, result: 'white' },
      // R3: A vs D even, A wins
      { id: 'g5', round: 3, table: 1, whiteId: 'A', blackId: 'D', handicap: 0, result: 'white' },
      // R3: C vs B even, C wins
      { id: 'g6', round: 3, table: 2, whiteId: 'C', blackId: 'B', handicap: 0, result: 'white' },
    ];

    const standings = computeStandings([a, b, c, d], games, config, 3);
    const sA = standings.find((s) => s.player.id === 'A')!;
    const sB = standings.find((s) => s.player.id === 'B')!;

    // Final MMS: A=33, C=32, D=31, B=26
    expect(sA.mms).toBe(33);
    expect(sB.mms).toBe(26);
    // A's opponent SOS contributions: R1 (B=26 + H=3 -> 29), R2 (C=32), R3 (D=31) => sum = 92
    expect(sA.sosm).toBe(92);
    // SOS-1 drops smallest (29) => 32 + 31 = 63
    expect(sA.sosmm1).toBe(63);
    // SOS-2 drops smallest two (29, 31) => 32
    expect(sA.sosmm2).toBe(32);
    // B's opponent SOS contributions: R1 (A=33 - H=3 -> 30), R2 (D=31), R3 (C=32) => sum = 93
    expect(sB.sosm).toBe(93);
  });

  test('applies EGF Direct Comparison (EGFDC) strictly and iteratively', () => {
    const config = createTournamentConfig('swiss', {
      placementCriteria: ['NBW', 'EGFDC', 'RATING'],
    });

    // Case 1: 3-way tie at 1 win where all three played each other in a partial group:
    // A beat B, A beat C -> Wait, give everyone 2 total wins using a dummy player D:
    // A beats B, A beats C, loses to D (2 wins); B beats C, beats D, loses to A (2 wins);
    // C beats D, beats E, loses to A and B (2 wins).
    // Within {A, B, C}: every player played 2 internal games -> A=2, B=1, C=0 -> clean split!
    const players = [
      makePlayer('A', '1d', { rating: 2000 }),
      makePlayer('B', '1d', { rating: 2100 }),
      makePlayer('C', '1d', { rating: 2200 }),
      makePlayer('D', '1d', { rating: 1900 }),
      makePlayer('E', '1d', { rating: 1800 }),
    ];

    const games: Game[] = [
      { id: '1', round: 1, table: 1, whiteId: 'A', blackId: 'B', handicap: 0, result: 'white' },
      { id: '2', round: 1, table: 2, whiteId: 'C', blackId: 'D', handicap: 0, result: 'white' },
      { id: '3', round: 2, table: 1, whiteId: 'A', blackId: 'C', handicap: 0, result: 'white' },
      { id: '4', round: 2, table: 2, whiteId: 'B', blackId: 'D', handicap: 0, result: 'white' },
      { id: '5', round: 3, table: 1, whiteId: 'B', blackId: 'C', handicap: 0, result: 'white' },
      { id: '6', round: 3, table: 2, whiteId: 'D', blackId: 'A', handicap: 0, result: 'white' },
      { id: '7', round: 4, table: 1, whiteId: 'C', blackId: 'E', handicap: 0, result: 'white' },
    ];

    const standings = computeStandings(players, games, config, 4);
    // Despite C having highest rating (2200) and A lowest (2000), EGFDC orders A > B > C!
    expect(standings.slice(0, 3).map((s) => s.player.id)).toEqual(['A', 'B', 'C']);

    // Case 2: Incomplete internal games in tied group -> EGFDC MUST NOT apply!
    // Remove B vs C game, give B a win vs E instead: now A played 2 internal games, B & C played 1 each.
    const incompleteGames: Game[] = [
      { id: '1', round: 1, table: 1, whiteId: 'A', blackId: 'B', handicap: 0, result: 'white' },
      { id: '2', round: 1, table: 2, whiteId: 'C', blackId: 'D', handicap: 0, result: 'white' },
      { id: '3', round: 2, table: 1, whiteId: 'A', blackId: 'C', handicap: 0, result: 'white' },
      { id: '4', round: 2, table: 2, whiteId: 'B', blackId: 'D', handicap: 0, result: 'white' },
      { id: '5', round: 3, table: 1, whiteId: 'B', blackId: 'E', handicap: 0, result: 'white' },
      { id: '6', round: 3, table: 2, whiteId: 'D', blackId: 'A', handicap: 0, result: 'white' },
      { id: '7', round: 4, table: 1, whiteId: 'C', blackId: 'E', handicap: 0, result: 'white' },
    ];
    const standings2 = computeStandings(players, incompleteGames, config, 4);
    // EGFDC skipped because internal game counts differ (2, 1, 1) -> falls through to RATING: C > B > A
    expect(standings2.slice(0, 3).map((s) => s.player.id)).toEqual(['C', 'B', 'A']);
  });

  test('validates placement criteria against EGF constraints', () => {
    expect(validatePlacementCriteria(['MMS', 'EGFDC', 'SOSMM1', 'RATING'])).toBeNull();
    expect(validatePlacementCriteria(['MMS', 'SOSM', 'SOSMM1'])).not.toBeNull();
    expect(validatePlacementCriteria(['MMS', 'MMS'])).not.toBeNull();
  });

  test('reproduces top-group standings from 2. Chemnitzer Pincer (after Round 3)', () => {
    // Real top 8 players and R1-R3 games from 2. Chemnitzer Pincer (bar at 1k, base shifted +6 to 35 in walllist;
    // relative differences are identical with standard mmBar = -1 -> base 29).
    const config = createTournamentConfig('classic-macmahon', {
      macmahon: { mmFloor: -25, mmBar: -1, supergroupEnabled: false },
    });
    const players: Player[] = [
      makePlayer('1', '6d', { lastName: 'Nord', firstName: 'Lukas', club: 'Berlin' }),
      makePlayer('2', '4d', { lastName: 'Berg', firstName: 'Lin', club: 'USVD' }),
      makePlayer('3', '3d', { lastName: 'Vogel', firstName: 'Jonas', club: 'Berlin' }),
      makePlayer('4', '4d', { lastName: 'Stein', firstName: 'Paul', club: 'Berlin' }),
      makePlayer('5', '3d', { lastName: 'Linde', firstName: 'Mei', club: 'USVD' }),
      makePlayer('6', '1k', { lastName: 'Bach', firstName: 'Felix', club: 'Berlin' }),
      makePlayer('7', '1k', { lastName: 'Wald', firstName: 'Tim', club: 'Chemnitz' }),
      makePlayer('8', '1d', { lastName: 'Fuchs', firstName: 'Jan', club: 'Dresden' }),
      makePlayer('9', '1k', { lastName: 'Korn', firstName: 'Leon', club: 'München' }),
      makePlayer('10', '1k', { lastName: 'Brand', firstName: 'Max', club: 'Dresden' }),
      makePlayer('11', '1d', { lastName: 'Seidel', firstName: 'Nico', club: 'Chemnitz' }),
      makePlayer('12', '1k', { lastName: 'Richter', firstName: 'Karl', club: 'Göttingen' }),
    ];

    const games: Game[] = [
      // R1
      { id: 'r1-1', round: 1, table: 1, whiteId: '8', blackId: '1', handicap: 0, result: 'black' },
      { id: 'r1-2', round: 1, table: 2, whiteId: '4', blackId: '2', handicap: 0, result: 'black' },
      { id: 'r1-3', round: 1, table: 3, whiteId: '3', blackId: '5', handicap: 0, result: 'white' },
      { id: 'r1-4', round: 1, table: 4, whiteId: '6', blackId: '10', handicap: 0, result: 'white' },
      { id: 'r1-5', round: 1, table: 5, whiteId: '12', blackId: '7', handicap: 0, result: 'black' },
      // R2 (9 joins, 11 joins)
      { id: 'r2-1', round: 2, table: 1, whiteId: '2', blackId: '1', handicap: 0, result: 'black' },
      { id: 'r2-2', round: 2, table: 2, whiteId: '7', blackId: '3', handicap: 0, result: 'black' },
      { id: 'r2-3', round: 2, table: 3, whiteId: '5', blackId: '4', handicap: 0, result: 'black' },
      { id: 'r2-4', round: 2, table: 4, whiteId: '8', blackId: '6', handicap: 0, result: 'black' },
      { id: 'r2-5', round: 2, table: 5, whiteId: '9', blackId: '11', handicap: 0, result: 'white' },
      { id: 'r2-6', round: 2, table: 6, whiteId: '10', blackId: '12', handicap: 0, result: 'white' },
      // R3 (11 skips)
      { id: 'r3-1', round: 3, table: 1, whiteId: '1', blackId: '3', handicap: 0, result: 'white' },
      { id: 'r3-2', round: 3, table: 2, whiteId: '9', blackId: '2', handicap: 0, result: 'black' },
      { id: 'r3-3', round: 3, table: 3, whiteId: '6', blackId: '4', handicap: 0, result: 'black' },
      { id: 'r3-4', round: 3, table: 4, whiteId: '5', blackId: '8', handicap: 0, result: 'white' },
      { id: 'r3-5', round: 3, table: 5, whiteId: '7', blackId: '10', handicap: 0, result: 'white' },
    ];

    const standings = computeStandings(players, games, config, 3);
    // Player 1 is 1st (3 wins), followed by 2, 3, 4 (all 2 wins, broken by SOS: 2 > 3 > 4)
    expect(standings[0]!.player.id).toBe('1');
    expect(standings[0]!.wins).toBe(3);
    expect(standings.slice(1, 4).map((s) => s.player.id)).toEqual(['2', '3', '4']);
    // Player 9 missed R1 -> MMS = 29 + 1 + 0.5 = 30.5, ScoreX = 29 + 1 = 30
    const s9 = standings.find((s) => s.player.id === '9')!;
    expect(s9.mms).toBe(30.5);
    expect(s9.scoreX).toBe(30);
    // Player 11 missed R1 & R3 -> MMS = 29 + 0 + 1.0 = 30, ScoreX = 29
    const s11 = standings.find((s) => s.player.id === '11')!;
    expect(s11.mms).toBe(30);
    expect(s11.scoreX).toBe(29);
  });

  test('EGFDC floors internal points so a half-point jigo does not split a tie', () => {
    const config = createTournamentConfig('swiss', {
      placementCriteria: ['NBW', 'EGFDC'],
      main: { ...createTournamentConfig('swiss').main, roundDownScore: false },
    });
    // 4 players all finish on 1.5 wins? Simpler: all 4 finish on 1.0 win, with 1 internal game each:
    // A drew B (0.5 internal each -> floor 0), C beat D (1 vs 0).
    // Give A and B 0.5 outside (jigo vs E/F), D 1 win vs E, C 0 outside -> all 4 tied at 1.0 total!
    const players = [
      makePlayer('A', '1d'),
      makePlayer('B', '1d'),
      makePlayer('C', '1d'),
      makePlayer('D', '1d'),
      makePlayer('E', '1d'),
      makePlayer('F', '1d'),
    ];
    const games: Game[] = [
      // Internal games among {A, B, C, D}: each plays exactly 1 internal game
      { id: '1', round: 1, table: 1, whiteId: 'A', blackId: 'B', handicap: 0, result: 'jigo' },
      { id: '2', round: 1, table: 2, whiteId: 'C', blackId: 'D', handicap: 0, result: 'white' },
      { id: '3', round: 1, table: 3, whiteId: 'E', blackId: 'F', handicap: 0, result: 'white' },
      // External games to equalize NBW of {A, B, C, D} at 1.0 each
      { id: '4', round: 2, table: 1, whiteId: 'A', blackId: 'E', handicap: 0, result: 'jigo' },
      { id: '5', round: 2, table: 2, whiteId: 'B', blackId: 'F', handicap: 0, result: 'jigo' },
      { id: '6', round: 2, table: 3, whiteId: 'D', blackId: 'E', handicap: 0, result: 'white' },
      { id: '7', round: 2, table: 4, whiteId: 'C', blackId: 'F', handicap: 0, result: 'black' },
    ];
    const standings = computeStandings(players, games, config, 2);
    const sC = standings.find((s) => s.player.id === 'C')!;
    const sA = standings.find((s) => s.player.id === 'A')!;
    const sB = standings.find((s) => s.player.id === 'B')!;
    const sD = standings.find((s) => s.player.id === 'D')!;
    // C leads the 1.0 group; A, B, and D MUST share the same place (jigo floored to 0, next iteration unequal counts 1,1,0)
    expect(sC.place).toBeLessThan(sA.place);
    expect(sA.place).toBe(sB.place);
    expect(sB.place).toBe(sD.place);
  });

  test('ScoreX preserves half-point jigo when roundDownScore=false and SOSOS excludes bye rounds from missed-round bonus', () => {
    const config = createTournamentConfig('classic-macmahon', {
      macmahon: { mmFloor: -20, mmBar: -1, supergroupEnabled: false },
    });
    const a = makePlayer('A', '2k'); // base 28
    const b = makePlayer('B', '2k'); // base 28
    const c = makePlayer('C', '2k'); // base 28 (gets bye R1)
    const d = makePlayer('D', '2k'); // base 28 (misses R1)

    const games: Game[] = [
      { id: 'g1', round: 1, table: 1, whiteId: 'A', blackId: 'B', handicap: 0, result: 'jigo' },
      { id: 'b1', round: 1, table: 0, whiteId: 'C', blackId: null, handicap: 0, result: 'white' },
    ];
    const standings = computeStandings([a, b, c, d], games, config, 1);
    const sA = standings.find((s) => s.player.id === 'A')!;
    const sC = standings.find((s) => s.player.id === 'C')!;
    const sD = standings.find((s) => s.player.id === 'D')!;

    expect(sA.scoreX).toBe(28.5);
    expect(sC.sososm).toBe(0); // bye round adds 0 to SOSOS
    expect(sD.sososm).toBe(28); // missed round adds mmBase * throughRound (28 * 1)
  });

  test('buildDisplayCriteria shows MMS right after ScoreX and keeps NBW without duplicating', () => {
    expect(buildDisplayCriteria(['SCOREX', 'SOSM', 'SOSOSM'])).toEqual([
      'SCOREX',
      'MMS',
      'SOSM',
      'SOSOSM',
      'NBW',
    ]);
    expect(buildDisplayCriteria(['SCOREX', 'MMS', 'SOSM'])).toEqual([
      'SCOREX',
      'MMS',
      'SOSM',
      'NBW',
    ]);
    expect(buildDisplayCriteria(['MMS', 'EGFDC', 'SOSMM1', 'RATING', 'LOTTERY'])).toEqual([
      'MMS',
      'SOSMM1',
      'RATING',
      'NBW',
    ]);
    expect(buildDisplayCriteria(['NBW', 'SOSW', 'SOSOSW'])).toEqual(['NBW', 'SOSW', 'SOSOSW']);
  });

  test('Swiss preset preserves 0.5 jigo while giving 0 for absent rounds and +1 for byes', () => {
    const config = createTournamentConfig('swiss');
    const a = makePlayer('A', '1d');
    const b = makePlayer('B', '1d');
    const c = makePlayer('C', '1d');
    const d = makePlayer('D', '1d');
    const games: Game[] = [
      { id: 'g1', round: 1, table: 1, whiteId: 'A', blackId: 'B', handicap: 0, result: 'jigo' },
      { id: 'b1', round: 1, table: 0, whiteId: 'C', blackId: null, handicap: 0, result: 'white' },
    ];
    const standings = computeStandings([a, b, c, d], games, config, 1);
    const sA = standings.find((s) => s.player.id === 'A')!;
    const sC = standings.find((s) => s.player.id === 'C')!;
    const sD = standings.find((s) => s.player.id === 'D')!;

    expect(sC.nbw).toBe(1);
    expect(sA.nbw).toBe(0.5);
    expect(sD.nbw).toBe(0);
    expect(sC.place).toBeLessThan(sA.place);
    expect(sA.place).toBeLessThan(sD.place);
  });
});
