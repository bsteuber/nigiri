import { computeHandicap, handicapPseudoRank } from './handicap.ts';
import {
  solveMaxWeightMatching,
  type MatchingDuals,
  type WeightedEdge,
} from './mwpm.ts';
import { effectiveRank, MIN_RANK } from './rank.ts';
import {
  computeHistory,
  evalScalarCriterion,
  MMS_ZERO,
  pairKey,
  type TournamentHistory,
} from './scoring.ts';
import type {
  Criterion,
  DrawUpDownMode,
  Game,
  IncompletePriorRoundInfo,
  PairConstraint,
  PairRoundOptions,
  PairRoundResult,
  PairingWarning,
  Player,
  SeedMethod,
  StandingEntry,
  TournamentConfig,
} from './types.ts';

const COST_DIVISOR = 500;
const DENSE_EXACT_THRESHOLD = 150;
const FORBIDDEN_EDGE_WEIGHT = -1e12; // Scaled integer weight; strictly worse than rematch (0)
const SAFE_PRICING_DUAL_LIMIT = Math.floor(Number.MAX_SAFE_INTEGER / 8);
const PRICING_MAX_PER_VERTEX = 16;
const PRICING_MAX_PASSES = 12;

function normalizeClubKey(club: string | undefined): string | null {
  if (!club) return null;
  const key = club.trim().slice(0, 4).toUpperCase();
  if (!key || key === 'XXXX' || key === 'NOCB') return null;
  return key;
}

function fullName(p: Player): string {
  return `${p.lastName} ${p.firstName}`.trim();
}

/** Deterministic pseudo-random in [0, maxVal) from pair of players and round. */
function detRandom(maxVal: number, p1: Player, p2: Player, symmetric: boolean, round: number): number {
  if (maxVal <= 0) return 0;
  const a = p1.id;
  const b = p2.id;
  const str = symmetric ? (a < b ? `${a}|${b}|${round}` : `${b}|${a}|${round}`) : `${a}|${b}|${round}`;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return ((h >>> 0) / 4294967296) * maxVal;
}

function concavity(x: number, scale: number, nx1: number): number {
  const clamped = Math.max(0, Math.min(1, x));
  return scale * (1 - clamped) * (1 + nx1 * clamped);
}

function duddForGroup(mode: DrawUpDownMode, placeInGroup: number, groupSize: number, weight: number): number {
  if (groupSize <= 1) return 0;
  if (mode === 'top') {
    return (weight / 2) * ((groupSize - 1 - placeInGroup) / groupSize);
  }
  if (mode === 'bottom') {
    return (weight / 2) * (placeInGroup / groupSize);
  }
  return (weight / 2) * ((groupSize - 1 - Math.abs(2 * placeInGroup - groupSize + 1)) / groupSize);
}

interface PairingContext {
  round: number;
  config: TournamentConfig;
  history: TournamentHistory;
  entries: StandingEntry[]; // In pairingSort order
  groupOf: Float64Array;
  placeInGroup: Int32Array;
  groupSizeOf: Int32Array;
  /** Exact sorted member indices in `entries` per score group (safe even if groups are non-contiguous). */
  groupIndices: Map<number, number[]>;
  groupsCount: number;
  clubId: Int32Array;
  localClubId: number;
  countryId: Int32Array;
  lastNameId: Int32Array;
  metSecondary: Uint8Array;
  handicapCappedRank: Float64Array;
  handicapCorrectionMax: number;
  colorBalance: Int32Array;
  drawnUp: Int32Array;
  drawnDown: Int32Array;
  duddUnit: number;
  duddUpperPos: Float64Array;
  duddLowerPos: Float64Array;
  geoCountryFactor: number;
  geoFamilyPenalty: number;
  seedMethod: SeedMethod;
  playedAdj: Int32Array[];
  forbiddenAdj: Array<Set<number> | null> | null;
  unwantedAdj: Array<Set<number> | null> | null;
  randomSeed: number;
  /** Precomputed FNV-1a components for zero-allocation, bit-identical symmetric `detRandom`. */
  idLexOrder: Int32Array;
  idPrefixHash: Uint32Array;
  idSuffixCodes: Uint16Array[];
  idSaltedSuffixCodes: Uint16Array[] | null;
}

