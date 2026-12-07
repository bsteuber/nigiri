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
    onRefresh,
    onOptimisticPlayerStatus,
  }: {
    state: FullTdTournamentState;
    lang: Lang;
    offlineQueue: ReturnType<typeof createOfflineQueue>;
    onRefresh: () => Promise<void>;
    onOptimisticPlayerStatus: (playerId: string, status: 'preliminary' | 'final', version?: number) => void;
  } = $props();

  const slug = $derived(tdState.tournament.slug);
  const totalRounds = $derived(tdState.tournament.config.totalRounds);

  let filterText = $state('');
  let statusFilter = $state<'all' | 'final' | 'preliminary'>('all');
  let feedback = $state<{ kind: 'success' | 'error'; text: string } | null>(null);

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
      // Cap cache at 500 recent players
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
  let newStatus = $state<'final' | 'preliminary'>('final');
  let addingPlayer = $state(false);

  // Editing player modal/inline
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

  // CSV & XML import
  let showImport = $state(false);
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
        // Fallback to cached browser EGD subset when offline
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
          status: newStatus,
        }),
      });
      newLastName = '';
      newFirstName = '';
      newRating = '';
      newClub = '';
      newPin = '';
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
    } finally {
      addingPlayer = false;
    }
  }

  async function toggleCheckIn(player: StoredPlayer) {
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
    const current =
      player.participatingRounds ??
      Array.from({ length: totalRounds }, (_, i) => i + 1);
    const has = current.includes(roundNum);
    const next = has ? current.filter((r) => r !== roundNum) : [...current, roundNum].sort((a, b) => a - b);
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
  }

  async function saveEdit(player: StoredPlayer) {
    feedback = null;
    try {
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
    if (!conPlayerA || !conPlayerB) return;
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

  <!-- EGD Mirror & Walk-In Card -->
  <div class="card">
    <div class="card-head">
      <div>
        <h3>{t('addWalkIn', lang)}</h3>
        <div class="egd-meta">
          <span class="badge badge-muted">
            {t('egdMirror', lang)}: {tdState.egdStatus.playerCount.toLocaleString()} {t('egdPlayersCached', lang)}
          </span>
          {#if tdState.egdStatus.lastSyncAt}
            <span class="muted small">{tdState.egdStatus.lastSyncAt.slice(0, 16).replace('T', ' ')} UTC</span>
          {:else}
            <span class="muted small">{t('egdNeverSynced', lang)}</span>
          {/if}
        </div>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-sm" onclick={() => (showImport = !showImport)}>
          {t('importCsv', lang)} / XML
        </button>
        <button type="button" class="btn btn-sm" disabled={refreshingEgd} onclick={refreshEgd}>
          {refreshingEgd ? t('egdRefreshing', lang) : t('egdRefresh', lang)}
        </button>
      </div>
    </div>

    <!-- Instant EGD search -->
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

    <form onsubmit={handleAddWalkIn} class="walkin-grid">
      <input class="input" bind:value={newLastName} required placeholder={t('lastName', lang)} />
      <input class="input" bind:value={newFirstName} placeholder={t('firstName', lang)} />
      <input class="input mono" bind:value={newRankStr} required placeholder="1k" />
      <input class="input mono" bind:value={newRating} placeholder={t('rating', lang)} />
      <input class="input mono" bind:value={newCountry} maxlength="2" placeholder="DE" />
      <input class="input" bind:value={newClub} placeholder={t('club', lang)} />
      <input class="input mono" bind:value={newPin} placeholder={t('egdPin', lang)} />
      <select class="select" bind:value={newStatus}>
        <option value="final">{t('confirmed', lang)}</option>
        <option value="preliminary">{t('preliminary', lang)}</option>
      </select>
      <button type="submit" class="btn btn-primary" disabled={addingPlayer}>{t('add', lang)}</button>
    </form>
  </div>

  <!-- Collapsible CSV & OpenGotha XML import -->
  {#if showImport}
    <div class="import-grid">
      <div class="card">
        <h4>{t('importCsv', lang)}</h4>
        <input type="file" accept=".csv,.txt" onchange={handleCsvFile} />
        <textarea
          class="textarea mono"
          rows="5"
          bind:value={csvText}
          placeholder="lastName,firstName,rank,club,country,egdPin"
        ></textarea>
        <button type="button" class="btn btn-primary btn-sm" disabled={importing} onclick={runCsvImport}>
          {t('importCsv', lang)}
        </button>
      </div>

      <div class="card">
        <h4>{t('importXml', lang)}</h4>
        <input type="file" accept=".xml" onchange={handleXmlFile} />
        <textarea
          class="textarea mono"
          rows="5"
          bind:value={xmlText}
          placeholder="<Tournament>...</Tournament>"
        ></textarea>
        <div class="import-opts">
          <label><input type="checkbox" bind:checked={xmlReplace} /> {t('replaceExisting', lang)}</label>
          <label><input type="checkbox" bind:checked={xmlImportConfig} /> {t('importConfigToo', lang)}</label>
        </div>
        <button type="button" class="btn btn-primary btn-sm" disabled={importing} onclick={runXmlImport}>
          {t('importXml', lang)}
        </button>
      </div>
    </div>
  {/if}

  <!-- Player Check-in & Roster Table -->
  <div class="card">
    <div class="roster-bar">
      <div class="roster-summary">
        <strong>{confirmedCount}</strong> {t('confirmed', lang)} / <strong>{tdState.players.length}</strong> {t('all', lang)}
      </div>
      <div class="roster-filters">
        <input class="input search-input" bind:value={filterText} placeholder={t('filterPlayers', lang)} />
        <select class="select status-select" bind:value={statusFilter}>
          <option value="all">{t('all', lang)}</option>
          <option value="final">{t('confirmed', lang)}</option>
          <option value="preliminary">{t('preliminary', lang)}</option>
        </select>
      </div>
    </div>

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
          {#each filteredPlayers as player (player.id)}
            {#if editingId === player.id}
              <tr class="edit-row">
                <td colspan="8">
                  <div class="edit-grid">
                    <input class="input" bind:value={editLastName} placeholder={t('lastName', lang)} />
                    <input class="input" bind:value={editFirstName} placeholder={t('firstName', lang)} />
                    <input class="input mono" bind:value={editRankStr} placeholder="1k" />
                    <input class="input mono" type="number" bind:value={editRating} />
                    <input class="input mono" bind:value={editCountry} maxlength="2" />
                    <input class="input" bind:value={editClub} placeholder={t('club', lang)} />
                    <input class="input mono" bind:value={editPin} placeholder={t('egdPin', lang)} />
                    <input
                      class="input mono"
                      type="number"
                      bind:value={editMmAdjust}
                      title={t('mmAdjust', lang)}
                    />
                    <label class="sg-check">
                      <input type="checkbox" bind:checked={editSupergroup} /> SG
                    </label>
                    <div class="edit-actions">
                      <button type="button" class="btn btn-primary btn-sm" onclick={() => saveEdit(player)}>
                        {t('save', lang)}
                      </button>
                      <button type="button" class="btn btn-sm" onclick={() => (editingId = null)}>
                        {t('cancel', lang)}
                      </button>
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
                    onclick={() => toggleCheckIn(player)}
                  >
                    {player.status === 'final' ? `✓ ${t('confirmed', lang)}` : t('preliminary', lang)}
                  </button>
                </td>
                <td>
                  <strong>{player.lastName}</strong> {player.firstName}
                  {#if player.supergroup}
                    <span class="badge badge-blue">SG</span>
                  {/if}
                  {#if player.mmAdjust}
                    <span class="badge badge-muted">MM {player.mmAdjust > 0 ? `+${player.mmAdjust}` : player.mmAdjust}</span>
                  {/if}
                </td>
                <td class="mono">{formatRank(player.rank)}</td>
                <td class="mono">{player.rating}</td>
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
                        onclick={() => toggleRoundParticipation(player, r)}
                        title="R{r}"
                      >{r}</button>
                    {/each}
                  </div>
                </td>
                <td class="row-actions">
                  <button type="button" class="btn btn-ghost btn-sm" onclick={() => startEdit(player)}>
                    {t('edit', lang)}
                  </button>
                  <button type="button" class="btn btn-danger btn-sm" onclick={() => removePlayer(player)}>
                    ×
                  </button>
                </td>
              </tr>
            {/if}
          {/each}
        </tbody>
      </table>
    </div>
  </div>

  <!-- Pair Constraints -->
  <div class="card">
    <h3>{t('pairConstraints', lang)}</h3>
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

    {#if tdState.constraints.length > 0}
      <div class="constraint-list">
        {#each tdState.constraints as c}
          <div class="constraint-item">
            <span class="badge {c.kind === 'forbidden' ? 'badge-red' : 'badge-amber'}">
              {c.kind === 'forbidden' ? t('forbidden', lang) : t('unwanted', lang)}
            </span>
            <span>{playerLabel(c.playerA)} ↔ {playerLabel(c.playerB)}</span>
            <button type="button" class="btn btn-ghost btn-sm" onclick={() => removeConstraint(c.id)}>×</button>
          </div>
        {/each}
      </div>
    {/if}
  </div>
</div>

<style>
  .reg-stack {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .card-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
    flex-wrap: wrap;
    margin-bottom: 12px;
  }
  h3, h4 {
    margin: 0 0 6px;
    font-size: 16px;
  }
  .egd-meta {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .head-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .egd-search-box {
    position: relative;
    margin-bottom: 10px;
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
    font-size: 13.5px;
    cursor: pointer;
  }
  .egd-option:hover {
    background: var(--accent-soft);
  }
  .walkin-grid {
    display: grid;
    grid-template-columns: 1.4fr 1.2fr 0.7fr 0.8fr 0.55fr 1fr 1fr 1fr auto;
    gap: 8px;
  }
  @media (max-width: 960px) {
    .walkin-grid {
      grid-template-columns: repeat(3, 1fr);
    }
  }
  .import-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 14px;
  }
  @media (max-width: 820px) {
    .import-grid {
      grid-template-columns: 1fr;
    }
  }
  .import-grid .card {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .import-opts {
    display: flex;
    gap: 14px;
    font-size: 13px;
    flex-wrap: wrap;
  }
  .roster-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 12px;
  }
  .roster-filters {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .search-input {
    width: 220px;
  }
  .status-select {
    width: 150px;
  }
  .checkin-btn {
    min-height: 36px;
    padding: 4px 12px;
    border-radius: 999px;
    border: 1px solid var(--border-strong);
    background: var(--surface-subtle);
    color: var(--ink-muted);
    font: inherit;
    font-size: 13px;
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
    width: 26px;
    height: 26px;
    border-radius: 5px;
    border: 1px solid var(--border-strong);
    background: var(--surface);
    color: var(--ink-muted);
    font-size: 12px;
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
  .edit-grid {
    display: grid;
    grid-template-columns: 1.3fr 1.1fr 0.65fr 0.75fr 0.5fr 0.9fr 0.95fr 0.6fr auto auto;
    gap: 6px;
    align-items: center;
  }
  .sg-check {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12.5px;
    white-space: nowrap;
  }
  .edit-actions {
    display: flex;
    gap: 4px;
  }
  .constraint-form {
    display: grid;
    grid-template-columns: 1fr 1fr 150px auto;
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
  .small {
    font-size: 12.5px;
  }
</style>
