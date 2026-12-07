import { describe, expect, it } from 'bun:test';
import jsQR from 'jsqr';
import {
  formatDisplayUrl,
  MAX_PUBLIC_RESULTS_URL_LEN,
  normalizeSafePublicUrl,
  qrPrintSizeMm,
  renderGobanQrSvg,
  resolveLiveResultsUrl,
  tryRenderGobanQrSvg,
} from '../src/lib/qr.ts';

/**
 * Rasterize the SVG primitives emitted by `renderGobanQrSvg` (white bg, Goban grid path,
 * finder rects/masks, structural square rects, and circular stone modules) into an RGBA buffer
 * so we can run a real independent QR decoder (`jsQR`) at physical print resolution.
 */
function rasterizeGobanQrSvg(svg: string, pxSize: number): Uint8ClampedArray {
  const vbMatch = svg.match(/viewBox="0 0 (\d+) (\d+)"/);
  if (!vbMatch) throw new Error('Missing viewBox');
  const vbW = Number(vbMatch[1]);
  const vbH = Number(vbMatch[2]);
  const scaleX = pxSize / vbW;
  const scaleY = pxSize / vbH;

  const rgba = new Uint8ClampedArray(pxSize * pxSize * 4);
  rgba.fill(255);

  const setPixel = (px: number, py: number, r: number, g: number, b: number) => {
    if (px < 0 || py < 0 || px >= pxSize || py >= pxSize) return;
    const idx = (py * pxSize + px) * 4;
    rgba[idx] = r;
    rgba[idx + 1] = g;
    rgba[idx + 2] = b;
    rgba[idx + 3] = 255;
  };

  const parseHex = (hex: string): [number, number, number] => {
    const clean = hex.replace('#', '');
    return [
      Number.parseInt(clean.slice(0, 2), 16),
      Number.parseInt(clean.slice(2, 4), 16),
      Number.parseInt(clean.slice(4, 6), 16),
    ];
  };

  const fillRect = (x: number, y: number, w: number, h: number, color: [number, number, number]) => {
    const x0 = Math.max(0, Math.floor(x * scaleX));
    const y0 = Math.max(0, Math.floor(y * scaleY));
    const x1 = Math.min(pxSize, Math.ceil((x + w) * scaleX));
    const y1 = Math.min(pxSize, Math.ceil((y + h) * scaleY));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        setPixel(px, py, color[0], color[1], color[2]);
      }
    }
  };

  // 1. Goban grid path (M x y H x2 / M x y V y2)
  const pathMatch = svg.match(/<path d="([^"]+)" stroke="([^"]+)" stroke-width="([^"]+)"/);
  if (pathMatch) {
    const d = pathMatch[1]!;
    const gridColor = parseHex(pathMatch[2]!);
    const sw = Number(pathMatch[3]!);
    for (const seg of d.matchAll(/M([\d.]+) ([\d.]+)([HV])([\d.]+)/g)) {
      const x1 = Number(seg[1]);
      const y1 = Number(seg[2]);
      const cmd = seg[3];
      const v2 = Number(seg[4]);
      if (cmd === 'H') {
        fillRect(Math.min(x1, v2), y1 - sw / 2, Math.abs(v2 - x1), sw, gridColor);
      } else {
        fillRect(x1 - sw / 2, Math.min(y1, v2), sw, Math.abs(v2 - y1), gridColor);
      }
    }
  }

  // 2. All rects in document order (skip full background rect, draw masks, finders, structural squares)
  let currentGroupFill: [number, number, number] = [0x11, 0x11, 0x11];
  const groupMatch = svg.match(/<g fill="([^"]+)">/);
  if (groupMatch) currentGroupFill = parseHex(groupMatch[1]!);

  const tokens = svg.match(/<rect [^>]+\/>|<circle [^>]+\/>/g) ?? [];
  for (const tok of tokens) {
    if (tok.startsWith('<rect ')) {
      const xM = tok.match(/x="([\d.]+)"/);
      const yM = tok.match(/y="([\d.]+)"/);
      const wM = tok.match(/width="([\d.]+)"/);
      const hM = tok.match(/height="([\d.]+)"/);
      if (!xM || !yM || !wM || !hM) continue; // skip root bg rect (no x/y)
      const fM = tok.match(/fill="([^"]+)"/);
      const color = fM ? parseHex(fM[1]!) : currentGroupFill;
      fillRect(Number(xM[1]), Number(yM[1]), Number(wM[1]), Number(hM[1]), color);
    } else if (tok.startsWith('<circle ')) {
      const cx = Number(tok.match(/cx="([\d.]+)"/)![1]);
      const cy = Number(tok.match(/cy="([\d.]+)"/)![1]);
      const r = Number(tok.match(/r="([\d.]+)"/)![1]);
      const x0 = Math.max(0, Math.floor((cx - r) * scaleX));
      const y0 = Math.max(0, Math.floor((cy - r) * scaleY));
      const x1 = Math.min(pxSize, Math.ceil((cx + r) * scaleX));
      const y1 = Math.min(pxSize, Math.ceil((cy + r) * scaleY));
      for (let py = y0; py < y1; py++) {
        const my = (py + 0.5) / scaleY;
        for (let px = x0; px < x1; px++) {
          const mx = (px + 0.5) / scaleX;
          const dx = mx - cx;
          const dy = my - cy;
          if (dx * dx + dy * dy <= r * r) {
            setPixel(px, py, currentGroupFill[0], currentGroupFill[1], currentGroupFill[2]);
          }
        }
      }
    }
  }

  return rgba;
}

