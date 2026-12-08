<script lang="ts">
  import { goto } from '$app/navigation';
  import { computeAutoMmBar } from '../../engine/macmahon.ts';
  import { effectiveRank, formatRank, parseRank } from '../../engine/rank.ts';
  import type { Criterion, PresetId, TimeSystemType } from '../../engine/types.ts';
  import type { TournamentRole } from '../../server/auth.ts';
  import type { FullTdTournamentState } from '../../server/tournaments.ts';
  import { ApiError, apiJson } from '$lib/api.ts';
  import { criterionLabel, t, type Lang } from '$lib/i18n.ts';

  let {
    state: tdState,
    lang,
    locked = false,
    currentUserId = '',
    onRefresh,
  }: {
    state: FullTdTournamentState;
    lang: Lang;
    locked?: boolean;
    currentUserId?: string;
    onRefresh: () => Promise<void>;
  } = $props();

  const slug = $derived(tdState.tournament.slug);
  const isOwner = $derived(tdState.myRole === 'owner');
  const ownerCount = $derived(tdState.directors.filter((d) => d.role === 'owner').length);
  const canLeave = $derived(!isOwner || ownerCount > 1);
  const hasPublishedRounds = $derived(tdState.tournament.publishedRound > 0);
  const maxExistingRound = $derived(
    tdState.rounds.reduce((m, r) => Math.max(m, r.roundNumber), 0),
  );
  const roundsStarted = $derived(tdState.rounds.length > 0);
  const storedSystem = $derived(tdState.tournament.config.system);
  const isLegacySwiss = $derived(
    storedSystem === 'swiss' &&
      tdState.tournament.config.main.seedSystem2 !== 'split_and_fold',
  );
  const storedPresetMatchesSystem = $derived(
    tdState.tournament.preset === 'swiss'
      ? storedSystem === 'swiss'
      : storedSystem === 'macmahon' &&
          (tdState.tournament.preset === 'egf-macmahon'
            ? tdState.tournament.config.main.roundDownScore
            : !tdState.tournament.config.main.roundDownScore),
  );

  let preset = $state<PresetId>('egf-macmahon');
  const presetPending = $derived(
    preset !== tdState.tournament.preset || !storedPresetMatchesSystem,
  );
  let name = $state('');
  let location = $state('');
  let country = $state('DE');
  let startDate = $state('');
  let endDate = $state('');
  let totalRounds = $state(5);
  let online = $state(false);
  let publicResultsUrl = $state('');

  // MacMahon
  let mmBarStr = $state('1d');
  let mmFloorStr = $state('30k');
  let autoBar = $state(true);
  let supergroupEnabled = $state(false);
  let pairByRating = $state(false);

  // Handicap
  let hdUseMms = $state(true);
  let hdRankThresholdStr = $state('1k');
  let hdCorrection = $state(2);
  let hdCeiling = $state(9);
  let evenKomi = $state(6.5);
  let handicapKomi = $state(0.5);

  // Time system
  let timeType = $state<TimeSystemType>('fischer');
  let mainTimeMin = $state(45);
  let incrementSeconds = $state(15);
  let byoyomiSeconds = $state(30);
  let periods = $state(3);
  let stones = $state(15);

  // Criteria
  let crit1 = $state<Criterion>('SCOREX');
  let crit2 = $state<Criterion>('SOSM');
  let crit3 = $state<Criterion>('SOSOSM');
  let crit4 = $state<Criterion>('NONE');

  let saving = $state(false);
  let feedback = $state<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Co-TD Invites & Directors
  let coTdEmail = $state('');
  let createdInviteId = $state('');
  let createdInviteUrl = $state('');
  let creatingInvite = $state(false);
  let inviteError = $state('');
  let copiedInvite = $state(false);
  let teamBusy = $state(false);
  let teamError = $state('');

  // Danger Zone: Delete tournament
  let showDeleteConfirm = $state(false);
  let deleteSlugInput = $state('');
  let deletingTournament = $state(false);
  let deleteError = $state('');

  const autoBarInfo = $derived.by(() => {
    let floorRank = tdState.tournament.config.macmahon.mmFloor;
    try {
      floorRank = parseRank(mmFloorStr);
    } catch {
      // keep fallback floor while user types
    }
    return computeAutoMmBar(
      tdState.players,
      {
        ...tdState.tournament.config,
        totalRounds: Math.max(1, Number(totalRounds) || 5),
        useDeclaredRank: !pairByRating,
        macmahon: {
          ...tdState.tournament.config.macmahon,
          mmFloor: floorRank,
          autoBar: true,
          supergroupEnabled,
        },
      },
      { fallbackToPreliminary: true },
    );
  });

  const barPreview = $derived.by(() => {
    try {
      const barRank = autoBar && !roundsStarted ? autoBarInfo.mmBar : parseRank(mmBarStr);
      const count =
        autoBar && !roundsStarted
          ? autoBarInfo.topGroupCount
          : tdState.players.filter(
              (p) =>
                p.status === 'final' &&
                effectiveRank(p.rank, p.rating, !pairByRating) >= barRank,
            ).length;
      const rangeLabel =
        autoBar &&
        !roundsStarted &&
        autoBarInfo.minTopRank !== null &&
        autoBarInfo.maxTopRank !== null
          ? autoBarInfo.minTopRank === autoBarInfo.maxTopRank
            ? formatRank(autoBarInfo.minTopRank)
            : `${formatRank(autoBarInfo.minTopRank)}–${formatRank(autoBarInfo.maxTopRank)}`
          : `≥ ${formatRank(barRank)}`;
      return {
        count,
        rankLabel: formatRank(barRank),
        rangeLabel,
        usedPreliminary: autoBar && !roundsStarted && autoBarInfo.usedPreliminary,
      };
    } catch {
      return null;
    }
  });

  const ALL_CRITERIA: Criterion[] = [
    'NONE',
    'SCOREX',
    'MMS',
    'NBW',
    'EGFDC',
    'SOSM',
    'SOSMM1',
    'SOSMM2',
    'SOSOSM',
    'SODOSM',
    'CUSSM',
    'SOSW',
    'SOSWM1',
    'SOSWM2',
    'SOSOSW',
    'SODOSW',
    'CUSSW',
    'RATING',
    'RANK',
    'PREV',
    'LOTTERY',
  ];

  let lastSyncedSettingsKey = '';
  $effect(() => {
    const tr = tdState.tournament;
    const syncKey = `${tr.id}|${tr.updatedAt}|${tr.preset}`;
    if (syncKey === lastSyncedSettingsKey) return;
    lastSyncedSettingsKey = syncKey;
    const c = tr.config;
    preset = tr.preset;
    name = c.name;
    location = c.location;
    country = c.country;
    startDate = c.startDate;
    endDate = c.endDate;
    totalRounds = c.totalRounds;
    online = c.online;
    publicResultsUrl = c.publicResultsUrl ?? '';
    mmBarStr = formatRank(c.macmahon.mmBar);
    mmFloorStr = formatRank(c.macmahon.mmFloor);
    autoBar = Boolean(c.macmahon.autoBar);
    supergroupEnabled = c.macmahon.supergroupEnabled;
    pairByRating = !c.useDeclaredRank;
    hdUseMms = c.handicap.useMMS;
    hdRankThresholdStr = formatRank(c.handicap.rankThreshold);
    hdCorrection = c.handicap.correction;
    hdCeiling = c.handicap.ceiling;
    evenKomi = c.handicap.evenKomi;
    handicapKomi = c.handicap.handicapKomi;
    timeType = c.timeSystem.type;
    mainTimeMin = Math.round(c.timeSystem.mainTimeSeconds / 60);
    incrementSeconds = c.timeSystem.incrementSeconds ?? 15;
    byoyomiSeconds = c.timeSystem.byoyomiSeconds ?? 30;
    periods = c.timeSystem.periods ?? 3;
    stones = c.timeSystem.stones ?? 15;
    crit1 = c.placementCriteria[0] ?? 'SCOREX';
    crit2 = c.placementCriteria[1] ?? 'NONE';
    crit3 = c.placementCriteria[2] ?? 'NONE';
    crit4 = c.placementCriteria[3] ?? 'NONE';
  });

  async function applyPresetDefaults() {
    if (locked) return;
    if (
      roundsStarted &&
      typeof window !== 'undefined' &&
      !window.confirm(t('confirmApplyPresetAfterRounds', lang))
    ) {
      return;
    }
    saving = true;
    feedback = null;
    try {
      await apiJson(`/api/tournaments/${encodeURIComponent(slug)}`, {
        method: 'PATCH',
        body: JSON.stringify({ preset, applyPresetDefaults: true }),
      });
      await onRefresh();
      feedback = { kind: 'success', text: `${t('applyPreset', lang)}: ${preset}` };
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
    } finally {
      saving = false;
    }
  }

  async function saveAll(e: Event) {
    e.preventDefault();
    if (locked) return;
    saving = true;
    feedback = null;
    try {
      const placementCriteria = [crit1, crit2, crit3, crit4].filter((c) => c !== 'NONE');
      await apiJson(`/api/tournaments/${encodeURIComponent(slug)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name,
          config: {
            name,
            location,
            country,
            startDate,
            endDate,
            totalRounds: Number(totalRounds),
            online,
            publicResultsUrl: publicResultsUrl.trim(),
            useDeclaredRank: !pairByRating,
            macmahon: {
              mmBar: autoBar && !roundsStarted ? autoBarInfo.mmBar : parseRank(mmBarStr),
              mmFloor: parseRank(mmFloorStr),
              autoBar: tdState.tournament.config.system !== 'swiss' ? autoBar : false,
              supergroupEnabled,
            },
            handicap: {
              useMMS: hdUseMms,
              rankThreshold: parseRank(hdRankThresholdStr),
              correction: Number(hdCorrection),
              ceiling: Number(hdCeiling),
              evenKomi: Number(evenKomi),
              handicapKomi: Number(handicapKomi),
            },
            timeSystem: {
              type: timeType,
              mainTimeSeconds: Math.max(1, Number(mainTimeMin)) * 60,
              incrementSeconds: timeType === 'fischer' ? Number(incrementSeconds) : undefined,
              byoyomiSeconds:
                timeType === 'japanese' || timeType === 'canadian'
                  ? Number(byoyomiSeconds)
                  : undefined,
              periods: timeType === 'japanese' ? Number(periods) : undefined,
              stones: timeType === 'canadian' ? Number(stones) : undefined,
            },
            placementCriteria,
          },
        }),
      });
      await onRefresh();
      feedback = { kind: 'success', text: t('saveSettings', lang) + ' ✓' };
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
    } finally {
      saving = false;
    }
  }

  async function createCoTdLink(e: Event) {
    e.preventDefault();
    if (locked || !isOwner) return;
    creatingInvite = true;
    inviteError = '';
    try {
      const res = await apiJson<{ id: string; inviteUrl: string }>(
        `/api/tournaments/${encodeURIComponent(slug)}/invites`,
        {
          method: 'POST',
          body: JSON.stringify({ email: coTdEmail.trim() || undefined }),
        },
      );
      createdInviteId = res.id;
      createdInviteUrl = res.inviteUrl;
      coTdEmail = '';
      await onRefresh();
    } catch (err) {
      inviteError = err instanceof Error ? err.message : String(err);
    } finally {
      creatingInvite = false;
    }
  }

  async function revokeCoTdLink(inviteId: string) {
    if (locked || !isOwner) return;
    inviteError = '';
    try {
      await apiJson(
        `/api/tournaments/${encodeURIComponent(slug)}/invites/${encodeURIComponent(inviteId)}`,
        { method: 'DELETE' },
      );
      if (inviteId === createdInviteId) {
        createdInviteId = '';
        createdInviteUrl = '';
        copiedInvite = false;
      }
      await onRefresh();
    } catch (err) {
      inviteError = err instanceof Error ? err.message : String(err);
    }
  }

  async function changeDirectorRole(userId: string, role: TournamentRole) {
    if (locked || !isOwner) return;
    teamBusy = true;
    teamError = '';
    try {
      await apiJson(
        `/api/tournaments/${encodeURIComponent(slug)}/directors/${encodeURIComponent(userId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ role }),
        },
      );
      await onRefresh();
    } catch (err) {
      teamError = err instanceof Error ? err.message : String(err);
    } finally {
      teamBusy = false;
    }
  }

  async function removeTournamentDirector(userId: string) {
    if (locked || !isOwner) return;
    if (typeof window !== 'undefined' && !window.confirm(t('confirmRemoveDirector', lang))) {
      return;
    }
    teamBusy = true;
    teamError = '';
    try {
      await apiJson(
        `/api/tournaments/${encodeURIComponent(slug)}/directors/${encodeURIComponent(userId)}`,
        { method: 'DELETE' },
      );
      await onRefresh();
    } catch (err) {
      teamError = err instanceof Error ? err.message : String(err);
    } finally {
      teamBusy = false;
    }
  }

  async function leaveThisTournament() {
    if (locked || !canLeave || !currentUserId) return;
    if (typeof window !== 'undefined' && !window.confirm(t('confirmLeaveTournament', lang))) {
      return;
    }
    teamBusy = true;
    teamError = '';
    try {
      await apiJson(
        `/api/tournaments/${encodeURIComponent(slug)}/directors/${encodeURIComponent(currentUserId)}`,
        { method: 'DELETE' },
      );
      await goto('/');
    } catch (err) {
      teamError = err instanceof Error ? err.message : String(err);
    } finally {
      teamBusy = false;
    }
  }

  async function handleDeleteTournament() {
    if (locked || !isOwner) return;
    deleteError = '';
    if (!hasPublishedRounds) {
      if (typeof window !== 'undefined' && !window.confirm(t('confirmDeleteTournament', lang))) {
        return;
      }
    } else if (deleteSlugInput.trim() !== slug) {
      return;
    }
    deletingTournament = true;
    try {
      const query = hasPublishedRounds ? `?confirmSlug=${encodeURIComponent(slug)}` : '';
      await apiJson(`/api/tournaments/${encodeURIComponent(slug)}${query}`, { method: 'DELETE' });
      await goto('/');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'confirmation_required') {
        await onRefresh();
        showDeleteConfirm = true;
        deleteSlugInput = '';
        return;
      }
      deleteError = err instanceof Error ? err.message : String(err);
    } finally {
      deletingTournament = false;
    }
  }

  async function copyInviteUrl() {
    if (!createdInviteUrl) return;
    try {
      await navigator.clipboard.writeText(createdInviteUrl);
      copiedInvite = true;
      setTimeout(() => (copiedInvite = false), 2000);
    } catch {
      // ignore clipboard errors
    }
  }
