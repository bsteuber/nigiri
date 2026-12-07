<script lang="ts">
  import PublicViewContent from '$lib/components/PublicViewContent.svelte';
  import { buildEmbedResizeMessage, isEmbedResizeRequest } from '$lib/embed-resize.ts';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();

  let measureRoot = $state<HTMLDivElement | null>(null);

  $effect(() => {
    const el = measureRoot;
    const slug = data.pub.slug;
    if (typeof window === 'undefined' || window.parent === window || !el) return;

    let disposed = false;
    let lastSentHeight: number | null = null;
    let rafId: number | null = null;
    let pendingForce = false;

    const sendNow = (force: boolean) => {
      if (disposed) return;
      const msg = buildEmbedResizeMessage(slug, el.getBoundingClientRect().height);
      if (!msg) return;
      if (!force && msg.height === lastSentHeight) return;
      lastSentHeight = msg.height;
      window.parent.postMessage(msg, '*');
    };

    const scheduleSend = (force = false) => {
      if (disposed) return;
      if (force) pendingForce = true;
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        const shouldForce = pendingForce;
        pendingForce = false;
        sendNow(shouldForce);
      });
    };

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => scheduleSend(false))
        : null;
    ro?.observe(el);

    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      if (isEmbedResizeRequest(event.data)) {
        scheduleSend(true);
      }
    };
    const onLoad = () => scheduleSend(false);

    window.addEventListener('message', onMessage);
    window.addEventListener('load', onLoad);
    document.fonts?.ready.then(() => scheduleSend(false)).catch(() => {});

    scheduleSend(true);

    return () => {
      disposed = true;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      ro?.disconnect();
      window.removeEventListener('message', onMessage);
      window.removeEventListener('load', onLoad);
    };
  });
</script>

<svelte:head>
  <title>{data.pub.name} — Nigiri</title>
</svelte:head>

<div class="embed-measure-root" bind:this={measureRoot}>
  {#key data.pub.slug}
    <PublicViewContent initial={data.pub} embed={true} origin={data.origin} />
  {/key}
</div>

<style>
  :global(html:has(.embed-measure-root)),
  :global(body:has(.embed-measure-root)) {
    height: auto;
    min-height: 0;
    background: #ffffff;
  }
  .embed-measure-root {
    display: flow-root;
    background: #ffffff;
  }
</style>
