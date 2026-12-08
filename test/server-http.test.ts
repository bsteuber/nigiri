import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInvite } from '../src/server/auth.ts';
import { openDatabase } from '../src/server/db.ts';

const BUILD_ENTRY = join(process.cwd(), 'build', 'index.js');

describe('Live production SvelteKit/Bun HTTP server', () => {
  let tmpDir = '';
  let dbPath = '';
  let port = 0;
  let baseUrl = '';
  let serverProc: ReturnType<typeof Bun.spawn> | null = null;
  let adminInviteToken = '';

  beforeAll(async () => {
    if (!existsSync(BUILD_ENTRY)) {
      const build = Bun.spawnSync(['bun', 'run', 'build'], { stdout: 'pipe', stderr: 'pipe' });
      if (build.exitCode !== 0) {
        throw new Error(`Build failed: ${build.stderr.toString()}`);
      }
    }

    tmpDir = mkdtempSync(join(tmpdir(), 'nigiri-http-'));
    dbPath = join(tmpDir, 'live.db');

    // Seed an initial signup invite before booting server
    const seedDb = openDatabase(dbPath);
    adminInviteToken = createInvite(seedDb, { kind: 'signup' }).token;
    seedDb.close();

    // Pick a free ephemeral port
    const probe = Bun.serve({ port: 0, fetch: () => new Response('ok') });
    port = probe.port!;
    probe.stop(true);
    baseUrl = `http://127.0.0.1:${port}`;

    serverProc = Bun.spawn(['bun', BUILD_ENTRY], {
      env: {
        ...process.env,
        PORT: String(port),
        HOST: '127.0.0.1',
        ORIGIN: baseUrl,
        NIGIRI_DB_PATH: dbPath,
        NIGIRI_DISABLE_AUTO_EGD: '1',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });

    // Wait for /api/health
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`${baseUrl}/api/health`);
        if (r.ok) return;
      } catch {
        // server booting
      }
      await Bun.sleep(100);
    }
    throw new Error('Server did not become healthy within 10s');
  });

  afterAll(async () => {
    if (serverProc) {
      serverProc.kill('SIGKILL');
      await serverProc.exited;
    }
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('auth cookies, multi-tournament API, draft-vs-published boundary, SSE, 409 conflicts, print sheets & exports', async () => {
    // 1. Unauthenticated access rejected; cross-origin & non-JSON mutations rejected
    const unauthApi = await fetch(`${baseUrl}/api/tournaments`);
    expect(unauthApi.status).toBe(401);

    const crossSiteRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ email: 'x@y.z', password: 'test' }),
    });
    expect(crossSiteRes.status).toBe(403);

    const badMimeRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', Origin: baseUrl },
      body: '{"email":"x@y.z","password":"test"}',
    });
    expect(badMimeRes.status).toBe(415);

    // 2. Redeem admin invite -> receive HttpOnly session cookie
    const redeemRes = await fetch(`${baseUrl}/api/auth/invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        token: adminInviteToken,
        mode: 'register',
        email: 'live-td@example.org',
        name: 'Live TD',
        password: 'live-secure-password-123',
      }),
    });
    expect(redeemRes.status).toBe(201);
    const setCookie = redeemRes.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('nigiri_session=');
    expect(setCookie.toLowerCase()).toContain('httponly');
    const cookieHeader = setCookie.split(';')[0]!;

    const authHeaders = {
      'Content-Type': 'application/json',
      Cookie: cookieHeader,
      Origin: baseUrl,
    };

    // 3. Create tournament
    const createRes = await fetch(`${baseUrl}/api/tournaments`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Live HTTP Cup',
        slug: 'live-http-cup',
        preset: 'classic-macmahon',
        location: 'Chemnitz',
        startDate: '2027-02-20',
        endDate: '2027-02-21',
        totalRounds: 4,
      }),
    });
    expect(createRes.status).toBe(201);

    // 4. Import CSV (4 players, preliminary)
    const csvRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup/import/csv`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        csv: [
          'lastName,firstName,rank,club,country',
          'Alpha,Ada,2d,Chem,DE',
          'Beta,Ben,1d,Dres,DE',
          'Gamma,Gina,2k,Leip,DE',
          'Delta,Dan,3k,Berl,DE',
        ].join('\n'),
      }),
    });
    expect(csvRes.status).toBe(200);

    // Preliminary players hidden on public API
    const pubBeforeCheckIn = (await (
      await fetch(`${baseUrl}/api/public/live-http-cup`)
    ).json()) as { players: unknown[]; rounds: unknown[] };
    expect(pubBeforeCheckIn.players.length).toBe(0);

    // Check in all 4 players
    const tdState = (await (
      await fetch(`${baseUrl}/api/tournaments/live-http-cup`, {
        headers: { Cookie: cookieHeader },
      })
    ).json()) as { players: Array<{ id: string; version: number }> };

    for (const p of tdState.players) {
      const r = await fetch(`${baseUrl}/api/tournaments/live-http-cup/players/${p.id}`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ status: 'final', expectedVersion: p.version }),
      });
      expect(r.status).toBe(200);
    }

    // Confirmed players appear live immediately
    const pubAfterCheckIn = (await (
      await fetch(`${baseUrl}/api/public/live-http-cup`)
    ).json()) as { players: unknown[]; rounds: unknown[] };
    expect(pubAfterCheckIn.players.length).toBe(4);

    // 5. Generate DRAFT Round 1 -> must NOT appear on public API or /p/ or /embed/
    const draftRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup/rounds`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    expect(draftRes.status).toBe(201);
    const { round: draftRound } = (await draftRes.json()) as {
      round: {
        roundNumber: number;
        drawId: string;
        version: number;
        status: string;
        games: Array<{ id: string; version: number }>;
      };
    };
    expect(draftRound.status).toBe('draft');
    expect(draftRound.games.length).toBe(2);

    const pubDuringDraft = (await (
      await fetch(`${baseUrl}/api/public/live-http-cup`)
    ).json()) as { publishedRound: number; rounds: unknown[] };
    expect(pubDuringDraft.publishedRound).toBe(0);
    expect(pubDuringDraft.rounds.length).toBe(0);

    // Official EGD export refuses unpublished draft rounds
    const egfBeforePublish = await fetch(`${baseUrl}/api/tournaments/live-http-cup/export/egf`, {
      headers: { Cookie: cookieHeader },
    });
    expect(egfBeforePublish.status).toBe(400);

    // Walllist print defaults to published rounds (0) and marks ?includeDraft=1 with draft stamp
    const wallDraftPreview = await fetch(
      `${baseUrl}/t/live-http-cup/print/walllist?includeDraft=1`,
      { headers: { Cookie: cookieHeader } },
    );
    expect(wallDraftPreview.status).toBe(200);
    const wallDraftHtml = await wallDraftPreview.text();
    const wallDraftMarkup = wallDraftHtml.split('<script>')[0]!;
    expect(wallDraftMarkup).toContain('draft-stamp');
    // Single # column with inline parenthesized shared place on tied rows (no duplicate Pl. column)
    expect(wallDraftMarkup).not.toContain('col-pl');
    expect(wallDraftMarkup).toContain('col-nr');
    expect(wallDraftMarkup).toMatch(/class="nr-tie[^"]*"[^>]*>\(1\)</);

    // Check standalone public view header & date formatting (DE locale via Accept-Language)
    const pubPageRes = await fetch(`${baseUrl}/p/live-http-cup`, {
      headers: { 'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8' },
    });
    expect(pubPageRes.status).toBe(200);
    expect(pubPageRes.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    const pubPageMarkup = (await pubPageRes.text()).split('<script>')[0]!;
    expect(pubPageMarkup).toContain('pub-header');
    expect(pubPageMarkup).toContain('20.–21.02.2027');
    expect(pubPageMarkup).not.toContain('live-pill');

    // Check framing headers & streamlined embed markup (no header/title/live-pill; keeps tiny lang toggle)
    const embedRes = await fetch(`${baseUrl}/embed/live-http-cup`, {
      headers: { 'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8' },
    });
    expect(embedRes.status).toBe(200);
    expect(embedRes.headers.get('x-frame-options')).toBeNull();
    const embedPreR1Html = await embedRes.text();
    const embedPreR1Markup = embedPreR1Html.split('<script>')[0]!;
    expect(embedPreR1Markup).not.toContain('pub-header');
    expect(embedPreR1Markup).not.toContain('live-pill');
    expect(embedPreR1Markup).toContain('lang-mini');
    expect(embedPreR1Markup).toContain('>Rang<');
    expect(embedPreR1Markup).not.toContain('Spielstärke');
    expect(embedPreR1Markup).not.toContain('▸');
    expect(embedPreR1Markup).toContain('mobile-rank');
    expect(embedPreR1Markup).toContain('hide-mobile');
    // Single # column (sticky-nr) with inline (1) tie hint hidden on mobile (no duplicate sticky-place column)
    expect(embedPreR1Markup).not.toContain('sticky-place');
    expect(embedPreR1Markup).toMatch(/class="sticky-col sticky-nr[^"]*"/);
    expect(embedPreR1Markup).not.toMatch(/sticky-nr[^"]*hide-mobile/);
    expect(embedPreR1Markup).toMatch(/class="tie-place hide-mobile[^"]*"[^>]*>\(1\)</);

    const tdPageRes = await fetch(`${baseUrl}/t/live-http-cup`, {
      headers: { Cookie: cookieHeader },
    });
    expect(tdPageRes.status).toBe(200);
    expect(tdPageRes.headers.get('x-frame-options')).toBe('SAMEORIGIN');

    // 6. Open real SSE stream, publish Round 1, enter result, verify live SSE events
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/public/live-http-cup/events`, {
      signal: sseAbort.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = '';

    const readUntil = async (needle: string, timeoutMs = 4000) => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        if (sseBuffer.includes(needle)) return;
        const { value, done } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
      }
      expect(sseBuffer).toContain(needle);
    };

    try {
      await readUntil('event: connected');

      // Stale drawId on publish returns 409
      const stalePubRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup/rounds/1/publish`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ expectedDrawId: 'stale-draw', expectedVersion: 1 }),
      });
      expect(stalePubRes.status).toBe(409);

      // Publish Round 1 with matching drawId & version
      const pubRoundRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup/rounds/1/publish`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          expectedDrawId: draftRound.drawId,
          expectedVersion: draftRound.version,
        }),
      });
      expect(pubRoundRes.status).toBe(200);
      await readUntil('event: round_published');

      // Enter result with optimistic version check + verify SSE result_updated
      const game0 = draftRound.games[0]!;
      const resOk = await fetch(`${baseUrl}/api/tournaments/live-http-cup/games/${game0.id}`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ result: 'white', expectedVersion: game0.version }),
      });
      expect(resOk.status).toBe(200);
      await readUntil('event: result_updated');

      // Stale version returns 409 Conflict with currentGame
      const resConflict = await fetch(`${baseUrl}/api/tournaments/live-http-cup/games/${game0.id}`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ result: 'black', expectedVersion: game0.version }),
      });
      expect(resConflict.status).toBe(409);
      const conflictBody = (await resConflict.json()) as {
        error: string;
        currentGame: { result: string; version: number };
      };
      expect(conflictBody.error).toBe('version_conflict');
      expect(conflictBody.currentGame.result).toBe('white');
      expect(conflictBody.currentGame.version).toBe(game0.version + 1);
    } finally {
      sseAbort.abort();
      await reader.cancel().catch(() => {});
    }

    // 7. Public pairings markup + A4 print views (partial results, square checkboxes, solid print stones, right-aligned walllist)
    const pubPairingsDeHtml = await (
      await fetch(`${baseUrl}/p/live-http-cup`, { headers: { Cookie: 'nigiri_lang=de' } })
    ).text();
    const pubPairingsDeMarkup = pubPairingsDeHtml.split('<script>')[0]!;
    const [pubPairingsScreen, pubPairingsPrint = ''] = pubPairingsDeMarkup.split(
      /<div class="print-only\b/,
    );
    expect(pubPairingsScreen).toContain('20.–21.02.2027');
    expect(pubPairingsScreen).toContain('player-pill-win');
    expect(pubPairingsScreen).toContain('Sieg</span>');
    expect(pubPairingsScreen).toMatch(/sr-only[^>]*>Weiß/);
    expect(pubPairingsScreen).toMatch(/sr-only[^>]*>Schwarz/);
    expect(pubPairingsScreen).not.toContain('loser-name');
    expect(pubPairingsScreen).not.toContain('>Vorgabe<');
    expect(pubPairingsScreen).not.toContain('>Ergebnis<');
    expect(pubPairingsScreen).toContain('Läuft'); // game 2 still unknown -> status note col shown
    expect(pubPairingsScreen).toMatch(/<strong[^>]*>Alpha<\/strong>(?:<!--[^>]*-->)*\s*Ada/);
    expect(pubPairingsPrint).toContain('pen-boxes');
    expect(pubPairingsPrint).toContain('sheet-qr-footer');

    const printPairingsRes = await fetch(`${baseUrl}/t/live-http-cup/print/pairings/1`, {
      headers: { Cookie: `${cookieHeader}; nigiri_lang=de` },
    });
    expect(printPairingsRes.status).toBe(200);
    const printPairingsHtml = await printPairingsRes.text();
    const printPairingsMarkup = printPairingsHtml.split('<script>')[0]!;
    expect(printPairingsMarkup).toContain('Live HTTP Cup');
    expect(printPairingsMarkup).toContain('Chemnitz · 20.–21.02.2027');
    expect(printPairingsMarkup).toContain('Runde 1 / 4');
    expect(printPairingsMarkup).toContain('player-pill-win'); // game 1 decided
    expect(printPairingsMarkup).toContain('Sieg</span>'); // accessible print winner label
    expect(printPairingsMarkup).toContain('pen-boxes'); // game 2 still undecided
    expect(printPairingsMarkup).toContain('pen-box');
    expect(printPairingsMarkup).not.toContain('class="circle"');
    expect(printPairingsMarkup).not.toContain('>Vorgabe<');
    expect(printPairingsMarkup).not.toContain('> Jigo<');
    expect(printPairingsMarkup).not.toContain('Jigo</span>');
    // Solid black print stone has no white crescent path inside stone SVGs
    const stoneSvgs = printPairingsMarkup.match(/<svg class="go-stone[\s\S]*?<\/svg>/g) ?? [];
    expect(stoneSvgs.length).toBeGreaterThan(0);
    for (const stoneSvg of stoneSvgs) {
      expect(stoneSvg).not.toContain('<path');
    }

    const printWallRes = await fetch(`${baseUrl}/t/live-http-cup/print/walllist`, {
      headers: { Cookie: `${cookieHeader}; nigiri_lang=de` },
    });
    expect(printWallRes.status).toBe(200);
    const printWallHtml = await printWallRes.text();
    const printWallMarkup = printWallHtml.split('<script>')[0]!;
    expect(printWallMarkup).toContain('wall-table');
    expect(printWallMarkup).toContain('Chemnitz · 20.–21.02.2027');
    expect(printWallMarkup).toContain('Runde 1 / 4');
    expect(printWallMarkup).toContain('>Rang<');
    expect(printWallMarkup).not.toContain('Spielstärke');
    expect(printWallMarkup).toContain('w-win');
    expect(printWallMarkup).toContain('print-stone');
    const wallStoneSvgs = printWallMarkup.match(/<svg class="go-stone[\s\S]*?<\/svg>/g) ?? [];
    expect(wallStoneSvgs.length).toBeGreaterThan(0);
    for (const stoneSvg of wallStoneSvgs) {
      expect(stoneSvg).not.toContain('<path');
    }
    expect(printWallMarkup).not.toContain('+/w');
    // Verify compiled print walllist stylesheet right-aligns numeric cells with proper specificity
    const cssLinks = Array.from(printWallMarkup.matchAll(/href="([^"]+\.css)"/g), (m) => m[1]!);
    const cssBodies = await Promise.all(
      cssLinks.map(async (href) => {
        const resolved = new URL(href, `${baseUrl}/t/live-http-cup/print/walllist`).toString();
        return (await fetch(resolved)).text();
      }),
    );
    const combinedWallCss = cssBodies.join('\n');
    expect(combinedWallCss).toMatch(/\.wall-table[^{]*th\.num[^{]*\{[^}]*text-align:\s*right/);
    expect(combinedWallCss).toMatch(
      /\.wall-table[^{]*td\.col-name-wrap[^{]*\{[^}]*white-space:\s*normal[^}]*overflow-wrap:\s*anywhere/,
    );
    expect(combinedWallCss).toMatch(/\.wall-table[^{]*th\.col-gap[^{]*\{[^}]*width:\s*auto/);
    expect(combinedWallCss).not.toMatch(/table\.data-table th[^{]*\{[^}]*text-transform:\s*uppercase/);

    // 8. Official EGD .h2 and OpenGotha XML export endpoints
    const egfRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup/export/egf`, {
      headers: { Cookie: cookieHeader },
    });
    expect(egfRes.status).toBe(200);
    expect(egfRes.headers.get('content-disposition')).toContain('.h2');
    expect(egfRes.headers.get('x-nigiri-incomplete-games')).toBe('1');
    expect(await egfRes.text()).toContain('; EV[Live HTTP Cup]');

    // Record double forfeit (both_lose) on game 2 -> reflected in public roundCells, pairings & print note + unrated -! in EGD
    const game1 = draftRound.games[1]!;
    const bothLoseRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup/games/${game1.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ result: 'both_lose', expectedVersion: game1.version }),
    });
    expect(bothLoseRes.status).toBe(200);

    const pubAfterForfeitHtml = await (
      await fetch(`${baseUrl}/p/live-http-cup`, { headers: { Cookie: 'nigiri_lang=de' } })
    ).text();
    expect(pubAfterForfeitHtml.split('<script>')[0]!).toContain('0–0 · Kampflos');

    const printPairingsPartialHtml = await (
      await fetch(`${baseUrl}/t/live-http-cup/print/pairings/1`, {
        headers: { Cookie: `${cookieHeader}; nigiri_lang=de` },
      })
    ).text();
    const printPairingsPartialMarkup = printPairingsPartialHtml.split('<script>')[0]!;
    expect(printPairingsPartialMarkup).toContain('0–0 · Kampflos');
    expect(printPairingsPartialMarkup).not.toContain('pen-boxes'); // both games decided -> no blank pen checkboxes

    const pubAfterForfeit = (await (
      await fetch(`${baseUrl}/api/public/live-http-cup`)
    ).json()) as {
      standings: Array<{
        roundCells: Array<{ outcome: string; forfeit: boolean; gorDelta: number | null }>;
        gorImpact: { preRating: number; estimatedRating: number; totalDelta: number } | null;
      }>;
    };
    const forfeitCells = pubAfterForfeit.standings
      .flatMap((s) => s.roundCells)
      .filter((c) => c.forfeit);
    expect(forfeitCells.length).toBe(2);
    expect(forfeitCells.every((c) => c.outcome === 'loss' && c.gorDelta === null)).toBe(true);

    const egfAfterForfeit = await (
      await fetch(`${baseUrl}/api/tournaments/live-http-cup/export/egf`, {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(egfAfterForfeit).toMatch(/\b\d+-!/);

    // When all boards in a round are standard wins, online pairings omit the trailing status column
    const game1WinRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup/games/${game1.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ result: 'black', expectedVersion: game1.version + 1 }),
    });
    expect(game1WinRes.status).toBe(200);
    const pubAllWinsMarkup = (
      await (await fetch(`${baseUrl}/p/live-http-cup`, { headers: { Cookie: 'nigiri_lang=en' } })).text()
    ).split('<script>')[0]!;
    expect(pubAllWinsMarkup).toContain('20–21 Feb 2027');
    expect(pubAllWinsMarkup).not.toContain('col-note');

    // Integer komi enables the 3rd square Jigo pen checkbox on an undecided A4 pairings sheet (Round 2)
    // Add a 5th confirmed player so Round 2 also exercises a Bye (Freilos) row
    const addFifthRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup/players`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        lastName: 'Epsilon',
        firstName: 'Eva',
        rank: '4k',
        club: 'Halle',
        country: 'DE',
        status: 'final',
      }),
    });
    expect(addFifthRes.status).toBe(201);

    const round2Res = await fetch(`${baseUrl}/api/tournaments/live-http-cup/rounds`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    expect(round2Res.status).toBe(201);
    const { round: round2 } = (await round2Res.json()) as {
      round: {
        drawId: string;
        version: number;
        games: Array<{ id: string; version: number; blackId: string | null; handicap: number }>;
      };
    };
    const pairedR2 = round2.games.filter((g) => g.blackId !== null);
    expect(pairedR2.length).toBe(2);

    // Ensure Round 2 exercises BOTH an even game (handicap=0) and a handicap game (handicap=2)
    let round2Version = round2.version;
    if (pairedR2[0]!.handicap !== 0) {
      const resetEvenRes = await fetch(
        `${baseUrl}/api/tournaments/live-http-cup/games/${pairedR2[0]!.id}`,
        {
          method: 'PATCH',
          headers: authHeaders,
          body: JSON.stringify({ handicap: 0, expectedVersion: pairedR2[0]!.version }),
        },
      );
      expect(resetEvenRes.status).toBe(200);
      pairedR2[0]!.handicap = 0;
      pairedR2[0]!.version += 1;
      round2Version += 1;
    }
    if (pairedR2[1]!.handicap === 0) {
      const setHcRes = await fetch(
        `${baseUrl}/api/tournaments/live-http-cup/games/${pairedR2[1]!.id}`,
        {
          method: 'PATCH',
          headers: authHeaders,
          body: JSON.stringify({ handicap: 2, expectedVersion: pairedR2[1]!.version }),
        },
      );
      expect(setHcRes.status).toBe(200);
      pairedR2[1]!.handicap = 2;
      pairedR2[1]!.version += 1;
      round2Version += 1;
    }
    expect(pairedR2.some((g) => g.handicap === 0)).toBe(true);
    expect(pairedR2.some((g) => g.handicap > 0)).toBe(true);

    // Legacy per-game komi PATCH must be rejected with 400 and must NOT bump game or round version
    const legacyKomiRes = await fetch(
      `${baseUrl}/api/tournaments/live-http-cup/games/${pairedR2[0]!.id}`,
      {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ komi: 7 }),
      },
    );
    expect(legacyKomiRes.status).toBe(400);

    // Malformed settings komi PATCH (string or overflow) must be rejected with 400 and preserve valid komi
    const strKomiRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ config: { handicap: { evenKomi: '0' } } }),
    });
    expect(strKomiRes.status).toBe(400);
    const overflowKomiRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ config: { handicap: { evenKomi: 1e308 } } }),
    });
    expect(overflowKomiRes.status).toBe(400);

    // Confirm rejected PATCHes did not alter stored komi or bump game version
    const stateAfterRejected = (await (
      await fetch(`${baseUrl}/api/tournaments/live-http-cup`, {
        headers: { Cookie: cookieHeader },
      })
    ).json()) as {
      tournament: { config: { handicap: { evenKomi: number; handicapKomi: number } } };
      rounds: Array<{ roundNumber: number; games: Array<{ id: string; version: number }> }>;
    };
    expect(stateAfterRejected.tournament.config.handicap.evenKomi).toBe(6.5);
    expect(stateAfterRejected.tournament.config.handicap.handicapKomi).toBe(0.5);
    const r2AfterRejected = stateAfterRejected.rounds.find((r) => r.roundNumber === 2)!;
    expect(r2AfterRejected.games.find((g) => g.id === pairedR2[0]!.id)!.version).toBe(
      pairedR2[0]!.version,
    );

    const extractPairedRows = (html: string): string[] => {
      const markup = html.split('<script>')[0]!;
      const tbodyMatch = markup.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/);
      expect(tbodyMatch).not.toBeNull();
      return Array.from(
        tbodyMatch![1]!.matchAll(/<tr[^>]*>[\s\S]*?<\/tr>/g),
        (m) => m[0],
      ).filter((row) => !row.includes('bye-row'));
    };

    // With default 6.5 / 0.5 komi, undecided Round 2 pairings must not show Jigo checkboxes
    const printBeforeKomiChange = (
      await (
        await fetch(`${baseUrl}/t/live-http-cup/print/pairings/2`, {
          headers: { Cookie: cookieHeader },
        })
      ).text()
    ).split('<script>')[0]!;
    expect(printBeforeKomiChange).toContain('pen-box');
    expect(printBeforeKomiChange).not.toContain('Jigo');

    // Updating tournament evenKomi to an integer AFTER Round 2 is already paired immediately enables Jigo on even boards only
    const intKomiPatch = await fetch(`${baseUrl}/api/tournaments/live-http-cup`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ config: { handicap: { evenKomi: 7 } } }),
    });
    expect(intKomiPatch.status).toBe(200);
    const printPairingsJigoHtml = await (
      await fetch(`${baseUrl}/t/live-http-cup/print/pairings/2`, {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    const printPairingsJigoMarkup = printPairingsJigoHtml.split('<script>')[0]!;
    expect(printPairingsJigoMarkup).toContain('pen-box');
    expect(printPairingsJigoMarkup).toContain('Bye:');
    // Per-row komi check: only integer-komi undecided rows get a Jigo pen checkbox (evenKomi=7, handicapKomi=0.5)
    const rowHtmls = extractPairedRows(printPairingsJigoHtml);
    expect(rowHtmls.length).toBe(pairedR2.length);
    for (let i = 0; i < pairedR2.length; i++) {
      const expectsJigo = pairedR2[i]!.handicap === 0;
      if (expectsJigo) {
        expect(rowHtmls[i]).toContain('Jigo');
      } else {
        expect(rowHtmls[i]).not.toContain('Jigo');
      }
    }

    // Check German comma decimal formatting on print walllist when a fractional tie-break exists (jigo -> .5)
    const game1JigoRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup/games/${game1.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ result: 'jigo', expectedVersion: game1.version + 2 }),
    });
    expect(game1JigoRes.status).toBe(200);
    const printWallDeJigoMarkup = (
      await (
        await fetch(`${baseUrl}/t/live-http-cup/print/walllist`, {
          headers: { Cookie: `${cookieHeader}; nigiri_lang=de` },
        })
      ).text()
    ).split('<script>')[0]!;
    expect(printWallDeJigoMarkup).toMatch(/>\d+,5</);
    const pubJigoMarkup = (
      await (await fetch(`${baseUrl}/p/live-http-cup`, { headers: { Cookie: 'nigiri_lang=de' } })).text()
    ).split('<script>')[0]!;
    expect(pubJigoMarkup).toContain('player-pill-draw');
    expect(pubJigoMarkup).toContain('Jigo');

    // Publish Round 2 (with bye) -> verify Freilos appears exactly once in online pairings markup
    const pubR2Res = await fetch(`${baseUrl}/api/tournaments/live-http-cup/rounds/2/publish`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ expectedDrawId: round2.drawId, expectedVersion: round2Version }),
    });
    expect(pubR2Res.status).toBe(200);
    const pubByeMarkup = (
      await (await fetch(`${baseUrl}/p/live-http-cup`, { headers: { Cookie: 'nigiri_lang=de' } })).text()
    ).split('<script>')[0]!;
    const screenOnlyPart = pubByeMarkup.split(/<div class="print-only\b/)[0]!;
    expect(screenOnlyPart.match(/Freilos/g)?.length).toBe(1);
    expect(pubByeMarkup).toContain('print-icon-btn');
    expect(pubByeMarkup).toContain('sheet-qr-footer');

    // Public print routes serve published rounds + Goban QR without auth, never drafts
    const pubPrintWallRes = await fetch(`${baseUrl}/p/live-http-cup/print/walllist`, {
      headers: { Cookie: 'nigiri_lang=de' },
    });
    expect(pubPrintWallRes.status).toBe(200);
    const pubPrintWallHtml = (await pubPrintWallRes.text()).split('<script>')[0]!;
    expect(pubPrintWallHtml).toContain('sheet-qr-footer');
    expect(pubPrintWallHtml).toContain('Live-Ergebnisse');
    // Rounds appear before score columns on walllists, and MMS appears right after ScoreX
    expect(pubPrintWallHtml.indexOf('>R1<')).toBeLessThan(pubPrintWallHtml.indexOf('>ScoreX<'));
    expect(pubPrintWallHtml.indexOf('>ScoreX<')).toBeGreaterThan(-1);
    expect(pubPrintWallHtml.indexOf('>MMS<')).toBeGreaterThan(pubPrintWallHtml.indexOf('>ScoreX<'));
    expect(pubPrintWallHtml.indexOf('>MMS<')).toBeLessThan(pubPrintWallHtml.indexOf('>SOS<'));

    // Public guide page is served without auth in both German and English
    const guideDeRes = await fetch(`${baseUrl}/guide`, { headers: { Cookie: 'nigiri_lang=de' } });
    expect(guideDeRes.status).toBe(200);
    const guideDeHtml = await guideDeRes.text();
    expect(guideDeHtml).toContain('Vorlagen, Wertung &amp; Auslosung');
    expect(guideDeHtml).toContain('Classic MacMahon');

    const guideEnRes = await fetch(`${baseUrl}/guide`, { headers: { Cookie: 'nigiri_lang=en' } });
    expect(guideEnRes.status).toBe(200);
    const guideEnHtml = await guideEnRes.text();
    expect(guideEnHtml).toContain('Presets, Scoring &amp; Pairing');
    expect(guideEnHtml).toContain('EGF Standard');

    const pubPrintR2Res = await fetch(`${baseUrl}/p/live-http-cup/print/pairings/2`);
    expect(pubPrintR2Res.status).toBe(200);
    const pubPrintR2Html = await pubPrintR2Res.text();
    expect(pubPrintR2Html).toContain('sheet-qr-footer');
    // With evenKomi=7 and handicapKomi=0.5 still active, public print must show Jigo only on the even board
    const pubMixedRows = extractPairedRows(pubPrintR2Html);
    expect(pubMixedRows.length).toBe(pairedR2.length);
    for (let i = 0; i < pairedR2.length; i++) {
      if (pairedR2[i]!.handicap === 0) {
        expect(pubMixedRows[i]).toContain('Jigo');
      } else {
        expect(pubMixedRows[i]).not.toContain('Jigo');
      }
    }

    // Changing komi while Round 2 is already published immediately updates public & embedded print sheets
    const halfKomiPatch = await fetch(`${baseUrl}/api/tournaments/live-http-cup`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ config: { handicap: { evenKomi: 6.5, handicapKomi: 0.5 } } }),
    });
    expect(halfKomiPatch.status).toBe(200);
    const pubPrintR2HalfHtml = await (
      await fetch(`${baseUrl}/p/live-http-cup/print/pairings/2`)
    ).text();
    const pubHalfRows = extractPairedRows(pubPrintR2HalfHtml);
    expect(pubHalfRows.length).toBe(pairedR2.length);
    for (const rowHtml of pubHalfRows) {
      expect(rowHtml).not.toContain('Jigo');
    }

    const allIntKomiPatch = await fetch(`${baseUrl}/api/tournaments/live-http-cup`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ config: { handicap: { evenKomi: 7, handicapKomi: 0 } } }),
    });
    expect(allIntKomiPatch.status).toBe(200);
    const pubPrintR2IntHtml = await (
      await fetch(`${baseUrl}/p/live-http-cup/print/pairings/2`)
    ).text();
    const pubIntRows = extractPairedRows(pubPrintR2IntHtml);
    expect(pubIntRows.length).toBe(pairedR2.length);
    for (const rowHtml of pubIntRows) {
      expect(rowHtml).toContain('Jigo');
    }

    // Embedded print sheet on /p/<slug> also reflects the updated integer komi
    const pubEmbeddedHtml = (
      await (await fetch(`${baseUrl}/p/live-http-cup`, { headers: { Cookie: 'nigiri_lang=en' } })).text()
    ).split('<script>')[0]!;
    const embeddedPrintPart = pubEmbeddedHtml.split(/<div class="print-only\b/)[1] ?? '';
    expect(extractPairedRows(embeddedPrintPart).length).toBe(pairedR2.length);
    for (const rowHtml of extractPairedRows(embeddedPrintPart)) {
      expect(rowHtml).toContain('Jigo');
    }

    // Unconfirmed Round 3 generation while Round 2 still has unrecorded results must return 409
    const blockedR3Res = await fetch(`${baseUrl}/api/tournaments/live-http-cup/rounds`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    expect(blockedR3Res.status).toBe(409);
    const blockedR3Body = (await blockedR3Res.json()) as {
      error: string;
      incompleteRounds?: Array<{ roundNumber: number; openCount: number; tables?: number[] }>;
    };
    expect(blockedR3Body.error).toBe('incomplete_prior_rounds');
    expect(blockedR3Body.incompleteRounds?.[0]?.roundNumber).toBe(2);

    // Unbound override (missing expectedRoundNumber / confirmedIncompleteRounds) must also return 409
    const unboundR3Res = await fetch(`${baseUrl}/api/tournaments/live-http-cup/rounds`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ allowIncompletePriorRounds: true }),
    });
    expect(unboundR3Res.status).toBe(409);
    expect(((await unboundR3Res.json()) as { error: string }).error).toBe('incomplete_prior_rounds');

    // Stale expectedRoundNumber must return 409 round_conflict rather than advancing to Round 3
    const staleRoundRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup/rounds`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        expectedRoundNumber: 2,
        allowIncompletePriorRounds: true,
        confirmedIncompleteRounds: blockedR3Body.incompleteRounds,
      }),
    });
    expect(staleRoundRes.status).toBe(409);
    expect(((await staleRoundRes.json()) as { error: string }).error).toBe('round_conflict');

    // Stale confirmedIncompleteRounds (fewer open results than current) must return 409 incomplete_prior_rounds
    const staleBoardsRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup/rounds`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        expectedRoundNumber: 3,
        allowIncompletePriorRounds: true,
        confirmedIncompleteRounds: [{ roundNumber: 2, openCount: 1, tables: [1] }],
      }),
    });
    expect(staleBoardsRes.status).toBe(409);
    expect(((await staleBoardsRes.json()) as { error: string }).error).toBe(
      'incomplete_prior_rounds',
    );

    // Draft round 3 with bound confirmation succeeds and must not leak on public print route
    const genR3Res = await fetch(`${baseUrl}/api/tournaments/live-http-cup/rounds`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        expectedRoundNumber: 3,
        allowIncompletePriorRounds: true,
        confirmedIncompleteRounds: blockedR3Body.incompleteRounds,
      }),
    });
    expect(genR3Res.status).toBe(201);
    const genR3Body = (await genR3Res.json()) as {
      round: { warnings: Array<{ code: string }> };
    };
    expect(genR3Body.round.warnings.some((w) => w.code === 'INCOMPLETE_PRIOR_ROUND')).toBe(true);
    const pubPrintDraftRes = await fetch(`${baseUrl}/p/live-http-cup/print/pairings/3`);
    expect(pubPrintDraftRes.status).toBe(404);

    // Custom publicResultsUrl validation + propagation to public API and print QR footer
    const badUrlRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ config: { publicResultsUrl: 'javascript:alert(1)' } }),
    });
    expect(badUrlRes.status).toBe(400);

    // Reject credential-bearing URLs
    const credUrlRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ config: { publicResultsUrl: 'https://user:pass@club.example.org/pincer' } }),
    });
    expect(credUrlRes.status).toBe(400);

    // Reject Unicode URLs that expand past 300 chars after URL-encoding
    const unicodeUrlRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ config: { publicResultsUrl: `https://x.de/${'界'.repeat(40)}` } }),
    });
    expect(unicodeUrlRes.status).toBe(400);

    const setUrlRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ config: { publicResultsUrl: 'https://club.example.org/pincer-2027' } }),
    });
    expect(setUrlRes.status).toBe(200);
    const pubAfterUrl = (await (
      await fetch(`${baseUrl}/api/public/live-http-cup`)
    ).json()) as { publicResultsUrl?: string };
    expect(pubAfterUrl.publicResultsUrl).toBe('https://club.example.org/pincer-2027');

    const customQrHtml = (
      await (await fetch(`${baseUrl}/p/live-http-cup/print/walllist`)).text()
    ).split('<script>')[0]!;
    expect(customQrHtml).toContain('sheet-qr-tfoot');
    expect(customQrHtml).toContain('club.example.org/pincer-2027');

    const xmlRes = await fetch(`${baseUrl}/api/tournaments/live-http-cup/export/opengotha`, {
      headers: { Cookie: cookieHeader },
    });
    expect(xmlRes.status).toBe(200);
    expect(await xmlRes.text()).toContain('<Tournament');

    // 9. Live HTTP verification: published-only TD print walllist matches public API during Draft Round 1
    //    even after late strong check-ins, then both match the frozen Round 1 bar after publish
    const draftCupRes = await fetch(`${baseUrl}/api/tournaments`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: 'Auto Bar Draft Cup', slug: 'auto-bar-draft-cup', totalRounds: 5 }),
    });
    expect(draftCupRes.status).toBe(201);
    const kyuRanks = [-3, -3, -4, -4, -6, -7, -9, -10];
    for (let i = 0; i < kyuRanks.length; i++) {
      const pRes = await fetch(`${baseUrl}/api/tournaments/auto-bar-draft-cup/players`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          lastName: `KyuPlayer${i + 1}`,
          firstName: 'A',
          rank: kyuRanks[i],
          rating: 2100 + kyuRanks[i]! * 100,
          club: `K${i}`,
          status: 'final',
        }),
      });
      expect(pRes.status).toBe(201);
    }

    // Generate Draft Round 1 -> freezes kyu bar into config_json
    const genDraftR1 = await fetch(`${baseUrl}/api/tournaments/auto-bar-draft-cup/rounds`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    expect(genDraftR1.status).toBe(201);
    const { round: draftCupR1 } = (await genDraftR1.json()) as {
      round: { roundNumber: number; drawId: string; version: number };
    };
    const tdAfterDraftR1 = (await (
      await fetch(`${baseUrl}/api/tournaments/auto-bar-draft-cup`, { headers: { Cookie: cookieHeader } })
    ).json()) as { tournament: { config: { macmahon: { mmBar: number } } } };
    const frozenDraftBar = tdAfterDraftR1.tournament.config.macmahon.mmBar;
    expect(frozenDraftBar).toBeLessThan(0);

    // Late 5d check-ins while Round 1 is still in draft
    for (let i = 0; i < 6; i++) {
      const pRes = await fetch(`${baseUrl}/api/tournaments/auto-bar-draft-cup/players`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          lastName: `LateDan${i + 1}`,
          firstName: 'B',
          rank: 4, // 5d
          rating: 2500,
          club: `D${i}`,
          status: 'final',
        }),
      });
      expect(pRes.status).toBe(201);
    }

    const extractPlayerMmsFromWalllist = (html: string, lastName: string): string => {
      const markup = html.split('<script>')[0]!;
      const rowMatch = markup.match(
        new RegExp(`<tr\\b[^>]*>(?:(?!<\\/tr>)[\\s\\S])*?${lastName}[\\s\\S]*?<\\/tr>`),
      );
      expect(rowMatch).not.toBeNull();
      const firstCrit = rowMatch![0].match(/<td[^>]*class="[^"]*\bcol-crit\b[^"]*"[^>]*>([^<]+)<\/td>/);
      expect(firstCrit).not.toBeNull();
      return firstCrit![1]!.trim();
    };

    // Published-only /api/public and /t/.../print/walllist MUST agree while Round 1 is still draft
    const pubDraftCup = (await (
      await fetch(`${baseUrl}/api/public/auto-bar-draft-cup`)
    ).json()) as { standings: Array<{ player: { lastName: string }; mms: number }> };
    const lateDanPublicMms = pubDraftCup.standings.find((s) => s.player.lastName === 'LateDan1')!.mms;
    expect(lateDanPublicMms).toBe(34); // live 5d bar (4 + 30) while publishedRound === 0

    const printPubOnlyRes = await fetch(`${baseUrl}/t/auto-bar-draft-cup/print/walllist`, {
      headers: { Cookie: cookieHeader },
    });
    expect(printPubOnlyRes.status).toBe(200);
    expect(extractPlayerMmsFromWalllist(await printPubOnlyRes.text(), 'LateDan1')).toBe(
      String(lateDanPublicMms),
    );

    // Draft-inclusive TD print walllist uses the frozen kyu bar instead
    const tdDraftStandings = (await (
      await fetch(`${baseUrl}/api/tournaments/auto-bar-draft-cup`, { headers: { Cookie: cookieHeader } })
    ).json()) as { standings: Array<{ player: { lastName: string }; mms: number }> };
    const lateDanDraftMms = tdDraftStandings.standings.find(
      (s) => s.player.lastName === 'LateDan1',
    )!.mms;
    expect(lateDanDraftMms).toBe(frozenDraftBar + 30);

    const printWithDraftRes = await fetch(
      `${baseUrl}/t/auto-bar-draft-cup/print/walllist?includeDraft=1`,
      { headers: { Cookie: cookieHeader } },
    );
    expect(printWithDraftRes.status).toBe(200);
    expect(extractPlayerMmsFromWalllist(await printWithDraftRes.text(), 'LateDan1')).toBe(
      String(lateDanDraftMms),
    );

    // Publish Round 1 -> both published views now match the frozen Round 1 bar
    const pubR1Res = await fetch(`${baseUrl}/api/tournaments/auto-bar-draft-cup/rounds/1/publish`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ expectedDrawId: draftCupR1.drawId, expectedVersion: draftCupR1.version }),
    });
    expect(pubR1Res.status).toBe(200);

    const pubAfterR1 = (await (
      await fetch(`${baseUrl}/api/public/auto-bar-draft-cup`)
    ).json()) as { standings: Array<{ player: { lastName: string }; mmBase: number; mms: number }> };
    const lateDanAfterPub = pubAfterR1.standings.find((s) => s.player.lastName === 'LateDan1')!;
    expect(lateDanAfterPub.mmBase).toBe(frozenDraftBar + 30);

    const printAfterPubRes = await fetch(`${baseUrl}/t/auto-bar-draft-cup/print/walllist`, {
      headers: { Cookie: cookieHeader },
    });
    expect(printAfterPubRes.status).toBe(200);
    expect(extractPlayerMmsFromWalllist(await printAfterPubRes.text(), 'LateDan1')).toBe(
      String(lateDanAfterPub.mms),
    );

    // 14. Health endpoint verifies SQLite store readability
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { ok: boolean; store: boolean };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.store).toBe(true);

    // 15. Signup invite flow: unauthenticated -> 401; every logged-in TD can create/list/revoke their own invites
    expect((await fetch(`${baseUrl}/api/invites`)).status).toBe(401);
    expect(
      (
        await fetch(`${baseUrl}/api/invites`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl },
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await fetch(`${baseUrl}/api/invites/inv_missing`, {
          method: 'DELETE',
          headers: { Origin: baseUrl },
        })
      ).status,
    ).toBe(401);

    // Original logged-in TD creates two signup invites
    const createInvRes = await fetch(`${baseUrl}/api/invites`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ email: 'invited-td@example.com', expiresInDays: 14 }),
    });
    expect(createInvRes.status).toBe(201);
    expect(createInvRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(createInvRes.headers.get('cache-control')).toBe('no-store');
    const createdInv = (await createInvRes.json()) as { id: string; inviteUrl: string };
    expect(createdInv.inviteUrl).toStartWith(`${baseUrl}/invite?token=`);

    const invitePageRes = await fetch(createdInv.inviteUrl);
    expect(invitePageRes.status).toBe(200);
    expect(invitePageRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(invitePageRes.headers.get('cache-control')).toBe('no-store');

    // Percent-encoded equivalent route spellings must get the same privacy headers and CSRF guard
    const encodedInviteUrl = createdInv.inviteUrl.replace('/invite?', '/%69nvite?');
    const encodedInviteRes = await fetch(encodedInviteUrl);
    expect(encodedInviteRes.status).toBe(200);
    expect(encodedInviteRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(encodedInviteRes.headers.get('cache-control')).toBe('no-store');

    const encodedCrossOriginApi = await fetch(`${baseUrl}/%61pi/auth/invite`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({
        token: new URL(createdInv.inviteUrl).searchParams.get('token'),
        mode: 'register',
        email: 'invited-td@example.com',
        name: 'Encoded Path Attacker',
        password: 'attacker-password-1234',
      }),
    });
    expect(encodedCrossOriginApi.status).toBe(403);

    const createRevokeRes = await fetch(`${baseUrl}/api/invites`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ expiresInDays: 7 }),
    });
    expect(createRevokeRes.status).toBe(201);
    const toRevoke = (await createRevokeRes.json()) as { id: string; inviteUrl: string };

    const listInvRes = await fetch(`${baseUrl}/api/invites`, {
      headers: { Cookie: cookieHeader },
    });
    expect(listInvRes.status).toBe(200);
    const listed = (await listInvRes.json()) as { invites: Array<{ id: string }> };
    expect(listed.invites.some((i) => i.id === createdInv.id)).toBe(true);
    expect(listed.invites.some((i) => i.id === toRevoke.id)).toBe(true);

    // Redeem first invite to register a second independent TD
    const invitedToken = new URL(createdInv.inviteUrl).searchParams.get('token')!;
    const secondRegRes = await fetch(`${baseUrl}/api/auth/invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        token: invitedToken,
        mode: 'register',
        email: 'invited-td@example.com',
        name: 'Second TD',
        password: 'second-password-1234',
      }),
    });
    expect(secondRegRes.status).toBe(201);
    const secondUser = ((await secondRegRes.json()) as { user: { id: string } }).user;
    const secondCookie = secondRegRes.headers.get('set-cookie')!.split(';')[0]!;
    const secondHeaders = {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: secondCookie,
    };

    // Second TD has invite card on dashboard, sees no other user's invites or tournaments, and cannot revoke first TD's invite
    const firstHomeHtml = await (await fetch(`${baseUrl}/`, { headers: { Cookie: cookieHeader } })).text();
    expect(firstHomeHtml).toContain('invite-card');
    const secondHomeHtml = await (await fetch(`${baseUrl}/`, { headers: { Cookie: secondCookie } })).text();
    expect(secondHomeHtml).toContain('invite-card');
    const secondInvList = (await (
      await fetch(`${baseUrl}/api/invites`, { headers: { Cookie: secondCookie } })
    ).json()) as { invites: Array<{ id: string }> };
    expect(secondInvList.invites.length).toBe(0);
    expect(
      (
        await fetch(`${baseUrl}/api/invites/${toRevoke.id}`, {
          method: 'DELETE',
          headers: { Origin: baseUrl, Cookie: secondCookie },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${baseUrl}/api/tournaments/auto-bar-draft-cup`, {
          headers: { Cookie: secondCookie },
        })
      ).status,
    ).toBe(403);

    // Revoke second invite by its creator and verify token stops working
    const delInvRes = await fetch(`${baseUrl}/api/invites/${toRevoke.id}`, {
      method: 'DELETE',
      headers: { Origin: baseUrl, Cookie: cookieHeader },
    });
    expect(delInvRes.status).toBe(200);
    const revokedToken = new URL(toRevoke.inviteUrl).searchParams.get('token')!;
    const revokedRegRes = await fetch(`${baseUrl}/api/auth/invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        token: revokedToken,
        mode: 'register',
        email: 'revoked@example.com',
        name: 'Revoked Tester',
        password: 'tester-password-1234',
      }),
    });
    expect(revokedRegRes.status).toBe(404);

    // 15b. Co-TD invite route: owner-only, rejects malformed JSON / wrong content-type, supports list & revoke
    const badCtCoTd = await fetch(`${baseUrl}/api/tournaments/auto-bar-draft-cup/invites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain',
        Origin: baseUrl,
        Cookie: cookieHeader,
      },
      body: '{"email":"locked@example.com"}',
    });
    expect(badCtCoTd.status).toBe(415);

    const badJsonCoTd = await fetch(`${baseUrl}/api/tournaments/auto-bar-draft-cup/invites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: cookieHeader,
      },
      body: '{"email":',
    });
    expect(badJsonCoTd.status).toBe(400);

    const okCoTd = await fetch(`${baseUrl}/api/tournaments/auto-bar-draft-cup/invites`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ email: 'invited-td@example.com' }),
    });
    expect(okCoTd.status).toBe(201);
    expect(okCoTd.headers.get('cache-control')).toBe('no-store');
    expect(okCoTd.headers.get('referrer-policy')).toBe('no-referrer');
    const okCoTdData = (await okCoTd.json()) as { id: string; inviteUrl: string; token: string };
    expect(okCoTdData.inviteUrl).toContain(`/invite?token=${encodeURIComponent(okCoTdData.token)}`);

    // Second TD joins tournament via co-TD invite -> gets role 'td', cannot create co-TD invites or delete tournament
    const acceptCoTdRes = await fetch(`${baseUrl}/api/auth/invite`, {
      method: 'POST',
      headers: secondHeaders,
      body: JSON.stringify({ token: okCoTdData.token, mode: 'existing' }),
    });
    expect(acceptCoTdRes.status).toBe(200);

    expect(
      (
        await fetch(`${baseUrl}/api/tournaments/auto-bar-draft-cup/invites`, {
          method: 'POST',
          headers: secondHeaders,
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/tournaments/auto-bar-draft-cup`, {
          method: 'DELETE',
          headers: { Origin: baseUrl, Cookie: secondCookie },
        })
      ).status,
    ).toBe(403);

    // Owner creates and revokes a pending co-TD invite
    const revokeCoTdCreate = await fetch(`${baseUrl}/api/tournaments/auto-bar-draft-cup/invites`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ email: 'cancel-me@example.com' }),
    });
    expect(revokeCoTdCreate.status).toBe(201);
    const revokeCoTdData = (await revokeCoTdCreate.json()) as { id: string };
    expect(
      (
        await fetch(`${baseUrl}/api/tournaments/auto-bar-draft-cup/invites/${revokeCoTdData.id}`, {
          method: 'DELETE',
          headers: { Origin: baseUrl, Cookie: cookieHeader },
        })
      ).status,
    ).toBe(200);

    // Owner promotes Second TD -> owner, then demotes back to td, then Second TD leaves voluntarily
    const promoteRes = await fetch(
      `${baseUrl}/api/tournaments/auto-bar-draft-cup/directors/${secondUser.id}`,
      {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ role: 'owner' }),
      },
    );
    expect(promoteRes.status).toBe(200);
    const demoteRes = await fetch(
      `${baseUrl}/api/tournaments/auto-bar-draft-cup/directors/${secondUser.id}`,
      {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ role: 'td' }),
      },
    );
    expect(demoteRes.status).toBe(200);
    const leaveRes = await fetch(
      `${baseUrl}/api/tournaments/auto-bar-draft-cup/directors/${secondUser.id}`,
      {
        method: 'DELETE',
        headers: { Origin: baseUrl, Cookie: secondCookie },
      },
    );
    expect(leaveRes.status).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/tournaments/auto-bar-draft-cup`, {
          headers: { Cookie: secondCookie },
        })
      ).status,
    ).toBe(403);

    // 15c. CLI password reset end-to-end: privacy headers, session invalidation, login with new password
    const resetCli = Bun.spawnSync(
      [
        'bun',
        'run',
        'scripts/create-password-reset.ts',
        '--email',
        'invited-td@example.com',
        '--base-url',
        baseUrl,
        '--db',
        dbPath,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    expect(resetCli.exitCode).toBe(0);
    const resetMatch = resetCli.stdout
      .toString()
      .match(/\/reset-password\?token=([A-Za-z0-9_-]+)/);
    expect(resetMatch).not.toBeNull();
    const resetToken = resetMatch![1]!;

    const resetPageRes = await fetch(`${baseUrl}/reset-password?token=${resetToken}`);
    expect(resetPageRes.status).toBe(200);
    expect(resetPageRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(resetPageRes.headers.get('cache-control')).toBe('no-store');

    // Trailing-slash variant must NOT redirect with a cacheable 308 leaking the token query
    const trailingResetRes = await fetch(`${baseUrl}/reset-password/?token=${resetToken}`, {
      redirect: 'manual',
    });
    expect(trailingResetRes.status).toBe(200);
    expect(trailingResetRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(trailingResetRes.headers.get('cache-control')).toBe('no-store');

    const redeemResetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ token: resetToken, password: 'brand-new-password-999' }),
    });
    expect(redeemResetRes.status).toBe(200);
    expect(redeemResetRes.headers.get('cache-control')).toBe('no-store');
    expect(redeemResetRes.headers.get('referrer-policy')).toBe('no-referrer');
    const freshSecondCookie = redeemResetRes.headers.get('set-cookie')!.split(';')[0]!;

    // Old session cookie is invalidated; fresh cookie works
    const oldMe = (await (
      await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: secondCookie } })
    ).json()) as { user: unknown };
    expect(oldMe.user).toBeNull();
    const freshMe = (await (
      await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: freshSecondCookie } })
    ).json()) as { user: { email: string } | null };
    expect(freshMe.user?.email).toBe('invited-td@example.com');

    // Reuse of reset token fails
    expect(
      (
        await fetch(`${baseUrl}/api/auth/reset-password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl },
          body: JSON.stringify({ token: resetToken, password: 'another-password-999' }),
        })
      ).status,
    ).toBe(404);

    // 16. Graceful SIGTERM exits quickly even while an SSE stream is actively connected
    const activeSse = await fetch(`${baseUrl}/api/public/auto-bar-draft-cup/events`);
    expect(activeSse.status).toBe(200);
    const sseReader = activeSse.body!.getReader();
    const firstChunk = await sseReader.read();
    expect(firstChunk.done).toBe(false);

    const stopStart = Date.now();
    serverProc!.kill('SIGTERM');
    const exitCode = await Promise.race([
      serverProc!.exited,
      Bun.sleep(3_000).then(() => -999),
    ]);
    const stopElapsedMs = Date.now() - stopStart;
    expect(exitCode).toBe(0);
    expect(stopElapsedMs).toBeLessThan(2_500);
    serverProc = null;
  });

  test('production proxy headers: Secure cookies, multi-origin CSRF, and per-IP login rate-limit isolation', async () => {
    const proxyTmp = mkdtempSync(join(tmpdir(), 'nigiri-proxy-http-'));
    const proxyDbPath = join(proxyTmp, 'proxy.db');
    const probe = Bun.serve({ port: 0, fetch: () => new Response('ok') });
    const proxyPort = probe.port!;
    probe.stop(true);
    const loopback = `http://127.0.0.1:${proxyPort}`;

    const seed = openDatabase(proxyDbPath);
    const inv = createInvite(seed, { kind: 'signup' });
    seed.close();

    const proc = Bun.spawn(['bun', BUILD_ENTRY], {
      env: {
        ...process.env,
        PORT: String(proxyPort),
        HOST: '127.0.0.1',
        NODE_ENV: 'production',
        TRUST_PROXY: '1',
        PROTOCOL_HEADER: 'x-forwarded-proto',
        HOST_HEADER: 'x-forwarded-host',
        ADDRESS_HEADER: 'x-nigiri-client-ip',
        ALLOWED_ORIGINS: 'https://nigiri.example.com,https://turniere.example.de',
        NIGIRI_DB_PATH: proxyDbPath,
        NIGIRI_DISABLE_AUTO_EGD: '1',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });

    try {
      const deadline = Date.now() + 10_000;
      let ready = false;
      while (Date.now() < deadline) {
        try {
          const r = await fetch(`${loopback}/api/health`);
          if (r.ok) {
            ready = true;
            break;
          }
        } catch {
          // booting
        }
        await Bun.sleep(100);
      }
      expect(ready).toBe(true);

      // Cross-domain POST (Origin turniere.example.de against Host nigiri.example.com) must be rejected
      const crossDomRes = await fetch(`${loopback}/api/auth/invite`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://turniere.example.de',
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-Host': 'nigiri.example.com',
          'X-Nigiri-Client-IP': '203.0.113.10',
        },
        body: JSON.stringify({
          token: inv.token,
          mode: 'register',
          email: 'proxy-admin@example.com',
          name: 'Proxy Admin',
          password: 'proxy-password-1234',
        }),
      });
      expect(crossDomRes.status).toBe(403);

      // Matching same-origin POST on turniere.example.de succeeds and sets Secure session cookie
      const regRes = await fetch(`${loopback}/api/auth/invite`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://turniere.example.de',
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-Host': 'turniere.example.de',
          'X-Nigiri-Client-IP': '203.0.113.10',
        },
        body: JSON.stringify({
          token: inv.token,
          mode: 'register',
          email: 'proxy-admin@example.com',
          name: 'Proxy Admin',
          password: 'proxy-password-1234',
        }),
      });
      expect(regRes.status).toBe(201);
      const setCookie = regRes.headers.get('set-cookie') ?? '';
      expect(setCookie).toContain('Secure');
      expect(setCookie).toContain('HttpOnly');

      // Exhaust IP login rate limit (10 attempts across distinct emails) for client IP 203.0.113.10
      for (let i = 0; i < 10; i++) {
        const failRes = await fetch(`${loopback}/api/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://nigiri.example.com',
            'X-Forwarded-Proto': 'https',
            'X-Forwarded-Host': 'nigiri.example.com',
            'X-Nigiri-Client-IP': '203.0.113.10',
          },
          body: JSON.stringify({ email: `nobody-${i}@example.com`, password: 'wrong-password-123' }),
        });
        expect(failRes.status).toBe(401);
      }
      // 11th request from 203.0.113.10 is rate-limited even for the valid account
      const throttledRes = await fetch(`${loopback}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://nigiri.example.com',
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-Host': 'nigiri.example.com',
          'X-Nigiri-Client-IP': '203.0.113.10',
        },
        body: JSON.stringify({ email: 'proxy-admin@example.com', password: 'proxy-password-1234' }),
      });
      expect(throttledRes.status).toBe(429);

      // A different client IP (203.0.113.20) is NOT blocked and logs in cleanly
      const otherClientRes = await fetch(`${loopback}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://nigiri.example.com',
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-Host': 'nigiri.example.com',
          'X-Nigiri-Client-IP': '203.0.113.20',
        },
        body: JSON.stringify({ email: 'proxy-admin@example.com', password: 'proxy-password-1234' }),
      });
      expect(otherClientRes.status).toBe(200);
      expect(otherClientRes.headers.get('set-cookie') ?? '').toContain('Secure');
    } finally {
      proc.kill('SIGTERM');
      await proc.exited;
      rmSync(proxyTmp, { recursive: true, force: true });
    }
  });

  test('unexpected error on invite routes redacts bearer tokens in server stderr logs', async () => {
    const probe = Bun.serve({ port: 0, fetch: () => new Response('ok') });
    const errPort = probe.port!;
    probe.stop(true);
    const loopback = `http://127.0.0.1:${errPort}`;

    // Point NIGIRI_DB_PATH beneath /dev/null so opening SQLite in hooks.server.ts throws ENOTDIR
    const proc = Bun.spawn(['bun', BUILD_ENTRY], {
      env: {
        ...process.env,
        PORT: String(errPort),
        HOST: '127.0.0.1',
        NODE_ENV: 'production',
        ORIGIN: loopback,
        NIGIRI_DB_PATH: '/dev/null/impossible/nigiri.db',
        NIGIRI_DISABLE_AUTO_EGD: '1',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });

    try {
      const deadline = Date.now() + 10_000;
      let ready = false;
      while (Date.now() < deadline) {
        try {
          const r = await fetch(`${loopback}/api/health`);
          if (r.status === 503) {
            ready = true;
            break;
          }
        } catch {
          // booting
        }
        await Bun.sleep(100);
      }
      expect(ready).toBe(true);

      const pageToken = 'page-secret-invite-probe-9991';
      const apiToken = 'api-secret-invite-probe-9992';

      const pageRes = await fetch(`${loopback}/invite?token=${pageToken}`);
      expect(pageRes.status).toBe(500);
      const apiRes = await fetch(`${loopback}/api/auth/invite?token=${apiToken}`);
      expect(apiRes.status).toBe(500);

      proc.kill('SIGTERM');
      await proc.exited;

      const stderrText = await new Response(proc.stderr).text();
      const stdoutText = await new Response(proc.stdout).text();
      const combined = `${stdoutText}\n${stderrText}`;
      expect(combined).toContain('[nigiri error] GET /invite (500)');
      expect(combined).toContain('[nigiri error] GET /api/auth/invite (500)');
      expect(combined).not.toContain(pageToken);
      expect(combined).not.toContain(apiToken);
    } finally {
      try {
        proc.kill('SIGTERM');
      } catch {
        // already exited
      }
      await proc.exited;
    }
  });
});
