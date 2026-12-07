import { encode, QrCodeDataType } from 'uqr';

export const MAX_PUBLIC_RESULTS_URL_LEN = 300;

/**
 * Validate and normalize a public live-results URL (http/https only, no credentials, optional max length).
 * Accepts `unknown` defensively so malformed legacy config values never throw during public reads.
 */
export function normalizeSafePublicUrl(
  raw: unknown,
  maxLength: number = MAX_PUBLIC_RESULTS_URL_LEN,
): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;
  const serialized = parsed.toString();
  if (serialized.length > maxLength) return null;
  return serialized;
}

/**
 * Resolve the canonical live-results URL to encode in printed QR codes and share cards.
 * Uses a custom tournament page URL when configured and valid (<= 300 chars), falling back
 * to Nigiri's `/p/<slug>` (preserving the generated URL even for long hostnames/slugs).
 */
export function resolveLiveResultsUrl(
  customUrl: unknown,
  origin: string | undefined | null,
  slug: string,
): string | null {
  const safeCustom = normalizeSafePublicUrl(customUrl, MAX_PUBLIC_RESULTS_URL_LEN);
  if (safeCustom) return safeCustom;

  const cleanOrigin = origin?.trim().replace(/\/+$/, '') ?? '';
  if (!cleanOrigin || !slug) return null;
  return normalizeSafePublicUrl(`${cleanOrigin}/p/${encodeURIComponent(slug)}`, Number.POSITIVE_INFINITY);
}

/**
 * Human-readable URL label for print footers (strips protocol, credentials if any, and trailing slash).
 */
export function formatDisplayUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.username = '';
    parsed.password = '';
    return parsed.toString().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  } catch {
    return url.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  }
}

/**
 * Choose physical print size (in mm) from the actual QR matrix size so every symbol
 * maintains >= 0.45mm per module (comfortably scannable at 300 DPI laser print & phone cameras).
 */
export function qrPrintSizeMm(text: string, options: Pick<GobanQrOptions, 'border' | 'ecc'> = {}): number {
  if (!text) return 20;
  try {
    const border = Math.max(4, Math.round(options.border ?? 4));
    const ecc = options.ecc ?? 'M';
    const { size } = encode(text, { ecc, border });
    return Math.max(20, Math.min(36, Math.ceil(size * 0.45)));
  } catch {
    return 20;
  }
}

export interface GobanQrOptions {
  /** Quiet-zone margin in modules (default 4 per ISO/IEC 18004). */
  border?: number;
  /** Subtle Goban grid stroke color (default #c4c4c8). */
  gridColor?: string;
  /** Stone & finder ink color (default #111111). */
  stoneColor?: string;
  /** Error correction level (default 'M'). */
  ecc?: 'L' | 'M' | 'Q' | 'H';
}

/**
 * Render a scannable Go-board ("Goban") styled QR code as a self-contained SVG string.
 *
 * Scannability invariants:
 * - Full 4-module pure-white quiet zone around the matrix (ISO/IEC 18004).
 * - Structural QR patterns (3 corner 7x7 Position finders + 8x8 white masks, Timing lines,
 *   and Version 2+ Alignment patterns) are rendered as crisp geometric squares.
 * - Data & format dark modules render as circular black Go stones (r = 0.45) centered on
 *   faint hairline Goban grid intersections (stroke-width = 0.11).
 */
export function renderGobanQrSvg(text: string, options: GobanQrOptions = {}): string {
  const border = Math.max(4, Math.round(options.border ?? 4));
  const gridColor = options.gridColor ?? '#c4c4c8';
  const stoneColor = options.stoneColor ?? '#111111';
  const ecc = options.ecc ?? 'M';

  const qr = encode(text, { ecc, border });
  const { size, data, types } = qr;
  const coreStart = border;
  const coreEnd = size - border;

  // Goban grid lines spanning the core module centers
  const gridPaths: string[] = [];
  const lineMin = coreStart + 0.5;
  const lineMax = coreEnd - 0.5;
  for (let i = coreStart; i < coreEnd; i++) {
    const c = i + 0.5;
    gridPaths.push(`M${lineMin} ${c}H${lineMax}`);
    gridPaths.push(`M${c} ${lineMin}V${lineMax}`);
  }

  // Three 7x7 corner finder origins (inside the bordered coordinate space)
  const finderOrigins: Array<[number, number, number, number]> = [
    // [finderX, finderY, maskX, maskY] — mask covers 7x7 finder + 1-module separator (8x8)
    [coreStart, coreStart, coreStart, coreStart],
    [coreEnd - 7, coreStart, coreEnd - 8, coreStart],
    [coreStart, coreEnd - 7, coreStart, coreEnd - 8],
  ];

  const finderMasks = finderOrigins
    .map(([, , mx, my]) => `<rect x="${mx}" y="${my}" width="8" height="8" fill="#ffffff"/>`)
    .join('');

  const finderShapes = finderOrigins
    .map(
      ([fx, fy]) =>
        `<rect x="${fx}" y="${fy}" width="7" height="7" rx="0.4" fill="${stoneColor}"/>` +
        `<rect x="${fx + 1}" y="${fy + 1}" width="5" height="5" rx="0.2" fill="#ffffff"/>` +
        `<rect x="${fx + 2}" y="${fy + 2}" width="3" height="3" rx="0.25" fill="${stoneColor}"/>`,
    )
    .join('');

  // Keep Timing & Alignment structural modules as crisp squares; render data modules as Go stones
  const structuralSquares: string[] = [];
  const stones: string[] = [];
  for (let y = coreStart; y < coreEnd; y++) {
    const row = data[y];
    const typeRow = types[y];
    if (!row || !typeRow) continue;
    for (let x = coreStart; x < coreEnd; x++) {
      if (!row[x]) continue;
      const cellType = typeRow[x];
      if (cellType === QrCodeDataType.Position) continue;
      if (cellType === QrCodeDataType.Alignment || cellType === QrCodeDataType.Timing) {
        structuralSquares.push(`<rect x="${x + 0.05}" y="${y + 0.05}" width="0.9" height="0.9"/>`);
      } else {
        stones.push(`<circle cx="${x + 0.5}" cy="${y + 0.5}" r="0.45"/>`);
      }
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="geometricPrecision" role="img" aria-label="QR code">` +
    `<rect width="${size}" height="${size}" fill="#ffffff"/>` +
    `<path d="${gridPaths.join('')}" stroke="${gridColor}" stroke-width="0.11" stroke-linecap="square" fill="none"/>` +
    finderMasks +
    finderShapes +
    `<g fill="${stoneColor}">${structuralSquares.join('')}${stones.join('')}</g>` +
    `</svg>`
  );
}

/**
 * Defensive wrapper around `renderGobanQrSvg` so oversized or unexpected payloads
 * degrade cleanly to null (text-only URL fallback) instead of throwing during SSR or UI rendering.
 */
export function tryRenderGobanQrSvg(text: string, options: GobanQrOptions = {}): string | null {
  if (!text) return null;
  try {
    return renderGobanQrSvg(text, options);
  } catch {
    return null;
  }
}
