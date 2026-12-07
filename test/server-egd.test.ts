import { describe, expect, test } from 'bun:test';
import { openDatabase } from '../src/server/db.ts';
import {
  DEFAULT_EGD_USER_AGENT,
  EGD_REFRESH_INTERVAL_MS,
  getEgdStatus,
  matchEgdPlayer,
  maybeTriggerEgdRefresh,
  parseEgdAllWorldHtml,
  refreshEgdMirror,
  replaceEgdPlayers,
  resolveEgdUserAgent,
  searchEgdPlayers,
  type EgdPlayerRecord,
} from '../src/server/egd.ts';

const SAMPLE_ALLWORLD_HTML = `<!DOCTYPE html>
<html><body><pre>
<b>
   PIN          Name                              Club     Grade P&D    GoR    NT appearance
</b>
 10000001  Mueller Hans                          DE  Chem    3d   --   2280    42  T261128B\r
 10000002  Lind_Berg Erik                        SE  Stoc    2k   --   1927    11  T261128B\r
 10000003  - -                                   xx  XXXX   23k   --   -193     6  T231125H\r
 10000004  Schmidt Lena                          DE  Leip    5k   4k   1580    15  T260510A\r
 10000005  Kim Ji_Hoon                           KR  Seou    2p   --   2740     3  T250801A\r
 10000006  Beginner Mia                          DE  Chem   35k   --   -900     1  T261101A\r
</pre></body></html>`;

