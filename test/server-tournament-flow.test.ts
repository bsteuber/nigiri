import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { exportEgfH9 } from '../src/engine/formats/egf.ts';
import { exportOpenGothaXml } from '../src/engine/formats/opengotha.ts';
import { createInvite, redeemInviteNewUser } from '../src/server/auth.ts';
import { getMeta, migrateDatabase, openDatabase } from '../src/server/db.ts';
import { replaceEgdPlayers } from '../src/server/egd.ts';
import { findIncompletePublishedRounds } from '../src/lib/warnings.ts';
import { getPublicTournamentState } from '../src/server/public.ts';
import {
  generateDraftRound,
  publishRound,
  repairUnlockedGames,
  swapDraftPlayers,
  undoRound,
  updateGame,
} from '../src/server/rounds.ts';
import { publicSseHub, type PublicSseEvent } from '../src/server/sse.ts';
import {
  addPairConstraint,
  addPlayer,
  createTournament,
  getTournamentById,
  importCsvIntoTournament,
  importXmlIntoTournament,
  listPlayers,
  listRoundsWithGames,
  ServiceError,
  updatePlayer,
  updateTournamentSettings,
} from '../src/server/tournaments.ts';

describe('Tournament lifecycle, draft/publish boundary, manual overrides & optimistic concurrency', () => {
  test('enforces draft-vs-published visibility, manual draft edits, optimistic concurrency, and exports', async () => {
    const db = openDatabase(':memory:');
    try {
      const inv = createInvite(db, { kind: 'signup' });
      const { user: td } = await redeemInviteNewUser(db, inv.token, {
        email: 'director@example.org',
        name: 'Director',
        password: 'director-password-123',
      });

      // Seed local EGD mirror for CSV auto-matching
      replaceEgdPlayers(db, [
        {
          pin: '10100001',
          lastName: 'Becker',
          firstName: 'Clara',
          country: 'DE',
          club: 'Chem',
          grade: '2d',
          rank: 1,
          gor: 2215,
          lastAppearance: 'T261001A',
        },
        {
          pin: '10100002',
          lastName: 'Krause',
          firstName: 'Jonas',
          country: 'DE',
          club: 'Dres',
          grade: '1k',
          rank: -1,
          gor: 2012,
          lastAppearance: 'T261001A',
        },
      ]);

      const tournament = createTournament(db, td, {
        name: '3. Chemnitzer Pincer',
        slug: 'pincer-3',
        preset: 'classic-macmahon',
        location: 'Chemnitz',
        country: 'DE',
        totalRounds: 5,
      });

      const events: PublicSseEvent[] = [];
      const unsub = publicSseHub.subscribe('pincer-3', (e) => events.push(e));

      try {
        // 1. Import CSV -> lands as preliminary, auto-matched against local EGD
        const csvRes = importCsvIntoTournament(
          db,
          tournament,
          td,
          [
            'lastName,firstName,rank,club,country,seed',
            'Becker,Clara,2d,Chem,DE,2',
            'Krause,Jonas,1k,Dres,DE,1',
            'Weber,Mila,3k,Leip,DE,',
            'Hoffmann,Lukas,4k,Berl,DE,',
            'Schulz,Nora,6k,Jena,DE,',
          ].join('\n'),
        );
        expect(csvRes.importedCount).toBe(5);
        expect(csvRes.matchedEgdCount).toBe(2);

        const importedPlayers = listPlayers(db, tournament.id);
        const clara = importedPlayers.find((p) => p.lastName === 'Becker')!;
        const jonasImported = importedPlayers.find((p) => p.lastName === 'Krause')!;
        const milaImported = importedPlayers.find((p) => p.lastName === 'Weber')!;
        expect(clara.egdPin).toBe('10100001');
        expect(clara.rating).toBe(2215);
        expect(clara.status).toBe('preliminary');
        expect(clara.previousOrder).toBe(2);
        expect(jonasImported.previousOrder).toBe(1);
        expect(milaImported.previousOrder).toBeUndefined();

        // Strict previousOrder validation on updatePlayer (reject invalid, allow explicit null clear)
        expect(() =>
          updatePlayer(db, tournament, clara.id, td, { previousOrder: 0 }),
        ).toThrow();
        expect(() =>
          updatePlayer(db, tournament, clara.id, td, { previousOrder: 1.5 }),
        ).toThrow();
        expect(() =>
          updatePlayer(db, tournament, clara.id, td, { previousOrder: 1_000_000 }),
        ).toThrow();
        const clearedSeed = updatePlayer(db, tournament, clara.id, td, { previousOrder: null });
        expect(clearedSeed.previousOrder).toBeUndefined();
        const restoredSeed = updatePlayer(db, tournament, clara.id, td, { previousOrder: 2 });
        expect(restoredSeed.previousOrder).toBe(2);
        clara.version = restoredSeed.version;

        // Public view MUST NOT leak preliminary players
        let pub = getPublicTournamentState(db, 'pincer-3')!;
        expect(pub.players.length).toBe(0);
        expect(events.length).toBe(0);

        // 2. Check in all 5 players (1-tap final) -> live immediately on public view + SSE
        for (const p of importedPlayers) {
          updatePlayer(db, tournament, p.id, td, { status: 'final', expectedVersion: p.version });
        }
        pub = getPublicTournamentState(db, 'pincer-3')!;
        expect(pub.players.length).toBe(5);
        expect(events.some((e) => e.type === 'players_updated')).toBe(true);

        // Stale player version rejected with 409
        expect(() =>
          updatePlayer(db, tournament, clara.id, td, { status: 'preliminary', expectedVersion: 1 }),
        ).toThrow(ServiceError);

        // Add forbidden pair constraint between Clara and Jonas
        const jonas = importedPlayers.find((p) => p.lastName === 'Krause')!;
        addPairConstraint(db, tournament, td, clara.id, jonas.id, 'forbidden');

        // 3. Generate DRAFT Round 1 (odd 5 players -> 2 boards + 1 bye)
        const eventsBeforeDraft = events.length;
        const publicUpdatedBeforeDraft = getPublicTournamentState(db, 'pincer-3')!.updatedAt;
        const draft1 = generateDraftRound(db, tournament, td);
        expect(draft1.status).toBe('draft');
        expect(draft1.games.length).toBe(3);

        // Forbidden pair respected
        expect(
          draft1.games.some(
            (g) =>
              (g.whiteId === clara.id && g.blackId === jonas.id) ||
              (g.whiteId === jonas.id && g.blackId === clara.id),
          ),
        ).toBe(false);

        // STRICT VISIBILITY BOUNDARY: draft round is hidden from public view, does not change updatedAt, AND fires NO SSE!
        pub = getPublicTournamentState(db, 'pincer-3')!;
        expect(pub.publishedRound).toBe(0);
        expect(pub.rounds.length).toBe(0);
        expect(pub.updatedAt).toBe(publicUpdatedBeforeDraft);
        expect(pub.standings.every((s) => s.roundResults.length === 0)).toBe(true);
        // Public standings strip internal StoredPlayer metadata
        expect('version' in (pub.standings[0]!.player as unknown as Record<string, unknown>)).toBe(false);
        expect(events.length).toBe(eventsBeforeDraft);

        // Demoting a paired player to preliminary is blocked
        expect(() =>
          updatePlayer(db, tournament, clara.id, td, { status: 'preliminary' }),
        ).toThrow(/already has paired games/i);

        // 4. Draft manual controls: color flip preserves actual winner & flips DUDD, cross-table swap protects results
        const board1 = draft1.games.find((g) => g.table === 1)!;
        const origW = board1.whiteId;
        const origB = board1.blackId!;
        const origDudd = board1.drawnUpDown ?? 0;

        // Enter a draft result ('white' = origW won), then flip colors -> result must invert to 'black' (origW still won!)
        const withDraftRes = updateGame(db, tournament, board1.id, td, {
          result: 'white',
          expectedVersion: board1.version,
        });
        const editedB1 = updateGame(db, tournament, board1.id, td, {
          swapColors: true,
          handicap: 2,
          locked: true,
          expectedVersion: withDraftRes.version,
        });
        expect(editedB1.whiteId).toBe(origB);
        expect(editedB1.blackId).toBe(origW);
        expect(editedB1.result).toBe('black'); // winner preserved!
        expect(Number(editedB1.drawnUpDown)).toBe(origDudd === 0 ? 0 : -origDudd);
        expect(editedB1.handicap).toBe(2);
        expect(editedB1.locked).toBe(true);

        // Re-pair unlocked preserves locked board 1
        const repaired = repairUnlockedGames(db, tournament, 1, td);
        const keptB1 = repaired.games.find((g) => g.id === board1.id)!;
        expect(keptB1.locked).toBe(true);
        expect(keptB1.whiteId).toBe(origB);
        expect(keptB1.blackId).toBe(origW);

        // Cross-table swap rejects board with existing result unless clearResults=true
        const b2Now = repaired.games.find((g) => g.table === 2)!;
        expect(() =>
          swapDraftPlayers(db, tournament, 1, td, {
            gameAId: keptB1.id,
            seatA: 'white',
            gameBId: b2Now.id,
            seatB: 'white',
          }),
        ).toThrow(/clear existing results/i);

        const swapped = swapDraftPlayers(db, tournament, 1, td, {
          gameAId: keptB1.id,
          seatA: 'white',
          gameBId: b2Now.id,
          seatB: 'white',
          clearResults: true,
        });
        const postSwapIds = new Set(
          swapped.games.flatMap((g) => (g.blackId ? [g.whiteId, g.blackId] : [g.whiteId])),
        );
        expect(postSwapIds.size).toBe(5);
        expect(swapped.games.find((g) => g.id === board1.id)!.result).toBe('unknown');

        // Unlock board 1 and assign manual bye to Clara -> locked so subsequent re-pair preserves it!
        const postB1 = swapped.games.find((g) => g.id === board1.id)!;
        updateGame(db, tournament, postB1.id, td, { locked: false });
        // Invalid manual bye player rejected (no silent fallback)
        expect(() =>
          repairUnlockedGames(db, tournament, 1, td, {
            manualByePlayerId: 'nonexistent-player',
            unlockExistingBye: true,
          }),
        ).toThrow(/not confirmed and participating/i);

        const withManualBye = repairUnlockedGames(db, tournament, 1, td, {
          manualByePlayerId: clara.id,
          unlockExistingBye: true,
        });
        const byeGame = withManualBye.games.find((g) => g.blackId === null)!;
        expect(byeGame.whiteId).toBe(clara.id);
        expect(byeGame.locked).toBe(true);

        // Stale draw guard on publish returns 409 round_conflict
        expect(() =>
          publishRound(db, getTournamentById(db, tournament.id)!, 1, td, {
            expectedDrawId: 'wrong-draw-id',
            expectedVersion: withManualBye.version,
          }),
        ).toThrow(/modified by another TD/i);

        // Still 0 public rounds before explicit Publish!
        expect(getPublicTournamentState(db, 'pincer-3')!.rounds.length).toBe(0);

        // 5. Explicit Publish Round 1 gate (with exact drawId + version guard)
        const published1 = publishRound(db, getTournamentById(db, tournament.id)!, 1, td, {
          expectedDrawId: withManualBye.drawId,
          expectedVersion: withManualBye.version,
        });
        expect(published1.status).toBe('published');
        expect(published1.publishedAt).not.toBeNull();

        pub = getPublicTournamentState(db, 'pincer-3')!;
        expect(pub.publishedRound).toBe(1);
        expect(pub.rounds.length).toBe(1);
        expect(pub.rounds[0]!.games.length).toBe(3);
        expect(events.some((e) => e.type === 'round_published')).toBe(true);

        // Structural edits blocked after publish
        const pubGame = published1.games.find((g) => g.table === 1)!;
        expect(() =>
          updateGame(db, getTournamentById(db, tournament.id)!, pubGame.id, td, { handicap: 3 }),
        ).toThrow(/draft/i);

        // 6. Fast result entry + optimistic concurrency conflict detection + live public update
        const updatedGame = updateGame(db, getTournamentById(db, tournament.id)!, pubGame.id, td, {
          result: 'white',
          expectedVersion: pubGame.version,
        });
        expect(updatedGame.result).toBe('white');
        expect(updatedGame.version).toBe(pubGame.version + 1);
        expect(events.some((e) => e.type === 'result_updated')).toBe(true);

        // Public view reflects live result immediately
        pub = getPublicTournamentState(db, 'pincer-3')!;
        expect(pub.rounds[0]!.games.find((g) => g.id === pubGame.id)?.result).toBe('white');

        // Stale undo using pre-result round version MUST fail with 409 round_conflict!
        expect(() =>
          undoRound(db, getTournamentById(db, tournament.id)!, 1, td, {
            expectedDrawId: published1.drawId,
            expectedVersion: published1.version, // pre-result version!
          }),
        ).toThrow(/modified by another TD/i);

        // Stale offline sync triggers 409 conflict with currentGame
        let conflictErr: ServiceError | null = null;
        try {
          updateGame(db, getTournamentById(db, tournament.id)!, pubGame.id, td, {
            result: 'black',
            expectedVersion: pubGame.version, // stale!
          });
        } catch (e) {
          conflictErr = e as ServiceError;
        }
        expect(conflictErr).toBeInstanceOf(ServiceError);
        expect(conflictErr!.status).toBe(409);
        expect(conflictErr!.code).toBe('version_conflict');
        expect((conflictErr!.details?.currentGame as { version: number }).version).toBe(
          updatedGame.version,
        );

        // 7. Round 2 draft hidden while Round 1 remains live; Undo removes draft & preserves full audit snapshot
        const pubUpdatedBeforeR2 = getPublicTournamentState(db, 'pincer-3')!.updatedAt;
        const openBeforeR2 = findIncompletePublishedRounds(listRoundsWithGames(db, tournament.id), 2);
        const draft2 = generateDraftRound(db, getTournamentById(db, tournament.id)!, td, {
          expectedRoundNumber: 2,
          allowIncompletePriorRounds: true,
          confirmedIncompleteRounds: openBeforeR2,
        });
        expect(draft2.roundNumber).toBe(2);
        expect(draft2.status).toBe('draft');
        expect(getPublicTournamentState(db, 'pincer-3')!.rounds.length).toBe(1);
        expect(getPublicTournamentState(db, 'pincer-3')!.updatedAt).toBe(pubUpdatedBeforeR2);

        const undoRes = undoRound(db, getTournamentById(db, tournament.id)!, 2, td, {
          expectedDrawId: draft2.drawId,
          expectedVersion: draft2.version,
        });
        expect(undoRes.publishedRound).toBe(1);
        expect(listRoundsWithGames(db, tournament.id).length).toBe(1);
        expect(getPublicTournamentState(db, 'pincer-3')!.updatedAt).toBe(pubUpdatedBeforeR2);

        const undoAudit = db
          .query<{ details_json: string }, [string]>(
            `SELECT details_json FROM audit_log WHERE tournament_id = ? AND action = 'round_undone' ORDER BY id DESC LIMIT 1`,
          )
          .get(tournament.id);
        const undoDetails = JSON.parse(undoAudit!.details_json) as { games: unknown[] };
        expect(undoDetails.games.length).toBe(draft2.games.length);

        // 8. Export EGD .h2 & OpenGotha XML and verify XML import stages rounds as DRAFT and rejects bad round numbers
        const finalPlayers = listPlayers(db, tournament.id).filter((p) => p.status === 'final');
        const allGames = listRoundsWithGames(db, tournament.id).flatMap((r) => r.games);
        const curTournament = getTournamentById(db, tournament.id)!;

        const egf = exportEgfH9(finalPlayers, allGames, curTournament.config, 1);
        expect(egf.filename.endsWith('.h2')).toBe(true);
        expect(egf.content).toContain('; EV[3. Chemnitzer Pincer]');
        expect(egf.content).toContain('|10100001');

        const xml = exportOpenGothaXml(finalPlayers, allGames, curTournament.config);
        const t2 = createTournament(db, td, {
          name: 'Backup Restore',
          slug: 'backup-restore',
          preset: 'swiss',
        });

        // Malformed round numbers (huge, 0, 1.5, garbage, spoofed inside another attr) and oversized tableNumber rejected
        for (const badRound of ['999999', '0', '1.5', 'garbage']) {
          const badXml = xml.replace('roundNumber="1"', `roundNumber="${badRound}"`);
          expect(() =>
            importXmlIntoTournament(db, t2, td, badXml, { replaceExisting: true }),
          ).toThrow(/roundNumber|out-of-range/i);
        }
        const spoofedXml = xml.replace(
          'roundNumber="1"',
          'note=\'roundNumber="1"\' roundNumber="0"',
        );
        expect(() =>
          importXmlIntoTournament(db, t2, td, spoofedXml, { replaceExisting: true }),
        ).toThrow(/roundNumber/i);
        const hugeTableXml = xml.replace('tableNumber="1"', 'tableNumber="99999999999999999999"');
        expect(() =>
          importXmlIntoTournament(db, t2, td, hugeTableXml, { replaceExisting: true }),
        ).toThrow(/tableNumber/i);

        // XML config import into empty tournament updates public_updated_at & broadcasts SSE
        const t2Events: PublicSseEvent[] = [];
        const unsubT2 = publicSseHub.subscribe('backup-restore', (e) => t2Events.push(e));
        const t2BeforePub = getPublicTournamentState(db, 'backup-restore')!;
        try {
          const xmlSummary = importXmlIntoTournament(db, t2, td, xml, {
            replaceExisting: true,
            importConfig: true,
          });
          expect(xmlSummary.importedPlayers).toBe(5);
          expect(xmlSummary.importedRounds).toBe(1);
          const restoredPlayers = listPlayers(db, t2.id);
          expect(restoredPlayers.find((p) => p.lastName === 'Becker')?.previousOrder).toBe(2);
          expect(restoredPlayers.find((p) => p.lastName === 'Krause')?.previousOrder).toBe(1);
          expect(restoredPlayers.find((p) => p.lastName === 'Weber')?.previousOrder).toBeUndefined();
          // Importing MacMahon XML config into a Swiss tournament must also align its stored preset
          expect(getTournamentById(db, t2.id)!.preset).toBe('classic-macmahon');
          const t2AfterPub = getPublicTournamentState(db, 'backup-restore')!;
          expect(t2AfterPub.rounds.length).toBe(0);
          expect(t2AfterPub.players.length).toBe(0);
          expect(t2Events.some((e) => e.type === 'tournament_updated')).toBe(true);
          expect(t2AfterPub.updatedAt >= t2BeforePub.updatedAt).toBe(true);
        } finally {
          unsubT2();
        }

        // CSV with omitted country in a German tournament matches a unique French EGD player
        replaceEgdPlayers(db, [
          {
            pin: '10990001',
            lastName: 'Dupont',
            firstName: 'Camille',
            country: 'FR',
            club: 'Pari',
            grade: '1d',
            rank: 0,
            gor: 2115,
            lastAppearance: 'T261001A',
          },
        ]);
        const frCsv = importCsvIntoTournament(
          db,
          curTournament,
          td,
          ['lastName,firstName,rank', 'Dupont,Camille,1d'].join('\n'),
        );
        expect(frCsv.matchedEgdCount).toBe(1);
        const camille = listPlayers(db, tournament.id).find((p) => p.lastName === 'Dupont')!;
        expect(camille.egdPin).toBe('10990001');
        expect(camille.country).toBe('FR');

        // CSV allows distinct players who share a name when they have distinct valid PINs
        const sameNameCsv = importCsvIntoTournament(
          db,
          curTournament,
          td,
          [
            'lastName,firstName,rank,egdPin',
            'Meyer,Alex,1k,11111111',
            'Meyer,Alex,5k,22222222',
          ].join('\n'),
        );
        expect(sameNameCsv.importedCount).toBe(2);
        expect(sameNameCsv.skippedDuplicates).toBe(0);

        // Settings update works
        const updatedSettings = updateTournamentSettings(db, curTournament, td, {
          preset: 'egf-macmahon',
          applyPresetDefaults: true,
        });
        expect(updatedSettings.preset).toBe('egf-macmahon');
        expect(updatedSettings.config.placementCriteria).toContain('EGFDC');

        // Add walk-in player directly as final
        const walkin = addPlayer(db, updatedSettings, td, {
          lastName: 'Walkin',
          firstName: 'Kai',
          rank: -2,
          status: 'final',
        });
        expect(walkin.status).toBe('final');
        expect(getPublicTournamentState(db, 'pincer-3')!.players.length).toBe(6);

        // Malformed legacy publicResultsUrl (non-string) in DB must not break public reads
        const rawRow = db
          .query<{ config_json: string }, [string]>('SELECT config_json FROM tournaments WHERE slug = ?')
          .get('pincer-3')!;
        const corruptedCfg = { ...JSON.parse(rawRow.config_json), publicResultsUrl: 42 };
        db.query('UPDATE tournaments SET config_json = ? WHERE slug = ?').run(
          JSON.stringify(corruptedCfg),
          'pincer-3',
        );
        const pubWithCorruptedUrl = getPublicTournamentState(db, 'pincer-3');
        expect(pubWithCorruptedUrl).not.toBeNull();
        expect(pubWithCorruptedUrl!.publicResultsUrl).toBeUndefined();
      } finally {
        unsub();
      }
    } finally {
      db.close();
    }
  });

  test('migrates legacy v2 games.komi column cleanly and preserves existing games', async () => {
    const db = new Database(':memory:');
    try {
      db.exec('PRAGMA foreign_keys = ON;');
      migrateDatabase(db);
      // Simulate a legacy v2 database that still has a per-game `komi` column
      db.exec('ALTER TABLE games ADD COLUMN komi REAL NOT NULL DEFAULT 6.5');
      db.query("UPDATE meta SET value = '2' WHERE key = 'schema_version'").run();

      const inv = createInvite(db, { kind: 'signup' });
      const { user: td } = await redeemInviteNewUser(db, inv.token, {
        email: 'migrate-td@nigiri.test',
        name: 'Migrate TD',
        password: 'strong-password-123',
      });
      const tournament = createTournament(db, td, {
        name: 'Legacy Komi Cup',
        slug: 'legacy-komi-cup',
      });
      const p1 = addPlayer(db, tournament, td, {
        lastName: 'Alpha',
        firstName: 'A',
        rank: 0,
        status: 'final',
      });
      const p2 = addPlayer(db, tournament, td, {
        lastName: 'Beta',
        firstName: 'B',
        rank: 0,
        status: 'final',
      });
      const now = new Date().toISOString();
      db.query(
        `INSERT INTO rounds (tournament_id, round_number, draw_id, version, status, warnings_json, stats_json, published_at, created_at, updated_at)
         VALUES (?, 1, 'drw_1', 1, 'published', '[]', NULL, ?, ?, ?)`,
      ).run(tournament.id, now, now, now);
      db.query(
        `INSERT INTO games (id, tournament_id, round_number, table_number, white_id, black_id, handicap, komi, result, drawn_up_down, locked, version, updated_at)
         VALUES ('gm_legacy', ?, 1, 1, ?, ?, 0, 0.5, 'white', 0, 0, 1, ?)`,
      ).run(tournament.id, p1.id, p2.id, now);

      // Also simulate a legacy saved config_json with string evenKomi and missing handicapKomi
      const rawCfgRow = db
        .query<{ config_json: string }, [string]>('SELECT config_json FROM tournaments WHERE id = ?')
        .get(tournament.id)!;
      const legacyCfg = JSON.parse(rawCfgRow.config_json);
      legacyCfg.handicap = { ...legacyCfg.handicap, evenKomi: '0' };
      delete legacyCfg.handicap.handicapKomi;
      db.query('UPDATE tournaments SET config_json = ? WHERE id = ?').run(
        JSON.stringify(legacyCfg),
        tournament.id,
      );

      migrateDatabase(db);

      const gameCols = db
        .query<{ name: string }, []>('PRAGMA table_info(games)')
        .all()
        .map((c) => c.name);
      expect(gameCols).not.toContain('komi');
      expect(getMeta(db, 'schema_version')).toBe('4');

      const loadedTournament = getTournamentById(db, tournament.id)!;
      expect(loadedTournament.config.handicap.evenKomi).toBe(0);
      expect(loadedTournament.config.handicap.handicapKomi).toBe(0.5);

      const pub = getPublicTournamentState(db, 'legacy-komi-cup')!;
      expect(pub.evenKomi).toBe(0);
      expect(pub.handicapKomi).toBe(0.5);

      const rounds = listRoundsWithGames(db, tournament.id);
      expect(rounds).toHaveLength(1);
      expect(rounds[0]!.games).toHaveLength(1);
      expect(rounds[0]!.games[0]!.id).toBe('gm_legacy');
      expect(rounds[0]!.games[0]!.result).toBe('white');
      expect('komi' in rounds[0]!.games[0]!).toBe(false);
    } finally {
      db.close();
    }
  });

  test('swapDraftPlayers allows manual rematches with a REMATCH warning, persists through repair, and clears when undone', async () => {
    const db = openDatabase(':memory:');
    try {
      const inv = createInvite(db, { kind: 'signup' });
      const { user: td } = await redeemInviteNewUser(db, inv.token, {
        email: 'rematch-td@example.org',
        name: 'Rematch TD',
        password: 'rematch-password-123',
      });

      const tournament = createTournament(db, td, {
        name: 'Rematch Warning Open',
        slug: 'rematch-warning-open',
        preset: 'swiss',
        totalRounds: 3,
      });

      for (const [lastName, firstName, rank] of [
        ['Alpha', 'Ada', 2],
        ['Beta', 'Ben', 2],
        ['Gamma', 'Gia', 2],
        ['Delta', 'Dan', 2],
        ['Epsilon', 'Eli', 2],
      ] as const) {
        addPlayer(db, tournament, td, {
          lastName,
          firstName,
          rank,
          status: 'final',
        });
      }

      // Generate, publish, and score Round 1
      const r1 = generateDraftRound(db, tournament, td);
      publishRound(db, tournament, 1, td, { expectedDrawId: r1.drawId, expectedVersion: r1.version });
      const r1Published = listRoundsWithGames(db, tournament.id).find((r) => r.roundNumber === 1)!;
      for (const g of r1Published.games) {
        if (g.blackId === null) continue;
        updateGame(db, tournament, g.id, td, { result: 'white', expectedVersion: g.version });
      }

      const r1ByePlayerId = r1Published.games.find((g) => g.blackId === null)!.whiteId;
      const r1Board1 = r1Published.games.find((g) => g.blackId !== null)!;

      // Generate Round 2 draft (automatic pairing avoids rematches and repeat byes)
      const r2 = generateDraftRound(db, tournament, td);
      expect(r2.warnings.filter((w) => w.code === 'REMATCH')).toHaveLength(0);
      expect(r2.warnings.filter((w) => w.code === 'DOUBLE_BYE')).toHaveLength(0);

      // Find where r1Board1's two players landed in Round 2 and manually swap them back together
      const findSeat = (round: typeof r2, playerId: string) => {
        for (const g of round.games) {
          if (g.whiteId === playerId) return { game: g, seat: 'white' as const };
          if (g.blackId === playerId) return { game: g, seat: 'black' as const };
        }
        throw new Error(`Player ${playerId} not found in round ${round.roundNumber}`);
      };

      const p1Loc = findSeat(r2, r1Board1.whiteId);
      const p2Loc = findSeat(r2, r1Board1.blackId!);
      expect(p1Loc.game.id).not.toBe(p2Loc.game.id);

      // Swap p2 into the opponent seat of p1's board (or swap p1 with p2's opponent if p1 had the bye)
      const targetBoard = p1Loc.game.blackId !== null ? p1Loc : p2Loc;
      const movingPlayer = p1Loc.game.blackId !== null ? p2Loc : p1Loc;
      const opponentSeat: 'white' | 'black' = targetBoard.seat === 'white' ? 'black' : 'white';

      const afterRematchSwap = swapDraftPlayers(db, tournament, 2, td, {
        gameAId: targetBoard.game.id,
        seatA: opponentSeat,
        gameBId: movingPlayer.game.id,
        seatB: movingPlayer.seat,
        expectedDrawId: r2.drawId,
        expectedVersion: r2.version,
      });

      const rematchWarnings = afterRematchSwap.warnings.filter((w) => w.code === 'REMATCH');
      expect(rematchWarnings.length).toBeGreaterThanOrEqual(1);
      const createdRematch = rematchWarnings.find(
        (w) =>
          w.playerIds.includes(r1Board1.whiteId) && w.playerIds.includes(r1Board1.blackId!),
      );
      expect(createdRematch).toBeDefined();
      expect(createdRematch!.previousRounds).toEqual([1]);
      expect(createdRematch!.table).toBe(targetBoard.game.table);

      // Lock that rematch game and re-pair unlocked games: REMATCH warning must remain!
      const rematchGame = afterRematchSwap.games.find(
        (g) =>
          g.blackId !== null &&
          ((g.whiteId === r1Board1.whiteId && g.blackId === r1Board1.blackId) ||
            (g.whiteId === r1Board1.blackId && g.blackId === r1Board1.whiteId)),
      )!;
      updateGame(db, tournament, rematchGame.id, td, { locked: true, expectedVersion: rematchGame.version });

      const afterRepair = repairUnlockedGames(db, tournament, 2, td);
      expect(
        afterRepair.warnings.some(
          (w) =>
            w.code === 'REMATCH' &&
            w.playerIds.includes(r1Board1.whiteId) &&
            w.playerIds.includes(r1Board1.blackId!),
        ),
      ).toBe(true);

      // Swap the Round 1 bye player into Round 2's bye seat -> DOUBLE_BYE warning appears
      const r2ByeGame = afterRepair.games.find((g) => g.blackId === null)!;
      if (r2ByeGame.whiteId !== r1ByePlayerId) {
        const r1ByeLoc = findSeat(afterRepair, r1ByePlayerId);
        const afterByeSwap = swapDraftPlayers(db, tournament, 2, td, {
          gameAId: r2ByeGame.id,
          seatA: 'white',
          gameBId: r1ByeLoc.game.id,
          seatB: r1ByeLoc.seat,
          expectedDrawId: afterRepair.drawId,
          expectedVersion: afterRepair.version,
        });
        expect(
          afterByeSwap.warnings.some(
            (w) => w.code === 'DOUBLE_BYE' && w.playerIds[0] === r1ByePlayerId,
          ),
        ).toBe(true);
      }

      // Unlock all games and re-pair -> warnings clear cleanly
      const latestR2 = listRoundsWithGames(db, tournament.id).find((r) => r.roundNumber === 2)!;
      for (const g of latestR2.games) {
        if (g.locked) {
          updateGame(db, tournament, g.id, td, { locked: false, expectedVersion: g.version });
        }
      }
      const cleanR2 = repairUnlockedGames(db, tournament, 2, td, { unlockExistingBye: true });
      expect(cleanR2.warnings.filter((w) => w.code === 'REMATCH')).toHaveLength(0);
      expect(cleanR2.warnings.filter((w) => w.code === 'DOUBLE_BYE')).toHaveLength(0);

      // Simulate a legacy pre-upgrade draft with an obsolete REMATCH warning -> color flip & publish heal it
      const nonByeBoard = cleanR2.games.find((g) => g.blackId !== null)!;
      db.query(
        'UPDATE rounds SET warnings_json = ? WHERE tournament_id = ? AND round_number = 2',
      ).run(
        JSON.stringify([
          {
            code: 'REMATCH',
            message: 'Stale legacy rematch',
            playerIds: [r1Board1.whiteId, r1Board1.blackId!],
          },
        ]),
        tournament.id,
      );
      const afterColorFlip = swapDraftPlayers(db, tournament, 2, td, {
        gameAId: nonByeBoard.id,
        seatA: 'white',
        gameBId: nonByeBoard.id,
        seatB: 'black',
        expectedDrawId: cleanR2.drawId,
        expectedVersion: cleanR2.version,
      });
      expect(afterColorFlip.warnings.filter((w) => w.code === 'REMATCH')).toHaveLength(0);

      // Simulate a legacy pre-upgrade draft with a rematch on board but empty warnings_json -> publish heals it
      const p1Loc2 = findSeat(afterColorFlip, r1Board1.whiteId);
      const p2Loc2 = findSeat(afterColorFlip, r1Board1.blackId!);
      const targetBoard2 = p1Loc2.game.blackId !== null ? p1Loc2 : p2Loc2;
      const movingPlayer2 = p1Loc2.game.blackId !== null ? p2Loc2 : p1Loc2;
      const oppSeat2: 'white' | 'black' = targetBoard2.seat === 'white' ? 'black' : 'white';
      const swappedForPublish = swapDraftPlayers(db, tournament, 2, td, {
        gameAId: targetBoard2.game.id,
        seatA: oppSeat2,
        gameBId: movingPlayer2.game.id,
        seatB: movingPlayer2.seat,
        expectedDrawId: afterColorFlip.drawId,
        expectedVersion: afterColorFlip.version,
      });
      db.query(
        'UPDATE rounds SET warnings_json = ? WHERE tournament_id = ? AND round_number = 2',
      ).run('[]', tournament.id);
      const publishedR2 = publishRound(db, tournament, 2, td, {
        expectedDrawId: swappedForPublish.drawId,
        expectedVersion: swappedForPublish.version,
      });
      expect(
        publishedR2.warnings.some(
          (w) =>
            w.code === 'REMATCH' &&
            w.playerIds.includes(r1Board1.whiteId) &&
            w.playerIds.includes(r1Board1.blackId!),
        ),
      ).toBe(true);
    } finally {
      db.close();
    }
  });

  test('incomplete-prior-round warning persists across draft swaps, clears on re-pair, and yellow warnings drop on publish while red warnings stay', async () => {
    const db = openDatabase(':memory:');
    try {
      const inv = createInvite(db, { kind: 'signup' });
      const { user: td } = await redeemInviteNewUser(db, inv.token, {
        email: 'td-incomplete@example.org',
        name: 'TD Incomplete',
        password: 'incomplete-password-123',
      });
      const tournament = createTournament(db, td, {
        name: 'Incomplete Flow Open',
        slug: 'incomplete-flow-open',
        preset: 'classic-macmahon',
        totalRounds: 3,
      });

      for (const [lastName, firstName, rank] of [
        ['One', 'A', 0],
        ['Two', 'B', 0],
        ['Three', 'C', 0],
        ['Four', 'D', 0],
        ['Five', 'E', 0],
      ] as const) {
        addPlayer(db, tournament, td, { firstName, lastName, rank, status: 'final' });
      }

      // Generate & publish Round 1, leaving Board 1 unrecorded ('unknown')
      const r1Draft = generateDraftRound(db, tournament, td);
      const r1 = publishRound(db, tournament, 1, td, {
        expectedDrawId: r1Draft.drawId,
        expectedVersion: r1Draft.version,
      });
      const r1NonBye = r1.games.filter((g) => g.blackId !== null);
      const r1OpenBoard = r1NonBye.find((g) => g.table === 1)!;
      const r1ByePlayerId = r1.games.find((g) => g.blackId === null)!.whiteId;
      for (const g of r1NonBye) {
        if (g.id === r1OpenBoard.id) continue;
        updateGame(db, tournament, g.id, td, { result: 'white', expectedVersion: g.version });
      }

      // Stale director session / unconfirmed pairing must be rejected with 409 when prior rounds are open
      let blockedErr: unknown;
      try {
        generateDraftRound(db, tournament, td);
      } catch (err) {
        blockedErr = err;
      }
      expect(blockedErr).toBeInstanceOf(ServiceError);
      expect((blockedErr as ServiceError).status).toBe(409);
      expect((blockedErr as ServiceError).code).toBe('incomplete_prior_rounds');
      expect((blockedErr as ServiceError).details).toEqual({
        incompleteRounds: [{ roundNumber: 1, openCount: 1, tables: [1] }],
      });

      // Stale confirmation bound to fewer/different open boards must also be rejected with 409
      let staleConfirmErr: unknown;
      try {
        generateDraftRound(db, tournament, td, {
          expectedRoundNumber: 2,
          allowIncompletePriorRounds: true,
          confirmedIncompleteRounds: [{ roundNumber: 1, openCount: 1, tables: [2] }],
        });
      } catch (err) {
        staleConfirmErr = err;
      }
      expect(staleConfirmErr).toBeInstanceOf(ServiceError);
      expect((staleConfirmErr as ServiceError).status).toBe(409);
      expect((staleConfirmErr as ServiceError).code).toBe('incomplete_prior_rounds');

      // Explicit confirmation bound to Round 2 and its shown open board succeeds -> INCOMPLETE_PRIOR_ROUND appears
      const r2Draft = generateDraftRound(db, tournament, td, {
        expectedRoundNumber: 2,
        allowIncompletePriorRounds: true,
        confirmedIncompleteRounds: [{ roundNumber: 1, openCount: 1, tables: [1] }],
      });
      const incompleteWarn = r2Draft.warnings.find((w) => w.code === 'INCOMPLETE_PRIOR_ROUND');
      expect(incompleteWarn).toBeDefined();
      expect(incompleteWarn!.incompleteRounds).toEqual([
        { roundNumber: 1, openCount: 1, tables: [1] },
      ]);

      // Enter the missing Round 1 result, then flip colors on a Round 2 draft board:
      // the snapshot INCOMPLETE_PRIOR_ROUND warning must stay until the draft is re-paired.
      updateGame(db, tournament, r1OpenBoard.id, td, {
        result: 'black',
        expectedVersion: r1OpenBoard.version,
      });
      const r2FirstBoard = r2Draft.games.find((g) => g.blackId !== null)!;
      const afterColorFlip = swapDraftPlayers(db, tournament, 2, td, {
        gameAId: r2FirstBoard.id,
        seatA: 'white',
        gameBId: r2FirstBoard.id,
        seatB: 'black',
        expectedDrawId: r2Draft.drawId,
        expectedVersion: r2Draft.version,
      });
      expect(afterColorFlip.warnings.some((w) => w.code === 'INCOMPLETE_PRIOR_ROUND')).toBe(true);

      // Lock all non-bye boards (leaving the bye row unlocked, as in normal UI):
      // because every board stays locked and the bye recipient stays identical,
      // Re-pair unlocked must preserve INCOMPLETE_PRIOR_ROUND!
      for (const g of afterColorFlip.games) {
        if (g.blackId === null) continue;
        updateGame(db, tournament, g.id, td, { locked: true, expectedVersion: g.version });
      }
      const afterAllBoardsLockedRepair = repairUnlockedGames(db, tournament, 2, td);
      expect(
        afterAllBoardsLockedRepair.warnings.some((w) => w.code === 'INCOMPLETE_PRIOR_ROUND'),
      ).toBe(true);
      expect(
        afterAllBoardsLockedRepair.games.filter((g) => g.blackId !== null).map((g) => g.id).sort(),
      ).toEqual(afterColorFlip.games.filter((g) => g.blackId !== null).map((g) => g.id).sort());
      expect(afterAllBoardsLockedRepair.games.find((g) => g.blackId === null)!.whiteId).toBe(
        afterColorFlip.games.find((g) => g.blackId === null)!.whiteId,
      );

      // Unlock games and re-pair: now Round 2 actually re-pairs with complete Round 1 results and clears the warning
      for (const g of afterAllBoardsLockedRepair.games) {
        if (!g.locked) continue;
        updateGame(db, tournament, g.id, td, { locked: false, expectedVersion: g.version });
      }
      const afterRepair = repairUnlockedGames(db, tournament, 2, td);
      expect(afterRepair.warnings.some((w) => w.code === 'INCOMPLETE_PRIOR_ROUND')).toBe(false);

      // Re-open Round 1 Board 1, re-pair to recreate INCOMPLETE_PRIOR_ROUND, then force
      // DOUBLE_BYE + FORBIDDEN_BROKEN + UNWANTED_PAIRED on the draft
      const latestR1Open = listRoundsWithGames(db, tournament.id)
        .find((r) => r.roundNumber === 1)!
        .games.find((g) => g.id === r1OpenBoard.id)!;
      updateGame(db, tournament, latestR1Open.id, td, {
        result: 'unknown',
        expectedVersion: latestR1Open.version,
      });
      let prePublish = repairUnlockedGames(db, tournament, 2, td);
      expect(prePublish.warnings.some((w) => w.code === 'INCOMPLETE_PRIOR_ROUND')).toBe(true);

      // First ensure DOUBLE_BYE is present by swapping Round 1's bye player into Round 2's bye seat
      const r2Bye = prePublish.games.find((g) => g.blackId === null)!;
      if (r2Bye.whiteId !== r1ByePlayerId) {
        const byePlayerGame = prePublish.games.find(
          (g) => g.whiteId === r1ByePlayerId || g.blackId === r1ByePlayerId,
        )!;
        const byePlayerSeat: 'white' | 'black' =
          byePlayerGame.whiteId === r1ByePlayerId ? 'white' : 'black';
        prePublish = swapDraftPlayers(db, tournament, 2, td, {
          gameAId: r2Bye.id,
          seatA: 'white',
          gameBId: byePlayerGame.id,
          seatB: byePlayerSeat,
          expectedDrawId: prePublish.drawId,
          expectedVersion: prePublish.version,
        });
      }

      // Now add unwanted on board 1 and forbidden on board 2 of the resulting draft, then color-flip
      // board 1 to re-evaluate board warnings while preserving INCOMPLETE_PRIOR_ROUND
      const r2Boards = prePublish.games.filter((g) => g.blackId !== null);
      const boardA = r2Boards[0]!;
      const boardB = r2Boards[1]!;
      addPairConstraint(db, tournament, td, boardA.whiteId, boardA.blackId!, 'unwanted');
      addPairConstraint(db, tournament, td, boardB.whiteId, boardB.blackId!, 'forbidden');

      prePublish = swapDraftPlayers(db, tournament, 2, td, {
        gameAId: boardA.id,
        seatA: 'white',
        gameBId: boardA.id,
        seatB: 'black',
        expectedDrawId: prePublish.drawId,
        expectedVersion: prePublish.version,
      });
      expect(prePublish.warnings.some((w) => w.code === 'UNWANTED_PAIRED')).toBe(true);
      expect(prePublish.warnings.some((w) => w.code === 'INCOMPLETE_PRIOR_ROUND')).toBe(true);
      expect(prePublish.warnings.some((w) => w.code === 'FORBIDDEN_BROKEN')).toBe(true);
      expect(prePublish.warnings.some((w) => w.code === 'DOUBLE_BYE')).toBe(true);

      // Publish Round 2: yellow warnings (UNWANTED_PAIRED, INCOMPLETE_PRIOR_ROUND) are dropped;
      // red warnings (FORBIDDEN_BROKEN, DOUBLE_BYE) remain on the published round.
      const published = publishRound(db, tournament, 2, td, {
        expectedDrawId: prePublish.drawId,
        expectedVersion: prePublish.version,
      });
      expect(published.warnings.some((w) => w.code === 'UNWANTED_PAIRED')).toBe(false);
      expect(published.warnings.some((w) => w.code === 'INCOMPLETE_PRIOR_ROUND')).toBe(false);
      expect(published.warnings.some((w) => w.code === 'FORBIDDEN_BROKEN')).toBe(true);
      expect(published.warnings.some((w) => w.code === 'DOUBLE_BYE')).toBe(true);

      // A stale "Pair anyway (Round 2)" confirmation arriving after Round 2 was already published
      // must be rejected with 409 round_conflict rather than silently creating Round 3.
      let staleRoundErr: unknown;
      try {
        generateDraftRound(db, tournament, td, {
          expectedRoundNumber: 2,
          allowIncompletePriorRounds: true,
          confirmedIncompleteRounds: [{ roundNumber: 1, openCount: 1, tables: [1] }],
        });
      } catch (err) {
        staleRoundErr = err;
      }
      expect(staleRoundErr).toBeInstanceOf(ServiceError);
      expect((staleRoundErr as ServiceError).status).toBe(409);
      expect((staleRoundErr as ServiceError).code).toBe('round_conflict');
      expect(listRoundsWithGames(db, tournament.id).map((r) => r.roundNumber)).toEqual([1, 2]);
    } finally {
      db.close();
    }
  });
});
