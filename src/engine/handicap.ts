import { effectiveRank, MIN_RANK } from './rank.ts';
import type { HandicapConfig, PairingSystem, Player } from './types.ts';

/**
 * Compute pseudo-rank used for handicap calculation.
 * In MacMahon with useMMS=true, derives pseudo-rank from current MMS (mms + MIN_RANK);
 * otherwise uses the player's effective/declared rank.
 */
export function handicapPseudoRank(
  player: Player,
  currentMms: number,
  system: PairingSystem,
  config: HandicapConfig,
  useDeclaredRank: boolean,
): number {
  if (system === 'macmahon' && config.useMMS) {
    return Math.round(currentMms) + MIN_RANK;
  }
  return effectiveRank(player.rank, player.rating, useDeclaredRank);
}

/**
 * Compute handicap stones given by `white` to `black` (0 when even or black is stronger).
 * Caps both pseudo-ranks at `min(config.rankThreshold, mmBar)` in MacMahon (so games
 * inside the top group are always even while keeping dan games even when bar > threshold),
 * subtracts `config.correction`, and clamps to [0, config.ceiling].
 */
export function computeHandicap(
  white: Player,
  black: Player,
  whiteMms: number,
  blackMms: number,
  system: PairingSystem,
  config: HandicapConfig,
  useDeclaredRank: boolean,
  mmBar?: number,
): number {
  if (config.ceiling <= 0) return 0;
  const effectiveThreshold =
    system === 'macmahon' && mmBar !== undefined
      ? Math.min(config.rankThreshold, mmBar)
      : config.rankThreshold;
  const prWhite = Math.min(
    handicapPseudoRank(white, whiteMms, system, config, useDeclaredRank),
    effectiveThreshold,
  );
  const prBlack = Math.min(
    handicapPseudoRank(black, blackMms, system, config, useDeclaredRank),
    effectiveThreshold,
  );
  const diff = prWhite - prBlack;
  if (diff <= 0 || diff < config.correction) return 0;
  const reduced = diff - Math.max(0, config.correction);
  return Math.max(0, Math.min(config.ceiling, reduced));
}

export function computeKomi(
  handicap: number,
  config: Pick<HandicapConfig, 'evenKomi' | 'handicapKomi'>,
): number {
  return handicap > 0 ? config.handicapKomi : config.evenKomi;
}
