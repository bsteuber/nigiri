import { describe, expect, test } from 'bun:test';
import type { PairingWarning } from '../src/engine/types.ts';
import {
  findIncompletePublishedRounds,
  findRematchWarningsByGame,
  formatIncompletePriorPromptTitle,
  formatPairingWarning,
  formatRematchChip,
  formatRematchTooltip,
  isHighSeverityWarningCode,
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
  'INCOMPLETE_PRIOR_ROUND',
  'LARGE_SCORE_GAP',
];

describe('pairing warning formatting & rematch matching', () => {
  test('classifies REMATCH, FORBIDDEN_BROKEN, and DOUBLE_BYE as danger and formats clean EN/DE labels with no raw uppercase codes', () => {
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
        message: 'Forbidden pairing between Keller Anna and Weber Jonas',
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
        code: 'UNWANTED_PAIRED',
        message: 'Unwanted pairing between Keller Anna and Weber Jonas',
        playerIds: ['p1', 'p2'],
        table: 2,
      },
      {
        code: 'INCOMPLETE_PRIOR_ROUND',
        message: 'Paired with unrecorded results in Round 2 (2) (counted as 0 points)',
        playerIds: [],
        incompleteRounds: [{ roundNumber: 2, openCount: 2, tables: [4, 9] }],
      },
    ];

    for (const lang of ['en', 'de'] as const) {
      for (const w of warnings) {
        const formatted = formatPairingWarning(w, lang, { playerMap });
        const expectedSeverity = isHighSeverityWarningCode(w.code) ? 'danger' : 'warn';
        expect(formatted.severity).toBe(expectedSeverity);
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

    expect(formatPairingWarning(warnings[0]!, 'en', { playerMap }).severity).toBe('danger');
    expect(formatPairingWarning(warnings[1]!, 'en', { playerMap }).severity).toBe('danger');
    expect(formatPairingWarning(warnings[2]!, 'en', { playerMap }).severity).toBe('danger');
    expect(formatPairingWarning(warnings[3]!, 'en', { playerMap }).severity).toBe('warn');
    expect(formatPairingWarning(warnings[4]!, 'en', { playerMap }).severity).toBe('warn');

    const enRematch = formatPairingWarning(warnings[0]!, 'en', { playerMap });
    expect(enRematch.boardLabel).toBe('Board 2');
    expect(enRematch.playersText).toBe('Keller Anna vs. Weber Jonas');
    expect(enRematch.detail).toBe('already played in Round 1');

    const deRematch = formatPairingWarning(warnings[0]!, 'de', { playerMap });
    expect(deRematch.boardLabel).toBe('Brett 2');
    expect(deRematch.playersText).toBe('Keller Anna gegen Weber Jonas');
    expect(deRematch.detail).toBe('bereits in Runde 1 gespielt');

    const enIncomplete = formatPairingWarning(warnings[4]!, 'en', { playerMap });
    expect(enIncomplete.label).toBe('Missing results');
    expect(enIncomplete.boardLabel).toBeNull();
    expect(enIncomplete.playersText).toBeNull();
    expect(enIncomplete.detail).toBe(
      'Paired while Round 2 had 2 unrecorded results (Boards 4, 9) — counted as 0 pts; re-pair after entering them',
    );

    const deIncomplete = formatPairingWarning(warnings[4]!, 'de', { playerMap });
    expect(deIncomplete.label).toBe('Fehlende Ergebnisse');
    expect(deIncomplete.detail).toBe(
      'Ausgelost mit 2 offenen Ergebnissen in Runde 2 (Bretter 4, 9) — als 0 Pkt. gewertet; nach Eingabe neu auslosen',
    );
  });

  test('omits board list when >4 open games and formats multi-round incomplete warnings cleanly', () => {
    const manyBoards = formatPairingWarning(
      {
        code: 'INCOMPLETE_PRIOR_ROUND',
        message: 'Paired with unrecorded results in Round 1 (5) (counted as 0 points)',
        playerIds: [],
        incompleteRounds: [{ roundNumber: 1, openCount: 5, tables: [1, 2, 3, 4, 5] }],
      },
      'en',
      { playerMap },
    );
    expect(manyBoards.detail).toBe(
      'Paired while Round 1 had 5 unrecorded results — counted as 0 pts; re-pair after entering them',
    );

    const multiRoundEn = formatPairingWarning(
      {
        code: 'INCOMPLETE_PRIOR_ROUND',
        message: 'Paired with unrecorded results in Round 1 (1), Round 2 (2) (counted as 0 points)',
        playerIds: [],
        incompleteRounds: [
          { roundNumber: 1, openCount: 1, tables: [3] },
          { roundNumber: 2, openCount: 2, tables: [1, 4] },
        ],
      },
      'en',
      { playerMap },
    );
    expect(multiRoundEn.detail).toBe(
      'Paired while Round 1 (1) and Round 2 (2) had unrecorded results — counted as 0 pts; re-pair after entering them',
    );

    const multiRoundDe = formatPairingWarning(
      {
        code: 'INCOMPLETE_PRIOR_ROUND',
        message: 'Paired with unrecorded results in Round 1 (1), Round 2 (2) (counted as 0 points)',
        playerIds: [],
        incompleteRounds: [
          { roundNumber: 1, openCount: 1, tables: [3] },
          { roundNumber: 2, openCount: 2, tables: [1, 4] },
        ],
      },
      'de',
      { playerMap },
    );
    expect(multiRoundDe.detail).toBe(
      'Ausgelost mit offenen Ergebnissen in Runde 1 (1) und Runde 2 (2) — als 0 Pkt. gewertet; nach Eingabe neu auslosen',
    );
  });

  test('infers board number and prior rounds for legacy stored rematch warnings', () => {
    const legacyRematch: PairingWarning = {
      code: 'REMATCH',
      message: 'Rematch between Keller Anna and Weber Jonas',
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

  test('reconciles missing/obsolete REMATCH and DOUBLE_BYE (including imported rounds), strips retired LARGE_SCORE_GAP, and drops yellow warnings on published rounds', () => {
    const priorRounds = [
      {
        roundNumber: 1,
        games: [
          { whiteId: 'p1', blackId: 'p2' },
          { whiteId: 'p3', blackId: 'p4' },
          { whiteId: 'p5', blackId: null },
        ],
      },
    ];

    // Legacy or imported published round with empty stored warnings despite rematch + repeat bye
    const missingStored = {
      roundNumber: 2,
      status: 'published' as const,
      games: [
        { id: 'g1', table: 1, whiteId: 'p2', blackId: 'p1' },
        { id: 'g2', table: 2, whiteId: 'p3', blackId: 'p6' },
        { id: 'g3', table: 0, whiteId: 'p5', blackId: null },
      ],
      warnings: [] as PairingWarning[],
    };
    const reconciledMissing = reconcileRoundWarnings(missingStored, priorRounds);
    expect(reconciledMissing.map((w) => w.code)).toEqual(['REMATCH', 'DOUBLE_BYE']);
    expect(reconciledMissing[0]!.table).toBe(1);
    expect(reconciledMissing[0]!.previousRounds).toEqual([1]);
    expect(reconciledMissing[1]!.playerIds).toEqual(['p5']);
    expect(reconciledMissing[1]!.table).toBe(0);
    expect(findRematchWarningsByGame(missingStored, priorRounds).get('g1')?.previousRounds).toEqual([
      1,
    ]);

    // Legacy draft with obsolete REMATCH + obsolete DOUBLE_BYE + retired LARGE_SCORE_GAP + valid yellow/red warnings
    const legacyMixedWarnings = [
      {
        code: 'REMATCH' as const,
        message: 'Rematch between Keller Anna and Weber Jonas',
        playerIds: ['p1', 'p2'],
      },
      {
        code: 'LARGE_SCORE_GAP',
        message: 'Score gap of 3 between Keller Anna and Novak Mila',
        playerIds: ['p1', 'p3'],
        table: 1,
      },
      {
        code: 'FORBIDDEN_BROKEN' as const,
        message: 'Forbidden pairing between Keller Anna and Novak Mila',
        playerIds: ['p1', 'p3'],
        table: 1,
      },
      {
        code: 'DOUBLE_BYE' as const,
        message: 'Obsolete bye warning for Novak Mila',
        playerIds: ['p3'],
        table: 0,
      },
      {
        code: 'UNWANTED_PAIRED' as const,
        message: 'Unwanted pairing between Weber Jonas and Player 4',
        playerIds: ['p2', 'p4'],
        table: 2,
      },
      {
        code: 'INCOMPLETE_PRIOR_ROUND' as const,
        message: 'Paired with unrecorded results in Round 1 (1)',
        playerIds: [],
        incompleteRounds: [{ roundNumber: 1, openCount: 1, tables: [1] }],
      },
    ] as unknown as PairingWarning[];

    const draftGames = [
      { id: 'g1', table: 1, whiteId: 'p1', blackId: 'p3' },
      { id: 'g2', table: 2, whiteId: 'p2', blackId: 'p4' },
      { id: 'g3', table: 0, whiteId: 'p5', blackId: null },
    ];

    const reconciledDraft = reconcileRoundWarnings(
      { roundNumber: 2, status: 'draft', games: draftGames, warnings: legacyMixedWarnings },
      priorRounds,
    );
    expect(reconciledDraft.map((w) => w.code)).toEqual([
      'DOUBLE_BYE',
      'FORBIDDEN_BROKEN',
      'UNWANTED_PAIRED',
      'INCOMPLETE_PRIOR_ROUND',
    ]);
    // Reconciled DOUBLE_BYE reflects actual repeat-bye player p5, not obsolete stored p3
    expect(reconciledDraft[0]!.playerIds).toEqual(['p5']);

    // Once published, yellow warnings drop while red warnings remain
    const reconciledPublished = reconcileRoundWarnings(
      { roundNumber: 2, status: 'published', games: draftGames, warnings: legacyMixedWarnings },
      priorRounds,
    );
    expect(reconciledPublished.map((w) => w.code)).toEqual(['DOUBLE_BYE', 'FORBIDDEN_BROKEN']);
    expect(
      findRematchWarningsByGame(
        { roundNumber: 2, status: 'published', games: draftGames, warnings: legacyMixedWarnings },
        priorRounds,
      ).size,
    ).toBe(0);
  });

  test('detects incomplete published rounds and formats up-front prompt titles in EN/DE', () => {
    const incomplete = findIncompletePublishedRounds([
      {
        roundNumber: 1,
        status: 'published',
        games: [
          { table: 1, blackId: 'p2', result: 'white' },
          { table: 0, blackId: null, result: 'white' },
        ],
      },
      {
        roundNumber: 2,
        status: 'published',
        games: [
          { table: 4, blackId: 'p2', result: 'unknown' },
          { table: 1, blackId: 'p4', result: 'unknown' },
          { table: 2, blackId: 'p6', result: 'black' },
        ],
      },
      {
        roundNumber: 3,
        status: 'draft',
        games: [{ table: 1, blackId: 'p2', result: 'unknown' }],
      },
    ]);

    expect(incomplete).toEqual([{ roundNumber: 2, openCount: 2, tables: [1, 4] }]);
    expect(formatIncompletePriorPromptTitle(incomplete, 'en')).toBe(
      'Round 2 still has 2 unrecorded results (Boards 1, 4)',
    );
    expect(formatIncompletePriorPromptTitle(incomplete, 'de')).toBe(
      'Runde 2 hat noch 2 offene Ergebnisse (Bretter 1, 4)',
    );

    const multi = [
      { roundNumber: 1, openCount: 1, tables: [2] },
      { roundNumber: 2, openCount: 3, tables: [1, 3, 5] },
    ];
    expect(formatIncompletePriorPromptTitle(multi, 'en')).toBe(
      'Unrecorded results in Round 1 (1) and Round 2 (3)',
    );
    expect(formatIncompletePriorPromptTitle(multi, 'de')).toBe(
      'Offene Ergebnisse in Runde 1 (1) und Runde 2 (3)',
    );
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
  });
});