</script>

<div class="settings-root">
  <form onsubmit={saveAll} class="settings-stack">
    {#if feedback}
      <div class="alert {feedback.kind === 'error' ? 'alert-error' : 'alert-success'}">
        {feedback.text}
      </div>
    {/if}

    <fieldset class="settings-fieldset" disabled={locked || saving}>

    <div class="panel">
      <div class="preset-row">
        <label class="field" style="flex: 1">
          <span>{t('preset', lang)}</span>
          <select class="select" bind:value={preset}>
            <option value="egf-macmahon">{t('presetEgfMm', lang)}</option>
            <option value="classic-macmahon">{t('presetClassicMm', lang)}</option>
            <option value="swiss">{t('presetSwiss', lang)}</option>
          </select>
        </label>
        <button
          type="button"
          class="btn"
          class:btn-primary={presetPending || (preset === 'swiss' && isLegacySwiss)}
          disabled={saving}
          onclick={applyPresetDefaults}
        >
          {t('applyPreset', lang)}
        </button>
      </div>
      <div class="preset-summary">
        <span>
          {#if preset === 'swiss' && !presetPending && isLegacySwiss}
            {t('presetSummaryLegacySwiss', lang)}
          {:else if preset === 'classic-macmahon'}
            {t('presetSummaryClassicMm', lang)}
          {:else if preset === 'swiss'}
            {t('presetSummarySwiss', lang)}
          {:else}
            {t('presetSummaryEgfMm', lang)}
          {/if}
          {#if presetPending}
            {' '}<strong>{t('presetPendingHint', lang)}</strong>
          {/if}
        </span>
        <a href="/guide#presets" class="preset-guide-link">{t('guideLinkPresets', lang)}</a>
      </div>

      <div class="grid-3" style="margin-top: 14px">
        <label class="field">
          <span>{t('tournamentName', lang)}</span>
          <input class="input" bind:value={name} required />
        </label>
        <label class="field">
          <span>{t('location', lang)}</span>
          <input class="input" bind:value={location} />
        </label>
        <label class="field">
          <span>{t('country', lang)}</span>
          <input class="input mono" bind:value={country} maxlength="2" />
        </label>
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
          <input
            class="input mono"
            type="number"
            min={Math.max(1, maxExistingRound)}
            max="20"
            bind:value={totalRounds}
          />
        </label>
      </div>

      <label class="field" style="margin-top: 12px">
        <span>{t('publicResultsUrl', lang)}</span>
        <input
          class="input mono"
          type="url"
          bind:value={publicResultsUrl}
          placeholder="https://…"
        />
        <small class="field-hint">{t('publicResultsUrlHint', lang)}</small>
      </label>

      <label class="check-line">
        <input type="checkbox" bind:checked={online} />
        <span>{t('onlineTournament', lang)}</span>
      </label>
    </div>

    <div class="grid-2">
      <div class="panel">
        <h3>{t('macmahonSection', lang)}</h3>
        <label class="check-line" style="margin-top: 0; margin-bottom: 10px">
          <input
            type="checkbox"
            bind:checked={autoBar}
            onchange={() => {
              if (!autoBar && !roundsStarted) {
                mmBarStr = formatRank(autoBarInfo.mmBar);
              }
            }}
          />
          <span>{t('autoMmBar', lang)}</span>
        </label>
        <div class="grid-2">
          <label class="field">
            <span class="field-head">
              <span>{t('mmBar', lang)}</span>
              {#if barPreview}
                <span class="bar-hint mono">
                  {barPreview.count} {barPreview.count === 1 ? t('playerSingular', lang) : t('playerPlural', lang)} ({barPreview.rangeLabel})
                </span>
              {/if}
            </span>
            {#if autoBar}
              <div class="auto-bar-readout mono">
                <span>Auto → {barPreview ? barPreview.rankLabel : mmBarStr}</span>
                {#if roundsStarted}
                  <span class="auto-bar-badge">{t('autoBarFrozen', lang)}</span>
                {:else if barPreview?.usedPreliminary}
                  <span class="auto-bar-badge">{t('autoBarPreviewPrelim', lang)}</span>
                {/if}
              </div>
            {:else}
              <input class="input mono" bind:value={mmBarStr} />
            {/if}
          </label>
          <label class="field">
            <span>{t('mmFloor', lang)}</span>
            <input class="input mono" bind:value={mmFloorStr} />
          </label>
        </div>
        {#if autoBar && !roundsStarted && autoBarInfo.suggestSupergroup}
          <p class="field-hint supergroup-hint">{t('autoBarSupergroupHint', lang)}</p>
        {/if}
        <label class="check-line">
          <input type="checkbox" bind:checked={supergroupEnabled} />
          <span>{t('enableSupergroup', lang)}</span>
        </label>
        <label class="check-line">
          <input type="checkbox" bind:checked={pairByRating} />
          <span>{t('pairByRating', lang)}</span>
        </label>
      </div>

      <div class="panel">
        <h3>{t('handicapSection', lang)}</h3>
        <div class="grid-3">
          <label class="field">
            <span>{t('hdRankThreshold', lang)}</span>
            <input class="input mono" bind:value={hdRankThresholdStr} />
          </label>
          <label class="field">
            <span>{t('hdCorrection', lang)}</span>
            <input class="input mono" type="number" min="0" max="9" bind:value={hdCorrection} />
          </label>
          <label class="field">
            <span>{t('hdCeiling', lang)}</span>
            <input class="input mono" type="number" min="0" max="9" bind:value={hdCeiling} />
          </label>
          <label class="field">
            <span>{t('evenKomi', lang)}</span>
            <input class="input mono" type="number" step="0.5" min="-100" max="100" bind:value={evenKomi} />
          </label>
          <label class="field">
            <span>{t('handicapKomi', lang)}</span>
            <input class="input mono" type="number" step="0.5" min="-100" max="100" bind:value={handicapKomi} />
          </label>
        </div>
        <label class="check-line">
          <input type="checkbox" bind:checked={hdUseMms} />
          <span>{t('useMmsHandicap', lang)}</span>
        </label>
      </div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <h3>{t('timeSection', lang)}</h3>
        <div class="grid-2">
          <label class="field">
            <span>{t('timeType', lang)}</span>
            <select class="select" bind:value={timeType}>
              <option value="fischer">Fischer</option>
              <option value="japanese">Japanese Byoyomi</option>
              <option value="canadian">Canadian Byoyomi</option>
              <option value="sudden_death">Sudden Death</option>
            </select>
          </label>
          <label class="field">
            <span>{t('mainTimeMin', lang)}</span>
            <input class="input mono" type="number" min="1" bind:value={mainTimeMin} />
          </label>
          {#if timeType === 'fischer'}
            <label class="field">
              <span>{t('incrementSec', lang)}</span>
              <input class="input mono" type="number" min="0" bind:value={incrementSeconds} />
            </label>
          {:else if timeType === 'japanese'}
            <label class="field">
              <span>{t('byoyomiSec', lang)}</span>
              <input class="input mono" type="number" min="1" bind:value={byoyomiSeconds} />
            </label>
            <label class="field">
              <span>{t('periods', lang)}</span>
              <input class="input mono" type="number" min="1" bind:value={periods} />
            </label>
          {:else if timeType === 'canadian'}
            <label class="field">
              <span>{t('byoyomiSec', lang)}</span>
              <input class="input mono" type="number" min="1" bind:value={byoyomiSeconds} />
            </label>
            <label class="field">
              <span>{t('stones', lang)}</span>
              <input class="input mono" type="number" min="1" bind:value={stones} />
            </label>
          {/if}
        </div>
      </div>

      <div class="panel">
        <h3>{t('tiebreaksSection', lang)}</h3>
        <div class="grid-2">
          <label class="field">
            <span>#1</span>
            <select class="select" bind:value={crit1}>
              {#each ALL_CRITERIA.filter((c) => c !== 'NONE') as c}
                <option value={c}>{criterionLabel(c, lang)}</option>
              {/each}
            </select>
          </label>
          <label class="field">
            <span>#2</span>
            <select class="select" bind:value={crit2}>
              {#each ALL_CRITERIA as c}
                <option value={c}>{criterionLabel(c, lang)}</option>
              {/each}
            </select>
          </label>
          <label class="field">
            <span>#3</span>
            <select class="select" bind:value={crit3}>
              {#each ALL_CRITERIA as c}
                <option value={c}>{criterionLabel(c, lang)}</option>
              {/each}
            </select>
          </label>
          <label class="field">
            <span>#4</span>
            <select class="select" bind:value={crit4}>
              {#each ALL_CRITERIA as c}
                <option value={c}>{criterionLabel(c, lang)}</option>
              {/each}
            </select>
          </label>
        </div>
      </div>
    </div>

    <div>
      <button type="submit" class="btn btn-primary" disabled={locked || saving}>
        {t('saveSettings', lang)}
      </button>
    </div>
    </fieldset>
  </form>

  <!-- Tournament Directors & Co-TD Invites -->
  <div class="panel">
    <h3>{t('directorsList', lang)}</h3>
    {#if teamError}
      <div class="alert alert-error" style="margin-bottom: 10px">{teamError}</div>
    {/if}
    <ul class="dir-list">
      {#each tdState.directors as d (d.userId)}
        {@const isSelf = d.userId === currentUserId}
        {@const isLastOwner = d.role === 'owner' && ownerCount <= 1}
        <li class="dir-row">
          <div class="dir-info">
            <strong>{d.name}</strong> <span class="muted">({d.email})</span>
            <span class="badge {d.role === 'owner' ? 'badge-blue' : 'badge-muted'}">
              {d.role === 'owner' ? t('ownerRoleBadge', lang) : t('tdRoleBadge', lang)}
            </span>
            {#if isSelf}
              <span class="badge badge-muted">{t('youBadge', lang)}</span>
            {/if}
          </div>
          <div class="dir-actions">
            {#if isOwner && !isSelf}
              {#if d.role === 'td'}
                <button
                  type="button"
                  class="btn btn-sm"
                  disabled={locked || teamBusy}
                  onclick={() => changeDirectorRole(d.userId, 'owner')}
                >{t('promoteToOwner', lang)}</button>
              {:else if !isLastOwner}
                <button
                  type="button"
                  class="btn btn-sm"
                  disabled={locked || teamBusy}
                  onclick={() => changeDirectorRole(d.userId, 'td')}
                >{t('demoteToTd', lang)}</button>
              {/if}
              {#if !isLastOwner}
                <button
                  type="button"
                  class="btn btn-danger btn-sm"
                  disabled={locked || teamBusy}
                  onclick={() => removeTournamentDirector(d.userId)}
                >{t('removeDirector', lang)}</button>
              {/if}
            {:else if isSelf && canLeave}
              <button
                type="button"
                class="btn btn-sm"
                disabled={locked || teamBusy}
                onclick={leaveThisTournament}
              >{t('leaveTournament', lang)}</button>
            {/if}
          </div>
        </li>
      {/each}
    </ul>

    {#if isOwner}
      <div class="invite-block">
        <h4>{t('coTdInviteHeading', lang)}</h4>
        {#if inviteError}
          <div class="alert alert-error" style="margin-bottom: 8px">{inviteError}</div>
        {/if}
        <form onsubmit={createCoTdLink} class="invite-form">
          <input
            class="input"
            type="email"
            bind:value={coTdEmail}
            disabled={locked || creatingInvite}
            placeholder="{t('email', lang)} (optional)"
          />
          <button type="submit" class="btn btn-sm" disabled={locked || creatingInvite}>
            {t('createCoTdInvite', lang)}
          </button>
        </form>

        {#if createdInviteUrl}
          <div class="copy-row">
            <input class="input mono" readonly value={createdInviteUrl} />
            <button type="button" class="btn btn-sm" onclick={copyInviteUrl}>
              {copiedInvite ? t('copied', lang) : t('copy', lang)}
            </button>
          </div>
        {/if}

        {#if tdState.pendingInvites.length > 0}
          <div class="pending-block">
            <h4>{t('pendingInvites', lang)} ({tdState.pendingInvites.length})</h4>
            <ul class="pending-list">
              {#each tdState.pendingInvites as inv (inv.id)}
                <li class="pending-row">
                  <div class="pending-meta">
                    <span class="pending-email">{inv.email ?? t('anyEmail', lang)}</span>
                    <span class="muted pending-exp">{t('expiresOn', lang)} {inv.expiresAt.slice(0, 10)}</span>
                  </div>
                  <button
                    type="button"
                    class="btn btn-sm"
                    disabled={locked}
                    onclick={() => revokeCoTdLink(inv.id)}
                  >{t('revokeInvite', lang)}</button>
                </li>
              {/each}
            </ul>
          </div>
        {/if}
      </div>
    {:else}
      <p class="muted team-hint">{t('ownerOnlyTeamHint', lang)}</p>
    {/if}
  </div>

  <!-- Danger Zone (Owner only) -->
  {#if isOwner}
    <div class="panel danger-panel">
      <h3>{t('dangerZone', lang)}</h3>
      <p class="muted danger-hint">{t('deleteTournamentHint', lang)}</p>
      {#if deleteError}
        <div class="alert alert-error" style="margin-bottom: 10px">{deleteError}</div>
      {/if}

      {#if !hasPublishedRounds}
        <button
          type="button"
          class="btn btn-danger btn-sm"
          disabled={locked || deletingTournament}
          onclick={handleDeleteTournament}
        >
          {t('deleteTournament', lang)}
        </button>
      {:else if !showDeleteConfirm}
        <button
          type="button"
          class="btn btn-danger btn-sm"
          disabled={locked || deletingTournament}
          onclick={() => {
            showDeleteConfirm = true;
            deleteSlugInput = '';
          }}
        >
          {t('deleteTournament', lang)}
        </button>
      {:else}
        <div class="delete-confirm-box">
          <p class="delete-warn">{t('deleteTournamentPublishedHint', lang)}</p>
          <div class="delete-confirm-row">
            <input
              class="input mono"
              bind:value={deleteSlugInput}
              disabled={locked || deletingTournament}
              placeholder={slug}
              aria-label={t('typeSlugToDelete', lang)}
            />
            <button
              type="button"
              class="btn btn-danger btn-sm"
              disabled={locked || deletingTournament || deleteSlugInput.trim() !== slug}
              onclick={handleDeleteTournament}
            >
              {t('deleteTournamentConfirmBtn', lang)}
            </button>
            <button
              type="button"
              class="btn btn-sm"
              disabled={deletingTournament}
              onclick={() => {
                showDeleteConfirm = false;
                deleteSlugInput = '';
              }}
            >
              {t('cancel', lang)}
            </button>
          </div>
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .settings-fieldset {
    border: none;
    padding: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
  }
  .settings-root,
  .settings-stack {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .panel {
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 14px 16px;
    background: var(--surface);
  }
  h3 {
    margin: 0 0 10px;
    font-size: 15px;
  }
  h4 {
    margin: 0 0 8px;
    font-size: 13.5px;
    color: var(--ink-muted);
  }
  .preset-row {
    display: flex;
    gap: 10px;
    align-items: flex-end;
    flex-wrap: wrap;
  }
  .grid-2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  .grid-3 {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 12px;
  }
  @media (max-width: 780px) {
    .grid-2,
    .grid-3 {
      grid-template-columns: 1fr;
    }
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 13px;
    font-weight: 500;
  }
  .field-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
    flex-wrap: wrap;
  }
  .bar-hint,
  .field-hint {
    font-size: 12px;
    font-weight: 400;
    color: var(--ink-muted);
  }
  .bar-hint {
    font-weight: 500;
  }
  .auto-bar-readout {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    min-height: 36px;
    padding: 7px 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-subtle);
    font-size: 13.5px;
    font-weight: 500;
    color: var(--ink);
  }
  .auto-bar-badge {
    font-size: 11.5px;
    font-weight: 500;
    color: var(--ink-muted);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 1px 7px;
  }
  .supergroup-hint {
    margin: 8px 0 0;
  }
  .preset-summary {
    margin-top: 8px;
    padding: 8px 11px;
    border-radius: var(--radius-sm);
    background: var(--surface-subtle);
    border: 1px solid var(--border);
    font-size: 12.5px;
    line-height: 1.45;
    color: var(--ink-muted);
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: baseline;
    gap: 6px 12px;
  }
  .preset-guide-link {
    font-weight: 500;
    color: var(--ink);
    white-space: nowrap;
  }
  .check-line {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin-top: 12px;
    font-size: 14px;
  }
  .dir-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    font-size: 14px;
  }
  .dir-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    padding: 6px 0;
    border-bottom: 1px solid var(--border);
  }
  .dir-row:last-child {
    border-bottom: none;
    padding-bottom: 0;
  }
  .dir-info {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .dir-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .team-hint {
    margin: 12px 0 0;
    font-size: 13px;
  }
  .invite-block {
    margin-top: 14px;
    padding-top: 12px;
    border-top: 1px solid var(--border);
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
  .copy-row {
    display: flex;
    gap: 6px;
    margin-top: 8px;
  }
  .pending-block {
    margin-top: 14px;
    padding-top: 10px;
    border-top: 1px solid var(--border);
  }
  .pending-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .pending-row {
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
  }
  .pending-email {
    font-weight: 500;
  }
  .pending-exp {
    font-size: 12px;
  }
  .danger-panel {
    border-color: #fecaca;
  }
  .danger-hint {
    margin: 0 0 12px;
    font-size: 13px;
  }
  .delete-confirm-box {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .delete-warn {
    margin: 0;
    font-size: 13px;
    color: var(--red);
  }
  .delete-confirm-row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
  }
  .delete-confirm-row .input {
    max-width: 260px;
  }
  .muted {
    color: var(--ink-muted);
  }
</style>
