import { computeHandicap } from './handicap.ts';
import { solveMaxWeightMatching, type WeightedEdge } from './mwpm.ts';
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
  PairConstraint,
  PairRoundOptions,
  PairRoundResult,
  PairingWarning,
  Player,
  StandingEntry,
  TournamentConfig,
} from './types.ts';

const COST_DIVISOR = 500;
const DENSE_EXACT_THRESHOLD = 150;
const FORBIDDEN_EDGE_WEIGHT = -1e12; // Scaled integer weight; strictly worse than rematch (0)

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

function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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
  groupOf: Int32Array;
  placeInGroup: Int32Array;
  groupSizeOf: Int32Array;
  /** Exact sorted member indices in `entries` per score group (safe even if groups are non-contiguous). */
  groupIndices: Map<number, number[]>;
  groupsCount: number;
  clubKeys: Array<string | null>;
  localClub: string | null;
  biggestCountrySize: number;
  forbiddenPairs: Set<string>;
  unwantedPairs: Set<string>;
  rng: () => number;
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

function playersMeetSecondaryCriteria(
  e1: StandingEntry,
  e2: StandingEntry,
  config: TournamentConfig,
): number {
  let count = 0;
  const nbw2Threshold = config.secondary.nbWinsThresholdActive
    ? config.totalRounds
    : 2 * config.totalRounds;

  const check = (e: StandingEntry): boolean => {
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
  };

  if (check(e1)) count++;
  if (check(e2)) count++;
  return count;
}

function computeGeoCost(ctx: PairingContext, i: number, j: number): number {
  const { config, entries, groupsCount, clubKeys, localClub, biggestCountrySize } = ctx;
  const geoMaxCost = config.geo.avoidSameGeo;
  if (geoMaxCost <= 0 || groupsCount <= 0) return 0;

  const e1 = entries[i]!;
  const e2 = entries[j]!;
  const p1 = e1.player;
  const p2 = e2.player;

  const countryFactor =
    !config.geo.mainClubAdjustment ||
    biggestCountrySize / entries.length <= config.geo.mainClubDetectionThreshold
      ? config.geo.preferMMSDiffRatherThanSameCountry
      : 0;
  const clubFactor = config.geo.preferMMSDiffRatherThanSameClub;

  const countryRatio =
    p1.country.toUpperCase() !== p2.country.toUpperCase() && countryFactor > 0
      ? Math.min(countryFactor / groupsCount, 1)
      : 0;

  const ck1 = clubKeys[i]!;
  const ck2 = clubKeys[j]!;
  const commonClub = ck1 !== null && ck1 === ck2;
  const p1Local = localClub !== null && ck1 === localClub;
  const p2Local = localClub !== null && ck2 === localClub;
  const hasLocal = localClub !== null;
  const bothStrangers = hasLocal && !p1Local && !p2Local;

  const sameFamily =
    config.geo.avoidSameFamily &&
    p1.lastName.trim() !== '' &&
    p1.lastName.trim().toUpperCase() === p2.lastName.trim().toUpperCase();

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
    const familyPenalty = Math.min(
      geoMaxCost,
      config.main.scoreWeight - concavity(Math.min(1 / groupsCount, 1), geoMaxCost, config.base.nx1),
    );
    geoNominalCost -= familyPenalty;
  }

  const met = playersMeetSecondaryCriteria(e1, e2, config);
  if (met === 2) return geoMaxCost;
  if (met === 1) return 0.5 * (geoNominalCost + geoMaxCost);
  return geoNominalCost;
}