function detRandomFast(
  ctx: PairingContext,
  i: number,
  j: number,
  maxVal: number,
  salted: boolean,
): number {
  if (maxVal <= 0) return 0;
  const first = ctx.idLexOrder[i]! < ctx.idLexOrder[j]! ? i : j;
  const second = first === i ? j : i;
  let h = ctx.idPrefixHash[first]!;
  const codes = salted ? ctx.idSaltedSuffixCodes![second]! : ctx.idSuffixCodes[second]!;
  for (let k = 0; k < codes.length; k++) {
    h ^= codes[k]!;
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return ((h >>> 0) / 4294967296) * maxVal;
}

function resolveDuddModes(
  config: TournamentConfig,
  round: number,
): { upper: DrawUpDownMode; lower: DrawUpDownMode } {
  const useSystem1 = round <= config.main.lastRoundForSeedSystem1;
  return {
    upper: useSystem1
      ? (config.main.drawUpDownUpperModeSystem1 ?? config.main.drawUpDownUpperMode)
      : config.main.drawUpDownUpperMode,
    lower: useSystem1
      ? (config.main.drawUpDownLowerModeSystem1 ?? config.main.drawUpDownLowerMode)
      : config.main.drawUpDownLowerMode,
  };
}

function pairingCompare(
  a: StandingEntry,
  b: StandingEntry,
  criteria: ReadonlyArray<Criterion>,
  additionalCrit: Criterion,
  useDeclaredRank: boolean,
): number {
  for (const c of criteria) {
    if (c === 'NONE' || c === 'EGFDC') continue;
    const va = evalScalarCriterion(a, c, useDeclaredRank);
    const vb = evalScalarCriterion(b, c, useDeclaredRank);
    if (va !== vb) return vb - va;
  }
  if (additionalCrit !== 'NONE' && additionalCrit !== 'EGFDC') {
    const va = evalScalarCriterion(a, additionalCrit, useDeclaredRank);
    const vb = evalScalarCriterion(b, additionalCrit, useDeclaredRank);
    if (va !== vb) return vb - va;
    // When PREV is the seed criterion and players have no custom seed (or tie),
    // fall back to GoR rating before alphabetical name.
    if (additionalCrit === 'PREV') {
      const ra = evalScalarCriterion(a, 'RATING', useDeclaredRank);
      const rb = evalScalarCriterion(b, 'RATING', useDeclaredRank);
      if (ra !== rb) return rb - ra;
    }
  }
  const na = fullName(a.player);
  const nb = fullName(b.player);
  const cmp = na.localeCompare(nb);
  if (cmp !== 0) return cmp;
  return a.player.id.localeCompare(b.player.id);
}

function byeWeight(e: StandingEntry, config: TournamentConfig): number {
  const effRank = effectiveRank(e.player.rank, e.player.rating, config.useDeclaredRank);
  if (config.system === 'macmahon') {
    return 2 * e.mms + (effRank - MIN_RANK) * 0.001 + e.byeCount * 1000;
  }
  return effRank + 40 * e.nbw + e.byeCount * 10000;
}

/** Order bye candidates from most-preferred (lowest score / weakest seed) to least-preferred. */
function rankByeCandidates(
  entries: StandingEntry[],
  config: TournamentConfig,
  manualByePlayerId?: string,
): StandingEntry[] {
  if (manualByePlayerId) {
    const found = entries.find((e) => e.player.id === manualByePlayerId);
    if (found) return [found];
  }
  if (config.system === 'swiss') {
    return [...entries].sort((a, b) => {
      if (a.byeCount !== b.byeCount) return a.byeCount - b.byeCount;
      if (a.nbw !== b.nbw) return a.nbw - b.nbw;
      if (
        config.main.additionalPlacementCritSystem1 === 'PREV' ||
        config.main.additionalPlacementCritSystem2 === 'PREV'
      ) {
        const pa = evalScalarCriterion(a, 'PREV', config.useDeclaredRank);
        const pb = evalScalarCriterion(b, 'PREV', config.useDeclaredRank);
        // Lower PREV score = weaker seed (higher seed # or unseeded) -> preferred bye candidate
        if (pa !== pb) return pa - pb;
      }
      const ra = effectiveRank(a.player.rank, a.player.rating, config.useDeclaredRank);
      const rb = effectiveRank(b.player.rank, b.player.rating, config.useDeclaredRank);
      if (ra !== rb) return ra - rb;
      if (a.player.rating !== b.player.rating) return a.player.rating - b.player.rating;
      const cmp = fullName(b.player).localeCompare(fullName(a.player));
      return cmp !== 0 ? cmp : b.player.id.localeCompare(a.player.id);
    });
  }
  return [...entries].sort((a, b) => {
    const wa = byeWeight(a, config);
    const wb = byeWeight(b, config);
    if (wa !== wb) return wa - wb;
    // Match OpenGotha/Pairgoth deterministic tie-break (last in name order on exact <= tie)
    const cmp = fullName(b.player).localeCompare(fullName(a.player));
    return cmp !== 0 ? cmp : b.player.id.localeCompare(a.player.id);
  });
}

function playerMeetsSecondaryCriteria(e: StandingEntry, config: TournamentConfig): boolean {
  const nbw2Threshold = config.secondary.nbWinsThresholdActive
    ? config.totalRounds
    : 2 * config.totalRounds;
  if (2 * e.nbw >= nbw2Threshold) return true;
  if (config.system === 'macmahon') {
    if (config.secondary.barThresholdActive && e.mmBase >= config.macmahon.mmBar + MMS_ZERO) {
      return true;
    }
    if (e.mms >= config.secondary.rankSecThreshold + MMS_ZERO) {
      return true;
    }
  }
  return false;
}

function hasPlayedPair(ctx: PairingContext, i: number, j: number): boolean {
  const adj = ctx.playedAdj[i]!;
  for (let k = 0; k < adj.length; k++) {
    if (adj[k] === j) return true;
  }
  return false;
}

function isForbiddenPair(ctx: PairingContext, i: number, j: number): boolean {
  const adj = ctx.forbiddenAdj;
  if (adj === null) return false;
  const set = adj[i];
  return set !== null && set !== undefined && set.has(j);
}

function isUnwantedPair(ctx: PairingContext, i: number, j: number): boolean {
  const adj = ctx.unwantedAdj;
  if (adj === null) return false;
  const set = adj[i];
  return set !== null && set !== undefined && set.has(j);
}

function computeGeoCost(ctx: PairingContext, i: number, j: number): number {
  const {
    config,
    groupsCount,
    clubId,
    localClubId,
    countryId,
    lastNameId,
    metSecondary,
    geoCountryFactor,
    geoFamilyPenalty,
  } = ctx;
  const geoMaxCost = config.geo.avoidSameGeo;
  if (geoMaxCost <= 0 || groupsCount <= 0) return 0;

  const met = metSecondary[i]! + metSecondary[j]!;
  if (met === 2) return geoMaxCost;

  const clubFactor = config.geo.preferMMSDiffRatherThanSameClub;

  const countryRatio =
    geoCountryFactor > 0 && countryId[i]! !== countryId[j]!
      ? Math.min(geoCountryFactor / groupsCount, 1)
      : 0;

  const ck1 = clubId[i]!;
  const ck2 = clubId[j]!;
  const commonClub = ck1 !== -1 && ck1 === ck2;
  const hasLocal = localClubId !== -1;
  const bothStrangers = hasLocal && ck1 !== localClubId && ck2 !== localClubId;

  const ln1 = lastNameId[i]!;
  const sameFamily = config.geo.avoidSameFamily && ln1 !== -1 && ln1 === lastNameId[j]!;

  const effectiveCommonClub = sameFamily
    ? true
    : hasLocal && commonClub
      ? bothStrangers
      : commonClub;

  let clubRatio = 0;
  if (!effectiveCommonClub && clubFactor > 0) {
    const factor = bothStrangers ? 0.5 : 1.0;
    clubRatio = Math.min((factor * clubFactor * 1.2) / groupsCount, 1);
  }

  const mainPart = Math.max(countryRatio, clubRatio);
  const secPart = Math.min(countryRatio, clubRatio);
  let geoRatio = mainPart + secPart / 2;
  if (geoRatio > 0) {
    geoRatio += 0.5 / groupsCount;
  }

  const dbGeoCost = concavity(geoRatio, geoMaxCost, config.base.nx1);
  let geoNominalCost = config.main.scoreWeight - dbGeoCost;
  if (geoNominalCost > geoMaxCost) geoNominalCost = geoMaxCost;

  // Penalize same-surname pairings even when all players already share the same club
  if (sameFamily) {
    geoNominalCost -= geoFamilyPenalty;
  }

  if (met === 1) return 0.5 * (geoNominalCost + geoMaxCost);
  return geoNominalCost;
}

function computeRawPairCost(ctx: PairingContext, i: number, j: number): number {
  const {
    config,
    entries,
    groupOf,
    placeInGroup,
    groupSizeOf,
    groupsCount,
    round,
    handicapCappedRank,
    handicapCorrectionMax,
    colorBalance,
    drawnUp,
    drawnDown,
    duddUnit,
    duddUpperPos,
    duddLowerPos,
    seedMethod,
  } = ctx;

  let score = 1.0;

  // Base 1: Avoid rematches
  if (!hasPlayedPair(ctx, i, j)) {
    score += config.base.dupWeight;
  }

  // Unwanted soft constraint
  if (isUnwantedPair(ctx, i, j)) {
    score -= config.base.unwantedPenalty;
  }

  // Base 2: Random noise
  if (config.base.randomWeight > 0) {
    score += detRandomFast(ctx, i, j, config.base.randomWeight, !config.base.deterministic);
  }

  // Base 3: Color balance (even games only)
  if (config.base.colorBalanceWeight !== 0) {
    const isEven =
      config.handicap.ceiling <= 0 ||
      Math.abs(handicapCappedRank[i]! - handicapCappedRank[j]!) <= handicapCorrectionMax;
    if (isEven) {
      const wb1 = colorBalance[i]!;
      const wb2 = colorBalance[j]!;
      if (wb1 * wb2 < 0) {
        score += config.base.colorBalanceWeight;
      } else if ((wb1 === 0 && Math.abs(wb2) >= 2) || (wb2 === 0 && Math.abs(wb1) >= 2)) {
        score += config.base.colorBalanceWeight / 2;
      }
    }
  }

  // Main 1: Minimize score group difference
  const g1 = groupOf[i]!;
  const g2 = groupOf[j]!;
  if (groupsCount > 0) {
    const x = Math.abs(g1 - g2) / groupsCount;
    score += concavity(x, config.main.scoreWeight, config.base.nx1);
  }

  // Main 2: Directed Draw-up / Draw-down
  if (g1 !== g2) {
    const upperIdx = g1 > g2 ? i : j;
    const lowerIdx = g1 > g2 ? j : i;

    const uDown = drawnDown[upperIdx]!;
    const uUp = drawnUp[upperIdx]!;
    const lUp = drawnUp[lowerIdx]!;
    const lDown = drawnDown[lowerIdx]!;

    let scenario = 2;
    if (uDown > 0) scenario--;
    if (lUp > 0) scenario--;
    if (scenario !== 0 && uUp > 0 && uUp > uDown) scenario++;
    if (scenario !== 0 && lDown > 0 && lDown > lUp) scenario++;

    let duddScore = duddUpperPos[upperIdx]! + duddLowerPos[lowerIdx]!;

    if (scenario === 1) {
      duddScore += 1 * duddUnit;
    } else if (scenario === 2 || (scenario > 2 && !config.main.compensateDrawUpDown)) {
      duddScore += 2 * duddUnit;
    } else if (scenario === 3) {
      duddScore += 3 * duddUnit;
    } else if (scenario === 4) {
      duddScore += 4 * duddUnit;
    }
    score += Math.max(0, duddScore);
  }

  // Main 3: In-group seeding
  if (g1 === g2) {
    const cla1 = placeInGroup[i]!;
    const cla2 = placeInGroup[j]!;
    const groupSize = groupSizeOf[i]!;
    const maxSeed = config.main.seedingWeight;

    if (groupSize > 1) {
      if (seedMethod === 'split_and_slip') {
        const ratio = (2 * Math.abs(cla1 - cla2) - groupSize) / groupSize;
        score += Math.round(maxSeed - maxSeed * (ratio * ratio));
      } else if (seedMethod === 'split_and_fold') {
        const ratio = (cla1 + cla2 - (groupSize - 1)) / (groupSize - 1);
        score += Math.round(maxSeed - maxSeed * (ratio * ratio));
      } else {
        if (
          (2 * cla1 < groupSize && 2 * cla2 >= groupSize) ||
          (2 * cla1 >= groupSize && 2 * cla2 < groupSize)
        ) {
          const randRange = maxSeed * 0.2;
          score += Math.round(maxSeed - detRandomFast(ctx, i, j, randRange, false));
        }
      }
    }
  }

  // Secondary: Geographical avoidance
  score += computeGeoCost(ctx, i, j);

  return score;
}

function computeScaledPairWeight(ctx: PairingContext, i: number, j: number): number {
  return Math.round(computeRawPairCost(ctx, i, j) / COST_DIVISOR);
}

function chooseOrientation(
  ctx: PairingContext,
  e1: StandingEntry,
  e2: StandingEntry,
): { white: StandingEntry; black: StandingEntry; handicap: number } {
  const { config, history, round } = ctx;
  const hd12 = computeHandicap(
    e1.player,
    e2.player,
    e1.mms,
    e2.mms,
    config.system,
    config.handicap,
    config.useDeclaredRank,
    config.macmahon.mmBar,
  );
  const hd21 = computeHandicap(
    e2.player,
    e1.player,
    e2.mms,
    e1.mms,
    config.system,
    config.handicap,
    config.useDeclaredRank,
    config.macmahon.mmBar,
  );

  if (hd12 > 0 && hd21 === 0) {
    return { white: e1, black: e2, handicap: hd12 };
  }
  if (hd21 > 0 && hd12 === 0) {
    return { white: e2, black: e1, handicap: hd21 };
  }

  // Even game: EGF rematch color inversion first
  const prevWhite = history.lastMeetingWhite.get(pairKey(e1.player.id, e2.player.id));
  if (prevWhite === e1.player.id) {
    return { white: e2, black: e1, handicap: 0 };
  }
  if (prevWhite === e2.player.id) {
    return { white: e1, black: e2, handicap: 0 };
  }

  // Color balance: player with lower (white - black) takes White
  if (e1.colorBalance < e2.colorBalance) {
    return { white: e1, black: e2, handicap: 0 };
  }
  if (e2.colorBalance < e1.colorBalance) {
    return { white: e2, black: e1, handicap: 0 };
  }

  const flip = detRandom(1, e1.player, e2.player, false, round) < 0.5;
  return flip
    ? { white: e1, black: e2, handicap: 0 }
    : { white: e2, black: e1, handicap: 0 };
}

class ActiveEdgeSet {
  private readonly n: number;
  private readonly bits: Uint32Array | null;
  private readonly set: Set<number> | null;

  constructor(n: number) {
    this.n = n;
    if (n <= 8192) {
      this.bits = new Uint32Array(((n * n) >>> 5) + 1);
      this.set = null;
    } else {
      this.bits = null;
      this.set = new Set<number>();
    }
  }

  has(u: number, v: number): boolean {
    const a = u < v ? u : v;
    const b = u < v ? v : u;
    const idx = a * this.n + b;
    if (this.bits !== null) {
      return (this.bits[idx >>> 5]! & (1 << (idx & 31))) !== 0;
    }
    return this.set!.has(idx);
  }

  add(u: number, v: number): boolean {
    const a = u < v ? u : v;
    const b = u < v ? v : u;
    const idx = a * this.n + b;
    if (this.bits !== null) {
      const word = idx >>> 5;
      const mask = 1 << (idx & 31);
      if ((this.bits[word]! & mask) !== 0) return false;
      this.bits[word]! |= mask;
      return true;
    }
    if (this.set!.has(idx)) return false;
    this.set!.add(idx);
    return true;
  }
}

function buildSparseCandidateEdges(
  ctx: PairingContext,
  bandWindow: number,
  seedWindow: number,
  allowForbidden: boolean,
): { edges: WeightedEdge[]; active: ActiveEdgeSet } {
  const n = ctx.entries.length;
  const active = new ActiveEdgeSet(n);
  const edges: WeightedEdge[] = [];
  const method = ctx.seedMethod;

  const tryAdd = (a: number, b: number) => {
    if (a === b || a < 0 || b < 0 || a >= n || b >= n) return;
    const u = a < b ? a : b;
    const v = a < b ? b : a;
    if (!active.add(u, v)) return;

    if (isForbiddenPair(ctx, u, v)) {
      if (!allowForbidden) return;
      edges.push({ u, v, weight: FORBIDDEN_EDGE_WEIGHT });
      return;
    }
    edges.push({ u, v, weight: computeScaledPairWeight(ctx, u, v) });
  };

  for (let i = 0; i < n; i++) {
    // 1. Local sorted-order neighborhood (covers adjacent score groups, DUDD, club avoidance)
    const localEnd = Math.min(n - 1, i + bandWindow);
    for (let j = i + 1; j <= localEnd; j++) {
      tryAdd(i, j);
    }

    // 2. Seeding-aware targets inside the player's own score group (safe for non-contiguous groups)
    const g = ctx.groupOf[i]!;
    const members = ctx.groupIndices.get(g)!;
    const pos = ctx.placeInGroup[i]!;
    const G = members.length;

    if (G > 1) {
      // Also connect local neighbors within the same score group in case groups are non-contiguous
      const localGroupStart = Math.max(0, pos - Math.min(bandWindow, 16));
      const localGroupEnd = Math.min(G - 1, pos + Math.min(bandWindow, 16));
      for (let mPos = localGroupStart; mPos <= localGroupEnd; mPos++) {
        tryAdd(i, members[mPos]!);
      }

      if (G > bandWindow) {
        if (method === 'split_and_slip' || method === 'split_and_fold') {
          const centerPos =
            method === 'split_and_slip' ? (pos + Math.floor(G / 2)) % G : G - 1 - pos;
          const sStart = Math.max(0, centerPos - seedWindow);
          const sEnd = Math.min(G - 1, centerPos + seedWindow);
          for (let mPos = sStart; mPos <= sEnd; mPos++) {
            tryAdd(i, members[mPos]!);
          }
        } else {
          // split_and_random: pick the top-K highest-weight opposite-half partners directly
          // so Pass 1 duals start near global optimum (converging exact pricing in 1-2 passes).
          const isTop = 2 * pos < G;
          const oppStart = isTop ? Math.ceil(G / 2) : 0;
          const oppEnd = isTop ? G - 1 : Math.ceil(G / 2) - 1;
          const oppCount = oppEnd - oppStart + 1;
          if (oppCount <= seedWindow * 2) {
            for (let mPos = oppStart; mPos <= oppEnd; mPos++) {
              tryAdd(i, members[mPos]!);
            }
          } else {
            const topK = Math.min(seedWindow, oppCount);
            const bestTargets = new Int32Array(topK).fill(-1);
            const bestWeights = new Float64Array(topK).fill(-Infinity);
            let minSlot = 0;
            let minW = -Infinity;
            let filled = 0;
            for (let mPos = oppStart; mPos <= oppEnd; mPos++) {
              const cand = members[mPos]!;
              if (!allowForbidden && isForbiddenPair(ctx, i, cand)) continue;
              const w = computeScaledPairWeight(ctx, i, cand);
              if (filled < topK) {
                bestTargets[filled] = cand;
                bestWeights[filled] = w;
                if (filled === 0 || w < minW) {
                  minW = w;
                  minSlot = filled;
                }
                filled++;
              } else if (w > minW) {
                bestTargets[minSlot] = cand;
                bestWeights[minSlot] = w;
                minW = bestWeights[0]!;
                minSlot = 0;
                for (let s = 1; s < topK; s++) {
                  if (bestWeights[s]! < minW) {
                    minW = bestWeights[s]!;
                    minSlot = s;
                  }
                }
              }
            }
            for (let s = 0; s < filled; s++) {
              tryAdd(i, bestTargets[s]!);
            }
          }
        }
      }
    }
  }

  // 3. DUDD-aware cross-group targets between adjacent score groups.
  // Order candidates by float-compensation priority first (since scenario outweighs position by up to 4:1),
  // then by positional DUDD preference (top / bottom / middle).
  const duddModes = resolveDuddModes(ctx.config, ctx.round);
  const sortedGroups = Array.from(ctx.groupIndices.keys()).sort((a, b) => b - a);
  const orderByDudd = (members: number[], mode: DrawUpDownMode, isUpper: boolean): number[] => {
    let posOrdered: number[];
    if (mode === 'top') {
      posOrdered = members;
    } else if (mode === 'bottom') {
      posOrdered = [...members].reverse();
    } else {
      posOrdered = [];
      const mid = Math.floor((members.length - 1) / 2);
      posOrdered.push(members[mid]!);
      for (let offset = 1; posOrdered.length < members.length; offset++) {
        if (mid + offset < members.length) posOrdered.push(members[mid + offset]!);
        if (mid - offset >= 0) posOrdered.push(members[mid - offset]!);
      }
    }
    const tier0: number[] = [];
    const tier1: number[] = [];
    const tier2: number[] = [];
    const comp = ctx.config.main.compensateDrawUpDown;
    for (let i = 0; i < posOrdered.length; i++) {
      const idx = posOrdered[i]!;
      const up = ctx.drawnUp[idx]!;
      const down = ctx.drawnDown[idx]!;
      if (isUpper) {
        if (down > 0) tier2.push(idx);
        else if (comp && up > 0) tier0.push(idx);
        else tier1.push(idx);
      } else {
        if (up > 0) tier2.push(idx);
        else if (comp && down > 0) tier0.push(idx);
        else tier1.push(idx);
      }
    }
    return tier0.concat(tier1, tier2);
  };
  const targetCount = Math.max(4, seedWindow);
  const connectPreferred = (primary: number[], secondary: number[]) => {
    let primariesWithClean = 0;
    for (let pIdx = 0; pIdx < primary.length && primariesWithClean < targetCount; pIdx++) {
      const a = primary[pIdx]!;
      let cleanAdded = 0;
      for (let sIdx = 0; sIdx < secondary.length && cleanAdded < targetCount; sIdx++) {
        const b = secondary[sIdx]!;
        const forb = isForbiddenPair(ctx, a, b);
        if (!allowForbidden && forb) continue;
        tryAdd(a, b);
        if (!forb && !hasPlayedPair(ctx, a, b)) {
          cleanAdded++;
        }
      }
      if (cleanAdded > 0) primariesWithClean++;
    }
  };
  for (let k = 0; k + 1 < sortedGroups.length; k++) {
    const upperOrdered = orderByDudd(ctx.groupIndices.get(sortedGroups[k]!)!, duddModes.upper, true);
    const lowerOrdered = orderByDudd(ctx.groupIndices.get(sortedGroups[k + 1]!)!, duddModes.lower, false);
    connectPreferred(upperOrdered, lowerOrdered);
    connectPreferred(lowerOrdered, upperOrdered);
  }

  return { edges, active };
}

function buildCompleteEdges(ctx: PairingContext, allowForbidden: boolean): WeightedEdge[] {
  const n = ctx.entries.length;
  const edges: WeightedEdge[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (isForbiddenPair(ctx, i, j)) {
        if (!allowForbidden) continue;
        edges.push({ u: i, v: j, weight: FORBIDDEN_EDGE_WEIGHT });
        continue;
      }
      edges.push({ u: i, v: j, weight: computeScaledPairWeight(ctx, i, j) });
    }
  }
  return edges;
}

