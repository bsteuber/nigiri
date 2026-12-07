<script lang="ts">
  import PublicViewContent from '$lib/components/PublicViewContent.svelte';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();
</script>

<svelte:head>
  <title>{data.pub.name} — Nigiri Live</title>
</svelte:head>

{#key data.pub.slug}
  <PublicViewContent initial={data.pub} embed={false} origin={data.origin} />
{/key}
