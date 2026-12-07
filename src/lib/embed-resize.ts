export const EMBED_RESIZE_MESSAGE_TYPE = 'nigiri:resize';
export const EMBED_REQUEST_RESIZE_MESSAGE_TYPE = 'nigiri:request-resize';
export const EMBED_MIN_HEIGHT = 120;
export const EMBED_MAX_HEIGHT = 20000;

export interface EmbedResizeMessage {
  type: typeof EMBED_RESIZE_MESSAGE_TYPE;
  slug: string;
  height: number;
}

export function normalizeEmbedHeight(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  const height = Math.ceil(raw);
  return Math.max(EMBED_MIN_HEIGHT, Math.min(EMBED_MAX_HEIGHT, height));
}

export function isEmbedResizeRequest(data: unknown): boolean {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as { type?: unknown }).type === EMBED_REQUEST_RESIZE_MESSAGE_TYPE
  );
}

export function buildEmbedResizeMessage(
  slug: string,
  rawHeight: number,
): EmbedResizeMessage | null {
  const height = normalizeEmbedHeight(rawHeight);
  if (height === null) return null;
  return {
    type: EMBED_RESIZE_MESSAGE_TYPE,
    slug,
    height,
  };
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function buildEmbedSnippet(embedUrl: string, title: string): string {
  const safeSrc = escapeHtmlAttr(embedUrl);
  const safeTitle = escapeHtmlAttr(title);
  const resizeScript = [
    '(function(){',
    'var sc=document.currentScript,f=sc&&sc.previousElementSibling;',
    'if(!f||f.tagName!=="IFRAME")return;',
    'var o=new URL(f.src).origin;',
    `function req(){if(f.contentWindow)f.contentWindow.postMessage({type:${JSON.stringify(EMBED_REQUEST_RESIZE_MESSAGE_TYPE)}},o)}`,
    'window.addEventListener("message",function(e){',
    `if(e.origin!==o||e.source!==f.contentWindow||!e.data||e.data.type!==${JSON.stringify(EMBED_RESIZE_MESSAGE_TYPE)}||typeof e.data.height!=="number")return;`,
    'var h=Math.ceil(e.data.height);',
    'if(!isFinite(h)||h<1)return;',
    `h=Math.max(${EMBED_MIN_HEIGHT},Math.min(${EMBED_MAX_HEIGHT},h));`,
    'var cs=getComputedStyle(f),b=cs.boxSizing==="border-box"?(parseFloat(cs.borderTopWidth)||0)+(parseFloat(cs.borderBottomWidth)||0):0;',
    'f.style.height=h+b+"px";',
    '});',
    'f.addEventListener("load",req);',
    'req();',
    '})();',
  ].join('');

  return [
    `<iframe src="${safeSrc}" title="${safeTitle}" style="width:100%;height:640px;border:1px solid #e4e4e7;border-radius:8px;background:#ffffff;" loading="lazy"></iframe>`,
    `<script>${resizeScript}</script>`,
  ].join('\n');
}