interface PricingBucket {
  group: number;
  groupSize: number;
  half: -1 | 0 | 1;
  hasNonZeroColor: boolean;
  verts: Int32Array;
}

function buildPricingBuckets(ctx: PairingContext): PricingBucket[] {
  const buckets: PricingBucket[] = [];
  const splitRandomHalves = ctx.seedMethod === 'split_and_random';

  for (const [group, members] of ctx.groupIndices) {
    const G = members.length;
    if (splitRandomHalves && G > 40) {
      const top: number[] = [];
      const bot: number[] = [];
      let topColor = false;
      let botColor = false;
      for (let i = 0; i < G; i++) {
        const idx = members[i]!;
        const hasCol = ctx.colorBalance[idx]! !== 0;
        if (2 * ctx.placeInGroup[idx]! < G) {
          top.push(idx);
          if (hasCol) topColor = true;
        } else {
          bot.push(idx);
          if (hasCol) botColor = true;
        }
      }
      if (top.length > 0) {
        buckets.push({ group, groupSize: G, half: 0, hasNonZeroColor: topColor, verts: Int32Array.from(top) });
      }
      if (bot.length > 0) {
        buckets.push({ group, groupSize: G, half: 1, hasNonZeroColor: botColor, verts: Int32Array.from(bot) });
      }
    } else {
      let hasCol = false;
      for (let i = 0; i < G; i++) {
        if (ctx.colorBalance[members[i]!]! !== 0) {
          hasCol = true;
          break;
        }
      }
      buckets.push({ group, groupSize: G, half: -1, hasNonZeroColor: hasCol, verts: Int32Array.from(members) });
    }
  }

  return buckets;
}

