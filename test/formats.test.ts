import { describe, expect, test } from 'bun:test';
import {
  computeEgfClass,
  createTournamentConfig,
  exportEgfH9,
  exportOpenGothaXml,
  importOpenGothaXml,
  importPlayersCsv,
  parseRank,
  rankToRating,
  type Game,
  type Player,
} from '../src/engine/index.ts';

describe('EGD .h9 export', () => {
  test('computes EGF class and exports valid .h9/.h2 headers, criteria, and PINs', () => {
    const config = createTournamentConfig('classic-macmahon', {
      name: '3. Chemnitzer Pincer',
      location: 'Chemnitz',
      country: 'DE',
      startDate: '2027-02-13',
      endDate: '2027-02-14',
      timeSystem: { type: 'fischer', mainTimeSeconds: 2700, incrementSeconds: 30 },
    });

    expect(computeEgfClass(config.timeSystem, false)).toBe('A');
    expect(computeEgfClass({ type: 'fischer', mainTimeSeconds: 2700, incrementSeconds: 15 }, false)).toBe('A');
    expect(computeEgfClass({ type: 'fischer', mainTimeSeconds: 1800, incrementSeconds: 20 }, false)).toBe('B');
    expect(computeEgfClass({ type: 'fischer', mainTimeSeconds: 1800, incrementSeconds: 20 }, true)).toBe('D');
    expect(computeEgfClass({ type: 'japanese', mainTimeSeconds: 3600, byoyomiSeconds: 20, periods: 3 }, false)).toBe('A'); // 60 + 45*20/60 = 75 min
    expect(computeEgfClass({ type: 'japanese', mainTimeSeconds: 3600, byoyomiSeconds: 20 }, false)).toBe('A'); // optional periods omitted -> still 75 min Class A

    const players: Player[] = [
      {
        id: '0',
        lastName: 'Absent',
        firstName: 'Top',
        rank: parseRank('7d'),
        rating: 2700,
        country: 'DE',
        club: 'Berl',
        status: 'final',
      },
      {
        id: '1',
        lastName: 'Nord',
        firstName: 'Lukas',
        rank: parseRank('6d'),
        rating: 2620,
        country: 'DE',
        club: 'Berl',
        egdPin: '12345678',
        status: 'final',
      },
      {
        id: '2',
        lastName: 'Berg',
        firstName: 'Jonas',
        rank: parseRank('1k'),
        rating: 2010,
        country: 'DE',
        club: 'Chem',
        egdPin: '87654321',
        status: 'final',
      },
    ];
    const games: Game[] = [
      { id: 'g1', round: 1, table: 1, whiteId: '1', blackId: '2', handicap: 0, result: 'white' },
    ];

    const out = exportEgfH9(players, games, config, 1, { dropUnplayed: true });
    expect(out.filename).toBe('270213-chemnitz.h2');
    expect(out.content).toContain('; CL[A]');
    expect(out.content).toContain('; EV[3. Chemnitzer Pincer]');
    expect(out.content).toContain('; PC[DE,Chemnitz]');
    expect(out.content).toContain('; HA[h2]');
    expect(out.content).toContain('; TM[105]'); // 45 + 120*0.5 = 105 min
    expect(out.content).not.toContain('Absent');
    expect(out.content).toContain('Nord Lukas');
    expect(out.content).toContain('|12345678');
    // After dropping unplayed player #1, Nord is row 1 vs Berg row 2 -> tokens must be 2+/w and 1-/b!
    expect(out.content).toContain('2+/w');
    expect(out.content).toContain('1-/b');

    // Even-only Swiss must emit HA[h9] and .h9, never HA[h0]
    const swissConfig = createTournamentConfig('swiss', {
      name: 'Swiss Cup',
      location: 'Berlin',
      startDate: '2027-03-01',
      endDate: '2027-03-01',
    });
    const swissOut = exportEgfH9(players.slice(1), games, swissConfig, 1);
    expect(swissOut.filename).toBe('270301-berlin.h9');
    expect(swissOut.content).toContain('; HA[h9]');
  });

  test('exports unrated forfeit results (+! / -!) without color or handicap suffix', () => {
    const config = createTournamentConfig('classic-macmahon', {
      name: 'Forfeit Test Open',
      location: 'Leipzig',
      country: 'DE',
      startDate: '2027-04-10',
      endDate: '2027-04-11',
      totalRounds: 3,
    });

    const players: Player[] = [
      { id: 'p1', lastName: 'Alpha', firstName: 'A', rank: parseRank('2d'), rating: 2200, country: 'DE', club: 'Leip', status: 'final' },
      { id: 'p2', lastName: 'Beta', firstName: 'B', rank: parseRank('2d'), rating: 2200, country: 'DE', club: 'Chem', status: 'final' },
      { id: 'p3', lastName: 'Gamma', firstName: 'C', rank: parseRank('1d'), rating: 2100, country: 'DE', club: 'Dres', status: 'final' },
      { id: 'p4', lastName: 'Delta', firstName: 'D', rank: parseRank('1d'), rating: 2100, country: 'DE', club: 'Berl', status: 'final' },
    ];

    const games: Game[] = [
      { id: 'g1', round: 1, table: 1, whiteId: 'p1', blackId: 'p2', handicap: 2, result: 'white_by_default' },
      { id: 'g2', round: 1, table: 2, whiteId: 'p3', blackId: 'p4', handicap: 0, result: 'black_by_default' },
      { id: 'g3', round: 2, table: 1, whiteId: 'p1', blackId: 'p4', handicap: 0, result: 'both_lose' },
      { id: 'g4', round: 2, table: 2, whiteId: 'p2', blackId: 'p3', handicap: 0, result: 'both_win' },
    ];

    const out = exportEgfH9(players, games, config, 2);
    const lines = out.content.split('\n');
    const alphaLine = lines.find((l) => l.includes('Alpha A'))!;
    const betaLine = lines.find((l) => l.includes('Beta B'))!;
    const gammaLine = lines.find((l) => l.includes('Gamma C'))!;
    const deltaLine = lines.find((l) => l.includes('Delta D'))!;

    // No forfeit game should carry /w or /b rating suffix
    for (const line of [alphaLine, betaLine, gammaLine, deltaLine]) {
      expect(line).not.toContain('/w');
      expect(line).not.toContain('/b');
    }

    // white_by_default -> winner +!, loser -!; both_lose -> -!
    expect(alphaLine).toMatch(/\b\d+\+!/);
    expect(alphaLine).toMatch(/\b\d+-!/);
    // black_by_default -> black (Delta) +!, white (Gamma) -!; both_lose -> Delta -!
    expect(deltaLine).toMatch(/\b\d+\+!/);
    expect(deltaLine).toMatch(/\b\d+-!/);
    // beta lost by default (-!), then both_win (+!)
    expect(betaLine).toMatch(/\b\d+-!/);
    expect(betaLine).toMatch(/\b\d+\+!/);
    // gamma lost by default (-!), then both_win (+!)
    expect(gammaLine).toMatch(/\b\d+-!/);
    expect(gammaLine).toMatch(/\b\d+\+!/);
  });
});

