<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { replaceState } from '$app/navigation';
  import { page } from '$app/stores';
  import { currentLang, t, type Lang } from '$lib/i18n.ts';
  import { resolveLiveResultsUrl } from '$lib/qr.ts';
  import PrintPairingsSheet from '$lib/components/PrintPairingsSheet.svelte';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();

  let clientLang = $state<Lang | null>(null);
  const lang = $derived<Lang>(clientLang ?? data.lang);
  $effect(() => currentLang.subscribe((v) => (clientLang = v)));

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
  <title>
    {data.tournament.name} — {t('round', lang)} {data.round.roundNumber}/{data.tournament.config.totalRounds}
  </title>
  {@html '<style>@page { size: A4 portrait; margin: 10mm; }</style>'}
</svelte:head>

<div class="print-toolbar no-print">
  <a href="/t/{data.tournament.slug}" class="btn btn-sm">{t('backToTdDesk', lang)}</a>
  <button type="button" class="btn btn-primary btn-sm" onclick={() => window.print()}>
    {t('printNow', lang)} (A4)
  </button>
</div>

<PrintPairingsSheet
  tournamentName={data.tournament.name}
  location={data.tournament.config.location}
  startDate={data.tournament.config.startDate}
  endDate={data.tournament.config.endDate}
  totalRounds={data.tournament.config.totalRounds}
  roundNumber={data.round.roundNumber}
  isDraft={data.round.status === 'draft'}
  evenKomi={data.tournament.config.handicap.evenKomi}
  handicapKomi={data.tournament.config.handicap.handicapKomi}
  games={data.round.games}
  players={data.players}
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
</style>