/**
 * Sound mathematical upper bound on `computeScaledPairWeight(ctx, u, v)` for any
 * `u in b1`, `v in b2`. Used strictly to prune edges that cannot violate LP dual feasibility.
 */
function bucketPairUpperBound(ctx: PairingContext, b1: PricingBucket, b2: PricingBucket): number {
  const { config, groupsCount, seedMethod, geoFamilyPenalty } = ctx;

  let rawUpper =
    1.0 +
    Math.max(0, config.base.dupWeight) +
    Math.max(0, -config.base.unwantedPenalty) +
    Math.max(0, config.base.randomWeight);

  if (config.base.colorBalanceWeight > 0 && (b1.hasNonZeroColor || b2.hasNonZeroColor)) {
    rawUpper += config.base.colorBalanceWeight;
  }

  if (groupsCount > 0) {
    rawUpper += concavity(Math.abs(b1.group - b2.group) / groupsCount, config.main.scoreWeight, config.base.nx1);
  }

  if (b1.group !== b2.group) {
    rawUpper += Math.max(0, config.main.drawUpDownWeight);
  } else if (b1.groupSize > 1) {
    if (Math.abs(config.main.seedingWeight) > SAFE_PRICING_DUAL_LIMIT * COST_DIVISOR) {
      return Number.POSITIVE_INFINITY;
    }
    if (!(seedMethod === 'split_and_random' && b1.half !== -1 && b1.half === b2.half)) {
      rawUpper += Math.max(0, Math.round(config.main.seedingWeight));
    }
  }

  if (config.geo.avoidSameGeo > 0 && groupsCount > 0) {
    rawUpper +=
      config.geo.avoidSameGeo +
      (config.geo.avoidSameFamily ? Math.max(0, -geoFamilyPenalty) : 0);
  }

  if (!Number.isFinite(rawUpper)) return Number.POSITIVE_INFINITY;
  const safetyPad = Math.max(2, Math.abs(rawUpper) * 1e-13);
  return Math.round((rawUpper + safetyPad) / COST_DIVISOR);
}

/**
 * Exact LP dual pricing over all omitted edges of the complete graph (excluding forbidden edges).
 * Returns:
 * - `'optimal'` when EVERY omitted edge satisfies `y_u + y_v + sum_{B ni u,v} z_B >= 2*w(u,v)`
 *   (provably globally optimal on the complete graph via strong LP duality),
 * - `'violated'` after appending up to `PRICING_MAX_PER_VERTEX` most-violating edges per vertex,
 * - `'overflow'` if duals or bounds approach safe integer limits (caller falls back to dense/BigInt).
 */