function computeRawPairCost(ctx: PairingContext, i: number, j: number): number {
  const { config, history, entries, groupOf, placeInGroup, groupSizeOf, groupsCount, round } = ctx;
  const e1 = entries[i]!;
  const e2 = entries[j]!;
  const p1 = e1.player;
  const p2 = e2.player;
  const pk = pairKey(p1.id, p2.id);

  let score = 1.0;

  // Base 1: Avoid rematches
  if (!history.playedPairs.has(pk)) {
    score += config.base.dupWeight;
  }

  // Unwanted soft constraint
  if (ctx.unwantedPairs.has(pk)) {
    score -= config.base.unwantedPenalty;
  }

  // Base 2: Random noise
  if (config.base.randomWeight > 0) {
    score += config.base.deterministic
      ? detRandom(config.base.randomWeight, p1, p2, true, round)
      : ctx.rng() * config.base.randomWeight;
  }

  // Base 3: Color balance (even games only)
  const hd12 = computeHandicap(
    p1,
    p2,
    e1.mms,
    e2.mms,
    config.system,
    config.handicap,
    config.useDeclaredRank,
    config.macmahon.mmBar,
  );
  const hd21 = computeHandicap(
    p2,
    p1,
    e2.mms,
    e1.mms,
    config.system,
    config.handicap,
    config.useDeclaredRank,
    config.macmahon.mmBar,
  );
  if (hd12 === 0 && hd21 === 0) {
    const wb1 = e1.colorBalance;
    const wb2 = e2.colorBalance;
    if (wb1 * wb2 < 0) {
      score += config.base.colorBalanceWeight;
    } else if ((wb1 === 0 && Math.abs(wb2) >= 2) || (wb2 === 0 && Math.abs(wb1) >= 2)) {
      score += config.base.colorBalanceWeight / 2;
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
    const upper = entries[upperIdx]!;
    const lower = entries[lowerIdx]!;

    let scenario = 2;
    if (upper.drawnDown > 0) scenario--;
    if (lower.drawnUp > 0) scenario--;
    if (scenario !== 0 && upper.drawnUp > 0 && upper.drawnUp > upper.drawnDown) scenario++;
    if (scenario !== 0 && lower.drawnDown > 0 && lower.drawnDown > lower.drawnUp) scenario++;

    const duddUnit = config.main.drawUpDownWeight / 5;
    const duddModes = resolveDuddModes(config, round);
    let duddScore =
      duddForGroup(
        duddModes.upper,
        placeInGroup[upperIdx]!,
        groupSizeOf[upperIdx]!,
        duddUnit,
      ) +
      duddForGroup(
        duddModes.lower,
        placeInGroup[lowerIdx]!,
        groupSizeOf[lowerIdx]!,
        duddUnit,
      );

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
    const method =
      round <= config.main.lastRoundForSeedSystem1
        ? config.main.seedSystem1
        : config.main.seedSystem2;

    if (groupSize > 1) {
      if (method === 'split_and_slip') {
        const x = 2 * Math.abs(cla1 - cla2) - groupSize;
        score += Math.round(maxSeed - (maxSeed * x * x) / (groupSize * groupSize));
      } else if (method === 'split_and_fold') {
        const x = cla1 + cla2 - (groupSize - 1);
        score += Math.round(maxSeed - (maxSeed * x * x) / ((groupSize - 1) * (groupSize - 1)));
      } else {
        if (
          (2 * cla1 < groupSize && 2 * cla2 >= groupSize) ||
          (2 * cla1 >= groupSize && 2 * cla2 < groupSize)
        ) {
          const randRange = maxSeed * 0.2;
          score += Math.round(maxSeed - detRandom(randRange, p1, p2, true, round));
        }
      }
    }
  }

  // Secondary: Geographical avoidance
  score += computeGeoCost(ctx, i, j);

  return score;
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

function buildSparseCandidateEdges(
  ctx: PairingContext,
  bandWindow: number,
  seedWindow: number,
  allowForbidden: boolean,
): WeightedEdge[] {
  const n = ctx.entries.length;
  const added = new Set<number>();
  const edges: WeightedEdge[] = [];
  const method =
    ctx.round <= ctx.config.main.lastRoundForSeedSystem1
      ? ctx.config.main.seedSystem1
      : ctx.config.main.seedSystem2;

  const tryAdd = (a: number, b: number) => {
    if (a === b || a < 0 || b < 0 || a >= n || b >= n) return;
    const u = a < b ? a : b;
    const v = a < b ? b : a;
    const key = u * n + v;
    if (added.has(key)) return;
    added.add(key);

    const pk = pairKey(ctx.entries[u]!.player.id, ctx.entries[v]!.player.id);
    if (ctx.forbiddenPairs.has(pk)) {
      if (!allowForbidden) return;
      edges.push({ u, v, weight: FORBIDDEN_EDGE_WEIGHT });
      return;
    }
    const raw = computeRawPairCost(ctx, u, v);
    edges.push({ u, v, weight: Math.round(raw / COST_DIVISOR) });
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
        const targetPositions: number[] = [];
        if (method === 'split_and_slip') {
          targetPositions.push((pos + Math.floor(G / 2)) % G);
        } else if (method === 'split_and_fold') {
          targetPositions.push(G - 1 - pos);
        } else {
          targetPositions.push((pos + Math.floor(G / 2)) % G);
          targetPositions.push(G - 1 - pos);
        }

        for (const centerPos of targetPositions) {
          const sStart = Math.max(0, centerPos - seedWindow);
          const sEnd = Math.min(G - 1, centerPos + seedWindow);
          for (let mPos = sStart; mPos <= sEnd; mPos++) {
            tryAdd(i, members[mPos]!);
          }
        }
      }
    }
  }

  // 3. DUDD-aware cross-group targets between adjacent score groups (e.g. top-of-upper vs bottom-of-lower).
  // Walk each side in DUDD preference order and add up to `targetCount` legal (non-forbidden, non-rematch)
  // candidates so blocked top/bottom slices still expose the best available float without falling back to dense.
  const duddModes = resolveDuddModes(ctx.config, ctx.round);
  const sortedGroups = Array.from(ctx.groupIndices.keys()).sort((a, b) => b - a);
  const orderByDudd = (members: number[], mode: DrawUpDownMode): number[] => {
    if (mode === 'top') return members;
    if (mode === 'bottom') return [...members].reverse();
    const ordered: number[] = [];
    const mid = Math.floor((members.length - 1) / 2);
    ordered.push(members[mid]!);
    for (let offset = 1; ordered.length < members.length; offset++) {
      if (mid + offset < members.length) ordered.push(members[mid + offset]!);
      if (mid - offset >= 0) ordered.push(members[mid - offset]!);
    }
    return ordered;
  };
  const targetCount = Math.max(4, seedWindow);
  const connectPreferred = (primary: number[], secondary: number[]) => {
    let primariesWithClean = 0;
    for (let pIdx = 0; pIdx < primary.length && primariesWithClean < targetCount; pIdx++) {
      const a = primary[pIdx]!;
      const idA = ctx.entries[a]!.player.id;
      let cleanAdded = 0;
      for (let sIdx = 0; sIdx < secondary.length && cleanAdded < targetCount; sIdx++) {
        const b = secondary[sIdx]!;
        const pk = pairKey(idA, ctx.entries[b]!.player.id);
        if (!allowForbidden && ctx.forbiddenPairs.has(pk)) continue;
        tryAdd(a, b);
        if (!ctx.forbiddenPairs.has(pk) && !ctx.history.playedPairs.has(pk)) {
          cleanAdded++;
        }
      }
      if (cleanAdded > 0) primariesWithClean++;
    }
  };
  for (let k = 0; k + 1 < sortedGroups.length; k++) {
    const upperOrdered = orderByDudd(ctx.groupIndices.get(sortedGroups[k]!)!, duddModes.upper);
    const lowerOrdered = orderByDudd(ctx.groupIndices.get(sortedGroups[k + 1]!)!, duddModes.lower);
    connectPreferred(upperOrdered, lowerOrdered);
    connectPreferred(lowerOrdered, upperOrdered);
  }

  return edges;
}

