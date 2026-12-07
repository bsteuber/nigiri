import { describe, expect, test } from 'bun:test';
import { formatDateRange, formatScore } from '../src/lib/format.ts';

describe('formatScore', () => {
  test('formats integers without decimals in both locales', () => {
    expect(formatScore(0, 'de')).toBe('0');
    expect(formatScore(-0, 'de')).toBe('0');
    expect(formatScore(32, 'de')).toBe('32');
    expect(formatScore(32.0, 'en')).toBe('32');
  });

  test('formats fractional numbers with German comma and English dot', () => {
    expect(formatScore(59.5, 'de')).toBe('59,5');
    expect(formatScore(59.5, 'en')).toBe('59.5');
    expect(formatScore(120.25, 'de')).toBe('120,3');
    expect(formatScore(120.25, 'en')).toBe('120.3');
  });

  test('handles non-finite numbers gracefully', () => {
    expect(formatScore(Number.NaN, 'de')).toBe('—');
    expect(formatScore(Number.POSITIVE_INFINITY, 'en')).toBe('—');
  });
});

describe('formatDateRange', () => {
  test('formats single-day dates in DE and EN', () => {
    expect(formatDateRange('2027-02-20', '2027-02-20', 'de')).toBe('20.02.2027');
    expect(formatDateRange('2027-02-20', '', 'de')).toBe('20.02.2027');
    expect(formatDateRange('2027-02-20', '2027-02-20', 'en')).toBe('20 Feb 2027');
    expect(formatDateRange('2027-02-05', undefined, 'en')).toBe('5 Feb 2027');
  });

  test('formats same-month date ranges in DE and EN', () => {
    expect(formatDateRange('2027-02-20', '2027-02-21', 'de')).toBe('20.–21.02.2027');
    expect(formatDateRange('2027-02-20', '2027-02-21', 'en')).toBe('20–21 Feb 2027');
  });

  test('formats cross-month and cross-year date ranges', () => {
    expect(formatDateRange('2027-01-30', '2027-02-01', 'de')).toBe('30.01.–01.02.2027');
    expect(formatDateRange('2027-01-30', '2027-02-01', 'en')).toBe('30 Jan–1 Feb 2027');
    expect(formatDateRange('2026-12-31', '2027-01-02', 'de')).toBe('31.12.2026–02.01.2027');
    expect(formatDateRange('2026-12-31', '2027-01-02', 'en')).toBe('31 Dec 2026–2 Jan 2027');
  });

  test('handles empty, end-only, or non-ISO dates safely', () => {
    expect(formatDateRange('', '', 'de')).toBe('');
    expect(formatDateRange('', '2027-02-21', 'de')).toBe('21.02.2027');
    expect(formatDateRange('', '2027-02-21', 'en')).toBe('21 Feb 2027');
    expect(formatDateRange('', 'Feb 2027', 'en')).toBe('Feb 2027');
    expect(formatDateRange('Feb 2027', '', 'en')).toBe('Feb 2027');
    expect(formatDateRange('2027-02-30', '', 'de')).toBe('2027-02-30');
  });
});