function priceOmittedEdges(
  ctx: PairingContext,
  duals: MatchingDuals,
  buckets: ReadonlyArray<PricingBucket>,
  bucketUpperBounds: Float64Array,
  active: ActiveEdgeSet,
  activeEdges: WeightedEdge[],
): { status: 'optimal' | 'violated' | 'overflow'; addedCount: number; totalViolations: number } {
  const n = ctx.entries.length;
  const y = duals.vertexDuals;
  for (let v = 0; v < n; v++) {
    if (Math.abs(y[v]!) > SAFE_PRICING_DUAL_LIMIT) {
      return { status: 'overflow', addedCount: 0, totalViolations: 0 };
    }
  }

  const numBuckets = buckets.length;
  // Sort each bucket's vertex indices by vertex dual y[v] ascending for O(1) early exits.
  for (let bi = 0; bi < numBuckets; bi++) {
    const verts = buckets[bi]!.verts;
    verts.sort((a, b) => y[a]! - y[b]!);
  }

  const K = PRICING_MAX_PER_VERTEX;
  const topTarget = new Int32Array(n * K).fill(-1);
  const topWeight = new Float64Array(n * K);
  const topViol = new Float64Array(n * K);
  const topCount = new Int32Array(n);
  const topMinViol = new Float64Array(n);
  const topMinSlot = new Int32Array(n);

  const recordViolation = (u: number, v: number, w: number, viol: number) => {
    const base = u * K;
    const cnt = topCount[u]!;
    if (cnt < K) {
      const slot = base + cnt;
      topTarget[slot] = v;
      topWeight[slot] = w;
      topViol[slot] = viol;
      topCount[u] = cnt + 1;
      if (cnt === 0 || viol < topMinViol[u]!) {
        topMinViol[u] = viol;
        topMinSlot[u] = cnt;
      }
      return;
    }
    if (viol <= topMinViol[u]!) return;
    const replaceSlot = base + topMinSlot[u]!;
    topTarget[replaceSlot] = v;
    topWeight[replaceSlot] = w;
    topViol[replaceSlot] = viol;
    // Recompute min in u's K-slot buffer
    let minV = topViol[base]!;
    let minIdx = 0;
    for (let s = 1; s < K; s++) {
      const sv = topViol[base + s]!;
      if (sv < minV) {
        minV = sv;
        minIdx = s;
      }
    }
    topMinViol[u] = minV;
    topMinSlot[u] = minIdx;
  };

  let totalViolations = 0;
  const hasBlossoms = duals.hasPositiveBlossoms;
  const topBlossom = duals.topBlossom;
  const bParent = duals.blossomParent;
  const bDualArr = duals.blossomDuals;

  // Precompute cumulative ancestor blossom duals in O(n) so shared blossom dual queries
  // are O(distance-to-LCA) instead of O(depth^2), stamping outer vertex u at most once.
  let cumDual: Float64Array | null = null;
  let ancestorStamp: Int32Array | null = null;
  let uStamp = 0;
  if (hasBlossoms) {
    cumDual = new Float64Array(2 * n);
    ancestorStamp = new Int32Array(2 * n);
    const computed = new Uint8Array(2 * n);
    const path: number[] = [];
    for (let b = n; b < 2 * n; b++) {
      if (computed[b]) continue;
      path.length = 0;
      let cur = b;
      while (cur !== -1 && !computed[cur]) {
        path.push(cur);
        cur = bParent[cur]!;
      }
      let acc = cur !== -1 ? cumDual[cur]! : 0;
      for (let k = path.length - 1; k >= 0; k--) {
        const node = path[k]!;
        acc += bDualArr[node]!;
        if (!Number.isSafeInteger(acc)) {
          return { status: 'overflow', addedCount: 0, totalViolations: 0 };
        }
        cumDual[node] = acc;
        computed[node] = 1;
      }
    }
  }

  for (let bi = 0; bi < numBuckets; bi++) {
    const verts1 = buckets[bi]!.verts;
    const len1 = verts1.length;
    if (len1 === 0) continue;

    for (let bj = bi; bj < numBuckets; bj++) {
      const verts2 = buckets[bj]!.verts;
      const len2 = verts2.length;
      if (len2 === 0) continue;

      const upperScaled = bucketUpperBounds[bi * numBuckets + bj]!;
      if (!Number.isFinite(upperScaled) || Math.abs(upperScaled) > SAFE_PRICING_DUAL_LIMIT) {
        return { status: 'overflow', addedCount: 0, totalViolations: 0 };
      }
      const threshold = 2 * upperScaled;

      // Fast O(1) bucket-pair prune: smallest possible y[u] + y[v] already >= 2 * upperBound
      if (bi === bj) {
        if (len1 < 2 || y[verts1[0]!]! + y[verts1[1]!]! >= threshold) continue;
      } else {
        if (y[verts1[0]!]! + y[verts2[0]!]! >= threshold) continue;
      }

      for (let a = 0; a < len1; a++) {
        const u = verts1[a]!;
        const yu = y[u]!;
        const startB = bi === bj ? a + 1 : 0;
        if (startB >= len2 || yu + y[verts2[startB]!]! >= threshold) break;

        let uStamped = false;
        const uTop = hasBlossoms ? topBlossom[u]! : -1;

        for (let b = startB; b < len2; b++) {
          const v = verts2[b]!;
          const yuv = yu + y[v]!;
          if (yuv >= threshold) break;
          if (active.has(u, v) || isForbiddenPair(ctx, u, v)) continue;

          const w = computeScaledPairWeight(ctx, u, v);
          if (!Number.isFinite(w) || Math.abs(w) > SAFE_PRICING_DUAL_LIMIT) {
            return { status: 'overflow', addedCount: 0, totalViolations: 0 };
          }
          const twoW = 2 * w;
          if (yuv >= twoW) continue;

          let slack = yuv - twoW;
          if (hasBlossoms && uTop === topBlossom[v]!) {
            if (!uStamped) {
              uStamped = true;
              uStamp++;
              let bu = bParent[u]!;
              while (bu !== -1) {
                ancestorStamp![bu] = uStamp;
                bu = bParent[bu]!;
              }
            }
            let bv = bParent[v]!;
            while (bv !== -1 && ancestorStamp![bv] !== uStamp) {
              bv = bParent[bv]!;
            }
            const bDual = bv !== -1 ? cumDual![bv]! : 0;
            if (!Number.isSafeInteger(slack + bDual)) {
              return { status: 'overflow', addedCount: 0, totalViolations: 0 };
            }
            slack += bDual;
          }

          if (slack < 0) {
            totalViolations++;
            const viol = -slack;
            recordViolation(u, v, w, viol);
            recordViolation(v, u, w, viol);
          }
        }
      }
    }
  }

  if (totalViolations === 0) {
    return { status: 'optimal', addedCount: 0, totalViolations: 0 };
  }

  let addedCount = 0;
  for (let u = 0; u < n; u++) {
    const cnt = topCount[u]!;
    const base = u * K;
    for (let s = 0; s < cnt; s++) {
      const v = topTarget[base + s]!;
      const a = u < v ? u : v;
      const b = u < v ? v : u;
      if (active.add(a, b)) {
        activeEdges.push({ u: a, v: b, weight: topWeight[base + s]! });
        addedCount++;
      }
    }
  }

  return { status: 'violated', addedCount, totalViolations };
}

