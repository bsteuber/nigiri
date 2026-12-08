export type PairingSystem = 'macmahon' | 'swiss';

export type PresetId = 'classic-macmahon' | 'egf-macmahon' | 'swiss';

export type RegistrationStatus = 'preliminary' | 'final';

export type GameResult =
  | 'unknown'
  | 'white'
  | 'black'
  | 'jigo'
  | 'both_win'
  | 'both_lose'
  | 'white_by_default'
  | 'black_by_default';

export type DrawUpDownMode = 'top' | 'middle' | 'bottom';

export type SeedMethod = 'split_and_slip' | 'split_and_fold' | 'split_and_random';

export type Criterion =
  | 'NONE'
  | 'RANK'
  | 'RATING'
  | 'NBW'
  | 'MMS'
  | 'SCOREX'
  | 'SOSW'
  | 'SOSWM1'
  | 'SOSWM2'
  | 'SOSOSW'
  | 'SODOSW'
  | 'CUSSW'
  | 'SOSM'
  | 'SOSMM1'
  | 'SOSMM2'
  | 'SOSOSM'
  | 'SODOSM'
  | 'CUSSM'
  | 'EGFDC'
  | 'PREV'
  | 'LOTTERY';

export type TimeSystemType = 'fischer' | 'japanese' | 'canadian' | 'sudden_death';

export interface TimeSystem {
  type: TimeSystemType;
  /** Main thinking time in seconds. */
  mainTimeSeconds: number;
  /** Fischer increment in seconds (when type === 'fischer'). */
  incrementSeconds?: number;
  /** Optional Fischer max time in seconds. */
  maxTimeSeconds?: number;
  /** Byoyomi period length in seconds (Japanese or Canadian). */
  byoyomiSeconds?: number;
  /** Number of Japanese byoyomi periods. */
  periods?: number;
  /** Number of stones per Canadian byoyomi period. */
  stones?: number;
}

export interface Player {
  id: string;
  lastName: string;
  firstName: string;
  /** Internal numeric rank: -30 = 30k, -1 = 1k, 0 = 1d, 8 = 9d, 9 = 1p .. 17 = 9p. */
  rank: number;
  /** Pre-tournament EGF GoR rating (e.g. 2100 for 1d). */
  rating: number;
  country: string;
  club: string;
  egdPin?: string;
  status: RegistrationStatus;
  /** Manual MacMahon starting score adjustment (e.g. +1 for Supergroup, -1 for handicap drop). */
  mmAdjust?: number;
  /** True if player is placed in the Supergroup (gets +1 above bar when enabled). */
  supergroup?: boolean;
  /**
   * 1-based round numbers this player participates in.
   * If omitted, the player participates in all rounds (1..totalRounds).
   */
  participatingRounds?: number[];
  /** Optional EGF "Previous Order" tie-breaker (1 = best). */
  previousOrder?: number;
}

export interface Game {
  id: string;
  round: number;
  /** 1-based table number; 0 for bye games. */
  table: number;
  /** Player ID of White (or the bye recipient when isBye === true). */
  whiteId: string;
  /** Player ID of Black, or null when isBye === true. */
  blackId: string | null;
  handicap: number;
  result: GameResult;
  /** +1 if white had higher main score, -1 if lower, 0 if equal (or bye). */
  drawnUpDown?: -1 | 0 | 1;
  /** True if this game is locked by the TD during re-pairing. */
  locked?: boolean;
}

export interface PairConstraint {
  playerA: string;
  playerB: string;
  kind: 'forbidden' | 'unwanted';
}

export interface BaseCriteriaConfig {
  /** Concavity curve parameter nx1 in [0, 1]. Default 0.5. */
  nx1: number;
  /** Weight for avoiding rematches (default 5e14). */
  dupWeight: number;
  /** Optional random jitter amplitude (0 = deterministic). */
  randomWeight: number;
  /** Deterministic hash-based randomness when true. */
  deterministic: boolean;
  /** Color balance weight on even games (default 1e3). */
  colorBalanceWeight: number;
  /** Soft penalty for unwanted pair constraints (default 5e11). */
  unwantedPenalty: number;
}