function buildCompleteEdges(ctx: PairingContext, allowForbidden: boolean): WeightedEdge[] {
  const n = ctx.entries.length;
  const edges: WeightedEdge[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const pk = pairKey(ctx.entries[i]!.player.id, ctx.entries[j]!.player.id);
      if (ctx.forbiddenPairs.has(pk)) {
        if (!allowForbidden) continue;
        edges.push({ u: i, v: j, weight: FORBIDDEN_EDGE_WEIGHT });
        continue;
      }
      const raw = computeRawPairCost(ctx, i, j);
      edges.push({ u: i, v: j, weight: Math.round(raw / COST_DIVISOR) });
    }
  }
  return edges;
}

function buildPairingContext(
  entries: StandingEntry[],
  round: number,
  config: TournamentConfig,
  history: TournamentHistory,
  forbiddenPairs: Set<string>,
  unwantedPairs: Set<string>,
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
  const groupOf = new Int32Array(n);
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

  const clubKeys = sorted.map((e) => normalizeClubKey(e.player.club));
  const clubCounts = new Map<string, number>();
  const countryCounts = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const ck = clubKeys[i] ?? null;
    if (ck !== null) clubCounts.set(ck, (clubCounts.get(ck) ?? 0) + 1);
    const co = sorted[i]!.player.country.toUpperCase();
    countryCounts.set(co, (countryCounts.get(co) ?? 0) + 1);
  }
  let biggestCountrySize = 0;
  for (const c of countryCounts.values()) {
    if (c > biggestCountrySize) biggestCountrySize = c;
  }
  let localClub: string | null = null;
  if (config.geo.mainClubAdjustment && n > 0) {
    for (const [ck, cnt] of clubCounts) {
      if (cnt / n > config.geo.mainClubDetectionThreshold) {
        localClub = ck;
        break;
      }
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
    clubKeys,
    localClub,
    biggestCountrySize,
    forbiddenPairs,
    unwantedPairs,
    rng: makeRng(randomSeed ?? round * 2654435761),
  };
}

