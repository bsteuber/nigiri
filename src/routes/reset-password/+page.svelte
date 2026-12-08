<script lang="ts">
  import { goto, invalidateAll } from '$app/navigation';
  import { apiJson } from '$lib/api.ts';
  import { currentLang, t, type Lang } from '$lib/i18n.ts';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();

  let clientLang = $state<Lang | null>(null);
  const lang = $derived<Lang>(clientLang ?? data.lang);
  $effect(() => currentLang.subscribe((v) => (clientLang = v)));

  let password = $state('');
  let confirmPassword = $state('');
  let loading = $state(false);
  let errorMsg = $state('');

  async function handleSubmit(e: Event) {
    e.preventDefault();
    errorMsg = '';
    if (password !== confirmPassword) {
      errorMsg = t('passwordsDoNotMatch', lang);
      return;
    }
    loading = true;
    try {
      await apiJson('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token: data.token, password }),
      });
      await invalidateAll();
      await goto('/');
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
    } finally {
      loading = false;
    }
  }
</script>

<div class="container">
  <div class="card auth-card">
    <h1>{t('resetPasswordTitle', lang)}</h1>

    {#if !data.reset}
      <div class="alert alert-error">{t('resetPasswordInvalid', lang)}</div>
    {:else}
      <p class="muted account-line">
        {t('resetPasswordAccount', lang)}: <strong>{data.reset.name}</strong> ({data.reset.email})
      </p>

      {#if errorMsg}
        <div class="alert alert-error" style="margin-bottom: 12px">{errorMsg}</div>
      {/if}

      <form onsubmit={handleSubmit} class="form-stack">
        <label class="field">
          <span>{t('newPassword', lang)}</span>
          <input
            class="input"
            type="password"
            bind:value={password}
            minlength="10"
            required
            autocomplete="new-password"
            placeholder={t('passwordHint', lang)}
          />
        </label>
        <label class="field">
          <span>{t('confirmPassword', lang)}</span>
          <input
            class="input"
            type="password"
            bind:value={confirmPassword}
            minlength="10"
            required
            autocomplete="new-password"
          />
        </label>
        <button type="submit" class="btn btn-primary" disabled={loading}>
          {t('resetPasswordSubmit', lang)}
        </button>
      </form>
    {/if}
  </div>
</div>

<style>
  .auth-card {
    max-width: 440px;
    margin: 48px auto;
    padding: 28px;
  }
  h1 {
    margin: 0 0 10px;
    font-size: 22px;
  }
  .muted {
    color: var(--ink-muted);
  }
  .account-line {
    margin: 0 0 16px;
    font-size: 13.5px;
  }
  .form-stack {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 13px;
    font-weight: 500;
  }
</style>
