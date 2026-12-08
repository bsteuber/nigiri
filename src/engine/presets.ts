import type { PresetId, TournamentConfig } from './types.ts';

export const DEFAULT_BASE_CRITERIA = {
  nx1: 0.5,
  dupWeight: 5e14,
  randomWeight: 0,
  deterministic: true,
  colorBalanceWeight: 1e3,
  unwantedPenalty: 5e11,
};

export function createTournamentConfig(
  preset: PresetId,
  overrides: Partial<TournamentConfig> = {},
): TournamentConfig {
  const baseCommon: Omit<
    TournamentConfig,
    'system' | 'macmahon' | 'main' | 'secondary' | 'geo' | 'handicap' | 'placementCriteria' | 'pairingPlacementCriteria'
  > = {
    name: 'New Go Tournament',
    location: '',
    country: 'DE',
    startDate: new Date().toISOString().slice(0, 10),
    endDate: new Date().toISOString().slice(0, 10),
    online: false,
    totalRounds: 5,
    timeSystem: {
      type: 'fischer',
      mainTimeSeconds: 2700,
      incrementSeconds: 15,
    },
    base: { ...DEFAULT_BASE_CRITERIA },
    useDeclaredRank: true,
  };

  let presetConfig: TournamentConfig;

  if (preset === 'classic-macmahon') {
    presetConfig = {
      ...baseCommon,
      system: 'macmahon',
      macmahon: {
        mmFloor: -30, // 30k
        mmBar: -1, // 1k (auto-computed before Round 1 when autoBar is true)
        autoBar: true,
        supergroupEnabled: false,
      },
      main: {
        scoreWeight: 1e11,
        drawUpDownWeight: 1e8,
        compensateDrawUpDown: true,
        drawUpDownUpperMode: 'middle',
        drawUpDownLowerMode: 'middle',
        seedingWeight: 5e6,
        lastRoundForSeedSystem1: 2,
        seedSystem1: 'split_and_random',
        seedSystem2: 'split_and_slip',
        additionalPlacementCritSystem1: 'RATING',
        additionalPlacementCritSystem2: 'NONE',
        mmsValueAbsent: 0.5,
        nbwValueAbsent: 0,
        roundDownScore: false, // preserve 0.5 for absent rounds in MMS (Classic German walllist)
        sosValueAbsentUseBase: true,
      },
      secondary: {
        barThresholdActive: true,
        rankSecThreshold: 0, // 1d
        nbWinsThresholdActive: false,
      },
      geo: {
        avoidSameGeo: 1e11,
        preferMMSDiffRatherThanSameCountry: 1,
        preferMMSDiffRatherThanSameClub: 3,
        mainClubAdjustment: false,
        mainClubDetectionThreshold: 0.4,
        avoidSameFamily: true,
      },
      handicap: {
        useMMS: true,
        rankThreshold: -1, // below bar
        correction: 2, // standard German -2 handicap reduction below bar
        ceiling: 9,
        evenKomi: 6.5,
        handicapKomi: 0.5,
      },
      placementCriteria: ['SCOREX', 'SOSM', 'SOSOSM'],
      pairingPlacementCriteria: ['MMS', 'SOSM', 'SOSOSM'],
    };
  } else if (preset === 'egf-macmahon') {
    presetConfig = {
      ...baseCommon,
      system: 'macmahon',
      macmahon: {
        mmFloor: -30, // 30k
        mmBar: 0, // 1d (auto-computed before Round 1 when autoBar is true)
        autoBar: true,
        supergroupEnabled: false,
      },
      main: {
        scoreWeight: 1e11,
        drawUpDownWeight: 1e8,
        compensateDrawUpDown: true,
        drawUpDownUpperMode: 'middle',
        drawUpDownLowerMode: 'middle',
        seedingWeight: 5e6,
        lastRoundForSeedSystem1: 2,
        seedSystem1: 'split_and_random',
        seedSystem2: 'split_and_slip',
        additionalPlacementCritSystem1: 'RATING',
        additionalPlacementCritSystem2: 'NONE',
        mmsValueAbsent: 0.5,
        nbwValueAbsent: 0,
        roundDownScore: true,
        sosValueAbsentUseBase: true,
      },
      secondary: {
        barThresholdActive: true,
        rankSecThreshold: 0, // 1d
        nbWinsThresholdActive: false,
      },
      geo: {
        avoidSameGeo: 1e11,
        preferMMSDiffRatherThanSameCountry: 1,
        preferMMSDiffRatherThanSameClub: 3,
        mainClubAdjustment: false,
        mainClubDetectionThreshold: 0.4,
        avoidSameFamily: true,
      },
      handicap: {
        useMMS: true,
        rankThreshold: 0, // 1d
        correction: 1,
        ceiling: 9,
        evenKomi: 6.5,
        handicapKomi: 0.5,
      },
      placementCriteria: ['MMS', 'EGFDC', 'SOSMM1', 'RATING', 'LOTTERY'],
      pairingPlacementCriteria: ['MMS', 'SOSM', 'RATING'],
    };
  } else {
    // swiss (German Swiss / DGoB championship rules: 2× Cross then Fold)
    presetConfig = {
      ...baseCommon,
      system: 'swiss',
      macmahon: {
        mmFloor: -30,
        mmBar: 0,
        autoBar: false,
        supergroupEnabled: false,
      },
      main: {
        scoreWeight: 1e11,
        drawUpDownWeight: 1e8,
        compensateDrawUpDown: true,
        drawUpDownUpperMode: 'top',
        drawUpDownLowerMode: 'bottom',
        drawUpDownUpperModeSystem1: 'middle',
        drawUpDownLowerModeSystem1: 'middle',
        seedingWeight: 5e6,
        lastRoundForSeedSystem1: 2,
        seedSystem1: 'split_and_slip',
        seedSystem2: 'split_and_fold',
        seedSystem1ByMainScoreOnly: true,
        additionalPlacementCritSystem1: 'PREV',
        additionalPlacementCritSystem2: 'PREV',
        mmsValueAbsent: 0,
        nbwValueAbsent: 0,
        roundDownScore: false,
        sosValueAbsentUseBase: true,
      },
      secondary: {
        barThresholdActive: true,
        rankSecThreshold: -30,
        nbWinsThresholdActive: true,
      },
      geo: {
        avoidSameGeo: 0,
        preferMMSDiffRatherThanSameCountry: 0,
        preferMMSDiffRatherThanSameClub: 0,
        mainClubAdjustment: false,
        mainClubDetectionThreshold: 0.4,
        avoidSameFamily: false,
      },
      handicap: {
        useMMS: false,
        rankThreshold: -30,
        correction: 0,
        ceiling: 0,
        evenKomi: 6.5,
        handicapKomi: 0.5,
      },
      placementCriteria: ['NBW', 'SOSW', 'SOSOSW'],
    };
  }

  const explicitBarOverride =
    overrides.macmahon?.mmBar !== undefined && overrides.macmahon?.autoBar === undefined;

  return {
    ...presetConfig,
    ...overrides,
    timeSystem: { ...presetConfig.timeSystem, ...overrides.timeSystem },
    macmahon: {
      ...presetConfig.macmahon,
      ...overrides.macmahon,
      ...(explicitBarOverride ? { autoBar: false } : {}),
    },
    base: { ...presetConfig.base, ...overrides.base },
    main: { ...presetConfig.main, ...overrides.main },
    secondary: { ...presetConfig.secondary, ...overrides.secondary },
    geo: { ...presetConfig.geo, ...overrides.geo },
    handicap: { ...presetConfig.handicap, ...overrides.handicap },
  };
}