export interface MainCriteriaConfig {
  /** Weight for minimizing score group difference (default 1e11). */
  scoreWeight: number;
  /** Weight for directed draw-up/draw-down (default 1e8). */
  drawUpDownWeight: number;
  compensateDrawUpDown: boolean;
  drawUpDownUpperMode: DrawUpDownMode;
  drawUpDownLowerMode: DrawUpDownMode;
  /** Optional draw-up/down override for Seed System 1 (rounds <= lastRoundForSeedSystem1). */
  drawUpDownUpperModeSystem1?: DrawUpDownMode;
  drawUpDownLowerModeSystem1?: DrawUpDownMode;
  /** Weight for in-group seeding (default 5e6). */
  seedingWeight: number;
  lastRoundForSeedSystem1: number;
  seedSystem1: SeedMethod;
  seedSystem2: SeedMethod;
  /**
   * When true and no explicit `pairingPlacementCriteria` is configured, rounds in Seed System 1
   * order players by main score (`NBW`/`MMS`) followed directly by `additionalPlacementCritSystem1`
   * (so early-round SOS differences from byes/absences do not disturb seed-list order).
   */
  seedSystem1ByMainScoreOnly?: boolean;
  additionalPlacementCritSystem1: Criterion;
  additionalPlacementCritSystem2: Criterion;
  /** MacMahon points awarded per missed round (default 0.5). */
  mmsValueAbsent: number;
  /** Swiss NBW points awarded per missed round (default 0.0). */
  nbwValueAbsent: number;
  /** Round down fractional scores (e.g. floor(35.5) = 35) vs preserve half-points. */
  roundDownScore: boolean;
  /** Use mmBase for missed-round SOS (true) vs mmBase + round/2 (false). */
  sosValueAbsentUseBase: boolean;
}

export interface SecondaryCriteriaConfig {
  barThresholdActive: boolean;
  /** Internal numeric rank above which secondary geo criteria relax (0 = 1d). */
  rankSecThreshold: number;
  nbWinsThresholdActive: boolean;
}

export interface GeoCriteriaConfig {
  /** Maximum geo cost (1e11 for MacMahon, 0 for Swiss). */
  avoidSameGeo: number;
  preferMMSDiffRatherThanSameCountry: number;
  preferMMSDiffRatherThanSameClub: number;
  mainClubAdjustment: boolean;
  mainClubDetectionThreshold: number;
  avoidSameFamily: boolean;
}

export interface HandicapConfig {
  /** Compute handicap from current MMS (true) or rank (false). */
  useMMS: boolean;
  /** No handicap above this rank (0 = 1d, -1 = 1k, -30 = no handicap at all). */
  rankThreshold: number;
  /** Subtract this many stones from the rank/MMS difference (typically 1 or 2). */
  correction: number;
  /** Maximum handicap stones (0..9). */
  ceiling: number;
  /** Komi for even games (e.g. 6.5 or 7.5). */
  evenKomi: number;
  /** Komi for handicap games (typically 0.5). */
  handicapKomi: number;
}

export interface MacMahonConfig {
  /** Minimum starting rank floor (e.g. -30 = 30k). */
  mmFloor: number;
  /** Top group bar rank (e.g. 0 = 1d, -1 = 1k). Frozen here once Round 1 is generated when autoBar is true. */
  mmBar: number;
  /**
   * When true, automatically computes the top-group bar from confirmed players
   * until Round 1 is generated, then freezes the resolved `mmBar` on the tournament.
   */
  autoBar?: boolean;
  /** If true, players with supergroup === true receive +1 starting MMS above bar. */
  supergroupEnabled: boolean;
}

export interface TournamentConfig {
  name: string;
  location: string;
  country: string;
  startDate: string;
  endDate: string;
  online: boolean;
  totalRounds: number;
  system: PairingSystem;
  timeSystem: TimeSystem;
  macmahon: MacMahonConfig;
  base: BaseCriteriaConfig;
  main: MainCriteriaConfig;
  secondary: SecondaryCriteriaConfig;
  geo: GeoCriteriaConfig;
  handicap: HandicapConfig;
  /** Standings tie-break order. */
  placementCriteria: Criterion[];
  /** Optional separate tie-break order used when ordering players for pairing. */
  pairingPlacementCriteria?: Criterion[];
  /**
   * When true, uses player.rank directly for MacMahon base & handicap;
   * when false, uses rating-correlated effective rank.
   */
  useDeclaredRank: boolean;
  /**
   * Optional custom public URL (e.g., club tournament page embedding Nigiri)
   * encoded in printed sheet QR codes and share cards.
   */
  publicResultsUrl?: string;
}