interface SolveAttempt {
  pairs: Array<[number, number]>;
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
      edgesConsidered: 0,
      usedSparseBand: false,
      bandWideningPasses: 0,
      matchingMs: 0,
      forcedForbidden: false,
    };
  }

  let edgesConsidered = 0;
  let usedSparseBand = false;
  let bandWideningPasses = 0;
  let matchingMs = 0;

  const useSparse = !forceExactDense && n > DENSE_EXACT_THRESHOLD;

  if (useSparse) {
    usedSparseBand = true;
    let bandWindow = 28;
    let seedWindow = 20;

    while (bandWindow < n) {
      bandWideningPasses++;
      const edges = buildSparseCandidateEdges(ctx, bandWindow, seedWindow, false);
      edgesConsidered = edges.length;
      const mStart = performance.now();
      const res = solveMaxWeightMatching(n, edges, { maxCardinality: true });
      matchingMs += performance.now() - mStart;

      if (res.pairs.length * 2 === n) {
        // Never accept an avoidable rematch or avoidable unwanted pair from a sparse window:
        // widen until clean, or fall through to the exact complete graph below.
        const hasRematchOrUnwanted = res.pairs.some(([u, v]) => {
          const pk = pairKey(ctx.entries[u]!.player.id, ctx.entries[v]!.player.id);
          return ctx.history.playedPairs.has(pk) || ctx.unwantedPairs.has(pk);
        });
        if (!hasRematchOrUnwanted) {
          return {
            pairs: res.pairs,
            edgesConsidered,
            usedSparseBand: true,
            bandWideningPasses,
            matchingMs,
            forcedForbidden: false,
          };
        }
      }

      bandWindow *= 2;
      seedWindow *= 2;
    }
    usedSparseBand = false;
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
      edgesConsidered,
      usedSparseBand: false,
      bandWideningPasses,
      matchingMs,
      forcedForbidden: false,
    };
  }

  if (allowForbiddenFallback && ctx.forbiddenPairs.size > 0) {
    edges = buildCompleteEdges(ctx, true);
    edgesConsidered = edges.length;
    const fStart = performance.now();
    res = solveMaxWeightMatching(n, edges, { maxCardinality: true });
    matchingMs += performance.now() - fStart;
    return {
      pairs: res.pairs,
      edgesConsidered,
      usedSparseBand: false,
      bandWideningPasses,
      matchingMs,
      forcedForbidden: true,
    };
  }

  return {
    pairs: res.pairs,
    edgesConsidered,
    usedSparseBand: false,
    bandWideningPasses,
    matchingMs,
    forcedForbidden: false,
  };
}

function scoreGroupOf(entry: StandingEntry, config: TournamentConfig): number {
  const mainScore = config.system === 'macmahon' ? entry.mms : entry.nbw;
  return Math.floor(mainScore + 1e-6);
}

function collectRoundWarnings(
  games: ReadonlyArray<Game>,
  history: TournamentHistory,
  priorGames: ReadonlyArray<Game>,
  config: TournamentConfig,
  round: number,
  forbiddenPairs: ReadonlySet<string>,
  unwantedPairs: ReadonlySet<string>,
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

    if (e1 && e2) {
      const gDiff = Math.abs(scoreGroupOf(e1, config) - scoreGroupOf(e2, config));
      if (gDiff >= 3) {
        warnings.push({
          code: 'LARGE_SCORE_GAP',
          message: `Score gap of ${gDiff} between ${name1} and ${name2}`,
          playerIds: [g.whiteId, g.blackId],
          table: g.table,
          scoreGap: gDiff,
        });
      }
    }
  }

  return warnings;
}

/**
 * Evaluate pairing warnings for a complete round's games (including locked and manually swapped pairings).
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
  return collectRoundWarnings(games, history, priorGames, config, round, forbiddenPairs, unwantedPairs);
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

  const forbiddenPairs = new Set<string>();
  const unwantedPairs = new Set<string>();
  for (const c of options.constraints ?? []) {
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
          forbiddenPairs,
          unwantedPairs,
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
          forbiddenPairs,
          unwantedPairs,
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
        forbiddenPairs,
        unwantedPairs,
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
      forbiddenPairs,
      unwantedPairs,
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
    config,
    round,
    forbiddenPairs,
    unwantedPairs,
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
    },
  };
}
