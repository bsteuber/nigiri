<script lang="ts">
  import { egfFileExtension } from '../../engine/formats/egf.ts';
  import type { FullTdTournamentState } from '../../server/tournaments.ts';
  import { buildEmbedSnippet } from '$lib/embed-resize.ts';
  import { t, type Lang } from '$lib/i18n.ts';
  import { resolveLiveResultsUrl, tryRenderGobanQrSvg } from '$lib/qr.ts';

  let {
    state: tdState,
    lang,
    origin,
  }: {
    state: FullTdTournamentState;
    lang: Lang;
    origin: string;
  } = $props();

  const slug = $derived(tdState.tournament.slug);
  const publicUrl = $derived(`${origin}/p/${slug}`);
  const qrTargetUrl = $derived(
    resolveLiveResultsUrl(tdState.tournament.config.publicResultsUrl, origin, slug) ?? publicUrl,
  );
  const embedUrl = $derived(`${origin}/embed/${slug}`);
  const iframeCode = $derived(buildEmbedSnippet(embedUrl, tdState.tournament.name));
  const qrSvg = $derived(tryRenderGobanQrSvg(qrTargetUrl));
  const egfExt = $derived(egfFileExtension(tdState.tournament.config));

  let copiedKey = $state<string | null>(null);

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      copiedKey = key;
      setTimeout(() => {
        if (copiedKey === key) copiedKey = null;
      }, 2000);
    } catch {
      // fallback ignored
    }
  }
</script>

<div class="exports-grid">
  <!-- Official File Exports -->
  <div class="panel">
    <h3>{t('exportFilesHeading', lang)}</h3>
    <div class="export-buttons">
      <a href="/api/tournaments/{slug}/export/egf" class="btn btn-primary" download>
        ↓ {t('downloadEgf', lang)} (.{egfExt})
      </a>

      <a href="/api/tournaments/{slug}/export/opengotha" class="btn" download>
        ↓ {t('downloadOpenGotha', lang)}
      </a>
    </div>
  </div>

  <!-- Public View + QR Code -->
  <div class="panel">
    <h3>{t('publicQrHeading', lang)}</h3>
    <div class="qr-layout">
      {#if qrSvg}
        <div class="qr-box" aria-label="QR code for public tournament page">
          {@html qrSvg}
        </div>
      {/if}
      <div class="qr-info">
        <div class="copy-row">
          <input class="input mono" readonly value={qrTargetUrl} />
          <button type="button" class="btn btn-sm" onclick={() => copyText('pub', qrTargetUrl)}>
            {copiedKey === 'pub' ? t('copied', lang) : t('copy', lang)}
          </button>
        </div>
        <div class="qr-links">
          <a href={qrTargetUrl} target="_blank" rel="noopener" class="btn btn-sm">
            {t('publicView', lang)} ↗
          </a>
          {#if qrTargetUrl !== publicUrl}
            <a href={publicUrl} target="_blank" rel="noopener" class="btn btn-sm">
              /p/{slug} ↗
            </a>
          {/if}
        </div>
      </div>
    </div>
  </div>

  <!-- Club Website iframe Embed -->
  <div class="panel panel-wide">
    <h3>{t('embedHeading', lang)}</h3>
    <textarea class="textarea mono" rows="4" readonly value={iframeCode}></textarea>
    <div class="embed-actions">
      <button type="button" class="btn btn-sm" onclick={() => copyText('iframe', iframeCode)}>
        {copiedKey === 'iframe' ? t('copied', lang) : t('copy', lang)}
      </button>
      <a href={embedUrl} target="_blank" rel="noopener" class="btn btn-sm">
        /embed/{slug} ↗
      </a>
    </div>
  </div>
</div>

<style>
  .exports-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 14px;
  }
  @media (max-width: 820px) {
    .exports-grid {
      grid-template-columns: 1fr;
    }
  }
  .panel {
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 14px 16px;
    background: var(--surface);
  }
  .panel-wide {
    grid-column: 1 / -1;
  }
  h3 {
    margin: 0 0 10px;
    font-size: 15px;
  }
  .export-buttons {
    display: flex;
    flex-direction: column;
    gap: 10px;
    align-items: flex-start;
  }
  .qr-layout {
    display: flex;
    gap: 14px;
    align-items: center;
    flex-wrap: wrap;
  }
  .qr-box {
    width: 132px;
    height: 132px;
    padding: 6px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: #fff;
    flex-shrink: 0;
  }
  .qr-box :global(svg) {
    width: 100%;
    height: 100%;
    display: block;
  }
  .qr-info {
    flex: 1;
    min-width: 180px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .copy-row {
    display: flex;
    gap: 6px;
  }
  .qr-links {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .embed-actions {
    margin-top: 10px;
    display: flex;
    gap: 8px;
  }
</style>
