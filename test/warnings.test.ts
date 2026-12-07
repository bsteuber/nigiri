import { describe, expect, test } from 'bun:test';
import type { PairingWarning } from '../src/engine/types.ts';
import {
  findRematchWarningsByGame,
  formatPairingWarning,
  formatRematchChip,
  formatRematchTooltip,
  reconcileRoundWarnings,
} from '../src/lib/warnings.ts';

const playerMap = new Map([
  ['p1', { lastName: 'Keller', firstName: 'Anna' }],
  ['p2', { lastName: 'Weber', firstName: 'Jonas' }],
  ['p3', { lastName: 'Novak', firstName: 'Mila' }],
]);

const RAW_CODES = [
  'REMATCH',
  'FORBIDDEN_BROKEN',
  'UNWANTED_PAIRED',
  'DOUBLE_BYE',
  'LARGE_SCORE_GAP',
];

describe('pairing warning formatting & rematch matching', () => {
  test('treats REMATCH as danger severity and formats clean EN/DE labels with no raw uppercase codes', () => {
    const warnings: PairingWarning[] = [
      {
        code: 'REMATCH',
        message: 'Rematch between Keller Anna and Weber Jonas (already played in Round 1)',
        playerIds: ['p1', 'p2'],
        table: 2,
        previousRounds: [1],
      },
      {
        code: 'FORBIDDEN_BROKEN',
        message: 'Forbidden pairing forced between Keller Anna and Weber Jonas',
        playerIds: ['p1', 'p2'],
        table: 2,
      },
      {
        code: 'UNWANTED_PAIRED',
        message: 'Unwanted pairing between Keller Anna and Weber Jonas',
        playerIds: ['p1', 'p2'],
        table: 2,
      },
      {
        code: 'DOUBLE_BYE',
        message: 'Novak Mila received more than one bye',
        playerIds: ['p3'],
        table: 0,
      },
      {
        code: 'LARGE_SCORE_GAP',
        message: 'Score gap of 4 between Keller Anna and Weber Jonas',
        playerIds: ['p1', 'p2'],
        table: 3,
        scoreGap: 4,
      },
    ];

    for (const lang of ['en', 'de'] as const) {
      for (const w of warnings) {
        const formatted = formatPairingWarning(w, lang, { playerMap });
        expect(formatted.severity).toBe(w.code === 'REMATCH' ? 'danger' : 'warn');
        const combined = [
          formatted.label,
          formatted.boardLabel ?? '',
          formatted.playersText ?? '',
          formatted.detail,
        ].join(' ');
        for (const raw of RAW_CODES) {
          expect(combined).not.toContain(raw);
        }
      }
    }

    const enRematch = formatPairingWarning(warnings[0]!, 'en', { playerMap });
    expect(enRematch.boardLabel).toBe('Board 2');
    expect(enRematch.playersText).toBe('Keller Anna vs. Weber Jonas');
    expect(enRematch.detail).toBe('already played in Round 1');

    const deRematch = formatPairingWarning(warnings[0]!, 'de', { playerMap });
    expect(deRematch.boardLabel).toBe('Brett 2');
    expect(deRematch.playersText).toBe('Keller Anna gegen Weber Jonas');
    expect(deRematch.detail).toBe('bereits in Runde 1 gespielt');

    const deGap = formatPairingWarning(warnings[4]!, 'de', { playerMap });
    expect(deGap.label).toBe('Punktabstand');
    expect(deGap.detail).toBe('4 Punkte Abstand');
  });

  test('infers board number, prior rounds, and score gap for legacy stored warnings', () => {
    const legacyRematch: PairingWarning = {
      code: 'REMATCH',
      message: 'Rematch between Keller Anna and Weber Jonas',
      playerIds: ['p1', 'p2'],
    };
    const legacyGap: PairingWarning = {
      code: 'LARGE_SCORE_GAP',
      message: 'Score gap of 3 between Keller Anna and Weber Jonas',
      playerIds: ['p1', 'p2'],
    };

    const roundGames = [{ id: 'g1', table: 5, whiteId: 'p2', blackId: 'p1' }];
    const priorRounds = [
      { roundNumber: 1, games: [{ whiteId: 'p1', blackId: 'p2' }] },
      { roundNumber: 3, games: [{ whiteId: 'p2', blackId: 'p1' }] },
    ];

    const formattedRematch = formatPairingWarning(legacyRematch, 'en', {
      playerMap,
      roundGames,
      priorRounds,
    });
    expect(formattedRematch.boardLabel).toBe('Board 5');
    expect(formattedRematch.previousRounds).toEqual([1, 3]);
    expect(formattedRematch.detail).toBe('already played in Rounds 1, 3');

    const formattedGap = formatPairingWarning(legacyGap, 'en', {
      playerMap,
      roundGames,
    });
    expect(formattedGap.boardLabel).toBe('Board 5');
    expect(formattedGap.detail).toBe('3-point score gap');

    const byGame = findRematchWarningsByGame(
      { roundNumber: 4, games: roundGames, warnings: [legacyRematch] },
      priorRounds,
    );
    expect(byGame.get('g1')?.previousRounds).toEqual([1, 3]);
    expect(formatRematchChip([1, 3], 'en')).toBe('Rematch · R1,3');
    expect(formatRematchChip([1], 'de')).toBe('Wiederh. · R1');
    expect(formatRematchTooltip([1], 'de')).toBe(
      'Wiederholungspaarung — bereits in Runde 1 gespielt',
    );
  });

  test('reconciles missing and obsolete REMATCH warnings on legacy rounds', () => {
    const priorRounds = [
      {
        roundNumber: 1,
        games: [
          { whiteId: 'p1', blackId: 'p2' },
          { whiteId: 'p3', blackId: 'p4' },
        ],
      },
    ];

    // Legacy round with empty stored warnings despite p1 vs p2 repeating Round 1
    const missingStored = {
      roundNumber: 2,
      games: [
        { id: 'g1', table: 1, whiteId: 'p2', blackId: 'p1' },
        { id: 'g2', table: 2, whiteId: 'p3', blackId: 'p5' },
      ],
      warnings: [] as PairingWarning[],
    };
    const reconciledMissing = reconcileRoundWarnings(missingStored, priorRounds);
    expect(reconciledMissing).toHaveLength(1);
    expect(reconciledMissing[0]!.code).toBe('REMATCH');
    expect(reconciledMissing[0]!.table).toBe(1);
    expect(reconciledMissing[0]!.previousRounds).toEqual([1]);
    expect(findRematchWarningsByGame(missingStored, priorRounds).get('g1')?.previousRounds).toEqual([
      1,
    ]);

    // Legacy round with an obsolete stored REMATCH after a pre-upgrade swap resolved it
    const obsoleteStored = {
      roundNumber: 2,
      games: [
        { id: 'g1', table: 1, whiteId: 'p1', blackId: 'p3' },
        { id: 'g2', table: 2, whiteId: 'p2', blackId: 'p4' },
      ],
      warnings: [
        {
          code: 'REMATCH' as const,
          message: 'Rematch between Keller Anna and Weber Jonas',
          playerIds: ['p1', 'p2'],
        },
        {
          code: 'LARGE_SCORE_GAP' as const,
          message: 'Score gap of 3 between Keller Anna and Novak Mila',
          playerIds: ['p1', 'p3'],
          table: 1,
          scoreGap: 3,
        },
      ],
    };
    const reconciledObsolete = reconcileRoundWarnings(obsoleteStored, priorRounds);
    expect(reconciledObsolete.filter((w) => w.code === 'REMATCH')).toHaveLength(0);
    expect(reconciledObsolete.filter((w) => w.code === 'LARGE_SCORE_GAP')).toHaveLength(1);
    expect(findRematchWarningsByGame(obsoleteStored, priorRounds).size).toBe(0);
  });

  test('keeps forbidden-pair wording neutral and localizes details in DE even if players are absent', () => {
    const emptyPlayers = new Map<string, { firstName: string; lastName: string }>();

    const forbiddenDe = formatPairingWarning(
      {
        code: 'FORBIDDEN_BROKEN',
        message: 'Forbidden pairing forced between Deleted A and Deleted B',
        playerIds: ['x1', 'x2'],
        table: 2,
      },
      'de',
      { playerMap: emptyPlayers },
    );
    expect(forbiddenDe.playersText).toBeNull();
    expect(forbiddenDe.detail).toBe('Diese Paarung ist als verboten markiert');
    expect(forbiddenDe.detail).not.toContain('Forbidden');

    const forbiddenEn = formatPairingWarning(
      {
        code: 'FORBIDDEN_BROKEN',
        message: 'Forbidden pairing between Keller Anna and Weber Jonas',
        playerIds: ['p1', 'p2'],
        table: 2,
      },
      'en',
      { playerMap },
    );
    expect(forbiddenEn.detail).toBe('marked as a forbidden pair');

    const missingRematchDe = formatPairingWarning(
      {
        code: 'REMATCH',
        message: 'Rematch between Deleted A and Deleted B',
        playerIds: ['x1', 'x2'],
        previousRounds: [1],
      },
      'de',
      { playerMap: emptyPlayers },
    );
    expect(missingRematchDe.detail).toBe('Bereits in Runde 1 gespielt');

    const missingGapDe = formatPairingWarning(
      {
        code: 'LARGE_SCORE_GAP',
        message: 'Score gap of 3 between Deleted A and Deleted B',
        playerIds: ['x1', 'x2'],
        scoreGap: 3,
      },
      'de',
      { playerMap: emptyPlayers },
    );
    expect(missingGapDe.detail).toBe('3 Punkte Abstand');
  });
});