describe('Goban QR & live results URL helpers', () => {
  it('resolves custom http/https URLs first and falls back on invalid, credential-bearing, or oversized URLs', () => {
    expect(
      resolveLiveResultsUrl(
        'https://club.example.org/pincer-2027',
        'https://nigiri.example.com',
        'pincer-2027',
      ),
    ).toBe('https://club.example.org/pincer-2027');

    expect(resolveLiveResultsUrl('   ', 'https://nigiri.example.com/', 'pincer-2027')).toBe(
      'https://nigiri.example.com/p/pincer-2027',
    );

    expect(
      resolveLiveResultsUrl('javascript:alert(1)', 'https://nigiri.example.com', 'pincer-2027'),
    ).toBe('https://nigiri.example.com/p/pincer-2027');

    // Credential-bearing URLs must be rejected and never leaked
    expect(normalizeSafePublicUrl('https://user:secret@club.example.org/pincer')).toBeNull();
    expect(
      resolveLiveResultsUrl(
        'https://user:secret@club.example.org/pincer',
        'https://nigiri.example.com',
        'pincer-2027',
      ),
    ).toBe('https://nigiri.example.com/p/pincer-2027');

    // Unicode URL that is < 300 raw chars but expands past 300 chars when URL-encoded
    const expandedUnicodeUrl = `https://x.de/${'界'.repeat(40)}`;
    expect(expandedUnicodeUrl.length).toBeLessThan(MAX_PUBLIC_RESULTS_URL_LEN);
    expect(normalizeSafePublicUrl(expandedUnicodeUrl)).toBeNull();

    // Malformed non-string legacy values must never throw
    expect(normalizeSafePublicUrl(42)).toBeNull();
    expect(normalizeSafePublicUrl({ href: 'https://club.example.org' })).toBeNull();
    expect(resolveLiveResultsUrl(42, 'https://nigiri.example.com', 'pincer-2027')).toBe(
      'https://nigiri.example.com/p/pincer-2027',
    );

    // Long generated fallback URL (> 300 chars) is preserved for print footer rather than returning null
    const longHost = `https://${'sub.'.repeat(60)}example.org`;
    const longSlug = 'a'.repeat(80);
    const resolvedLong = resolveLiveResultsUrl('', longHost, longSlug);
    expect(resolvedLong).toBe(`${longHost}/p/${longSlug}`);
    expect(resolvedLong!.length).toBeGreaterThan(MAX_PUBLIC_RESULTS_URL_LEN);

    expect(resolveLiveResultsUrl('', '', 'pincer-2027')).toBeNull();
  });

  it('formats display URLs cleanly without protocol, credentials, or trailing slash', () => {
    expect(formatDisplayUrl('https://nigiri.example.com/p/pincer-2027/')).toBe(
      'nigiri.example.com/p/pincer-2027',
    );
    expect(formatDisplayUrl('http://club.example.org/')).toBe('club.example.org');
    expect(formatDisplayUrl('https://user:pass@club.example.org/pincer/')).toBe(
      'club.example.org/pincer',
    );
  });

  it('degrades gracefully when tryRenderGobanQrSvg receives an oversized payload', () => {
    const huge = `https://x.de/${'a'.repeat(4000)}`;
    expect(tryRenderGobanQrSvg(huge)).toBeNull();
    expect(tryRenderGobanQrSvg('')).toBeNull();
  });

  it('decodes rasterized Goban QR SVGs with jsQR at 300 DPI print size for short, typical, and max-length URLs', () => {
    const maxLenPrefix = 'https://club.example.org/turniere/2027/pincer?view=live&slug=';
    const maxLenUrl = maxLenPrefix + 'a'.repeat(MAX_PUBLIC_RESULTS_URL_LEN - maxLenPrefix.length);
    expect(maxLenUrl.length).toBe(MAX_PUBLIC_RESULTS_URL_LEN);

    const cases = [
      'https://club.example.org/pincer',
      'https://nigiri.example.com/p/pincer-2027',
      maxLenUrl,
    ];

    for (const url of cases) {
      const svg = renderGobanQrSvg(url);
      expect(svg.startsWith('<svg ')).toBe(true);
      expect(svg.endsWith('</svg>')).toBe(true);
      // 4-module quiet zone + 3 crisp 8x8 white finder masks
      expect((svg.match(/width="8" height="8" fill="#ffffff"/g) ?? []).length).toBe(3);

      // Rasterize at 300 DPI for actual physical print size (20mm -> 236px, 24mm -> 283px)
      const mm = qrPrintSizeMm(url);
      const pxAt300Dpi = Math.round((mm / 25.4) * 300);
      const rgba = rasterizeGobanQrSvg(svg, pxAt300Dpi);
      const decoded = jsQR(rgba, pxAt300Dpi, pxAt300Dpi, { inversionAttempts: 'dontInvert' });
      expect(decoded?.data).toBe(url);
    }
  });
});
