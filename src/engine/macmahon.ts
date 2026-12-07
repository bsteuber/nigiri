import { effectiveRank, MAX_RANK, MIN_RANK } from './rank.ts';
import type { Player, TournamentConfig } from './types.ts';

export interface AutoBarBounds {
  min: number;
  target: number;
  softMax: number;
  overflowWarn: number;
}

export interface AutoBarResult {
  mmBar: number;
  topGroupCount: number;
  minTopRank: number | null;
  maxTopRank: number | null;
  candidateCount: number;
  usedPreliminary: boolean;
  suggestSupergroup: boolean;
  bounds: AutoBarBounds;
}

/**
 * Target whole-rank top-group size bounds by round count.
 * Uses tight regional targets (e.g. 5 rounds -> target 12, soft max 16) while
 * warning about a Supergroup only near the true 2^R overflow ceiling (e.g. >24 in 5 rounds).
 */
export function getAutoBarBounds(totalRounds: number): AutoBarBounds {
  const r = Math.max(1, Math.round(totalRounds || 5));
  if (r <= 3) {
    return { min: 6, target: 8, softMax: 8, overflowWarn: 8 };
  }
  if (r === 4) {
    return { min: 8, target: 11, softMax: 14, overflowWarn: 16 };
  }
  if (r === 5) {
    return { min: 8, target: 12, softMax: 16, overflowWarn: 24 };
  }
  if (r === 6) {
    return { min: 10, target: 16, softMax: 22, overflowWarn: 32 };
  }
  return {
    min: Math.min(2 * r, 20),
    target: Math.min(3 * r, 32),
    softMax: Math.min(4 * r, 42),
    overflowWarn: Math.min(5 * r, 56),
  };
}

/**
 * Compute an automatic whole-rank MacMahon top-group bar from the tournament field.
 *
 * - Never splits a rank group by rating.
 * - Uses confirmed (`status === 'final'`) players; optionally previews from preliminary
 *   players when 0 players are confirmed yet (`fallbackToPreliminary: true`).
 * - Scales bounds smoothly downward for small fields (< 24 players).
 * - Prefers ranks within [min, softMax] closest to `target` (mild tie-break toward even
 *   count, then tighter/higher rank).
 * - Across clumpy rank boundaries, avoids tiny top groups (< totalRounds) and balances
 *   under-sizing vs over-sizing cleanly without excluding equal-rank peers.
 */
