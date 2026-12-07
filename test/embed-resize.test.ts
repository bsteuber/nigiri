import { describe, expect, test } from 'bun:test';
import {
  buildEmbedResizeMessage,
  buildEmbedSnippet,
  EMBED_MAX_HEIGHT,
  EMBED_MIN_HEIGHT,
  EMBED_REQUEST_RESIZE_MESSAGE_TYPE,
  EMBED_RESIZE_MESSAGE_TYPE,
  isEmbedResizeRequest,
  normalizeEmbedHeight,
} from '../src/lib/embed-resize.ts';

describe('embed auto-resize helpers', () => {
  test('normalizeEmbedHeight rounds up, clamps, and rejects invalid values', () => {
    expect(normalizeEmbedHeight(512.2)).toBe(513);
    expect(normalizeEmbedHeight(40)).toBe(EMBED_MIN_HEIGHT);
    expect(normalizeEmbedHeight(50000)).toBe(EMBED_MAX_HEIGHT);

    expect(normalizeEmbedHeight(0)).toBeNull();
    expect(normalizeEmbedHeight(-10)).toBeNull();
    expect(normalizeEmbedHeight(Number.NaN)).toBeNull();
    expect(normalizeEmbedHeight(Number.POSITIVE_INFINITY)).toBeNull();
    expect(normalizeEmbedHeight('500')).toBeNull();
    expect(normalizeEmbedHeight(true)).toBeNull();
    expect(normalizeEmbedHeight(null)).toBeNull();
  });

  test('buildEmbedResizeMessage and isEmbedResizeRequest match protocol', () => {
    expect(buildEmbedResizeMessage('demo-turnier', 432.1)).toEqual({
      type: EMBED_RESIZE_MESSAGE_TYPE,
      slug: 'demo-turnier',
      height: 433,
    });
    expect(buildEmbedResizeMessage('demo-turnier', 0)).toBeNull();

    expect(isEmbedResizeRequest({ type: EMBED_REQUEST_RESIZE_MESSAGE_TYPE })).toBe(true);
    expect(isEmbedResizeRequest({ type: EMBED_RESIZE_MESSAGE_TYPE })).toBe(false);
    expect(isEmbedResizeRequest(null)).toBe(false);
    expect(isEmbedResizeRequest('nigiri:request-resize')).toBe(false);
  });

  test('buildEmbedSnippet escapes HTML attributes and binds to preceding iframe without duplicate IDs', () => {
    const html = buildEmbedSnippet(
      'https://nigiri.example.com/embed/demo-turnier',
      '3. "Pincer" <Test> & Co',
    );
    expect(html).not.toContain('id="');
    expect(html).toContain('document.currentScript');
    expect(html).toContain('previousElementSibling');
    expect(html).toContain('src="https://nigiri.example.com/embed/demo-turnier"');
    expect(html).toContain('title="3. &quot;Pincer&quot; &lt;Test&gt; &amp; Co"');
    expect(html).toContain('e.origin!==o||e.source!==f.contentWindow');
    expect(html).toContain(EMBED_RESIZE_MESSAGE_TYPE);
    expect(html).toContain(EMBED_REQUEST_RESIZE_MESSAGE_TYPE);
  });
});