describe('OpenGotha XML roundtrip', () => {
  test('exports and re-imports players, handicaps, byes, colliding keys, Swiss system, and single-quoted entities', () => {
    const config = createTournamentConfig('classic-macmahon', {
      name: 'Roundtrip Open',
      location: 'Chemnitz',
      totalRounds: 3,
      macmahon: { mmFloor: -20, mmBar: -1, supergroupEnabled: false },
    });
    const players: Player[] = [
      {
        id: 'p1',
        lastName: 'AB',
        firstName: 'C',
        rank: parseRank('3d'),
        rating: rankToRating(parseRank('3d')),
        country: 'DE',
        club: 'Chem',
        egdPin: '11223344',
        status: 'final',
      },
      {
        id: 'p2',
        lastName: 'A',
        firstName: 'BC',
        rank: parseRank('8k'),
        rating: rankToRating(parseRank('8k')),
        country: 'DE',
        club: 'Dres',
        status: 'final',
        participatingRounds: [1, 2],
      },
      {
        id: 'p3',
        lastName: 'Van Der Berg',
        firstName: 'Clara',
        rank: parseRank('12k'),
        rating: rankToRating(parseRank('12k')),
        country: 'NL',
        club: 'Amst',
        status: 'preliminary',
      },
    ];
    const games: Game[] = [
      { id: 'g1', round: 1, table: 1, whiteId: 'p1', blackId: 'p2', handicap: 4, result: 'black' },
      { id: 'b1', round: 1, table: 0, whiteId: 'p3', blackId: null, handicap: 0, result: 'white' },
    ];

    const xml = exportOpenGothaXml(players, games, config);
    expect(xml).toContain('<PlacementCriteria>');
    const imported = importOpenGothaXml(xml);

    expect(imported.warnings).toEqual([]);
    expect(imported.config.system).toBe('macmahon');
    expect(imported.config.name).toBe('Roundtrip Open');
    expect(imported.config.macmahon.mmBar).toBe(-1);
    expect(imported.config.macmahon.mmFloor).toBe(-20);
    expect(imported.players.length).toBe(3);
    expect(imported.players[0]!.egdPin).toBe('11223344');
    expect(imported.players[1]!.participatingRounds).toEqual([1, 2]);
    expect(imported.players[2]!.status).toBe('preliminary');

    expect(imported.games.length).toBe(2);
    const played = imported.games.find((g) => g.blackId !== null)!;
    // Colliding AB/C and A/BC must NOT become a self-game
    expect(played.whiteId).not.toBe(played.blackId);
    expect(played.handicap).toBe(4);
    expect(played.result).toBe('black');

    // Swiss export must re-import as Swiss and preserve player previousOrder seeds + German Swiss pairing settings
    const swissCfg = createTournamentConfig('swiss', { name: 'Swiss Test', totalRounds: 4 });
    const seededSwissPlayers = players.slice(0, 2).map((p, i) => ({ ...p, previousOrder: i + 1 }));
    const swissXml = exportOpenGothaXml(seededSwissPlayers, games.slice(0, 1), swissCfg);
    const swissImp = importOpenGothaXml(swissXml);
    expect(swissImp.config.system).toBe('swiss');
    expect(swissImp.config.main.seedSystem2).toBe('split_and_fold');
    expect(swissImp.config.main.drawUpDownUpperMode).toBe('top');
    expect(swissImp.config.main.drawUpDownLowerMode).toBe('bottom');
    expect(swissImp.players[0]!.previousOrder).toBe(1);
    expect(swissImp.players[1]!.previousOrder).toBe(2);

    // Legacy Swiss XML backup (SPLITANDSLIP + MID/MID + RATING) must preserve legacy rules, not flip to German Swiss
    const legacySwissParamsXml = `
      <Tournament>
        <Players>
          <Player name="One" firstName="A" rank="1D" club="Berl" country="DE" registeringStatus="FIN" previousOrder="0"/>
        </Players>
        <Games/>
        <TournamentParameterSet>
          <GeneralParameterSet name="Legacy Swiss Backup" numberOfRounds="4" pairingType="SWISS"/>
          <PlacementParameterSet>
            <PlacementCriteria>
              <PlacementCriterion name="NBW" number="1"/>
              <PlacementCriterion name="SOSW" number="2"/>
            </PlacementCriteria>
          </PlacementParameterSet>
          <PairingParameterSet paiMaSeedSystem1="SPLITANDSLIP" paiMaSeedSystem2="SPLITANDSLIP" paiMaDUDDUpperMode="MID" paiMaDUDDLowerMode="MID" paiMaAdditionalPlacementCritSystem1="RATING" paiMaAdditionalPlacementCritSystem2="RATING"/>
        </TournamentParameterSet>
      </Tournament>
    `;
    const legacyBackup = importOpenGothaXml(legacySwissParamsXml);
    expect(legacyBackup.config.system).toBe('swiss');
    expect(legacyBackup.config.main.seedSystem2).toBe('split_and_slip');
    expect(legacyBackup.config.main.drawUpDownUpperMode).toBe('middle');
    expect(legacyBackup.config.main.drawUpDownLowerMode).toBe('middle');
    expect(legacyBackup.config.main.additionalPlacementCritSystem1).toBe('RATING');
    expect(legacyBackup.config.main.seedSystem1ByMainScoreOnly).toBe(false);
    expect(legacyBackup.warnings.some((w) => w.includes('previousOrder'))).toBe(true);

    // Non-German Swiss XML with SPLITANDRANDOM + SPLITANDFOLD + TOP/BOT must also clear German-Swiss R1-2 overrides
    const customSwissXml = legacySwissParamsXml
      .replace('paiMaSeedSystem1="SPLITANDSLIP"', 'paiMaSeedSystem1="SPLITANDRANDOM"')
      .replace('paiMaSeedSystem2="SPLITANDSLIP"', 'paiMaSeedSystem2="SPLITANDFOLD"')
      .replace('paiMaDUDDUpperMode="MID"', 'paiMaDUDDUpperMode="TOP"')
      .replace('paiMaDUDDLowerMode="MID"', 'paiMaDUDDLowerMode="BOT"');
    const customSwiss = importOpenGothaXml(customSwissXml);
    expect(customSwiss.config.main.seedSystem1).toBe('split_and_random');
    expect(customSwiss.config.main.seedSystem2).toBe('split_and_fold');
    expect(customSwiss.config.main.drawUpDownUpperModeSystem1).toBeUndefined();
    expect(customSwiss.config.main.drawUpDownLowerModeSystem1).toBeUndefined();
    expect(customSwiss.config.main.seedSystem1ByMainScoreOnly).toBe(false);

    // Swiss XML without pairingType and with whitespace inside <PlacementParameterSet >
    const swissNoTypeXml = `
      <Tournament>
        <Players>
          <Player name="One" firstName="A" rank="1D" club="Berl" country="DE" registeringStatus="FIN"/>
        </Players>
        <Games/>
        <TournamentParameterSet>
          <GeneralParameterSet name="Legacy Swiss" numberOfRounds="4"/>
          <PlacementParameterSet >
            <PlacementCriteria>
              <PlacementCriterion name="NBW" number="1"/>
              <PlacementCriterion name="SOSW" number="2"/>
            </PlacementCriteria>
          </PlacementParameterSet >
        </TournamentParameterSet>
      </Tournament>
    `;
    const legacySwiss = importOpenGothaXml(swissNoTypeXml);
    expect(legacySwiss.config.system).toBe('swiss');

    // Single-quoted attributes, numeric entities, duplicate canonical keys, and unresolved game warnings
    const rawXml = `
      <Tournament>
        <Players>
          <Player name='M&#252;ller' firstName='Jan' rank='1D' club='Berl' country='DE' registeringStatus='FIN'/>
          <Player name='AB' firstName='C' rank='1D' club='Berl' country='DE' registeringStatus='FIN'/>
          <Player name='A' firstName='BC' rank='1D' club='Berl' country='DE' registeringStatus='FIN'/>
        </Players>
        <Games>
          <Game whitePlayer='M&#252;LLERJAN' blackPlayer='MISSINGPLAYER' roundNumber='1' tableNumber='1' handicap='0' result='RESULT_WHITEWINS'/>
          <Game whitePlayer='ABC' blackPlayer='ABC' roundNumber='1' tableNumber='2' handicap='0' result='RESULT_WHITEWINS'/>
        </Games>
      </Tournament>
    `;
    const rawImp = importOpenGothaXml(rawXml);
    expect(rawImp.players[0]!.lastName).toBe('Müller');
    expect(rawImp.games.length).toBe(0); // neither unresolved nor ambiguous duplicate-key game becomes a self-game
    expect(rawImp.warnings.length).toBeGreaterThanOrEqual(3);
  });
});

