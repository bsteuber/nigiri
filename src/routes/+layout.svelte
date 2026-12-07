<script lang="ts">
  import { page } from '$app/stores';
  import { goto, invalidateAll } from '$app/navigation';
  import { onMount } from 'svelte';
  import { currentLang, initLang, setLang, t, type Lang } from '$lib/i18n.ts';
  import GoStone from '$lib/components/GoStone.svelte';
  import type { LayoutData } from './$types';

  let { data, children }: { data: LayoutData; children: import('svelte').Snippet } = $props();

  let clientLang = $state<Lang | null>(null);
  const lang = $derived<Lang>(clientLang ?? data.lang);

  onMount(() => {
    initLang(data.lang);
    const unsub = currentLang.subscribe((v) => {
      clientLang = v;
    });
    return unsub;
  });

  const isEmbedRoute = $derived($page.url.pathname.startsWith('/embed/'));
  const isMinimalRoute = $derived(
    $page.url.pathname.startsWith('/p/') ||
      isEmbedRoute ||
      $page.url.pathname.includes('/print/'),
  );

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    await invalidateAll();
    await goto('/login');
  }
</script>

<svelte:head>
  <title>Nigiri</title>
</svelte:head>

{#if !isMinimalRoute}
  <header class="top-nav no-print">
    <div class="top-nav-inner">
      <a href="/" class="brand">
        <span class="brand-stones" aria-hidden="true">
          <GoStone color="black" size="md" />
          <span class="stone-overlap"><GoStone color="white" size="md" /></span>
        </span>
        <strong class="brand-name">Nigiri</strong>
      </a>

      <div class="nav-right">
        <div class="lang-toggle" role="group" aria-label="Language">
          <button
            type="button"
            class:active={lang === 'de'}
            onclick={() => setLang('de')}
          >DE</button>
          <button
            type="button"
            class:active={lang === 'en'}
            onclick={() => setLang('en')}
          >EN</button>
        </div>

        {#if data.user}
          <span class="user-pill">{data.user.name}</span>
          <button type="button" class="btn btn-ghost btn-sm" onclick={logout}>
            {t('signOut', lang)}
          </button>
        {:else if !$page.url.pathname.startsWith('/login')}
          <a href="/login" class="btn btn-primary btn-sm">{t('signIn', lang)}</a>
        {/if}
      </div>
    </div>
  </header>
{/if}

<main class:minimal-main={isMinimalRoute && !isEmbedRoute}>
  {@render children()}
</main>

<style>
  :global(:root) {
    --bg: #f7f7f5;
    --surface: #ffffff;
    --surface-subtle: #f4f4f5;
    --border: #e4e4e7;
    --border-strong: #d4d4d8;
    --ink: #18181b;
    --ink-muted: #71717a;
    --accent: #18181b;
    --accent-hover: #27272a;
    --accent-soft: #f4f4f5;
    --green: #166534;
    --green-soft: #ecfdf5;
    --green-border: #bbf7d0;
    --win-bg: #eef4fa;
    --win-border: #bdd0e6;
    --win-accent: #1e4068;
    --amber: #92400e;
    --amber-soft: #fffbeb;
    --red: #991b1b;
    --red-soft: #fef2f2;
    --radius: 8px;
    --radius-sm: 6px;
    --shadow: 0 1px 2px rgba(24, 24, 27, 0.04);
    --font-sans: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    --font-serif: Georgia, 'Times New Roman', serif;
    --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }

  :global(*) {
    box-sizing: border-box;
  }

  :global(body) {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font-family: var(--font-sans);
    font-size: 14.5px;
    line-height: 1.45;
    font-variant-numeric: tabular-nums;
    -webkit-font-smoothing: antialiased;
  }

  :global(a) {
    color: var(--ink);
    text-decoration: none;
  }
  :global(a:hover) {
    text-decoration: underline;
  }

  :global(.container) {
    max-width: 1180px;
    margin: 0 auto;
    padding: 20px 18px 48px;
  }

  :global(.card) {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 16px 18px;
    box-shadow: var(--shadow);
  }

  :global(.btn) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border: 1px solid var(--border-strong);
    background: var(--surface);
    color: var(--ink);
    padding: 7px 13px;
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: 13.5px;
    font-weight: 500;
    cursor: pointer;
    transition: background 0.12s, border-color 0.12s;
    text-decoration: none;
    line-height: 1.2;
  }
  :global(.btn:hover:not(:disabled)) {
    background: var(--surface-subtle);
    text-decoration: none;
  }
  :global(.btn:disabled) {
    opacity: 0.5;
    cursor: not-allowed;
  }
  :global(.btn-sm) {
    padding: 5px 10px;
    font-size: 12.5px;
  }
  :global(.btn-primary) {
    background: var(--ink);
    border-color: var(--ink);
    color: #fff;
  }
  :global(.btn-primary:hover:not(:disabled)) {
    background: var(--accent-hover);
  }
  :global(.btn-success) {
    background: var(--green);
    border-color: var(--green);
    color: #fff;
  }
  :global(.btn-success:hover:not(:disabled)) {
    background: #14532d;
  }
  :global(.btn-danger) {
    background: var(--surface);
    border-color: #fca5a5;
    color: var(--red);
  }
  :global(.btn-danger:hover:not(:disabled)) {
    background: var(--red-soft);
  }
  :global(.btn-ghost) {
    border-color: transparent;
    background: transparent;
  }

  :global(.input),
  :global(.select),
  :global(.textarea) {
    width: 100%;
    padding: 7px 10px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 14px;
  }
  :global(.input:focus),
  :global(.select:focus),
  :global(.textarea:focus) {
    outline: 2px solid rgba(24, 24, 27, 0.14);
    border-color: var(--ink);
  }

  :global(.badge) {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 500;
    border: 1px solid transparent;
    white-space: nowrap;
  }
  :global(.badge-green) {
    background: var(--green-soft);
    color: var(--green);
    border-color: var(--green-border);
  }
  :global(.badge-amber) {
    background: var(--amber-soft);
    color: var(--amber);
    border-color: #fde68a;
  }
  :global(.badge-red) {
    background: var(--red-soft);
    color: var(--red);
    border-color: #fecaca;
  }
  :global(.badge-blue) {
    background: var(--surface-subtle);
    color: var(--ink);
    border-color: var(--border-strong);
  }
  :global(.badge-muted) {
    background: var(--surface-subtle);
    color: var(--ink-muted);
    border-color: var(--border);
  }

  :global(.mono) {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
  }

  :global(.table-wrap) {
    overflow-x: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface);
  }
  :global(table.data-table) {
    width: 100%;
    border-collapse: collapse;
    font-size: 14px;
  }
  :global(table.data-table th),
  :global(table.data-table td) {
    padding: 8px 10px;
    border-bottom: 1px solid var(--border);
    text-align: left;
  }
  :global(table.data-table th) {
    background: var(--surface);
    border-bottom: 1.5px solid var(--ink);
    font-weight: 600;
    font-size: 12px;
    letter-spacing: 0.01em;
    color: var(--ink-muted);
  }
  :global(table.data-table tr:last-child td) {
    border-bottom: none;
  }

  :global(.alert) {
    padding: 10px 14px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    font-size: 13.5px;
  }
  :global(.alert-error) {
    background: var(--red-soft);
    border-color: #fecaca;
    color: var(--red);
  }
  :global(.alert-warn) {
    background: var(--amber-soft);
    border-color: #fde68a;
    color: var(--amber);
  }
  :global(.alert-success) {
    background: var(--green-soft);
    border-color: var(--green-border);
    color: var(--green);
  }

  .top-nav {
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    position: sticky;
    top: 0;
    z-index: 20;
  }
  .top-nav-inner {
    max-width: 1180px;
    margin: 0 auto;
    padding: 9px 18px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .brand {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    color: var(--ink);
    text-decoration: none;
  }
  .brand:hover {
    text-decoration: none;
  }
  .brand-stones {
    display: inline-flex;
    align-items: center;
  }
  .stone-overlap {
    display: inline-flex;
    margin-left: -4px;
  }
  .brand-name {
    font-family: var(--font-serif);
    font-size: 18px;
    font-weight: 700;
    letter-spacing: -0.01em;
  }
  .nav-right {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .user-pill {
    font-size: 12.5px;
    color: var(--ink-muted);
    background: var(--surface-subtle);
    padding: 3px 9px;
    border-radius: 999px;
  }
  .lang-toggle {
    display: inline-flex;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    overflow: hidden;
  }
  .lang-toggle button {
    border: none;
    background: transparent;
    padding: 4px 8px;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--ink-muted);
    cursor: pointer;
  }
  .lang-toggle button.active {
    background: var(--ink);
    color: #fff;
  }

  .minimal-main {
    min-height: 100%;
  }

  @media print {
    :global(.no-print) {
      display: none !important;
    }
    :global(body) {
      background: #ffffff !important;
    }
  }
</style>
