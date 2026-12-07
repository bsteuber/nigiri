<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { replaceState } from '$app/navigation';
  import { page } from '$app/stores';
  import { currentLang, t, type Lang } from '$lib/i18n.ts';
  import { resolveLiveResultsUrl } from '$lib/qr.ts';
  import PrintWalllistSheet from '$lib/components/PrintWalllistSheet.svelte';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();

  let clientLang = $state<Lang | null>(null);
  const lang = $derived<Lang>(clientLang ?? data.lang);
  $effect(() => currentLang.subscribe((v) => (clientLang = v)));

  const isLandscape = $derived(data.roundCount >= 6);
  const liveResultsUrl = $derived(
    resolveLiveResultsUrl(
      data.tournament.config.publicResultsUrl,
      data.origin,
      data.tournament.slug,
    ),
  );

  onMount(() => {
    if ($page.url.searchParams.get('autoprint') === '1') {
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('autoprint');
      void tick().then(() => {
        replaceState(cleanUrl.pathname + cleanUrl.search + cleanUrl.hash, $page.state);
        requestAnimationFrame(() => window.print());
      });
    }
  });
</script>

<svelte:head>
  <title>{data.tournament.name} — {t('round', lang)} {data.roundCount}/{data.tournament.config.totalRounds}</title>
  {#if isLandscape}
    {@html '<style>@page { size: A4 landscape; margin: 10mm; }</style>'}
  {:else}
    {@html '<style>@page { size: A4 portrait; margin: 10mm; }</style>'}
  {/if}
</svelte:head>

<div class="print-toolbar no-print" class:wide-toolbar={isLandscape}>
  <a href="/t/{data.tournament.slug}" class="btn btn-sm">{t('backToTdDesk', lang)}</a>
  <button type="button" class="btn btn-primary btn-sm" onclick={() => window.print()}>
    {t('printNow', lang)} (A4{isLandscape ? ' Landscape' : ''})
  </button>
</div>

<PrintWalllistSheet
  tournamentName={data.tournament.name}
  location={data.tournament.config.location}
  startDate={data.tournament.config.startDate}
  endDate={data.tournament.config.endDate}
  totalRounds={data.tournament.config.totalRounds}
  roundCount={data.roundCount}
  hasDraftIncluded={data.hasDraftIncluded}
  placementCriteria={data.tournament.config.placementCriteria}
  useDeclaredRank={data.tournament.config.useDeclaredRank}
  standings={data.standings}
  {lang}
  {liveResultsUrl}
/>

<style>
  .print-toolbar {
    max-width: 210mm;
    margin: 12px auto 0;
    padding: 0 12px;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .wide-toolbar {
    max-width: 297mm;
  }
</style>