describe('CSV pre-registration import', () => {
  test('parses club registration CSV and recovers cleanly from unclosed quotes', () => {
    const csv = [
      'Last Name;First Name;Go Rank;Club;Country;EGD PIN;Rounds',
      'Nord;Lukas;6d;Berlin;DE;12345678;1 2 3 4 5',
      'Berg;Jonas;1 Kyu;Chemnitz;;87654321;1,2,3',
      'BadRow;Person;99k;Nowhere;DE;;',
    ].join('\n');

    const res = importPlayersCsv(csv);
    expect(res.players.length).toBe(2);
    expect(res.errors.length).toBe(1);
    expect(res.errors[0]!.rowNumber).toBe(4);

    // Unclosed quote on row 2 followed by a quoted field on row 3 must blame row 2 AND keep Beta
    const brokenCsv = 'Surname,Firstname,Rank\nAlpha,Anne,"2k\nBeta,"Bob",3k';
    const brokenRes = importPlayersCsv(brokenCsv);
    expect(brokenRes.errors).toHaveLength(1);
    expect(brokenRes.errors[0]!.rowNumber).toBe(2);
    expect(brokenRes.players).toHaveLength(1);
    expect(brokenRes.players[0]!.lastName).toBe('Beta');
    expect(brokenRes.players[0]!.firstName).toBe('Bob');
    expect(brokenRes.players[0]!.rank).toBe(-3);

    // Valid multiline quoted fields and CR-only line endings must both parse cleanly
    const multilineCsv = 'Surname,Firstname,Rank,Club\n"Van Der\nBerg",Jan,2k,Amst\nBeta,Bob,3k,Berl';
    const multiRes = importPlayersCsv(multilineCsv);
    expect(multiRes.errors).toHaveLength(0);
    expect(multiRes.players).toHaveLength(2);
    expect(multiRes.players[0]!.rank).toBe(-2);

    const crOnlyCsv = 'Surname,Firstname,Rank\rAlpha,Anne,2k\rBeta,Bob,3k';
    const crRes = importPlayersCsv(crOnlyCsv);
    expect(crRes.errors).toHaveLength(0);
    expect(crRes.players).toHaveLength(2);
    expect(crRes.players[1]!.lastName).toBe('Beta');

    // Optional seed / Setzplatz column for German Swiss seeding
    const seededCsv = [
      'Nachname;Vorname;Rang;Setzplatz',
      'Alpha;Anne;3d;2',
      'Beta;Bob;3d;1',
      'Gamma;Clara;2d;',
      'BadSeed;Dan;1d;0',
    ].join('\n');
    const seededRes = importPlayersCsv(seededCsv);
    expect(seededRes.players).toHaveLength(3);
    expect(seededRes.players[0]!.previousOrder).toBe(2);
    expect(seededRes.players[1]!.previousOrder).toBe(1);
    expect(seededRes.players[2]!.previousOrder).toBeUndefined();
    expect(seededRes.errors).toHaveLength(1);
    expect(seededRes.errors[0]!.rowNumber).toBe(5);
  });
});
