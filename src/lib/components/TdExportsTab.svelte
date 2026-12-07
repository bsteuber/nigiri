<script lang="ts">
  import { egfFileExtension } from '../../engine/formats/egf.ts';
  import type { FullTdTournamentState } from '../../server/tournaments.ts';
  import { apiJson } from '$lib/api.ts';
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
  let coTdEmail = $state('');
  let createdInviteUrl = $state('');
  let creatingInvite = $state(false);
  let errorMsg = $state('');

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

  async function createCoTdLink(e: Event) {
    e.preventDefault();
    creatingInvite = true;
    errorMsg = '';
    try {
      const res = await apiJson<{ inviteUrl: string }>(
        `/api/tournaments/${encodeURIComponent(slug)}/invites`,
        {
          method: 'POST',
          body: JSON.stringify({ email: coTdEmail.trim() || undefined }),
        },
      );
      createdInviteUrl = res.inviteUrl;
      coTdEmail = '';
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
    } finally {
      creatingInvite = false;
    }
  }
</script>

<div class="exports-grid">
  <!-- Official File Exports -->
  <div class="card">
    <h3>EGD & OpenGotha Export</h3>
    <div class="export-buttons">
      <a
        href="/api/tournaments/{slug}/export/egf"
        class="btn btn-primary"
        download
      >↓ {t('downloadEgf', lang)} (.{egfExt})</a>

      <a
        href="/api/tournaments/{slug}/export/opengotha"
        class="btn"
        download
      >↓ {t('downloadOpenGotha', lang)}</a>

      <a
        href="/t/{slug}/print/walllist?autoprint=1"
        target="_blank"
        rel="noopener"
        class="btn"
      >🖨 {t('printWalllist', lang)}</a>
    </div>
  </div>

  <!-- Public View + QR Code -->
  <div class="card">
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
  <div class="card">
    <h3>{t('embedHeading', lang)}</h3>
    <textarea class="textarea mono" rows="5" readonly value={iframeCode}></textarea>
    <div class="embed-actions">
      <button type="button" class="btn btn-sm" onclick={() => copyText('iframe', iframeCode)}>
        {copiedKey === 'iframe' ? t('copied', lang) : t('copy', lang)}
      </button>
      <a href={embedUrl} target="_blank" rel="noopener" class="btn btn-sm">
        /embed/{slug} ↗
      </a>
    </div>
  </div>

  <!-- Co-TD Invite & Directors -->
  <div class="card">
    <h3>{t('coTdInviteHeading', lang)}</h3>
    {#if errorMsg}
      <div class="alert alert-error">{errorMsg}</div>
    {/if}
    <form onsubmit={createCoTdLink} class="invite-form">
      <input
        class="input"
        type="email"
        bind:value={coTdEmail}
        placeholder="{t('email', lang)} (optional)"
      />
      <button type="submit" class="btn btn-primary btn-sm" disabled={creatingInvite}>
        {t('createCoTdInvite', lang)}
      </button>
    </form>

    {#if createdInviteUrl}
      <div class="copy-row" style="margin-top: 10px">
        <input class="input mono" readonly value={createdInviteUrl} />
        <button type="button" class="btn btn-sm" onclick={() => copyText('inv', createdInviteUrl)}>
          {copiedKey === 'inv' ? t('copied', lang) : t('copy', lang)}
        </button>
      </div>
    {/if}

    <h4 style="margin-top: 16px">{t('directorsList', lang)}</h4>
    <ul class="dir-list">
      {#each tdState.directors as d}
        <li>
          <strong>{d.name}</strong> <span class="muted">({d.email})</span>
          <span class="badge badge-muted">{d.role}</span>
        </li>
      {/each}
    </ul>
  </div>
</div>

<style>
  .exports-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 16px;
  }
  @media (max-width: 820px) {
    .exports-grid {
      grid-template-columns: 1fr;
    }
  }
  h3, h4 {
    margin: 0 0 12px;
    font-size: 16px;
  }
  .export-buttons {
    display: flex;
    flex-direction: column;
    gap: 10px;
    align-items: flex-start;
  }
  .qr-layout {
    display: flex;
    gap: 16px;
    align-items: center;
    flex-wrap: wrap;
  }
  .qr-box {
    width: 140px;
    height: 140px;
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
    min-width: 200px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .copy-row {
    display: flex;
    gap: 6px;
  }
  .embed-actions {
    margin-top: 10px;
    display: flex;
    gap: 8px;
  }
  .invite-form {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .invite-form .input {
    flex: 1;
    min-width: 180px;
  }
  .dir-list {
    margin: 0;
    padding-left: 18px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 14px;
  }
  .muted {
    color: var(--ink-muted);
  }
</style>