function buildPairingContext(
  entries: StandingEntry[],
  round: number,
  config: TournamentConfig,
  history: TournamentHistory,
  constraints: ReadonlyArray<PairConstraint>,
  randomSeed?: number,
): PairingContext {
  const useSystem1 = round <= config.main.lastRoundForSeedSystem1;
  const mainScoreCrit: Criterion = config.system === 'macmahon' ? 'MMS' : 'NBW';
  const pairingCriteria =
    config.pairingPlacementCriteria ??
    (useSystem1 && config.main.seedSystem1ByMainScoreOnly
      ? [mainScoreCrit]
      : config.placementCriteria);
  const additionalCrit = useSystem1
    ? config.main.additionalPlacementCritSystem1
    : config.main.additionalPlacementCritSystem2;

  const sorted = [...entries].sort((a, b) =>
    pairingCompare(a, b, pairingCriteria, additionalCrit, config.useDeclaredRank),
  );

  const n = sorted.length;
  const groupOf = new Float64Array(n);
  const placeInGroup = new Int32Array(n);
  const groupSizeOf = new Int32Array(n);
  const groupIndices = new Map<number, number[]>();

  // In Swiss with roundDownScore=false (German Swiss), preserve half-point score groups so
  // real jigo players (e.g. 0.5) pair among themselves instead of merging with 0-point players.
  // In MacMahon, floor to whole points (matching OpenGotha/Pairgoth so absent 0.5s don't form isolated groups).
  const useHalfPointGroups = config.system === 'swiss' && !config.main.roundDownScore;

  for (let i = 0; i < n; i++) {
    const e = sorted[i]!;
    const mainScore = config.system === 'macmahon' ? e.mms : e.nbw;
    const g = useHalfPointGroups
      ? Math.round(mainScore * 2)
      : Math.floor(mainScore + 1e-6);
    groupOf[i] = g;
    const list = groupIndices.get(g);
    if (list) list.push(i);
    else groupIndices.set(g, [i]);
  }
  for (const [, idxs] of groupIndices) {
    const size = idxs.length;
    for (let k = 0; k < size; k++) {
      placeInGroup[idxs[k]!] = k;
      groupSizeOf[idxs[k]!] = size;
    }
  }

  let groupsCount: number;
  if (config.system === 'macmahon') {
    const minScore = config.macmahon.mmFloor - 1 - MIN_RANK;
    const maxScore = config.macmahon.mmBar + 2 + (round - 1) - MIN_RANK;
    groupsCount = Math.max(1, 1 + Math.floor(maxScore - minScore));
  } else {
    groupsCount = Math.max(1, useHalfPointGroups ? 2 * round : round);
  }

  // Precompute integer-interned geo, secondary, handicap, DUDD, and pair-relation lookups
  const idToIdx = new Map<string, number>();
  const clubIntern = new Map<string, number>();
  const clubCounts = new Map<string, number>();
  const countryIntern = new Map<string, number>();
  const countryCounts = new Map<string, number>();
  const lastNameIntern = new Map<string, number>();

  const clubId = new Int32Array(n).fill(-1);
  const countryId = new Int32Array(n);
  const lastNameId = new Int32Array(n).fill(-1);
  const metSecondary = new Uint8Array(n);
  const handicapCappedRank = new Float64Array(n);
  const colorBalance = new Int32Array(n);
  const drawnUp = new Int32Array(n);
  const drawnDown = new Int32Array(n);
  const duddUnit = config.main.drawUpDownWeight / 5;
  const duddModes = resolveDuddModes(config, round);
  const duddUpperPos = new Float64Array(n);
  const duddLowerPos = new Float64Array(n);

  const effectiveThreshold =
    config.system === 'macmahon'
      ? Math.min(config.handicap.rankThreshold, config.macmahon.mmBar)
      : config.handicap.rankThreshold;

  for (let i = 0; i < n; i++) {
    const e = sorted[i]!;
    const p = e.player;
    idToIdx.set(p.id, i);

    const ck = normalizeClubKey(p.club);
    if (ck !== null) {
      let cid = clubIntern.get(ck);
      if (cid === undefined) {
        cid = clubIntern.size;
        clubIntern.set(ck, cid);
      }
      clubId[i] = cid;
      clubCounts.set(ck, (clubCounts.get(ck) ?? 0) + 1);
    }

    const co = p.country.toUpperCase();
    let coId = countryIntern.get(co);
    if (coId === undefined) {
      coId = countryIntern.size;
      countryIntern.set(co, coId);
    }
    countryId[i] = coId;
    countryCounts.set(co, (countryCounts.get(co) ?? 0) + 1);

    const ln = p.lastName.trim().toUpperCase();
    if (ln !== '') {
      let lnId = lastNameIntern.get(ln);
      if (lnId === undefined) {
        lnId = lastNameIntern.size;
        lastNameIntern.set(ln, lnId);
      }
      lastNameId[i] = lnId;
    }

    metSecondary[i] = playerMeetsSecondaryCriteria(e, config) ? 1 : 0;
    handicapCappedRank[i] = Math.min(
      handicapPseudoRank(p, e.mms, config.system, config.handicap, config.useDeclaredRank),
      effectiveThreshold,
    );
    colorBalance[i] = e.colorBalance;
    drawnUp[i] = e.drawnUp;
    drawnDown[i] = e.drawnDown;
    duddUpperPos[i] = duddForGroup(duddModes.upper, placeInGroup[i]!, groupSizeOf[i]!, duddUnit);
    duddLowerPos[i] = duddForGroup(duddModes.lower, placeInGroup[i]!, groupSizeOf[i]!, duddUnit);
  }

  let biggestCountrySize = 0;
  for (const c of countryCounts.values()) {
    if (c > biggestCountrySize) biggestCountrySize = c;
  }
  let localClubId = -1;
  if (config.geo.mainClubAdjustment && n > 0) {
    for (const [ck, cnt] of clubCounts) {
      if (cnt / n > config.geo.mainClubDetectionThreshold) {
        localClubId = clubIntern.get(ck) ?? -1;
        break;
      }
    }
  }

  const geoCountryFactor =
    !config.geo.mainClubAdjustment ||
    (n > 0 && biggestCountrySize / n <= config.geo.mainClubDetectionThreshold)
      ? config.geo.preferMMSDiffRatherThanSameCountry
      : 0;
  const geoMaxCost = config.geo.avoidSameGeo;
  const geoFamilyPenalty =
    geoMaxCost > 0 && groupsCount > 0
      ? Math.min(
          geoMaxCost,
          config.main.scoreWeight - concavity(Math.min(1 / groupsCount, 1), geoMaxCost, config.base.nx1),
        )
      : 0;

  // Build integer adjacency lists directly from prior games and raw pair constraints
  // (avoiding string-delimiter splitting so arbitrary player IDs, including NULs, are safe).
  const playedSets: Array<Set<number> | null> = new Array(n).fill(null);
  for (let r = 1; r <= history.throughRound; r++) {
    const rGames = history.roundGames.get(r);
    if (!rGames) continue;
    for (let k = 0; k < rGames.length; k++) {
      const g = rGames[k]!;
      if (g.blackId === null) continue;
      const ia = idToIdx.get(g.whiteId);
      if (ia === undefined) continue;
      const ib = idToIdx.get(g.blackId);
      if (ib === undefined || ia === ib) continue;
      let sa = playedSets[ia];
      if (!sa) {
        sa = new Set<number>();
        playedSets[ia] = sa;
      }
      sa.add(ib);
      let sb = playedSets[ib];
      if (!sb) {
        sb = new Set<number>();
        playedSets[ib] = sb;
      }
      sb.add(ia);
    }
  }
  const emptyPlayed = new Int32Array(0);
  const playedAdj = playedSets.map((s) => (s === null ? emptyPlayed : Int32Array.from(s)));

  let forbiddenAdj: Array<Set<number> | null> | null = null;
  let unwantedAdj: Array<Set<number> | null> | null = null;
  for (let k = 0; k < constraints.length; k++) {
    const c = constraints[k]!;
    const ia = idToIdx.get(c.playerA);
    if (ia === undefined) continue;
    const ib = idToIdx.get(c.playerB);
    if (ib === undefined || ia === ib) continue;
    let target: Array<Set<number> | null>;
    if (c.kind === 'forbidden') {
      if (forbiddenAdj === null) forbiddenAdj = new Array(n).fill(null);
      target = forbiddenAdj;
    } else {
      if (unwantedAdj === null) unwantedAdj = new Array(n).fill(null);
      target = unwantedAdj;
    }
    let sa = target[ia];
    if (!sa) {
      sa = new Set<number>();
      target[ia] = sa;
    }
    sa.add(ib);
    let sb = target[ib];
    if (!sb) {
      sb = new Set<number>();
      target[ib] = sb;
    }
    sb.add(ia);
  }

  const seedMethod =
    round <= config.main.lastRoundForSeedSystem1
      ? config.main.seedSystem1
      : config.main.seedSystem2;

  const resolvedSeed = randomSeed ?? round * 2654435761;
  // Precompute FNV-1a components for zero-allocation, bit-identical symmetric detRandom
  const lexIndices = Array.from({ length: n }, (_, i) => i);
  lexIndices.sort((a, b) => {
    const ia = sorted[a]!.player.id;
    const ib = sorted[b]!.player.id;
    return ia < ib ? -1 : ia > ib ? 1 : 0;
  });
  const idLexOrder = new Int32Array(n);
  for (let rankIdx = 0; rankIdx < n; rankIdx++) {
    idLexOrder[lexIndices[rankIdx]!] = rankIdx;
  }
  const idPrefixHash = new Uint32Array(n);
  const idSuffixCodes: Uint16Array[] = new Array(n);
  const needSalted = config.base.randomWeight > 0 && !config.base.deterministic;
  const idSaltedSuffixCodes: Uint16Array[] | null = needSalted ? new Array(n) : null;
  const roundSuffix = `|${round}`;
  const saltedRoundSuffix = needSalted ? `|${round}|${resolvedSeed}` : '';

  for (let i = 0; i < n; i++) {
    const id = sorted[i]!.player.id;
    let h = 2166136261 >>> 0;
    for (let k = 0; k < id.length; k++) {
      h ^= id.charCodeAt(k);
      h = Math.imul(h, 16777619) >>> 0;
    }
    h ^= 124; // '|'
    h = Math.imul(h, 16777619) >>> 0;
    idPrefixHash[i] = h;

    const suf = `${id}${roundSuffix}`;
    const codes = new Uint16Array(suf.length);
    for (let k = 0; k < suf.length; k++) codes[k] = suf.charCodeAt(k);
    idSuffixCodes[i] = codes;

    if (idSaltedSuffixCodes !== null) {
      const ssuf = `${id}${saltedRoundSuffix}`;
      const scodes = new Uint16Array(ssuf.length);
      for (let k = 0; k < ssuf.length; k++) scodes[k] = ssuf.charCodeAt(k);
      idSaltedSuffixCodes[i] = scodes;
    }
  }

  return {
    round,
    config,
    history,
    entries: sorted,
    groupOf,
    placeInGroup,
    groupSizeOf,
    groupIndices,
    groupsCount,
    clubId,
    localClubId,
    countryId,
    lastNameId,
    metSecondary,
    handicapCappedRank,
    handicapCorrectionMax: Math.max(0, config.handicap.correction),
    colorBalance,
    drawnUp,
    drawnDown,
    duddUnit,
    duddUpperPos,
    duddLowerPos,
    geoCountryFactor,
    geoFamilyPenalty,
    seedMethod,
    playedAdj,
    forbiddenAdj,
    unwantedAdj,
    randomSeed: resolvedSeed,
    idLexOrder,
    idPrefixHash,
    idSuffixCodes,
    idSaltedSuffixCodes,
  };
}

interface SolveAttempt {
  pairs: Array<[number, number]>;
  totalWeight: number;
  edgesConsidered: number;
  usedSparseBand: boolean;
  bandWideningPasses: number;
  matchingMs: number;
  forcedForbidden: boolean;
}

