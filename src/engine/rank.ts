/**
 * Go rank encoding:
 *   -30 = 30k .. -1 = 1k
 *     0 = 1d  ..  8 = 9d
 *     9 = 1p  .. 17 = 9p
 */

export const MIN_RANK = -30;
export const MAX_AMATEUR_RANK = 8;
export const MAX_RANK = 17;

/** Parse strings like "30k", "1 Kyu", "4 Dan", "6d", "2p", "1 pro" into internal rank. */
export function parseRank(input: string): number {
  const cleaned = input.trim().toLowerCase();
  const match = cleaned.match(/^(\d{1,2})\s*(k|kyu|d|dan|p|pro)$/);
  if (!match) {
    throw new Error(`Invalid Go rank: "${input}"`);
  }
  const value = Number.parseInt(match[1]!, 10);
  const unit = match[2]!;
  if (unit === 'k' || unit === 'kyu') {
    if (value < 1 || value > 30) {
      throw new Error(`Kyu rank out of range (1k..30k): "${input}"`);
    }
    return -value;
  }
  if (unit === 'd' || unit === 'dan') {
    if (value < 1 || value > 9) {
      throw new Error(`Dan rank out of range (1d..9d): "${input}"`);
    }
    return value - 1;
  }
  if (value < 1 || value > 9) {
    throw new Error(`Pro rank out of range (1p..9p): "${input}"`);
  }
  return 8 + value;
}

/** Format internal rank as compact string: "30k", "1k", "1d", "9d", "1p". */
export function formatRank(rank: number, uppercase = false): string {
  const clamped = Math.max(MIN_RANK, Math.min(MAX_RANK, Math.round(rank)));
  let out: string;
  if (clamped < 0) {
    out = `${-clamped}k`;
  } else if (clamped <= MAX_AMATEUR_RANK) {
    out = `${clamped + 1}d`;
  } else {
    out = `${clamped - MAX_AMATEUR_RANK}p`;
  }
  return uppercase ? out.toUpperCase() : out;
}

/** Convert internal rank to approximate EGF GoR (1d = 2100, 1k = 2000, 20k = 100). */
export function rankToRating(rank: number): number {
  const clamped = Math.max(MIN_RANK, Math.min(MAX_RANK, Math.round(rank)));
  if (clamped <= MAX_AMATEUR_RANK) {
    return 2100 + clamped * 100;
  }
  // Pro ranks in EGF roughly map around 2700+
  return 2700 + (clamped - MAX_AMATEUR_RANK) * 30;
}

/** Convert EGF GoR rating to nearest amateur rank (clamped to -30..8). */
export function ratingToRank(rating: number): number {
  const raw = Math.round((rating - 2100) / 100);
  return Math.max(MIN_RANK, Math.min(MAX_AMATEUR_RANK, raw));
}

/**
 * Effective rank for pairing: when rating is present (> -900), correlates rank with rating
 * (matching EGF/Pairgoth behavior where 2050..2149 -> 1d), clamped to [MIN_RANK, MAX_RANK].
 * If `useDeclaredRank` is true, returns the player's declared rank directly.
 */
export function effectiveRank(rank: number, rating: number | undefined, useDeclaredRank: boolean): number {
  if (useDeclaredRank || rating === undefined || !Number.isFinite(rating) || rating <= -900) {
    return Math.max(MIN_RANK, Math.min(MAX_RANK, Math.round(rank)));
  }
  if (rank > MAX_AMATEUR_RANK) {
    return Math.min(MAX_RANK, Math.round(rank));
  }
  return ratingToRank(rating);
}
