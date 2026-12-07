<script lang="ts">
  import { page } from '$app/stores';
  import { goto, invalidateAll } from '$app/navigation';
  import { apiJson } from '$lib/api.ts';
  import { currentLang, t, type Lang } from '$lib/i18n.ts';

  let clientLang = $state<Lang | null>(null);
  const lang = $derived<Lang>(clientLang ?? ($page.data.lang as Lang) ?? 'en');
  $effect(() => currentLang.subscribe((v) => (clientLang = v)));

  let email = $state('');
  let password = $state('');
  let loading = $state(false);
  let errorMsg = $state('');

  async function handleLogin(e: Event) {
    e.preventDefault();
    errorMsg = '';
    loading = true;
    try {
      await apiJson('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      await invalidateAll();
      await goto('/');
    } catch {
      errorMsg = t('invalidCredentials', lang);
    } finally {
      loading = false;
    }
  }
</script>

<div class="container">
  <div class="card auth-card">
    <h1>{t('loginTitle', lang)}</h1>
    <p class="muted">{t('loginHint', lang)}</p>

    {#if errorMsg}
      <div class="alert alert-error">{errorMsg}</div>
    {/if}

    <form onsubmit={handleLogin} class="form-stack">
      <label class="field">
        <span>{t('email', lang)}</span>
        <input class="input" type="email" bind:value={email} required autocomplete="email" />
      </label>
      <label class="field">
        <span>{t('password', lang)}</span>
        <input
          class="input"
          type="password"
          bind:value={password}
          required
          autocomplete="current-password"
        />
      </label>
      <button type="submit" class="btn btn-primary" disabled={loading}>
        {t('signIn', lang)}
      </button>
    </form>
  </div>
</div>

<style>
  .auth-card {
    max-width: 420px;
    margin: 48px auto;
    padding: 28px;
  }
  h1 {
    margin: 0 0 6px;
    font-size: 22px;
  }
  .muted {
    color: var(--ink-muted);
    margin: 0 0 18px;
    font-size: 14px;
  }
  .form-stack {
    display: flex;
    flex-direction: column;
    gap: 14px;
    margin-top: 12px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 13px;
    font-weight: 500;
  }
</style>
