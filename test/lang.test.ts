import { describe, expect, test } from 'bun:test';
import { defaultLangForHost, detectLang, parseAcceptLanguage } from '../src/server/lang.ts';

describe('Language detection precedence', () => {
  test('parses Accept-Language by q-value priority', () => {
    expect(parseAcceptLanguage('de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7')).toBe('de');
    expect(parseAcceptLanguage('en-US,en;q=0.9,de;q=0.8')).toBe('en');
    expect(parseAcceptLanguage('fr-FR,fr;q=0.9,de;q=0.5')).toBe('de');
    expect(parseAcceptLanguage('fr-FR,fr;q=0.9,en;q=0.4,de;q=0.8')).toBe('de');
    expect(parseAcceptLanguage('en;q=0,de;q=0.7')).toBe('de');
    expect(parseAcceptLanguage('fr-FR,fr;q=0.9,ja;q=0.8')).toBeNull();
    expect(parseAcceptLanguage(null)).toBeNull();
  });

  test('falls back to hostname default only when no explicit or browser language matches', () => {
    expect(defaultLangForHost('turniere.example.de')).toBe('de');
    expect(defaultLangForHost('www.turniere.example.de:443')).toBe('de');
    expect(defaultLangForHost('tournaments.example.eu')).toBe('en');
    expect(defaultLangForHost('nigiri.example.com')).toBe('en');
  });

  test('enforces query > cookie > Accept-Language > hostname fallback', () => {
    // Browser Accept-Language wins over domain default (even on *.de or *.eu hosts)
    expect(
      detectLang({
        acceptLanguage: 'en-US,en;q=0.9',
        host: 'turniere.example.de',
      }),
    ).toBe('en');
    expect(
      detectLang({
        acceptLanguage: 'de-AT,de;q=0.9,en;q=0.7',
        host: 'tournaments.example.eu',
      }),
    ).toBe('de');

    // Non-de/en browser falls back to domain default
    expect(
      detectLang({
        acceptLanguage: 'pl-PL,pl;q=0.9',
        host: 'turniere.example.de',
      }),
    ).toBe('de');
    expect(
      detectLang({
        acceptLanguage: 'pl-PL,pl;q=0.9',
        host: 'tournaments.example.eu',
      }),
    ).toBe('en');

    // Cookie overrides Accept-Language and domain
    expect(
      detectLang({
        cookieLang: 'de',
        acceptLanguage: 'en-US,en;q=0.9',
        host: 'tournaments.example.eu',
      }),
    ).toBe('de');

    // Query param overrides everything
    expect(
      detectLang({
        queryLang: 'en',
        cookieLang: 'de',
        acceptLanguage: 'de-DE,de;q=0.9',
        host: 'turniere.example.de',
      }),
    ).toBe('en');
  });
});