describe('Lazy local EGD mirror', () => {
  test('resolves default EGD User-Agent to public repo and honors NIGIRI_EGD_USER_AGENT override', () => {
    expect(resolveEgdUserAgent({})).toBe(DEFAULT_EGD_USER_AGENT);
    expect(DEFAULT_EGD_USER_AGENT).toContain('https://github.com/bsteuber/nigiri');
    expect(resolveEgdUserAgent({ NIGIRI_EGD_USER_AGENT: '  ' })).toBe(DEFAULT_EGD_USER_AGENT);
    expect(resolveEgdUserAgent({ NIGIRI_EGD_USER_AGENT: 'MyClub-Nigiri/1.0 (+https://club.example.org)' })).toBe(
      'MyClub-Nigiri/1.0 (+https://club.example.org)',
    );
  });

  test('parses real allworld_lp.html format including underscores, negative GoR, sub-30k grades, and pro ranks', () => {
    const parsed = parseEgdAllWorldHtml(SAMPLE_ALLWORLD_HTML);
    expect(parsed.length).toBe(6);

    const beginner = parsed.find((p) => p.pin === '10000006')!;
    expect(beginner.grade).toBe('35k');
    expect(beginner.rank).toBe(-30); // clamped to engine MIN_RANK while preserving raw grade

    const hans = parsed.find((p) => p.pin === '10000001')!;
    expect(hans.lastName).toBe('Mueller');
    expect(hans.firstName).toBe('Hans');
    expect(hans.country).toBe('DE');
    expect(hans.club).toBe('Chem');
    expect(hans.rank).toBe(2); // 3d
    expect(hans.gor).toBe(2280);

    const erik = parsed.find((p) => p.pin === '10000002')!;
    expect(erik.lastName).toBe('Lind Berg');
    expect(erik.firstName).toBe('Erik');
    expect(erik.rank).toBe(-2); // 2k

    const neg = parsed.find((p) => p.pin === '10000003')!;
    expect(neg.country).toBe('XX');
    expect(neg.club).toBe('');
    expect(neg.gor).toBe(-193);
    expect(neg.rank).toBe(-23);

    const pro = parsed.find((p) => p.pin === '10000005')!;
    expect(pro.firstName).toBe('Ji Hoon');
    expect(pro.rank).toBe(10); // 2p
  });

  test('conditional If-Modified-Since refresh, 304 Not Modified, and graceful failure fallback', async () => {
    const db = openDatabase(':memory:');
    try {
      const seenHeaders: Array<Record<string, string>> = [];
      let mode: '200' | '304' | 'fail' = '200';

      const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        seenHeaders.push((init?.headers as Record<string, string>) ?? {});
        if (mode === '200') {
          return new Response(SAMPLE_ALLWORLD_HTML, {
            status: 200,
            headers: { 'Last-Modified': 'Fri, 04 Dec 2026 08:00:00 GMT' },
          });
        }
        if (mode === '304') {
          return new Response(null, { status: 304 });
        }
        throw new Error('EGD unreachable');
      }) as typeof fetch;

      const prevUa = process.env.NIGIRI_EGD_USER_AGENT;
      delete process.env.NIGIRI_EGD_USER_AGENT;
      try {
        const r1 = await refreshEgdMirror(db, { fetchImpl: fakeFetch });
        expect(r1.status).toBe('updated');
        expect(r1.playerCount).toBe(6);
        expect(seenHeaders[0]!['If-Modified-Since']).toBeUndefined();
        expect(seenHeaders[0]!['User-Agent']).toBe(DEFAULT_EGD_USER_AGENT);

        // Second call sends custom User-Agent when NIGIRI_EGD_USER_AGENT is set, plus If-Modified-Since
        process.env.NIGIRI_EGD_USER_AGENT = 'CustomClub-Nigiri/1.0 (+https://club.example.org)';
        mode = '304';
        const r2 = await refreshEgdMirror(db, { fetchImpl: fakeFetch });
        expect(r2.status).toBe('not_modified');
        expect(r2.playerCount).toBe(6);
        expect(seenHeaders[1]!['If-Modified-Since']).toBe('Fri, 04 Dec 2026 08:00:00 GMT');
        expect(seenHeaders[1]!['User-Agent']).toBe(
          'CustomClub-Nigiri/1.0 (+https://club.example.org)',
        );
      } finally {
        if (prevUa === undefined) delete process.env.NIGIRI_EGD_USER_AGENT;
        else process.env.NIGIRI_EGD_USER_AGENT = prevUa;
      }

      // Third call fails network -> keeps cached rows intact & records error
      mode = 'fail';
      const r3 = await refreshEgdMirror(db, { fetchImpl: fakeFetch });
      expect(r3.status).toBe('error');
      expect(r3.playerCount).toBe(6);
      expect(getEgdStatus(db).lastError).toContain('EGD unreachable');
      expect(searchEgdPlayers(db, 'Mueller').length).toBe(1);

      // Fresh mirror (<24h) does not trigger background refresh; >24h stale does
      expect(maybeTriggerEgdRefresh(db, { fetchImpl: fakeFetch, nowMs: Date.now() })).toBeNull();
      mode = '304';
      const triggered = maybeTriggerEgdRefresh(db, {
        fetchImpl: fakeFetch,
        nowMs: Date.now() + EGD_REFRESH_INTERVAL_MS + 60_000,
      });
      expect(triggered).not.toBeNull();
      const bgRes = await triggered!;
      expect(bgRes.status).toBe('not_modified');
    } finally {
      db.close();
    }
  });

  test('fast indexed search (<20ms on 10,000 EGD rows) and automatic matching', () => {
    const db = openDatabase(':memory:');
    try {
      const bulk: EgdPlayerRecord[] = [];
      for (let i = 0; i < 10_000; i++) {
        bulk.push({
          pin: String(20_000_000 + i),
          lastName: `Player${i}`,
          firstName: `First${i % 200}`,
          country: i % 2 === 0 ? 'DE' : 'FR',
          club: i % 3 === 0 ? 'Chem' : 'Berl',
          grade: '1k',
          rank: -1,
          gor: 1500 + (i % 900),
          lastAppearance: 'T261101A',
        });
      }
      bulk.push(
        {
          pin: '10000001',
          lastName: 'Müller',
          firstName: 'Hans',
          country: 'DE',
          club: 'Chem',
          grade: '3d',
          rank: 2,
          gor: 2280,
          lastAppearance: 'T261128B',
        },
        {
          pin: '10009999',
          lastName: 'Müller',
          firstName: 'Hans',
          country: 'AT',
          club: 'Wien',
          grade: '5k',
          rank: -5,
          gor: 1610,
          lastAppearance: 'T261128B',
        },
      );
      replaceEgdPlayers(db, bulk);

      const t0 = performance.now();
      const byName = searchEgdPlayers(db, 'muller ha', 10);
      const byReversed = searchEgdPlayers(db, 'hans mul', 10);
      const byPin = searchEgdPlayers(db, '100000', 10);
      const elapsed = performance.now() - t0;

      expect(byName.length).toBe(2);
      expect(byName[0]!.pin).toBe('10000001'); // highest GoR first
      expect(byReversed.length).toBe(2);
      expect(byPin.length).toBe(1);
      expect(elapsed).toBeLessThan(20);

      // Disambiguates duplicate name using country
      const matched = matchEgdPlayer(db, {
        lastName: 'Müller',
        firstName: 'Hans',
        country: 'DE',
      });
      expect(matched?.pin).toBe('10000001');

      // Contradictory country does not false-match
      const mismatchCo = matchEgdPlayer(db, {
        lastName: 'Müller',
        firstName: 'Hans',
        country: 'FR',
      });
      expect(mismatchCo).toBeNull();

      // Explicit unknown PIN does not fall through to name matching
      const unknownPin = matchEgdPlayer(db, {
        egdPin: '99999999',
        lastName: 'Müller',
        firstName: 'Hans',
        country: 'DE',
      });
      expect(unknownPin).toBeNull();
    } finally {
      db.close();
    }
  });
});