function solveContextMatching(
  ctx: PairingContext,
  forceExactDense: boolean,
  allowForbiddenFallback: boolean,
): SolveAttempt {
  const n = ctx.entries.length;
  if (n < 2) {
    return {
      pairs: [],
      totalWeight: 0,
      edgesConsidered: 0,
      usedSparseBand: false,
      bandWideningPasses: 0,
      matchingMs: 0,
      forcedForbidden: false,
    };
  }

  let edgesConsidered = 0;
  let bandWideningPasses = 0;
  let matchingMs = 0;

  const useSparse = !forceExactDense && n > DENSE_EXACT_THRESHOLD;

  if (useSparse) {
    let bandWindow = 28;
    let seedWindow = 20;
    let activeEdges: WeightedEdge[] | null = null;
    let activeSet: ActiveEdgeSet | null = null;
    let res: ReturnType<typeof solveMaxWeightMatching> | null = null;

    // Phase 1: Find an initial forbidden-free perfect matching on a sparse subgraph.
    while (bandWindow < n) {
      bandWideningPasses++;
      const built = buildSparseCandidateEdges(ctx, bandWindow, seedWindow, false);
      activeEdges = built.edges;
      activeSet = built.active;
      edgesConsidered = activeEdges.length;
      const mStart = performance.now();
      res = solveMaxWeightMatching(n, activeEdges, { maxCardinality: true, includeDuals: true });
      matchingMs += performance.now() - mStart;

      if (res.pairs.length * 2 === n) break;
      bandWindow *= 2;
      seedWindow *= 2;
    }

    // Phase 2: Exact LP dual pricing (delayed column generation) until zero omitted edges
    // violate dual feasibility -> provable global optimum of the complete graph.
    if (res !== null && res.pairs.length * 2 === n && res.duals !== undefined && activeEdges !== null && activeSet !== null) {
      const buckets = buildPricingBuckets(ctx);
      const numBuckets = buckets.length;
      const bucketUpperBounds = new Float64Array(numBuckets * numBuckets);
      for (let bi = 0; bi < numBuckets; bi++) {
        for (let bj = bi; bj < numBuckets; bj++) {
          bucketUpperBounds[bi * numBuckets + bj] = bucketPairUpperBound(ctx, buckets[bi]!, buckets[bj]!);
        }
      }

      const maxSparseEdges = Math.floor(0.45 * ((n * (n - 1)) / 2));
      for (let pass = 0; pass < PRICING_MAX_PASSES; pass++) {
        const priced = priceOmittedEdges(ctx, res.duals, buckets, bucketUpperBounds, activeSet, activeEdges);
        if (priced.status === 'optimal') {
          return {
            pairs: res.pairs,
            totalWeight: res.totalWeight,
            edgesConsidered,
            usedSparseBand: true,
            bandWideningPasses,
            matchingMs,
            forcedForbidden: false,
          };
        }
        if (priced.status === 'overflow' || priced.addedCount === 0 || activeEdges.length > maxSparseEdges) {
          break;
        }

        bandWideningPasses++;
        edgesConsidered = activeEdges.length;
        const mStart = performance.now();
        res = solveMaxWeightMatching(n, activeEdges, { maxCardinality: true, includeDuals: true });
        matchingMs += performance.now() - mStart;
        if (res.pairs.length * 2 !== n || res.duals === undefined) {
          break;
        }
      }
    }
  }

  // Exact complete graph (forbidden edges excluded first)
  bandWideningPasses++;
  let edges = buildCompleteEdges(ctx, false);
  edgesConsidered = edges.length;
  const mStart = performance.now();
  let res = solveMaxWeightMatching(n, edges, { maxCardinality: true });
  matchingMs += performance.now() - mStart;

  if (res.pairs.length * 2 === n) {
    return {
      pairs: res.pairs,
      totalWeight: res.totalWeight,
      edgesConsidered,
      usedSparseBand: false,
      bandWideningPasses,
      matchingMs,
      forcedForbidden: false,
    };
  }

  if (allowForbiddenFallback && ctx.forbiddenAdj !== null) {
    edges = buildCompleteEdges(ctx, true);
    edgesConsidered = edges.length;
    const fStart = performance.now();
    res = solveMaxWeightMatching(n, edges, { maxCardinality: true });
    matchingMs += performance.now() - fStart;
    return {
      pairs: res.pairs,
      totalWeight: res.totalWeight,
      edgesConsidered,
      usedSparseBand: false,
      bandWideningPasses,
      matchingMs,
      forcedForbidden: true,
    };
  }

  return {
    pairs: res.pairs,
    totalWeight: res.totalWeight,
    edgesConsidered,
    usedSparseBand: false,
    bandWideningPasses,
    matchingMs,
    forcedForbidden: false,
  };
}

function collectIncompletePriorRoundWarning(
  priorGames: ReadonlyArray<Game>,
  round: number,
): PairingWarning | null {
  const openTablesByRound = new Map<number, number[]>();
  for (const g of priorGames) {
    if (g.round < 1 || g.round >= round || g.blackId === null || g.result !== 'unknown') continue;
    const list = openTablesByRound.get(g.round);
    if (list) list.push(g.table);
    else openTablesByRound.set(g.round, [g.table]);
  }
  if (openTablesByRound.size === 0) return null;

  const incompleteRounds: IncompletePriorRoundInfo[] = [...openTablesByRound.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([roundNumber, tables]) => {
      const sortedTables = tables.filter((t) => t > 0).sort((a, b) => a - b);
      return {
        roundNumber,
        openCount: tables.length,
        ...(sortedTables.length > 0 ? { tables: sortedTables } : {}),
      };
    });

  const summary = incompleteRounds
    .map((r) => `Round ${r.roundNumber} (${r.openCount})`)
    .join(', ');

  return {
    code: 'INCOMPLETE_PRIOR_ROUND',
    message: `Paired with unrecorded results in ${summary} (counted as 0 points)`,
    playerIds: [],
    incompleteRounds,
  };
}

function collectRoundWarnings(
  games: ReadonlyArray<Game>,
  history: TournamentHistory,
  priorGames: ReadonlyArray<Game>,
  round: number,
  forbiddenPairs: ReadonlySet<string>,
  unwantedPairs: ReadonlySet<string>,
  includeIncompletePriorRound: boolean,
): PairingWarning[] {
  const playedRoundsByPair = new Map<string, number[]>();
  for (const g of priorGames) {
    if (g.round < 1 || g.round >= round || g.blackId === null) continue;
    const pk = pairKey(g.whiteId, g.blackId);
    const list = playedRoundsByPair.get(pk);
    if (list) {
      if (!list.includes(g.round)) list.push(g.round);
    } else {
      playedRoundsByPair.set(pk, [g.round]);
    }
  }
  for (const list of playedRoundsByPair.values()) {
    list.sort((a, b) => a - b);
  }

  const orderedGames = [...games].sort((a, b) => {
    if (a.table === 0 && b.table === 0) return 0;
    if (a.table === 0) return 1;
    if (b.table === 0) return -1;
    return a.table - b.table;
  });

  const warnings: PairingWarning[] = [];

  for (const g of orderedGames) {
    if (g.blackId === null) {
      const byeEntry = history.entriesById.get(g.whiteId);
      if (byeEntry && byeEntry.byeCount > 0) {
        warnings.push({
          code: 'DOUBLE_BYE',
          message: `${fullName(byeEntry.player)} received more than one bye`,
          playerIds: [byeEntry.player.id],
          table: 0,
        });
      }
      continue;
    }

    const e1 = history.entriesById.get(g.whiteId);
    const e2 = history.entriesById.get(g.blackId);
    const name1 = e1 ? fullName(e1.player) : g.whiteId;
    const name2 = e2 ? fullName(e2.player) : g.blackId;
    const pk = pairKey(g.whiteId, g.blackId);

    if (history.playedPairs.has(pk)) {
      const prevRounds = playedRoundsByPair.get(pk) ?? [];
      const roundSuffix =
        prevRounds.length === 1
          ? ` (already played in Round ${prevRounds[0]})`
          : prevRounds.length > 1
            ? ` (already played in Rounds ${prevRounds.join(', ')})`
            : '';
      warnings.push({
        code: 'REMATCH',
        message: `Rematch between ${name1} and ${name2}${roundSuffix}`,
        playerIds: [g.whiteId, g.blackId],
        table: g.table,
        ...(prevRounds.length > 0 ? { previousRounds: prevRounds } : {}),
      });
    }

    if (forbiddenPairs.has(pk)) {
      warnings.push({
        code: 'FORBIDDEN_BROKEN',
        message: `Forbidden pairing between ${name1} and ${name2}`,
        playerIds: [g.whiteId, g.blackId],
        table: g.table,
      });
    } else if (unwantedPairs.has(pk)) {
      warnings.push({
        code: 'UNWANTED_PAIRED',
        message: `Unwanted pairing between ${name1} and ${name2}`,
        playerIds: [g.whiteId, g.blackId],
        table: g.table,
      });
    }
  }

  if (includeIncompletePriorRound) {
    const incompleteWarning = collectIncompletePriorRoundWarning(priorGames, round);
    if (incompleteWarning) {
      warnings.push(incompleteWarning);
    }
  }

  return warnings;
}