export type EgfClass = 'A' | 'B' | 'C' | 'D' | 'X';

export type RoundCellOutcome = 'win' | 'loss' | 'draw' | 'open' | 'bye' | 'unplayed';

export interface RoundCell {
  round: number;
  outcome: RoundCellOutcome;
  forfeit: boolean;
  color: 'white' | 'black' | null;
  handicap: number;
  opponentId: string | null;
  /** 1-based standings row number (matches EGD roundResults numbering). */
  opponentPlace: number | null;
  opponentName: string | null;
  opponentRank: number | null;
  /** Per-game 2021 EGF GoR delta, or null if unrated / bye / forfeit / open / missing rating. */
  gorDelta: number | null;
}

export interface PlayerGorImpact {
  preRating: number;
  estimatedRating: number;
  totalDelta: number;
  ratedGames: number;
  egfClass: EgfClass;
}

export interface StandingEntry {
  place: number;
  player: Player;
  mmBase: number;
  nbw: number;
  wins: number;
  mms: number;
  scoreX: number;
  sosm: number;
  sosmm1: number;
  sosmm2: number;
  sososm: number;
  sodosm: number;
  cussm: number;
  sosw: number;
  soswm1: number;
  soswm2: number;
  sososw: number;
  sodosw: number;
  cussw: number;
  missedRounds: number;
  byeCount: number;
  colorBalance: number;
  drawnUp: number;
  drawnDown: number;
  /** Per-round summary strings (1..throughRound), e.g. "4+/b", "12-/w3", "0=", "0-". */
  roundResults: string[];
  /** Structured per-round cell data (1..throughRound) for web, embed, and print views. */
  roundCells: RoundCell[];
  /** Estimated 2021 EGF GoR impact (null when player has no pre-tournament GoR > 0 or class X). */
  gorImpact: PlayerGorImpact | null;
}

export interface IncompletePriorRoundInfo {
  roundNumber: number;
  openCount: number;
  /** Sorted 1-based board numbers of open games in this round. */
  tables?: number[];
}

export interface PairingWarning {
  code:
    | 'REMATCH'
    | 'FORBIDDEN_BROKEN'
    | 'UNWANTED_PAIRED'
    | 'DOUBLE_BYE'
    | 'INCOMPLETE_PRIOR_ROUND';
  message: string;
  playerIds: string[];
  /** Board number for paired games (1-based), or 0 for a bye. */
  table?: number;
  /** Earlier round number(s) in which these players already met (for REMATCH). */
  previousRounds?: number[];
  /** Earlier rounds with unrecorded results when this round was paired (for INCOMPLETE_PRIOR_ROUND). */
  incompleteRounds?: IncompletePriorRoundInfo[];
}

export interface PairRoundOptions {
  /** Pre-locked games for this round (players in locked games are excluded from matching). */
  lockedGames?: Game[];
  /** Optional TD-specified bye recipient for an odd field. */
  manualByePlayerId?: string;
  /** Optional forbidden/unwanted pair constraints. */
  constraints?: PairConstraint[];
  /** Optional seed for non-deterministic random noise. */
  randomSeed?: number;
  /**
   * Force dense complete-graph matching (disables automatic score-band pruning).
   * Fields with <= 150 active players always use the complete graph automatically.
   */
  forceExactDense?: boolean;
}

export interface PairRoundResult {
  round: number;
  games: Game[];
  byePlayerId: string | null;
  warnings: PairingWarning[];
  stats: {
    activePlayers: number;
    edgesConsidered: number;
    usedSparseBand: boolean;
    bandWideningPasses: number;
    matchingMs: number;
    totalMs: number;
    /** Scaled total matching weight (exact within IEEE-754 safe integer range). */
    totalWeight: number;
  };
}
