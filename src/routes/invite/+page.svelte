<script lang="ts">
  import { goto, invalidateAll } from '$app/navigation';
  import { apiJson } from '$lib/api.ts';
  import { currentLang, t, type Lang } from '$lib/i18n.ts';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();

  let clientLang = $state<Lang | null>(null);
  const lang = $derived<Lang>(clientLang ?? data.lang);
  $effect(() => currentLang.subscribe((v) => (clientLang = v)));

  let email = $state('');
  let name = $state('');
  let password = $state('');
  let loading = $state(false);
  let errorMsg = $state('');

  $effect(() => {
    if (data.invite?.email && !email) {
      email = data.invite.email;
    }
  });

  async function acceptExisting() {
    errorMsg = '';
    loading = true;
    try {
      const res = await apiJson<{ tournamentSlug: string | null }>('/api/auth/invite', {
        method: 'POST',
        body: JSON.stringify({ token: data.token, mode: 'existing' }),
      });
      await invalidateAll();
      await goto(res.tournamentSlug ? `/t/${res.tournamentSlug}` : '/');
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
    } finally {
      loading = false;
    }
  }

  async function registerAndAccept(e: Event) {
    e.preventDefault();
    errorMsg = '';
    loading = true;
    try {
      const res = await apiJson<{ tournamentSlug: string | null }>('/api/auth/invite', {
        method: 'POST',
        body: JSON.stringify({ token: data.token, mode: 'register', email, name, password }),
      });
      await invalidateAll();
      await goto(res.tournamentSlug ? `/t/${res.tournamentSlug}` : '/');
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
    } finally {
      loading = false;
    }
  }
</script>

<div class="container">
  <div class="card auth-card">
    {#if !data.invite}
      <h1>{t('inviteTitle', lang)}</h1>
      <div class="alert alert-error">{t('inviteInvalid', lang)}</div>
    {:else}
      <h1>
        {data.invite.kind === 'co_td' ? t('coTdInviteTitle', lang) : t('inviteTitle', lang)}
      </h1>
      {#if data.invite.tournamentName}
        <p class="badge badge-blue">{data.invite.tournamentName}</p>
      {/if}

      {#if errorMsg}
        <div class="alert alert-error" style="margin-top: 12px">{errorMsg}</div>
      {/if}

      {#if data.invite.kind === 'co_td' && data.currentUser}
        <div class="existing-box">
          <p>{data.currentUser.name} ({data.currentUser.email})</p>
          <button type="button" class="btn btn-primary" disabled={loading} onclick={acceptExisting}>
            {t('acceptAsCurrentUser', lang)}
          </button>
        </div>
      {:else}
        <form onsubmit={registerAndAccept} class="form-stack">
          <label class="field">
            <span>{t('name', lang)}</span>
            <input class="input" bind:value={name} required />
          </label>
          <label class="field">
            <span>{t('email', lang)}</span>
            <input
              class="input"
              type="email"
              bind:value={email}
              required
              readonly={Boolean(data.invite.email)}
            />
          </label>
          <label class="field">
            <span>{t('password', lang)}</span>
            <input
              class="input"
              type="password"
              bind:value={password}
              minlength="10"
              required
              placeholder={t('passwordHint', lang)}
            />
          </label>
          <button type="submit" class="btn btn-primary" disabled={loading}>
            {t('acceptAndCreateAccount', lang)}
          </button>
        </form>
      {/if}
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
  .form-stack {
    display: flex;
    flex-direction: column;
    gap: 14px;
    margin-top: 16px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 13px;
    font-weight: 500;
  }
  .existing-box {
    margin-top: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
</style>