export function computeAutoMmBar(
  players: ReadonlyArray<Player>,
  config: TournamentConfig,
  options: { fallbackToPreliminary?: boolean } = {},
): AutoBarResult {
  const baseBounds = getAutoBarBounds(config.totalRounds);
  const finalPlayers = players.filter((p) => p.status === 'final');
  let pool = finalPlayers;
  let usedPreliminary = false;
  if (pool.length === 0 && options.fallbackToPreliminary && players.length > 0) {
    pool = [...players];
    usedPreliminary = true;
  }

  const floor = Math.max(MIN_RANK, Math.min(MAX_RANK, Math.round(config.macmahon.mmFloor)));
  const fallbackBar = Math.max(floor, Math.min(MAX_RANK, Math.round(config.macmahon.mmBar)));

  if (pool.length === 0) {
    return {
      mmBar: fallbackBar,
      topGroupCount: 0,
      minTopRank: null,
      maxTopRank: null,
      candidateCount: 0,
      usedPreliminary,
      suggestSupergroup: false,
      bounds: baseBounds,
    };
  }

  const ranks = pool.map((p) =>
    Math.max(
      floor,
      Math.min(MAX_RANK, effectiveRank(p.rank, p.rating, config.useDeclaredRank)),
    ),
  );
  const maxRank = Math.max(...ranks);

  if (pool.length === 1) {
    return {
      mmBar: maxRank,
      topGroupCount: 1,
      minTopRank: maxRank,
      maxTopRank: maxRank,
      candidateCount: 1,
      usedPreliminary,
      suggestSupergroup: false,
      bounds: baseBounds,
    };
  }

  const n = pool.length;
  const effTarget =
    n < 24
      ? Math.min(baseBounds.target, Math.max(2, Math.round(n * 0.5)))
      : baseBounds.target;
  const effMin =
    n < 24
      ? Math.min(baseBounds.min, Math.max(2, Math.floor(n * 0.35)))
      : baseBounds.min;
  const effSoftMax =
    n < 24
      ? Math.min(baseBounds.softMax, Math.max(effTarget + 2, Math.ceil(n * 0.75)))
      : baseBounds.softMax;

  const bounds: AutoBarBounds = {
    min: effMin,
    target: effTarget,
    softMax: effSoftMax,
    overflowWarn: baseBounds.overflowWarn,
  };

  // Distinct candidate ranks in descending order, each with cumulative top-group count
  const rankCounts = new Map<number, number>();
  for (const r of ranks) {
    rankCounts.set(r, (rankCounts.get(r) ?? 0) + 1);
  }
  const distinctDesc = [...rankCounts.keys()].sort((a, b) => b - a);
  const candidates: Array<{ rank: number; count: number }> = [];
  let running = 0;
  for (const r of distinctDesc) {
    running += rankCounts.get(r)!;
    candidates.push({ rank: r, count: running });
  }

  // 1. Prefer whole-rank candidates inside [effMin, effSoftMax]
  const inBand = candidates.filter((c) => c.count >= effMin && c.count <= effSoftMax);
  let chosen: { rank: number; count: number };

  if (inBand.length > 0) {
    inBand.sort((a, b) => {
      const da = Math.abs(a.count - effTarget);
      const db = Math.abs(b.count - effTarget);
      if (da !== db) return da - db;
      // Mild tie-breaker: prefer even count (without ever splitting a rank)
      const aOdd = a.count % 2;
      const bOdd = b.count % 2;
      if (aOdd !== bOdd) return aOdd - bOdd;
      // Still tied: prefer higher rank (tighter top group)
      return b.rank - a.rank;
    });
    chosen = inBand[0]!;
  } else {
    // 2. Clumpy boundary: pick between largest count < effMin and smallest count > effSoftMax
    let below: { rank: number; count: number } | null = null;
    let above: { rank: number; count: number } | null = null;
    for (const c of candidates) {
      if (c.count < effMin) below = c;
      else if (c.count > effSoftMax && above === null) above = c;
    }

    if (below && !above) {
      chosen = below;
    } else if (!below && above) {
      chosen = above;
    } else if (below && above) {
      // Strictly fewer players than rounds cannot fill R rounds without immediate draw-downs
      const hardMinViable = Math.min(Math.max(2, Math.round(config.totalRounds || 5)), effMin);
      if (below.count < hardMinViable) {
        chosen = above;
      } else {
        const underPenalty = (effMin - below.count) * 2.0;
        const overPenalty = (above.count - effSoftMax) * 1.0;
        if (underPenalty < overPenalty) {
          chosen = below;
        } else if (overPenalty < underPenalty) {
          chosen = above;
        } else {
          // Equal penalty: prefer tighter top group (higher rank)
          chosen = below;
        }
      }
    } else {
      chosen = candidates[0]!;
    }
  }

  return {
    mmBar: chosen.rank,
    topGroupCount: chosen.count,
    minTopRank: chosen.rank,
    maxTopRank: maxRank,
    candidateCount: pool.length,
    usedPreliminary,
    suggestSupergroup: chosen.count > baseBounds.overflowWarn && !config.macmahon.supergroupEnabled,
    bounds,
  };
}

/**
 * Resolve the effective TournamentConfig for standings/pairing.
 * - When `autoBar` is enabled and no rounds exist yet (`roundCount === 0`), computes `mmBar` live.
 * - Once Round 1 exists (`roundCount > 0`), `mmBar` is strictly frozen at the stored value.
 */
export function resolveEffectiveConfig(
  players: ReadonlyArray<Player>,
  config: TournamentConfig,
  roundCount: number,
): TournamentConfig {
  if (config.system !== 'macmahon' || !config.macmahon.autoBar || roundCount > 0) {
    return config;
  }
  const auto = computeAutoMmBar(players, config);
  if (auto.mmBar === config.macmahon.mmBar) {
    return config;
  }
  return {
    ...config,
    macmahon: {
      ...config.macmahon,
      mmBar: auto.mmBar,
    },
  };
}