/**
 * Evaluate board-level pairing warnings for a complete round's games (including locked and manually swapped pairings).
 */
export function evaluateRoundWarnings(
  games: ReadonlyArray<Game>,
  players: ReadonlyArray<Player>,
  priorGames: ReadonlyArray<Game>,
  config: TournamentConfig,
  round: number,
  constraints: ReadonlyArray<PairConstraint> = [],
): PairingWarning[] {
  const eligiblePlayers = players.filter((p) => p.status === 'final');
  const history = computeHistory(eligiblePlayers, priorGames, config, round - 1);
  const forbiddenPairs = new Set<string>();
  const unwantedPairs = new Set<string>();
  for (const c of constraints) {
    const pk = pairKey(c.playerA, c.playerB);
    if (c.kind === 'forbidden') forbiddenPairs.add(pk);
    else unwantedPairs.add(pk);
  }
  return collectRoundWarnings(
    games,
    history,
    priorGames,
    round,
    forbiddenPairs,
    unwantedPairs,
    false,
  );
}

/**
 * Generate pairings for `round` (1-based) given all tournament players and prior games.
 * Respects `status === 'final'`, per-round participation lists, locked games, manual bye,
 * and forbidden/unwanted constraints.
 */
export function pairRound(
  players: ReadonlyArray<Player>,
  priorGames: ReadonlyArray<Game>,
  config: TournamentConfig,
  round: number,
  options: PairRoundOptions = {},
): PairRoundResult {
  const tStart = performance.now();
  const lockedGames = (options.lockedGames ?? []).filter((g) => g.round === round);
  const lockedByeGames = lockedGames.filter((g) => g.blackId === null);
  if (lockedByeGames.length > 1) {
    throw new Error(`Round ${round} has ${lockedByeGames.length} locked bye games; at most 1 is allowed`);
  }
  const lockedByePlayerId = lockedByeGames[0]?.whiteId ?? null;

  const lockedPlayerIds = new Set<string>();
  const usedTables = new Set<number>();
  for (const g of lockedGames) {
    lockedPlayerIds.add(g.whiteId);
    if (g.blackId !== null) lockedPlayerIds.add(g.blackId);
    if (g.table > 0) usedTables.add(g.table);
  }

  const eligiblePlayers = players.filter((p) => p.status === 'final');
  const history = computeHistory(eligiblePlayers, priorGames, config, round - 1);

  const unlockedEntries = eligiblePlayers
    .filter((p) => {
      if (lockedPlayerIds.has(p.id)) return false;
      if (p.participatingRounds !== undefined) {
        return p.participatingRounds.includes(round);
      }
      return true;
    })
    .map((p) => history.entriesById.get(p.id)!);

  if (lockedByePlayerId !== null && unlockedEntries.length % 2 === 1) {
    throw new Error(
      `Round ${round} has ${unlockedEntries.length} unlocked active players alongside a locked bye; unlock the bye or adjust participation so an even number of players remain`,
    );
  }

  const rawConstraints = options.constraints ?? [];
  const forbiddenPairs = new Set<string>();
  const unwantedPairs = new Set<string>();
  for (const c of rawConstraints) {
    const pk = pairKey(c.playerA, c.playerB);
    if (c.kind === 'forbidden') forbiddenPairs.add(pk);
    else unwantedPairs.add(pk);
  }

  let byeEntry: StandingEntry | null = null;
  let ctx: PairingContext;
  let attempt: SolveAttempt;

  if (unlockedEntries.length % 2 === 1) {
    const validManualByeId =
      options.manualByePlayerId &&
      unlockedEntries.some((e) => e.player.id === options.manualByePlayerId)
        ? options.manualByePlayerId
        : undefined;
    const candidates = rankByeCandidates(unlockedEntries, config, validManualByeId);

    // If forbidden pairs exist and no valid manual bye was pinned, try bye candidates in
    // preference order until one yields a forbidden-free perfect matching.
    if (forbiddenPairs.size > 0 && !validManualByeId && candidates.length > 1) {
      let chosenBye: StandingEntry | null = null;
      let chosenCtx: PairingContext | null = null;
      let chosenAttempt: SolveAttempt | null = null;

      for (const cand of candidates) {
        const remaining = unlockedEntries.filter((e) => e.player.id !== cand.player.id);
        const candCtx = buildPairingContext(
          remaining,
          round,
          config,
          history,
          rawConstraints,
          options.randomSeed,
        );
        const candAttempt = solveContextMatching(candCtx, options.forceExactDense ?? false, false);
        if (candAttempt.pairs.length * 2 === remaining.length) {
          chosenBye = cand;
          chosenCtx = candCtx;
          chosenAttempt = candAttempt;
          break;
        }
      }

      if (chosenBye && chosenCtx && chosenAttempt) {
        byeEntry = chosenBye;
        ctx = chosenCtx;
        attempt = chosenAttempt;
      } else {
        // No bye choice avoids a forbidden pair: fall back to preferred bye with forbidden allowed.
        byeEntry = candidates[0]!;
        const remaining = unlockedEntries.filter((e) => e.player.id !== byeEntry!.player.id);
        ctx = buildPairingContext(
          remaining,
          round,
          config,
          history,
          rawConstraints,
          options.randomSeed,
        );
        attempt = solveContextMatching(ctx, options.forceExactDense ?? false, true);
      }
    } else {
      byeEntry = candidates[0]!;
      const remaining = unlockedEntries.filter((e) => e.player.id !== byeEntry!.player.id);
      ctx = buildPairingContext(
        remaining,
        round,
        config,
        history,
        rawConstraints,
        options.randomSeed,
      );
      attempt = solveContextMatching(ctx, options.forceExactDense ?? false, true);
    }
  } else {
    ctx = buildPairingContext(
      unlockedEntries,
      round,
      config,
      history,
      rawConstraints,
      options.randomSeed,
    );
    attempt = solveContextMatching(ctx, options.forceExactDense ?? false, true);
  }

  const activeEntries = ctx.entries;
  const pairs = [...attempt.pairs].sort((a, b) => Math.min(a[0], a[1]) - Math.min(b[0], b[1]));

  let nextTable = 1;
  const allocTable = (): number => {
    while (usedTables.has(nextTable)) nextTable++;
    usedTables.add(nextTable);
    return nextTable++;
  };

  const generatedGames: Game[] = [...lockedGames];
  for (const [u, v] of pairs) {
    const e1 = activeEntries[u]!;
    const e2 = activeEntries[v]!;

    const { white, black, handicap } = chooseOrientation(ctx, e1, e2);
    const whiteMain = config.system === 'macmahon' ? white.mms : white.nbw;
    const blackMain = config.system === 'macmahon' ? black.mms : black.nbw;
    const dudd: -1 | 0 | 1 =
      whiteMain > blackMain ? 1 : whiteMain < blackMain ? -1 : 0;

    const table = allocTable();
    generatedGames.push({
      id: `r${round}-t${table}`,
      round,
      table,
      whiteId: white.player.id,
      blackId: black.player.id,
      handicap,
      result: 'unknown',
      drawnUpDown: dudd,
    });
  }

  if (byeEntry) {
    generatedGames.push({
      id: `r${round}-bye-${byeEntry.player.id}`,
      round,
      table: 0,
      whiteId: byeEntry.player.id,
      blackId: null,
      handicap: 0,
      result: 'white',
      drawnUpDown: 0,
    });
  }

  generatedGames.sort((a, b) => {
    if (a.table === 0 && b.table === 0) return 0;
    if (a.table === 0) return 1;
    if (b.table === 0) return -1;
    return a.table - b.table;
  });

  const warnings = collectRoundWarnings(
    generatedGames,
    history,
    priorGames,
    round,
    forbiddenPairs,
    unwantedPairs,
    true,
  );

  return {
    round,
    games: generatedGames,
    byePlayerId: byeEntry ? byeEntry.player.id : lockedByePlayerId,
    warnings,
    stats: {
      activePlayers: activeEntries.length,
      edgesConsidered: attempt.edgesConsidered,
      usedSparseBand: attempt.usedSparseBand,
      bandWideningPasses: attempt.bandWideningPasses,
      matchingMs: attempt.matchingMs,
      totalMs: performance.now() - tStart,
      totalWeight: attempt.totalWeight,
    },
  };
}
