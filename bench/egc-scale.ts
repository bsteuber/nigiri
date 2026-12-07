import {
  createTournamentConfig,
  pairRound,
  parseRank,
  rankToRating,
  type Game,
  type Player,
} from '../src/engine/index.ts';

function makeEgcField(count: number): Player[] {
  // Realistic European Go Congress rank distribution from 7d down to 25k
  const distribution = [
    '7d', '6d', '5d', '5d', '4d', '4d', '4d', '3d', '3d', '3d', '3d',
    '2d', '2d', '2d', '2d', '1d', '1d', '1d', '1d', '1d',
    '1k', '1k', '1k', '1k', '2k', '2k', '2k', '3k', '3k', '3k',
    '4k', '4k', '5k', '5k', '6k', '6k', '7k', '8k', '9k', '10k',
    '12k', '14k', '16k', '18k', '20k', '22k',
  ];
  const countries = ['DE', 'FR', 'PL', 'NL', 'CZ', 'UK', 'UA', 'RO', 'AT', 'CH', 'SE', 'FI', 'JP', 'KR'];
  const clubs = ['Berl', 'Chem', 'Dres', 'Muen', 'Hamb', 'Pari', 'Lyon', 'Wars', 'Krak', 'Amst', 'Prag', 'Lond', 'Wien', 'Zuri'];

  const players: Player[] = [];
  for (let i = 0; i < count; i++) {
    const rankStr = distribution[i % distribution.length]!;
    const rank = parseRank(rankStr);
    players.push({
      id: `egc-${i + 1}`,
      lastName: `Player${String(i + 1).padStart(4, '0')}`,
      firstName: `N${i % 50}`,
      rank,
      rating: rankToRating(rank) + ((i * 37) % 80) - 40,
      country: countries[i % countries.length]!,
      club: clubs[i % clubs.length]!,
      status: 'final',
    });
  }
  return players;
}

function runBench(label: string, count: number, system: 'macmahon' | 'swiss', rounds: number): void {
  const players = makeEgcField(count);
  const config = createTournamentConfig(system === 'macmahon' ? 'egf-macmahon' : 'swiss', {
    totalRounds: rounds,
    macmahon: { mmFloor: -20, mmBar: 1, supergroupEnabled: false },
  });

  const games: Game[] = [];
  console.log(`\n=== ${label} (${count} players, ${system}, ${rounds} rounds) ===`);
  for (let r = 1; r <= rounds; r++) {
    const res = pairRound(players, games, config, r);
    const rematches = res.warnings.filter((w) => w.code === 'REMATCH').length;
    console.log(
      `  Round ${r}: total=${res.stats.totalMs.toFixed(1)}ms | match=${res.stats.matchingMs.toFixed(1)}ms | edges=${res.stats.edgesConsidered} | passes=${res.stats.bandWideningPasses} | games=${res.games.length} | rematches=${rematches}`,
    );
    for (const g of res.games) {
      if (g.blackId !== null) {
        g.result = (g.table * 31 + r * 17) % 2 === 0 ? 'white' : 'black';
      }
    }
    games.push(...res.games);
  }
}

runBench('Large German Open', 500, 'macmahon', 5);
runBench('EGC Standard', 1000, 'macmahon', 5);
runBench('EGC Peak Gate', 1500, 'macmahon', 5);
runBench('EGC Peak Swiss R1 (single 1,500-player group)', 1500, 'swiss', 2);
