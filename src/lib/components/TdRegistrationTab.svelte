<script lang="ts">
  import { formatRank, parseRank } from '../../engine/rank.ts';
  import type { EgdPlayerRecord } from '../../server/egd.ts';
  import type { FullTdTournamentState, StoredPlayer } from '../../server/tournaments.ts';
  import { apiJson } from '$lib/api.ts';
  import { t, type Lang } from '$lib/i18n.ts';
  import type { createOfflineQueue } from '$lib/offline.ts';

  let {
    state: tdState,
    lang,
    offlineQueue,
    locked = false,
    onRefresh,
    onOptimisticPlayerStatus,
  }: {
    state: FullTdTournamentState;
    lang: Lang;
    offlineQueue: ReturnType<typeof createOfflineQueue>;
    locked?: boolean;
    onRefresh: () => Promise<void>;
    onOptimisticPlayerStatus: (
      playerId: string,
      status: 'preliminary' | 'final',
      version?: number,
    ) => void;
  } = $props();

  const slug = $derived(tdState.tournament.slug);
  const totalRounds = $derived(tdState.tournament.config.totalRounds);
  const isSwiss = $derived(tdState.tournament.config.system === 'swiss');
  const usesPrevOrder = $derived(
    tdState.tournament.config.main.additionalPlacementCritSystem1 === 'PREV' ||
      tdState.tournament.config.main.additionalPlacementCritSystem2 === 'PREV' ||
      tdState.tournament.config.placementCriteria.includes('PREV'),
  );

  function parseSeedField(raw: string): number | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (!/^\d+$/.test(trimmed)) {
      throw new Error(t('invalidSeedError', lang));
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 999_999) {
      throw new Error(t('invalidSeedError', lang));
    }
    return parsed;
  }

  let filterText = $state('');
  let statusFilter = $state<'all' | 'final' | 'preliminary'>('all');
  let feedback = $state<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Collapsible drawers: auto-open Add Player when roster is empty so a new tournament is immediately actionable
  let addDrawerOverride = $state<boolean | null>(null);
  const showAddPlayer = $derived(!locked && (addDrawerOverride ?? tdState.players.length === 0));
  let showImport = $state(false);

  $effect(() => {
    if (locked) {
      editingId = null;
      showImport = false;
    }
  });

  // EGD refresh & search with stale-response guard + offline local cache
  let refreshingEgd = $state(false);
  let egdQuery = $state('');
  let egdResults = $state<EgdPlayerRecord[]>([]);
  let egdSearchTimer: ReturnType<typeof setTimeout> | null = null;
  let egdSearchSeq = 0;

  const EGD_CACHE_KEY = 'nigiri_egd_cache_v1';

  function cacheEgdPlayersLocally(records: EgdPlayerRecord[]) {
    if (typeof localStorage === 'undefined' || records.length === 0) return;
    try {
      const existing: EgdPlayerRecord[] = JSON.parse(localStorage.getItem(EGD_CACHE_KEY) || '[]');
      const byPin = new Map<string, EgdPlayerRecord>();
      for (const r of existing) byPin.set(r.pin, r);
      for (const r of records) byPin.set(r.pin, r);
      const trimmed = Array.from(byPin.values()).slice(-500);
      localStorage.setItem(EGD_CACHE_KEY, JSON.stringify(trimmed));
    } catch {
      // ignore quota errors
    }
  }

  function searchLocalEgdCache(q: string): EgdPlayerRecord[] {
    if (typeof localStorage === 'undefined') return [];
    try {
      const cached: EgdPlayerRecord[] = JSON.parse(localStorage.getItem(EGD_CACHE_KEY) || '[]');
      const needle = q.toLowerCase();
      return cached
        .filter(
          (p) =>
            p.pin.startsWith(needle) ||
            `${p.lastName} ${p.firstName}`.toLowerCase().includes(needle) ||
            `${p.firstName} ${p.lastName}`.toLowerCase().includes(needle),
        )
        .sort((a, b) => b.gor - a.gor)
        .slice(0, 12);
    } catch {
      return [];
    }
  }

  // Walk-in add form
  let newLastName = $state('');
  let newFirstName = $state('');
  let newRankStr = $state('1k');
  let newRating = $state<string>('');
  let newCountry = $state('DE');
  let newClub = $state('');
  let newPin = $state('');
  let newSeed = $state('');
  let newStatus = $state<'final' | 'preliminary'>('final');
  let addingPlayer = $state(false);

  // Editing player inline
  let editingId = $state<string | null>(null);
  let editLastName = $state('');
  let editFirstName = $state('');
  let editRankStr = $state('1k');
  let editRating = $state(2000);
  let editCountry = $state('DE');
  let editClub = $state('');
  let editPin = $state('');
  let editMmAdjust = $state(0);
  let editSupergroup = $state(false);
  let editSeed = $state('');

  // CSV & XML import
  let csvText = $state('');
  let xmlText = $state('');
  let xmlReplace = $state(false);
  let xmlImportConfig = $state(true);
  let importing = $state(false);

  // Pair constraints
  let conPlayerA = $state('');
  let conPlayerB = $state('');
  let conKind = $state<'forbidden' | 'unwanted'>('forbidden');

  const filteredPlayers = $derived.by(() => {
    const q = filterText.trim().toLowerCase();
    return tdState.players.filter((p) => {
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (!q) return true;
      return (
        p.lastName.toLowerCase().includes(q) ||
        p.firstName.toLowerCase().includes(q) ||
        p.club.toLowerCase().includes(q) ||
        (p.egdPin ?? '').includes(q)
      );
    });
  });

  const confirmedCount = $derived(tdState.players.filter((p) => p.status === 'final').length);

  function playerLabel(id: string): string {
    const p = tdState.players.find((pl) => pl.id === id);
    return p ? `${p.lastName} ${p.firstName} (${formatRank(p.rank)})` : id;
  }

  function handleEgdQueryInput() {
    if (egdSearchTimer) clearTimeout(egdSearchTimer);
    const q = egdQuery.trim();
    if (q.length < 2) {
      egdSearchSeq++;
      egdResults = [];
      return;
    }
    const mySeq = ++egdSearchSeq;
    egdSearchTimer = setTimeout(async () => {
      try {
        const res = await apiJson<{ players: EgdPlayerRecord[] }>(
          `/api/egd/search?q=${encodeURIComponent(q)}&limit=12`,
        );
        if (mySeq !== egdSearchSeq) return;
        egdResults = res.players;
        cacheEgdPlayersLocally(res.players);
      } catch {
        if (mySeq !== egdSearchSeq) return;
        egdResults = searchLocalEgdCache(q);
      }
    }, 120);
  }

  function pickEgdPlayer(ep: EgdPlayerRecord) {
    newLastName = ep.lastName;
    newFirstName = ep.firstName;
    newRankStr = formatRank(ep.rank);
    newRating = String(ep.gor);
    newCountry = ep.country;
    newClub = ep.club;
    newPin = ep.pin;
    newStatus = 'final';
    egdResults = [];
    egdQuery = '';
  }

  async function refreshEgd() {
    refreshingEgd = true;
    feedback = null;
    try {
      const res = await apiJson<{ result: { status: string; playerCount: number; error?: string } }>(
        '/api/egd/refresh',
        { method: 'POST' },
      );
      if (res.result.status === 'error') {
        feedback = { kind: 'error', text: res.result.error || 'EGD sync failed' };
      } else {
        feedback = {
          kind: 'success',
          text: `EGD ${res.result.status}: ${res.result.playerCount} players`,
        };
      }
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
    } finally {
      refreshingEgd = false;
    }
  }

  async function handleAddWalkIn(e: Event) {
    e.preventDefault();
    addingPlayer = true;
    feedback = null;
    try {
      const rank = parseRank(newRankStr);
      const parsedSeed = usesPrevOrder ? parseSeedField(newSeed) : null;
      await apiJson(`/api/tournaments/${encodeURIComponent(slug)}/players`, {
        method: 'POST',
        body: JSON.stringify({
          lastName: newLastName,
          firstName: newFirstName,
          rank,
          rating: newRating.trim() ? Number.parseInt(newRating, 10) : undefined,
          country: newCountry,
          club: newClub,
          egdPin: newPin.trim() || undefined,
          previousOrder: parsedSeed ?? undefined,
          status: newStatus,
        }),
      });
      newLastName = '';
      newFirstName = '';
      newRating = '';
      newClub = '';
      newPin = '';
      newSeed = '';
      // Keep drawer open if user explicitly opened it or just added their first player
      if (addDrawerOverride === null) addDrawerOverride = true;
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
    } finally {
      addingPlayer = false;
    }
  }

  async function toggleCheckIn(player: StoredPlayer) {
    if (locked) return;
    const nextStatus = player.status === 'final' ? 'preliminary' : 'final';
    onOptimisticPlayerStatus(player.id, nextStatus);
    try {
      const res = await offlineQueue.queueCheckIn(
        player.id,
        nextStatus,
        player.version,
        `${player.lastName} ${player.firstName}`.trim(),
      );
      if (res.synced) {
        const updated = res.data?.player as StoredPlayer | undefined;
        if (updated) {
          onOptimisticPlayerStatus(player.id, updated.status, updated.version);
        } else {
          await onRefresh();
        }
      } else if (res.conflict) {
        await onRefresh();
      }
    } catch (err) {
      feedback = {
        kind: 'error',
        text: err instanceof Error ? err.message : t('offlineSaveFailed', lang),
      };
      await onRefresh();
    }
  }

  async function toggleRoundParticipation(player: StoredPlayer, roundNum: number) {
    if (locked) return;
    const current =
      player.participatingRounds ??
      Array.from({ length: totalRounds }, (_, i) => i + 1);
    const has = current.includes(roundNum);
    const next = has
      ? current.filter((r) => r !== roundNum)
      : [...current, roundNum].sort((a, b) => a - b);
    try {
      await apiJson(
        `/api/tournaments/${encodeURIComponent(slug)}/players/${encodeURIComponent(player.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            participatingRounds: next,
            expectedVersion: player.version,
          }),
        },
      );
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
    }
  }

  function startEdit(p: StoredPlayer) {
    if (locked) return;
    editingId = p.id;
    editLastName = p.lastName;
    editFirstName = p.firstName;
    editRankStr = formatRank(p.rank);
    editRating = p.rating;
    editCountry = p.country;
    editClub = p.club;
    editPin = p.egdPin ?? '';
    editMmAdjust = p.mmAdjust ?? 0;
    editSupergroup = Boolean(p.supergroup);
    editSeed = p.previousOrder !== undefined ? String(p.previousOrder) : '';
  }

  async function saveEdit(player: StoredPlayer) {
    feedback = null;
    try {
      const initialSeedStr = player.previousOrder !== undefined ? String(player.previousOrder) : '';
      const seedChanged = editSeed.trim() !== initialSeedStr;
      const parsedSeed = seedChanged ? parseSeedField(editSeed) : undefined;
      await apiJson(
        `/api/tournaments/${encodeURIComponent(slug)}/players/${encodeURIComponent(player.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            lastName: editLastName,
            firstName: editFirstName,
            rank: parseRank(editRankStr),
            rating: Number(editRating),
            country: editCountry,
            club: editClub,
            egdPin: editPin.trim() || null,
            mmAdjust: Number(editMmAdjust),
            supergroup: editSupergroup,
            ...(seedChanged ? { previousOrder: parsedSeed } : {}),
            expectedVersion: player.version,
          }),
        },
      );
      editingId = null;
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
    }
  }

  async function removePlayer(player: StoredPlayer) {
    if (locked) return;
    const name = `${player.lastName} ${player.firstName}`.trim();
    if (
      typeof window !== 'undefined' &&
      !window.confirm(`${t('confirmDeletePlayer', lang)}\n${name}`)
    ) {
      return;
    }
    feedback = null;
    try {
      await apiJson(
        `/api/tournaments/${encodeURIComponent(slug)}/players/${encodeURIComponent(player.id)}`,
        { method: 'DELETE' },
      );
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
    }
  }

  async function handleCsvFile(e: Event) {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (file) csvText = await file.text();
  }

  async function handleXmlFile(e: Event) {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (file) xmlText = await file.text();
  }

  let importDetails = $state<string[]>([]);

  async function runCsvImport() {
    if (!csvText.trim()) return;
    importing = true;
    feedback = null;
    importDetails = [];
    try {
      const res = await apiJson<{
        importedCount: number;
        skippedDuplicates: number;
        matchedEgdCount: number;
        errors: Array<{ rowNumber: number; message: string }>;
      }>(`/api/tournaments/${encodeURIComponent(slug)}/import/csv`, {
        method: 'POST',
        body: JSON.stringify({ csv: csvText }),
      });
      if (res.errors.length === 0) {
        csvText = '';
        showImport = false;
      } else {
        importDetails = res.errors.map((e) => `Row ${e.rowNumber}: ${e.message}`);
      }
      feedback = {
        kind: res.errors.length > 0 ? 'error' : 'success',
        text: `${t('importCsvSummary', lang)}: +${res.importedCount} (${res.matchedEgdCount} ${t('egdMatchedLabel', lang)}, ${res.skippedDuplicates} ${t('duplicatesSkipped', lang)}, ${res.errors.length} ${t('rowErrorsLabel', lang)})`,
      };
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
    } finally {
      importing = false;
    }
  }

  async function runXmlImport() {
    if (!xmlText.trim()) return;
    importing = true;
    feedback = null;
    importDetails = [];
    try {
      const res = await apiJson<{
        importedPlayers: number;
        importedRounds: number;
        importedGames: number;
        matchedEgdCount: number;
        warnings: string[];
      }>(`/api/tournaments/${encodeURIComponent(slug)}/import/xml`, {
        method: 'POST',
        body: JSON.stringify({
          xml: xmlText,
          replaceExisting: xmlReplace,
          importConfig: xmlImportConfig,
        }),
      });
      if (res.warnings.length === 0) {
        xmlText = '';
        showImport = false;
      } else {
        importDetails = res.warnings;
      }
      feedback = {
        kind: 'success',
        text: `${t('importXmlSummary', lang)}: ${res.importedPlayers} ${t('playersTab', lang)}, ${res.importedRounds} ${t('roundsCount', lang)}, ${res.matchedEgdCount} ${t('egdMatchedLabel', lang)}`,
      };
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
    } finally {
      importing = false;
    }
  }

  async function handleAddConstraint(e: Event) {
    e.preventDefault();
    if (locked || !conPlayerA || !conPlayerB) return;
    feedback = null;
    try {
      await apiJson(`/api/tournaments/${encodeURIComponent(slug)}/constraints`, {
        method: 'POST',
        body: JSON.stringify({ playerA: conPlayerA, playerB: conPlayerB, kind: conKind }),
      });
      conPlayerA = '';
      conPlayerB = '';
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
    }
  }

  async function removeConstraint(id: string) {
    if (locked) return;
    try {
      await apiJson(
        `/api/tournaments/${encodeURIComponent(slug)}/constraints/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      );
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
    }
  }
</script>

<div class="reg-stack">
  {#if feedback}
    <div class="alert {feedback.kind === 'error' ? 'alert-error' : 'alert-success'}">
      <div>{feedback.text}</div>
      {#if importDetails.length > 0}
        <ul style="margin: 6px 0 0 18px; padding: 0; font-size: 13px">
          {#each importDetails as detail}
            <li>{detail}</li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}

  <!-- Compact Roster Toolbar -->
  <div class="roster-bar">
    <div class="roster-summary">
      <strong>{confirmedCount}</strong> {t('confirmed', lang)}
      <span class="muted">/ {tdState.players.length} {t('all', lang)}</span>
    </div>

    <div class="roster-controls">
      <div class="search-wrap">
        <input
          type="search"
          class="search-input"
          bind:value={filterText}
          placeholder={t('filterPlayers', lang)}
          aria-label={t('filterPlayers', lang)}
        />
        {#if filterText}
          <button
            type="button"
            class="search-clear"
            aria-label={t('clearSearch', lang)}
            onclick={() => (filterText = '')}
          >×</button>
        {/if}
      </div>

      <select class="select status-select" bind:value={statusFilter} aria-label="Status">
        <option value="all">{t('all', lang)}</option>
        <option value="final">{t('confirmed', lang)}</option>
        <option value="preliminary">{t('preliminary', lang)}</option>
      </select>

      {#if !locked}
        <button
          type="button"
          class="btn btn-sm"
          class:btn-primary={showAddPlayer}
          onclick={() => (addDrawerOverride = !showAddPlayer)}
        >+ {t('addPlayer', lang)}</button>

        <button
          type="button"
          class="btn btn-sm"
          class:btn-primary={showImport}
          onclick={() => (showImport = !showImport)}
        >{t('importData', lang)}</button>
      {/if}
    </div>
  </div>

  <!-- Collapsible Walk-In / Add Player Drawer -->
  {#if showAddPlayer}
    <div class="drawer-panel">
      <div class="egd-search-row">
        <div class="egd-search-box">
          <input
            class="input"
            bind:value={egdQuery}
            oninput={handleEgdQueryInput}
            placeholder={t('egdSearchPlaceholder', lang)}
          />
          {#if egdResults.length > 0}
            <div class="egd-dropdown">
              {#each egdResults as ep}
                <button type="button" class="egd-option" onclick={() => pickEgdPlayer(ep)}>
                  <span>
                    <strong>{ep.lastName}</strong> {ep.firstName}
                    <span class="muted">({ep.country}{ep.club ? ` · ${ep.club}` : ''})</span>
                  </span>
                  <span class="mono">{ep.grade} · {ep.gor} · #{ep.pin}</span>
                </button>
              {/each}
            </div>
          {/if}
        </div>
        <div class="egd-quiet-meta">
          <span>{tdState.egdStatus.playerCount.toLocaleString()} EGD</span>
          <button
            type="button"
            class="link-btn"
            disabled={refreshingEgd}
            onclick={refreshEgd}
          >{refreshingEgd ? t('egdRefreshing', lang) : t('egdRefresh', lang)}</button>
        </div>
      </div>

      <form onsubmit={handleAddWalkIn} class="walkin-grid">
        <label class="mini-field">
          <span>{t('lastName', lang)}</span>
          <input class="input" bind:value={newLastName} required />
        </label>
        <label class="mini-field">
          <span>{t('firstName', lang)}</span>
          <input class="input" bind:value={newFirstName} />
        </label>
        <label class="mini-field">
          <span>{t('rank', lang)}</span>
          <input class="input mono" bind:value={newRankStr} required placeholder="1k" />
        </label>
        <label class="mini-field">
          <span>{t('rating', lang)}</span>
          <input class="input mono" bind:value={newRating} placeholder="auto" />
        </label>
        <label class="mini-field">
          <span>{t('country', lang)}</span>
          <input class="input mono" bind:value={newCountry} maxlength="2" />
        </label>
        <label class="mini-field">
          <span>{t('club', lang)}</span>
          <input class="input" bind:value={newClub} />
        </label>
        <label class="mini-field">
          <span>{t('egdPin', lang)}</span>
          <input class="input mono" bind:value={newPin} />
        </label>
        {#if usesPrevOrder}
          <label class="mini-field">
            <span>{t('seedOrder', lang)}</span>
            <input class="input mono" type="text" inputmode="numeric" bind:value={newSeed} placeholder="GoR" />
          </label>
        {/if}
        <label class="mini-field">
          <span>Status</span>
          <select class="select" bind:value={newStatus}>
            <option value="final">{t('confirmed', lang)}</option>
            <option value="preliminary">{t('preliminary', lang)}</option>
          </select>
        </label>
        <div class="walkin-submit">
          <button type="submit" class="btn btn-primary" disabled={addingPlayer}>
            {t('add', lang)}
          </button>
        </div>
      </form>
    </div>
  {/if}

  <!-- Collapsible CSV & OpenGotha XML Import Drawer -->
  {#if showImport}
    <div class="import-grid">
      <div class="drawer-panel import-box">
        <h4>{t('importCsv', lang)}</h4>
        <input type="file" accept=".csv,.txt" onchange={handleCsvFile} />
        <textarea
          class="textarea mono"
          rows="4"
          bind:value={csvText}
          placeholder={isSwiss
            ? 'lastName,firstName,rank,club,country,egdPin,seed'
            : 'lastName,firstName,rank,club,country,egdPin'}
        ></textarea>
        <div>
          <button type="button" class="btn btn-primary btn-sm" disabled={importing} onclick={runCsvImport}>
            {t('importCsv', lang)}
          </button>
        </div>
      </div>

      <div class="drawer-panel import-box">
        <h4>{t('importXml', lang)}</h4>
        <input type="file" accept=".xml" onchange={handleXmlFile} />
        <textarea
          class="textarea mono"
          rows="4"
          bind:value={xmlText}
          placeholder="<Tournament>...</Tournament>"
        ></textarea>
        <div class="import-opts">
          <label><input type="checkbox" bind:checked={xmlReplace} /> {t('replaceExisting', lang)}</label>
          <label><input type="checkbox" bind:checked={xmlImportConfig} /> {t('importConfigToo', lang)}</label>
        </div>
        <div>
          <button type="button" class="btn btn-primary btn-sm" disabled={importing} onclick={runXmlImport}>
            {t('importXml', lang)}
          </button>
        </div>
      </div>
    </div>
  {/if}

  <!-- Player Check-in & Roster Table -->
  <div class="table-wrap">
    <table class="data-table">
      <thead>
        <tr>
          <th>{t('quickCheckIn', lang)}</th>
          <th>{t('player', lang)}</th>
          <th>{t('rank', lang)}</th>
          <th>{t('rating', lang)}</th>
          <th>{t('club', lang)}</th>
          <th>{t('egdPin', lang)}</th>
          <th>{t('participatingRounds', lang)}</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {#if filteredPlayers.length === 0}
          <tr>
            <td colspan="8" class="empty-cell">
              {tdState.players.length === 0 ? t('noStandingsYet', lang) : t('noMatchingPlayers', lang)}
            </td>
          </tr>
        {:else}
          {#each filteredPlayers as player (player.id)}
            {#if editingId === player.id}
              <tr class="edit-row">
                <td colspan="8">
                  <div class="edit-grid">
                    <label class="mini-field">
                      <span>{t('lastName', lang)}</span>
                      <input class="input" bind:value={editLastName} />
                    </label>
                    <label class="mini-field">
                      <span>{t('firstName', lang)}</span>
                      <input class="input" bind:value={editFirstName} />
                    </label>
                    <label class="mini-field">
                      <span>{t('rank', lang)}</span>
                      <input class="input mono" bind:value={editRankStr} />
                    </label>
                    <label class="mini-field">
                      <span>{t('rating', lang)}</span>
                      <input class="input mono" type="number" bind:value={editRating} />
                    </label>
                    <label class="mini-field">
                      <span>{t('country', lang)}</span>
                      <input class="input mono" bind:value={editCountry} maxlength="2" />
                    </label>
                    <label class="mini-field">
                      <span>{t('club', lang)}</span>
                      <input class="input" bind:value={editClub} />
                    </label>
                    <label class="mini-field">
                      <span>{t('egdPin', lang)}</span>
                      <input class="input mono" bind:value={editPin} />
                    </label>
                    {#if !isSwiss}
                      <label class="mini-field">
                        <span>{t('mmAdjust', lang)}</span>
                        <input class="input mono" type="number" bind:value={editMmAdjust} />
                      </label>
                    {/if}
                    {#if usesPrevOrder || player.previousOrder !== undefined}
                      <label class="mini-field">
                        <span>{t('seedOrder', lang)}</span>
                        <input class="input mono" type="text" inputmode="numeric" bind:value={editSeed} placeholder="GoR" />
                      </label>
                    {/if}
                    <div class="edit-footer">
                      {#if !isSwiss}
                        <label class="sg-check">
                          <input type="checkbox" bind:checked={editSupergroup} />
                          <span>{t('supergroup', lang)}</span>
                        </label>
                      {:else}
                        <span></span>
                      {/if}
                      <div class="edit-actions">
                        <button type="button" class="btn btn-primary btn-sm" onclick={() => saveEdit(player)}>
                          {t('save', lang)}
                        </button>
                        <button type="button" class="btn btn-sm" onclick={() => (editingId = null)}>
                          {t('cancel', lang)}
                        </button>
                      </div>
                    </div>
                  </div>
                </td>
              </tr>
            {:else}
              <tr class:is-final={player.status === 'final'}>
                <td>
                  <button
                    type="button"
                    class="checkin-btn"
                    class:checked={player.status === 'final'}
                    disabled={locked}
                    onclick={() => toggleCheckIn(player)}
                  >
                    {player.status === 'final' ? `✓ ${t('confirmed', lang)}` : t('preliminary', lang)}
                  </button>
                </td>
                <td>
                  <strong>{player.lastName}</strong> {player.firstName}
                  {#if player.previousOrder !== undefined}
                    <span class="badge badge-muted">#{player.previousOrder}</span>
                  {/if}
                  {#if player.supergroup}
                    <span class="badge badge-blue">SG</span>
                  {/if}
                  {#if player.mmAdjust}
                    <span class="badge badge-muted">MM {player.mmAdjust > 0 ? `+${player.mmAdjust}` : player.mmAdjust}</span>
                  {/if}
                </td>
                <td>{formatRank(player.rank)}</td>
                <td class="muted">{player.rating}</td>
                <td class="muted">{player.country}{player.club ? ` · ${player.club}` : ''}</td>
                <td class="mono muted">{player.egdPin ?? '—'}</td>
                <td>
                  <div class="round-pills">
                    {#each Array.from({ length: totalRounds }, (_, i) => i + 1) as r}
                      {@const playing = player.participatingRounds === undefined || player.participatingRounds.includes(r)}
                      <button
                        type="button"
                        class="r-pill"
                        class:active={playing}
                        disabled={locked}
                        onclick={() => toggleRoundParticipation(player, r)}
                        title="R{r}"
                      >{r}</button>
                    {/each}
                  </div>
                </td>
                <td class="row-actions">
                  {#if !locked}
                    <button type="button" class="btn btn-ghost btn-sm" onclick={() => startEdit(player)}>
                      {t('edit', lang)}
                    </button>
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm delete-x"
                      aria-label={t('delete', lang)}
                      title={t('delete', lang)}
                      onclick={() => removePlayer(player)}
                    >×</button>
                  {/if}
                </td>
              </tr>
            {/if}
          {/each}
        {/if}
      </tbody>
    </table>
  </div>

  <!-- Collapsible Pair Constraints -->
  <details class="constraints-details" open={tdState.constraints.length > 0}>
    <summary class="constraints-summary">
      <span>{t('pairConstraints', lang)}</span>
      <span class="summary-count">({tdState.constraints.length})</span>
    </summary>

    <div class="constraints-body">
      {#if !locked}
        <form onsubmit={handleAddConstraint} class="constraint-form">
          <select class="select" bind:value={conPlayerA} required>
            <option value="">— {t('player', lang)} A —</option>
            {#each tdState.players as p}
              <option value={p.id}>{p.lastName} {p.firstName} ({formatRank(p.rank)})</option>
            {/each}
          </select>
          <select class="select" bind:value={conPlayerB} required>
            <option value="">— {t('player', lang)} B —</option>
            {#each tdState.players as p}
              <option value={p.id}>{p.lastName} {p.firstName} ({formatRank(p.rank)})</option>
            {/each}
          </select>
          <select class="select" bind:value={conKind}>
            <option value="forbidden">{t('forbidden', lang)}</option>
            <option value="unwanted">{t('unwanted', lang)}</option>
          </select>
          <button type="submit" class="btn btn-sm">{t('add', lang)}</button>
        </form>
      {/if}

      {#if tdState.constraints.length > 0}
        <div class="constraint-list">
          {#each tdState.constraints as c}
            <div class="constraint-item">
              <span class="badge {c.kind === 'forbidden' ? 'badge-red' : 'badge-amber'}">
                {c.kind === 'forbidden' ? t('forbidden', lang) : t('unwanted', lang)}
              </span>
              <span>{playerLabel(c.playerA)} ↔ {playerLabel(c.playerB)}</span>
              {#if !locked}
                <button type="button" class="btn btn-ghost btn-sm" onclick={() => removeConstraint(c.id)}>×</button>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </details>
</div>

<style>
  .reg-stack {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .roster-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .roster-summary {
    font-size: 13.5px;
    color: var(--ink);
  }
  .roster-controls {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .search-wrap {
    position: relative;
    width: 200px;
    max-width: 100%;
  }
  .search-input {
    width: 100%;
    padding: 5px 26px 5px 10px;
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 13px;
  }
  .search-input:focus {
    outline: 2px solid rgba(24, 24, 27, 0.14);
    border-color: var(--ink);
  }
  .search-clear {
    position: absolute;
    right: 5px;
    top: 50%;
    transform: translateY(-50%);
    border: none;
    background: transparent;
    color: var(--ink-muted);
    font-size: 16px;
    line-height: 1;
    cursor: pointer;
    padding: 2px 4px;
  }
  .search-clear:hover {
    color: var(--ink);
  }
  .status-select {
    width: auto;
    min-width: 120px;
    padding: 5px 8px;
    font-size: 13px;
  }

  .drawer-panel {
    background: var(--surface-subtle);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 12px 14px;
  }
  h4 {
    margin: 0;
    font-size: 14px;
  }
  .egd-search-row {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    margin-bottom: 10px;
  }
  .egd-search-box {
    position: relative;
    flex: 1;
    min-width: 220px;
  }
  .egd-quiet-meta {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: var(--ink-muted);
    white-space: nowrap;
  }
  .link-btn {
    border: none;
    background: transparent;
    padding: 0;
    color: var(--ink);
    font: inherit;
    font-size: 12px;
    font-weight: 500;
    text-decoration: underline;
    cursor: pointer;
  }
  .link-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .egd-dropdown {
    position: absolute;
    left: 0;
    right: 0;
    top: 100%;
    z-index: 15;
    background: var(--surface);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.12);
    max-height: 260px;
    overflow-y: auto;
  }
  .egd-option {
    width: 100%;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    border: none;
    border-bottom: 1px solid var(--border);
    background: transparent;
    text-align: left;
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .egd-option:hover {
    background: var(--accent-soft);
  }

  .mini-field {
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: 11.5px;
    font-weight: 500;
    color: var(--ink-muted);
  }
  .mini-field .input,
  .mini-field .select {
    padding: 5px 8px;
    font-size: 13px;
  }

  .walkin-grid {
    display: grid;
    grid-template-columns: 1.3fr 1.1fr 0.65fr 0.75fr 0.55fr 1fr 0.95fr 0.95fr auto;
    gap: 8px;
    align-items: end;
  }
  .walkin-submit {
    display: flex;
  }
  @media (max-width: 960px) {
    .walkin-grid {
      grid-template-columns: repeat(3, 1fr);
    }
  }
  @media (max-width: 560px) {
    .walkin-grid {
      grid-template-columns: repeat(2, 1fr);
    }
  }

  .import-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  @media (max-width: 820px) {
    .import-grid {
      grid-template-columns: 1fr;
    }
  }
  .import-box {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .import-opts {
    display: flex;
    gap: 14px;
    font-size: 12.5px;
    flex-wrap: wrap;
  }

  .empty-cell {
    color: var(--ink-muted);
    padding: 16px 12px;
    font-size: 13.5px;
  }

  .checkin-btn {
    min-height: 30px;
    padding: 3px 10px;
    border-radius: 999px;
    border: 1px solid var(--border-strong);
    background: var(--surface-subtle);
    color: var(--ink-muted);
    font: inherit;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }
  .checkin-btn.checked {
    background: var(--green-soft);
    border-color: #86efac;
    color: var(--green);
  }
  .round-pills {
    display: inline-flex;
    gap: 3px;
  }
  .r-pill {
    width: 24px;
    height: 24px;
    border-radius: 5px;
    border: 1px solid var(--border-strong);
    background: var(--surface);
    color: var(--ink-muted);
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    padding: 0;
  }
  .r-pill.active {
    background: var(--ink);
    border-color: var(--ink);
    color: #fff;
  }
  .row-actions {
    white-space: nowrap;
    text-align: right;
  }
  .delete-x {
    color: var(--ink-muted);
  }
  .delete-x:hover {
    color: var(--red);
    background: var(--red-soft);
  }

  .edit-row td {
    background: var(--surface-subtle);
    padding: 12px;
  }
  .edit-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 8px;
    align-items: end;
  }
  @media (max-width: 720px) {
    .edit-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  .edit-footer {
    grid-column: 1 / -1;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    padding-top: 4px;
  }
  .sg-check {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    color: var(--ink);
  }
  .edit-actions {
    display: flex;
    gap: 6px;
  }

  .constraints-details {
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface);
  }
  .constraints-summary {
    padding: 9px 12px;
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
    cursor: pointer;
    user-select: none;
    list-style: none;
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .constraints-summary::-webkit-details-marker {
    display: none;
  }
  .constraints-summary::before {
    content: '▸';
    font-size: 11px;
    color: var(--ink-muted);
    transition: transform 0.12s;
  }
  .constraints-details[open] .constraints-summary::before {
    transform: rotate(90deg);
  }
  .summary-count {
    font-weight: 400;
    color: var(--ink-muted);
  }
  .constraints-body {
    padding: 0 12px 12px;
  }
  .constraint-form {
    display: grid;
    grid-template-columns: 1fr 1fr 140px auto;
    gap: 8px;
    margin-bottom: 10px;
  }
  @media (max-width: 720px) {
    .constraint-form {
      grid-template-columns: 1fr;
    }
  }
  .constraint-list {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .constraint-item {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 4px 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-subtle);
    font-size: 13px;
  }
  .muted {
    color: var(--ink-muted);
  }
</style>
