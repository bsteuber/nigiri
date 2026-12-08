<script lang="ts">
  import { goto } from '$app/navigation';
  import { apiJson } from '$lib/api.ts';
  import { currentLang, t, type Lang } from '$lib/i18n.ts';
  import type { TournamentLifecycleStatus } from '$lib/lifecycle.ts';
  import type { PresetId } from '../engine/types.ts';
  import type { PendingInvite } from '../server/auth.ts';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();

  let clientLang = $state<Lang | null>(null);
  const lang = $derived<Lang>(clientLang ?? data.lang);
  $effect(() => currentLang.subscribe((v) => (clientLang = v)));

  const activeTournaments = $derived(
    data.tournaments.filter((tr) => tr.lifecycleStatus !== 'finished'),
  );
  const finishedTournaments = $derived(
    data.tournaments.filter((tr) => tr.lifecycleStatus === 'finished'),
  );

  function lifecycleBadge(status: TournamentLifecycleStatus): { label: string; cls: string } {
    if (status === 'finished') {
      return { label: t('statusFinished', lang), cls: 'badge-muted' };
    }
    if (status === 'in_progress') {
      return { label: t('statusInProgress', lang), cls: 'badge-green' };
    }
    return { label: t('statusSetup', lang), cls: 'badge-amber' };
  }

  let name = $state('');
  let slug = $state('');
  let preset = $state<PresetId>('egf-macmahon');
  let location = $state('');
  let country = $state('DE');
  let startDate = $state(new Date().toISOString().slice(0, 10));
  let endDate = $state(new Date().toISOString().slice(0, 10));
  let totalRounds = $state(5);
  let creating = $state(false);
  let errorMsg = $state('');

  // TD signup invite state (available to every logged-in user)
  let inviteEmail = $state('');
  let inviteDays = $state(14);
  let inviteLoading = $state(false);
  let inviteError = $state('');
  let createdInviteId = $state('');
  let createdInviteUrl = $state('');
  let copiedInvite = $state(false);
  let pendingInvitesOverride = $state<PendingInvite[] | null>(null);
  const pendingInvites = $derived(pendingInvitesOverride ?? data.pendingInvites ?? []);

  async function refreshPendingInvites() {
    const res = await apiJson<{ invites: PendingInvite[] }>('/api/invites');
    pendingInvitesOverride = res.invites;
  }

  async function handleCreateInvite(e: Event) {
    e.preventDefault();
    inviteError = '';
    createdInviteId = '';
    createdInviteUrl = '';
    copiedInvite = false;
    inviteLoading = true;
    try {
      const res = await apiJson<{ id: string; inviteUrl: string }>('/api/invites', {
        method: 'POST',
        body: JSON.stringify({
          email: inviteEmail.trim() || null,
          expiresInDays: Number(inviteDays),
        }),
      });
      createdInviteId = res.id;
      createdInviteUrl = res.inviteUrl;
      inviteEmail = '';
      await refreshPendingInvites();
    } catch (err) {
      inviteError = err instanceof Error ? err.message : String(err);
    } finally {
      inviteLoading = false;
    }
  }

  async function copyInviteUrl() {
    if (!createdInviteUrl) return;
    try {
      await navigator.clipboard.writeText(createdInviteUrl);
      copiedInvite = true;
    } catch {
      copiedInvite = false;
    }
  }

  async function handleRevokeInvite(id: string) {
    inviteError = '';
    try {
      await apiJson(`/api/invites/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (id === createdInviteId) {
        createdInviteId = '';
        createdInviteUrl = '';
        copiedInvite = false;
      }
      await refreshPendingInvites();
    } catch (err) {
      inviteError = err instanceof Error ? err.message : String(err);
    }
  }

  async function handleCreate(e: Event) {
    e.preventDefault();
    errorMsg = '';
    creating = true;
    try {
      const res = await apiJson<{ tournament: { slug: string } }>('/api/tournaments', {
        method: 'POST',
        body: JSON.stringify({
          name,
          slug: slug.trim() || undefined,
          preset,
          location,
          country,
          startDate,
          endDate,
          totalRounds,
        }),
      });
      await goto(`/t/${res.tournament.slug}`);
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
    } finally {
      creating = false;
    }
  }
</script>

{#snippet tournamentCard(tr: PageData['tournaments'][number])}
  {@const statusInfo = lifecycleBadge(tr.lifecycleStatus)}
  <div class="card tournament-card" class:tournament-card-finished={tr.lifecycleStatus === 'finished'}>
    <div class="tr-head">
      <div>
        <h3><a href="/t/{tr.slug}">{tr.name}</a></h3>
        <div class="tr-meta">
          <span class="mono">/t/{tr.slug}</span>
          <span>·</span>
          <span>{tr.config.startDate}</span>
          {#if tr.config.location}
            <span>· {tr.config.location}</span>
          {/if}
        </div>
      </div>
      <div class="tr-badges">
        <span class="badge {statusInfo.cls}">{statusInfo.label}</span>
        <span class="badge badge-blue">{tr.preset}</span>
      </div>
    </div>

    <div class="tr-stats">
      <span>{t('confirmedPlayersCount', lang)}: <strong>{tr.confirmedCount}</strong> / {tr.playerCount}</span>
      <span>{t('publishedRoundShort', lang)}: <strong>{tr.publishedRound}</strong> / {tr.config.totalRounds}</span>
    </div>

    <div class="tr-links">
      <a href="/t/{tr.slug}" class="btn btn-primary btn-sm">{t('tdDesk', lang)}</a>
      <a href="/p/{tr.slug}" class="btn btn-sm" target="_blank" rel="noopener">{t('publicView', lang)}</a>
    </div>
  </div>
{/snippet}

<div class="container">
  {#if !data.user}
    <div class="hero card">
      <h1>Nigiri</h1>
      <p class="lead">{t('welcomeGuest', lang)}</p>
      <p class="muted">{t('loginHint', lang)}</p>
      <div class="hero-actions">
        <a href="/login" class="btn btn-primary">{t('signIn', lang)}</a>
      </div>
    </div>
  {:else}
    <div class="dashboard-grid">
      <section>
        <h2>{t('yourTournaments', lang)}</h2>
        {#if data.tournaments.length === 0}
          <div class="card muted">{t('noTournamentsYet', lang)}</div>
        {:else}
          {#if activeTournaments.length === 0}
            <div class="card muted">{t('noActiveTournaments', lang)}</div>
          {:else}
            <div class="tournament-list">
              {#each activeTournaments as tr (tr.id)}
                {@render tournamentCard(tr)}
              {/each}
            </div>
          {/if}

          {#if finishedTournaments.length > 0}
            <details class="finished-section" open={activeTournaments.length === 0}>
              <summary class="finished-summary">
                <span>{t('finishedTournaments', lang)}</span>
                <span class="badge badge-muted">{finishedTournaments.length}</span>
              </summary>
              <div class="tournament-list finished-list">
                {#each finishedTournaments as tr (tr.id)}
                  {@render tournamentCard(tr)}
                {/each}
              </div>
            </details>
          {/if}
        {/if}
      </section>

      <div class="side-stack">
        <section class="card create-card">
          <h2>{t('createTournament', lang)}</h2>
          {#if errorMsg}
            <div class="alert alert-error">{errorMsg}</div>
          {/if}
          <form onsubmit={handleCreate} class="form-stack">
            <label class="field">
              <span>{t('tournamentName', lang)} *</span>
              <input class="input" bind:value={name} required placeholder={t('tournamentNamePlaceholder', lang)} />
            </label>

            <label class="field">
              <span>{t('urlSlug', lang)}</span>
              <input class="input mono" bind:value={slug} placeholder={t('urlSlugPlaceholder', lang)} />
            </label>

            <label class="field">
              <span>{t('preset', lang)}</span>
              <select class="select" bind:value={preset}>
                <option value="egf-macmahon">{t('presetEgfMm', lang)}</option>
                <option value="classic-macmahon">{t('presetClassicMm', lang)}</option>
                <option value="swiss">{t('presetSwiss', lang)}</option>
              </select>
              <a href="/guide#presets" class="preset-guide-hint">{t('guideLinkPresets', lang)}</a>
            </label>

            <div class="row-2">
              <label class="field">
                <span>{t('location', lang)}</span>
                <input class="input" bind:value={location} placeholder={t('locationPlaceholder', lang)} />
              </label>
              <label class="field">
                <span>{t('country', lang)}</span>
                <input class="input mono" bind:value={country} maxlength="2" />
              </label>
            </div>

            <div class="row-3">
              <label class="field">
                <span>{t('startDate', lang)}</span>
                <input class="input" type="date" bind:value={startDate} />
              </label>
              <label class="field">
                <span>{t('endDate', lang)}</span>
                <input class="input" type="date" bind:value={endDate} />
              </label>
              <label class="field">
                <span>{t('roundsCount', lang)}</span>
                <input class="input mono" type="number" min="1" max="20" bind:value={totalRounds} />
              </label>
            </div>

            <button type="submit" class="btn btn-primary" disabled={creating}>
              {t('createTournament', lang)}
            </button>
          </form>
        </section>

        <section class="card invite-card">
          <h2>{t('invitesTitle', lang)}</h2>
          <p class="muted small-hint">{t('invitesHint', lang)}</p>
          {#if inviteError}
            <div class="alert alert-error">{inviteError}</div>
          {/if}
          <form onsubmit={handleCreateInvite} class="form-stack">
            <label class="field">
              <span>{t('inviteEmailOptional', lang)}</span>
              <input
                class="input"
                type="email"
                bind:value={inviteEmail}
                placeholder={t('inviteEmailPlaceholder', lang)}
              />
            </label>

            <div class="row-2">
              <label class="field">
                <span>{t('inviteValidDays', lang)}</span>
                <select class="select" bind:value={inviteDays}>
                  <option value={7}>{t('inviteDays7', lang)}</option>
                  <option value={14}>{t('inviteDays14', lang)}</option>
                  <option value={30}>{t('inviteDays30', lang)}</option>
                </select>
              </label>
              <div class="field-spacer"></div>
            </div>

            <button type="submit" class="btn" disabled={inviteLoading}>
              {t('createInviteLink', lang)}
            </button>
          </form>

          {#if createdInviteUrl}
            <div class="invite-result">
              <input class="input mono invite-url-input" readonly value={createdInviteUrl} />
              <button type="button" class="btn btn-sm" onclick={copyInviteUrl}>
                {copiedInvite ? t('copied', lang) : t('copyLink', lang)}
              </button>
            </div>
          {/if}

          {#if pendingInvites.length > 0}
            <div class="pending-block">
              <h3>{t('pendingInvites', lang)} ({pendingInvites.length})</h3>
              <ul class="pending-list">
                {#each pendingInvites as inv (inv.id)}
                  <li>
                    <div class="pending-meta">
                      <span class="pending-email">{inv.email ?? t('anyEmail', lang)}</span>
                      <span class="muted pending-exp">{t('expiresOn', lang)} {inv.expiresAt.slice(0, 10)}</span>
                    </div>
                    <button
                      type="button"
                      class="btn btn-sm"
                      onclick={() => handleRevokeInvite(inv.id)}
                    >{t('revokeInvite', lang)}</button>
                  </li>
                {/each}
              </ul>
            </div>
          {/if}
        </section>
      </div>
    </div>
  {/if}
</div>

<style>
  .hero {
    max-width: 580px;
    margin: 48px auto;
    padding: 32px;
    text-align: center;
  }
  .hero h1 {
    margin: 0 0 10px;
    font-size: 32px;
  }
  .lead {
    font-size: 16px;
    margin: 0 0 8px;
  }
  .muted {
    color: var(--ink-muted);
  }
  .hero-actions {
    margin-top: 20px;
    display: flex;
    justify-content: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .preset-guide-hint {
    font-size: 12px;
    font-weight: 500;
    color: var(--ink-muted);
    margin-top: 2px;
    align-self: flex-start;
  }
  .preset-guide-hint:hover {
    color: var(--ink);
  }
  .dashboard-grid {
    display: grid;
    grid-template-columns: 1.2fr 0.9fr;
    gap: 20px;
    align-items: start;
  }
  @media (max-width: 860px) {
    .dashboard-grid {
      grid-template-columns: 1fr;
    }
  }
  h2 {
    margin: 0 0 12px;
    font-size: 19px;
  }
  .tournament-list {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .tournament-card h3 {
    margin: 0;
    font-size: 17px;
  }
  .tournament-card-finished {
    background: var(--surface);
    opacity: 0.92;
  }
  .tr-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 10px;
  }
  .tr-badges {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .tr-meta {
    font-size: 13px;
    color: var(--ink-muted);
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    margin-top: 2px;
  }
  .tr-stats {
    display: flex;
    gap: 18px;
    margin: 12px 0;
    font-size: 13.5px;
    color: var(--ink-muted);
  }
  .tr-stats strong {
    color: var(--ink);
  }
  .tr-links {
    display: flex;
    gap: 8px;
  }
  .finished-section {
    margin-top: 18px;
  }
  .finished-summary {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    font-size: 15px;
    font-weight: 600;
    color: var(--ink-muted);
    padding: 4px 0;
    user-select: none;
  }
  .finished-summary:hover {
    color: var(--ink);
  }
  .finished-list {
    margin-top: 10px;
  }
  .create-card {
    container-type: inline-size;
  }
  .form-stack {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 13px;
    font-weight: 500;
    min-width: 0;
  }
  .row-2 {
    display: grid;
    grid-template-columns: minmax(0, 2fr) minmax(84px, 1fr);
    gap: 10px;
  }
  .row-3 {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(84px, 0.7fr);
    gap: 10px;
  }
  @container (max-width: 430px) {
    .row-3 {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  @container (max-width: 310px) {
    .row-3 {
      grid-template-columns: 1fr;
    }
  }
  .side-stack {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .small-hint {
    font-size: 13px;
    margin: -4px 0 12px;
  }
  .invite-result {
    display: flex;
    gap: 8px;
    margin-top: 12px;
    align-items: center;
  }
  .invite-url-input {
    flex: 1;
    font-size: 12px;
  }
  .pending-block {
    margin-top: 16px;
    padding-top: 12px;
    border-top: 1px solid var(--border);
  }
  .pending-block h3 {
    margin: 0 0 8px;
    font-size: 13.5px;
    color: var(--ink-muted);
  }
  .pending-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .pending-list li {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    font-size: 13px;
  }
  .pending-meta {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    min-width: 0;
  }
  .pending-email {
    font-weight: 500;
    word-break: break-all;
  }
  .pending-exp {
    font-size: 12px;
  }
</style>
