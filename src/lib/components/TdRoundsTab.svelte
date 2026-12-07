<script lang="ts">
  import { tick } from 'svelte';
  import { computeAutoMmBar } from '../../engine/macmahon.ts';
  import { effectiveRank, formatRank } from '../../engine/rank.ts';
  import type { GameResult } from '../../engine/types.ts';
  import type { FullTdTournamentState, StoredGame, StoredPlayer } from '../../server/tournaments.ts';
  import { apiJson } from '$lib/api.ts';
  import { t, type Lang } from '$lib/i18n.ts';
  import type { createOfflineQueue } from '$lib/offline.ts';
  import GoStone from './GoStone.svelte';

  let {
    state: tdState,
    lang,
    offlineQueue,
    onRefresh,
    onOptimisticGameResult,
  }: {
    state: FullTdTournamentState;
    lang: Lang;
    offlineQueue: ReturnType<typeof createOfflineQueue>;
    onRefresh: () => Promise<void>;
    onOptimisticGameResult: (gameId: string, result: GameResult, version?: number) => void;
  } = $props();

  const slug = $derived(tdState.tournament.slug);
  const maxRound = $derived(tdState.rounds.reduce((m, r) => Math.max(m, r.roundNumber), 0));
  const hasDraft = $derived(tdState.rounds.some((r) => r.status === 'draft'));

  let selectedRoundNum = $state(0);
  $effect(() => {
    if (selectedRoundNum === 0 || !tdState.rounds.some((r) => r.roundNumber === selectedRoundNum)) {
      selectedRoundNum = maxRound;
    }
  });

  const activeRound = $derived(
    tdState.rounds.find((r) => r.roundNumber === selectedRoundNum) ?? null,
  );

  const playerMap = $derived.by(() => {
    const map = new Map<string, StoredPlayer>();
    for (const p of tdState.players) map.set(p.id, p);
    return map;
  });

  let busy = $state(false);
  let feedback = $state<{ kind: 'success' | 'error'; text: string } | null>(null);
  let swapSource = $state<{ gameId: string; seat: 'white' | 'black'; name: string } | null>(null);
  let manualByeSelection = $state('');

  // Compact popover state for rare results (fixed-positioned so table scroll never clips it)
  let openMenu = $state<{
    gameId: string;
    top: number;
    left: number;
  } | null>(null);
  let menuTriggerEl: HTMLElement | null = null;
  let menuEl = $state<HTMLDivElement | null>(null);

  // Per-game save serialization so rapid result corrections (e.g. W -> B) never self-conflict on stale version
  const inFlightGames = new Set<string>();
  const pendingResultByGame = new Map<string, GameResult>();

  const openMenuGame = $derived(
    openMenu && activeRound
      ? activeRound.games.find((g) => g.id === openMenu!.gameId) ?? null
      : null,
  );

  const activeConfirmedForRound = $derived.by(() => {
    if (!activeRound) return [];
    return tdState.players.filter(
      (p) =>
        p.status === 'final' &&
        (p.participatingRounds === undefined ||
          p.participatingRounds.includes(activeRound.roundNumber)),
    );
  });

  const preRoundTopGroup = $derived.by(() => {
    const cfg = tdState.tournament.config;
    if (maxRound > 0 || cfg.system !== 'macmahon') return null;
    if (cfg.macmahon.autoBar) {
      const auto = computeAutoMmBar(tdState.players, cfg, { fallbackToPreliminary: true });
      const range =
        auto.minTopRank !== null && auto.maxTopRank !== null
          ? auto.minTopRank === auto.maxTopRank
            ? formatRank(auto.minTopRank)
            : `${formatRank(auto.minTopRank)}–${formatRank(auto.maxTopRank)}`
          : formatRank(auto.mmBar);
      return {
        isAuto: true,
        barLabel: formatRank(auto.mmBar),
        count: auto.topGroupCount,
        range,
        usedPreliminary: auto.usedPreliminary,
        suggestSupergroup: auto.suggestSupergroup,
      };
    }
    const bar = cfg.macmahon.mmBar;
    const count = tdState.players.filter(
      (p) =>
        p.status === 'final' &&
        effectiveRank(p.rank, p.rating, cfg.useDeclaredRank) >= bar,
    ).length;
    return {
      isAuto: false,
      barLabel: formatRank(bar),
      count,
      range: `≥ ${formatRank(bar)}`,
      usedPreliminary: false,
      suggestSupergroup: false,
    };
  });

  function pName(id: string | null): string {
    if (!id) return t('bye', lang);
    const p = playerMap.get(id);
    return p ? `${p.lastName} ${p.firstName}`.trim() : id;
  }

  function pRank(id: string | null): string {
    if (!id) return '';
    const p = playerMap.get(id);
    return p ? formatRank(p.rank) : '';
  }

  function rareResultShort(result: GameResult): string | null {
    switch (result) {
      case 'jigo':
        return '=';
      case 'white_by_default':
        return t('resWhiteDef', lang);
      case 'black_by_default':
        return t('resBlackDef', lang);
      case 'both_lose':
        return '0:0';
      case 'both_win':
        return '1:1';
      default:
        return null;
    }
  }

  async function toggleMoreMenu(e: MouseEvent, game: StoredGame) {
    e.stopPropagation();
    if (openMenu?.gameId === game.id) {
      closeMenu(true);
      return;
    }
    const btn = e.currentTarget as HTMLElement;
    menuTriggerEl = btn;
    const rect = btn.getBoundingClientRect();
    const menuWidth = 200;
    const menuHeight = 200;
    const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;

    const left = Math.max(8, Math.min(rect.right - menuWidth, viewportW - menuWidth - 8));
    const spaceBelow = viewportH - rect.bottom;
    const top =
      spaceBelow >= menuHeight + 8 ? rect.bottom + 4 : Math.max(8, rect.top - menuHeight - 4);
    openMenu = { gameId: game.id, top, left };
    await tick();
    menuEl?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
  }

  function closeMenu(restoreFocus = false) {
    const trigger = menuTriggerEl;
    openMenu = null;
    if (restoreFocus && trigger && trigger.isConnected) {
      trigger.focus();
    }
    menuTriggerEl = null;
  }

  $effect(() => {
    if (!openMenu || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu(true);
    };
    const onPointer = () => closeMenu(false);
    const onScroll = () => closeMenu(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('click', onPointer);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('click', onPointer);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  });

  async function generateNextRound() {
    busy = true;
    feedback = null;
    try {
      const res = await apiJson<{ round: { roundNumber: number } }>(
        `/api/tournaments/${encodeURIComponent(slug)}/rounds`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      selectedRoundNum = res.round.roundNumber;
      swapSource = null;
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
    } finally {
      busy = false;
    }
  }

  async function publishActiveRound() {
    if (!activeRound) return;
    busy = true;
    feedback = null;
    try {
      await apiJson(
        `/api/tournaments/${encodeURIComponent(slug)}/rounds/${activeRound.roundNumber}/publish`,
        {
          method: 'POST',
          body: JSON.stringify({
            expectedDrawId: activeRound.drawId,
            expectedVersion: activeRound.version,
          }),
        },
      );
      swapSource = null;
      feedback = {
        kind: 'success',
        text: `${t('round', lang)} ${activeRound.roundNumber} · ${t('published', lang)}`,
      };
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
      await onRefresh();
    } finally {
      busy = false;
    }
  }

  async function repairUnlocked() {
    if (!activeRound) return;
    busy = true;
    feedback = null;
    try {
      await apiJson(
        `/api/tournaments/${encodeURIComponent(slug)}/rounds/${activeRound.roundNumber}/repair`,
        {
          method: 'POST',
          body: JSON.stringify({
            expectedDrawId: activeRound.drawId,
            expectedVersion: activeRound.version,
          }),
        },
      );
      swapSource = null;
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
      await onRefresh();
    } finally {
      busy = false;
    }
  }

  async function assignManualBye() {
    if (!activeRound || !manualByeSelection) return;
    busy = true;
    feedback = null;
    try {
      await apiJson(
        `/api/tournaments/${encodeURIComponent(slug)}/rounds/${activeRound.roundNumber}/bye`,
        {
          method: 'POST',
          body: JSON.stringify({
            playerId: manualByeSelection,
            expectedDrawId: activeRound.drawId,
            expectedVersion: activeRound.version,
          }),
        },
      );
      manualByeSelection = '';
      swapSource = null;
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
      await onRefresh();
    } finally {
      busy = false;
    }
  }

  async function undoActiveRound() {
    if (!activeRound) return;
    if (typeof window !== 'undefined' && !window.confirm(t('confirmUndoRound', lang))) return;
    busy = true;
    feedback = null;
    try {
      await apiJson(
        `/api/tournaments/${encodeURIComponent(slug)}/rounds/${activeRound.roundNumber}?drawId=${encodeURIComponent(activeRound.drawId)}&version=${activeRound.version}`,
        { method: 'DELETE' },
      );
      swapSource = null;
      selectedRoundNum = Math.max(0, activeRound.roundNumber - 1);
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
      await onRefresh();
    } finally {
      busy = false;
    }
  }

  async function handleSeatClick(game: StoredGame, seat: 'white' | 'black') {
    if (!activeRound || activeRound.status !== 'draft') return;
    const pid = seat === 'white' ? game.whiteId : game.blackId;
    if (!pid) return;

    if (!swapSource) {
      swapSource = { gameId: game.id, seat, name: pName(pid) };
      return;
    }
    if (swapSource.gameId === game.id && swapSource.seat === seat) {
      swapSource = null;
      return;
    }

    busy = true;
    feedback = null;
    try {
      await apiJson(
        `/api/tournaments/${encodeURIComponent(slug)}/rounds/${activeRound.roundNumber}/swap`,
        {
          method: 'POST',
          body: JSON.stringify({
            gameAId: swapSource.gameId,
            seatA: swapSource.seat,
            gameBId: game.id,
            seatB: seat,
            expectedDrawId: activeRound.drawId,
            expectedVersion: activeRound.version,
          }),
        },
      );
      swapSource = null;
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
      await onRefresh();
    } finally {
      busy = false;
    }
  }

  async function patchDraftGame(game: StoredGame, patch: Record<string, unknown>) {
    feedback = null;
    try {
      await apiJson(
        `/api/tournaments/${encodeURIComponent(slug)}/games/${encodeURIComponent(game.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ ...patch, expectedVersion: game.version }),
        },
      );
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
    }
  }

  async function setResult(game: StoredGame, result: GameResult, restoreMenuFocus = false) {
    closeMenu(restoreMenuFocus);
    onOptimisticGameResult(game.id, result);

    const formatLabel = (r: GameResult) =>
      `R${game.round} B${game.table}: ${pName(game.whiteId)} vs ${pName(game.blackId)} → ${r}`;

    // If a conflict is already visible for this board, update it synchronously so Force Mine always sends the latest click
    if (offlineQueue.updateActiveGameConflict(game.id, result, formatLabel(result))) {
      return;
    }

    if (inFlightGames.has(game.id)) {
      pendingResultByGame.set(game.id, result);
      return;
    }

    inFlightGames.add(game.id);
    let nextResult: GameResult | undefined = result;
    let currentVersion = game.version;
    let needsRefresh = false;

    try {
      while (nextResult !== undefined) {
        const sending = nextResult;
        nextResult = undefined;
        const res = await offlineQueue.queueGameResult(
          game.id,
          sending,
          currentVersion,
          formatLabel(sending),
          () => {
            const latestPending = pendingResultByGame.get(game.id);
            pendingResultByGame.delete(game.id);
            if (latestPending === undefined || latestPending === sending) return null;
            return {
              payloadPatch: { result: latestPending },
              label: formatLabel(latestPending),
            };
          },
        );

        if (res.synced) {
          const updated = res.data?.game as StoredGame | undefined;
          if (updated) {
            currentVersion = updated.version;
            if (!pendingResultByGame.has(game.id)) {
              onOptimisticGameResult(game.id, updated.result, updated.version);
            }
          }
          needsRefresh = true;
          if (pendingResultByGame.has(game.id)) {
            nextResult = pendingResultByGame.get(game.id);
            pendingResultByGame.delete(game.id);
          }
        } else if (res.queued) {
          // Offline queue coalesces repeated edits to the same game URL with editRevision
          if (pendingResultByGame.has(game.id)) {
            nextResult = pendingResultByGame.get(game.id);
            pendingResultByGame.delete(game.id);
          }
        } else if (res.conflict) {
          pendingResultByGame.delete(game.id);
          needsRefresh = true;
        }
      }
    } catch (err) {
      pendingResultByGame.delete(game.id);
      feedback = {
        kind: 'error',
        text: err instanceof Error ? err.message : t('offlineSaveFailed', lang),
      };
      needsRefresh = true;
    } finally {
      inFlightGames.delete(game.id);
    }

    if (needsRefresh) {
      await onRefresh();
    }
  }

  const rareOptions: Array<{
    value: GameResult;
    labelKey: 'resDrawFull' | 'resWhiteDefFull' | 'resBlackDefFull' | 'resBothLoseFull' | 'resClearFull';
    dividerBefore?: boolean;
  }> = [
    { value: 'jigo', labelKey: 'resDrawFull' },
    { value: 'white_by_default', labelKey: 'resWhiteDefFull' },
    { value: 'black_by_default', labelKey: 'resBlackDefFull' },
    { value: 'both_lose', labelKey: 'resBothLoseFull' },
    { value: 'unknown', labelKey: 'resClearFull', dividerBefore: true },
  ];
</script>

<div class="rounds-stack">
  {#if feedback}
    <div class="alert {feedback.kind === 'error' ? 'alert-error' : 'alert-success'}">
      {feedback.text}
    </div>
  {/if}

  <!-- Round Switcher & Generate Bar -->
  <div class="card round-bar">
    <div class="round-tabs">
      {#each tdState.rounds as r}
        <button
          type="button"
          class="round-tab"
          class:active={r.roundNumber === selectedRoundNum}
          onclick={() => {
            selectedRoundNum = r.roundNumber;
            swapSource = null;
            closeMenu();
          }}
        >
          <span>{t('round', lang)} {r.roundNumber}</span>
          <span class="dot {r.status === 'published' ? 'dot-green' : 'dot-amber'}"></span>
        </button>
      {/each}
    </div>

    <div class="round-bar-actions">
      {#if !hasDraft && maxRound < tdState.tournament.config.totalRounds}
        <button type="button" class="btn btn-primary" disabled={busy} onclick={generateNextRound}>
          + {t('generateRound', lang)} {maxRound + 1}
        </button>
      {/if}
      {#if activeRound}
        <a
          href="/t/{slug}/print/pairings/{activeRound.roundNumber}?autoprint=1"
          target="_blank"
          rel="noopener"
          class="btn btn-sm"
        >{t('printPairings', lang)}</a>
      {/if}
      <a href="/t/{slug}/print/walllist?autoprint=1" target="_blank" rel="noopener" class="btn btn-sm">
        {t('printWalllist', lang)}
      </a>
    </div>
  </div>

  {#if !activeRound}
    <div class="card pre-round-card">
      <div class="muted">{t('noRoundsYet', lang)}</div>
      {#if preRoundTopGroup}
        <div class="pre-round-bar mono">
          <strong>{t('topGroupSummary', lang)}{preRoundTopGroup.isAuto ? ' (Auto)' : ''}:</strong>
          <span>
            {preRoundTopGroup.barLabel} · {preRoundTopGroup.count} {preRoundTopGroup.count === 1 ? t('playerSingular', lang) : t('playerPlural', lang)} ({preRoundTopGroup.range})
          </span>
          {#if preRoundTopGroup.usedPreliminary}
            <span class="badge badge-muted">{t('autoBarPreviewPrelim', lang)}</span>
          {/if}
        </div>
        {#if preRoundTopGroup.suggestSupergroup}
          <div class="pre-round-hint">{t('autoBarSupergroupHint', lang)}</div>
        {/if}
      {/if}
    </div>
  {:else}
    <!-- Sharp Draft vs Published Status Bar -->
    {#if activeRound.status === 'draft'}
      <div class="draft-status-bar">
        <div class="draft-status-left">
          <span class="badge badge-amber">{t('draft', lang)}</span>
          <span class="status-text">
            {t('round', lang)} {activeRound.roundNumber} — {t('draftHidden', lang)}
          </span>
        </div>
        <button type="button" class="btn btn-success btn-sm" disabled={busy} onclick={publishActiveRound}>
          {t('publishRound', lang)} {activeRound.roundNumber}
        </button>
      </div>

      <!-- Compact Draft Controls Bar -->
      <div class="card draft-controls">
        <div class="draft-left">
          <span class="muted small">
            {#if swapSource}
              <strong>{t('selectedForSwap', lang)}:</strong> {swapSource.name}
            {:else}
              {t('swapModeHint', lang)}
            {/if}
          </span>
          {#if swapSource}
            <button type="button" class="btn btn-sm" onclick={() => (swapSource = null)}>
              {t('swapCancel', lang)}
            </button>
          {/if}
        </div>

        <div class="draft-right">
          {#if activeConfirmedForRound.length % 2 === 1}
            <div class="bye-picker">
              <select class="select" bind:value={manualByeSelection}>
                <option value="">{t('manualBye', lang)}…</option>
                {#each activeConfirmedForRound as p}
                  <option value={p.id}>{p.lastName} {p.firstName} ({formatRank(p.rank)})</option>
                {/each}
              </select>
              <button
                type="button"
                class="btn btn-sm"
                disabled={busy || !manualByeSelection}
                onclick={assignManualBye}
              >{t('bye', lang)}</button>
            </div>
          {/if}

          <button type="button" class="btn btn-sm" disabled={busy} onclick={repairUnlocked}>
            {t('repairUnlocked', lang)}
          </button>

          {#if activeRound.roundNumber === maxRound}
            <button type="button" class="btn btn-danger btn-sm" disabled={busy} onclick={undoActiveRound}>
              {t('undoRound', lang)}
            </button>
          {/if}
        </div>
      </div>
    {:else}
      <div class="pub-bar">
        <span class="badge badge-green">● {t('published', lang)} · {t('round', lang)} {activeRound.roundNumber}</span>
        {#if activeRound.roundNumber === maxRound}
          <button type="button" class="btn btn-danger btn-sm" disabled={busy} onclick={undoActiveRound}>
            {t('undoRound', lang)}
          </button>
        {/if}
      </div>
    {/if}

    <!-- Pairing Warnings -->
    {#if activeRound.warnings.length > 0}
      <div class="alert alert-warn">
        <strong>{t('warnings', lang)} ({activeRound.warnings.length}):</strong>
        <ul class="warn-list">
          {#each activeRound.warnings as w}
            <li><span class="mono">[{w.code}]</span> {w.message}</li>
          {/each}
        </ul>
      </div>
    {/if}

    <!-- Games Table -->
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th class="col-tbl">{t('table', lang)}</th>
            <th>
              <span class="th-stone"><GoStone color="white" size="sm" /> {t('white', lang)}</span>
            </th>
            <th>
              <span class="th-stone"><GoStone color="black" size="sm" /> {t('black', lang)}</span>
            </th>
            <th class="col-hc">
              {activeRound.status === 'draft' ? `${t('handicap', lang)} / ${t('komi', lang)}` : t('handicap', lang)}
            </th>
            <th class="col-res">{t('result', lang)}</th>
            {#if activeRound.status === 'draft'}
              <th></th>
            {/if}
          </tr>
        </thead>
        <tbody>
          {#each activeRound.games as game (game.id)}
            {@const isBye = game.blackId === null}
            {@const rareShort = rareResultShort(game.result)}
            <tr class:is-locked={game.locked} class:is-bye={isBye}>
              <td class="mono col-tbl">{isBye ? '' : game.table}</td>

              <!-- White Seat -->
              <td>
                {#if activeRound.status === 'draft'}
                  <button
                    type="button"
                    class="seat-btn"
                    class:swap-selected={swapSource?.gameId === game.id && swapSource?.seat === 'white'}
                    onclick={() => handleSeatClick(game, 'white')}
                  >
                    {#if !isBye}
                      <GoStone color="white" size="sm" />
                    {:else}
                      <span class="stone-spacer" aria-hidden="true"></span>
                    {/if}
                    <strong>{pName(game.whiteId)}</strong>
                    <span class="mono muted">{pRank(game.whiteId)}</span>
                  </button>
                {:else}
                  <span
                    class="seat-label"
                    class:winner={game.result === 'white' || game.result === 'white_by_default' || game.result === 'both_win'}
                    class:loser={game.result === 'black' || game.result === 'black_by_default' || game.result === 'both_lose'}
                  >
                    {#if !isBye}
                      <GoStone color="white" size="sm" />
                    {:else}
                      <span class="stone-spacer" aria-hidden="true"></span>
                    {/if}
                    <span class="p-name">{pName(game.whiteId)}</span>
                    <span class="mono muted">{pRank(game.whiteId)}</span>
                  </span>
                {/if}
              </td>

              <!-- Black Seat -->
              <td>
                {#if isBye}
                  <span class="seat-label" class:draft-bye={activeRound.status === 'draft'}>
                    <span class="stone-spacer" aria-hidden="true"></span>
                    <span class="bye-label">{t('bye', lang)}</span>
                  </span>
                {:else if activeRound.status === 'draft'}
                  <button
                    type="button"
                    class="seat-btn"
                    class:swap-selected={swapSource?.gameId === game.id && swapSource?.seat === 'black'}
                    onclick={() => handleSeatClick(game, 'black')}
                  >
                    <GoStone color="black" size="sm" />
                    <strong>{pName(game.blackId)}</strong>
                    <span class="mono muted">{pRank(game.blackId)}</span>
                  </button>
                {:else}
                  <span
                    class="seat-label"
                    class:winner={game.result === 'black' || game.result === 'black_by_default' || game.result === 'both_win'}
                    class:loser={game.result === 'white' || game.result === 'white_by_default' || game.result === 'both_lose'}
                  >
                    <GoStone color="black" size="sm" />
                    <span class="p-name">{pName(game.blackId)}</span>
                    <span class="mono muted">{pRank(game.blackId)}</span>
                  </span>
                {/if}
              </td>

              <!-- Handicap (blank when even in published view; editable in draft) -->
              <td class="mono col-hc">
                {#if isBye}
                  {''}
                {:else if activeRound.status === 'draft'}
                  <div class="hc-edit">
                    <select
                      class="mini-select mono"
                      value={game.handicap}
                      onchange={(e) =>
                        patchDraftGame(game, {
                          handicap: Number((e.currentTarget as HTMLSelectElement).value),
                        })}
                    >
                      {#each [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as h}
                        <option value={h}>{h === 0 ? '—' : `H${h}`}</option>
                      {/each}
                    </select>
                    <input
                      class="mini-komi mono"
                      type="number"
                      step="0.5"
                      value={game.komi}
                      onchange={(e) =>
                        patchDraftGame(game, {
                          komi: Number((e.currentTarget as HTMLInputElement).value),
                        })}
                    />
                  </div>
                {:else if game.handicap > 0}
                  H{game.handicap}
                {/if}
              </td>

              <!-- Fast Result Entry: W, B, and ··· popover -->
              <td class="col-res">
                {#if isBye}
                  <span class="badge badge-muted">{t('bye', lang)}</span>
                {:else}
                  <div class="result-controls">
                    <div class="result-group">
                      <button
                        type="button"
                        class="res-btn"
                        class:active={game.result === 'white'}
                        onclick={() => setResult(game, 'white')}
                      >{t('resWhite', lang)}</button>
                      <button
                        type="button"
                        class="res-btn"
                        class:active={game.result === 'black'}
                        onclick={() => setResult(game, 'black')}
                      >{t('resBlack', lang)}</button>
                    </div>

                    <button
                      type="button"
                      class="more-btn"
                      class:has-rare={rareShort !== null}
                      aria-haspopup="menu"
                      aria-expanded={openMenu?.gameId === game.id}
                      title={t('moreResults', lang)}
                      onclick={(e) => toggleMoreMenu(e, game)}
                    >
                      {#if rareShort}
                        <span class="mono">{rareShort}</span>
                      {/if}
                      <span>···</span>
                    </button>
                  </div>
                {/if}
              </td>

              <!-- Draft Controls per Game -->
              {#if activeRound.status === 'draft'}
                <td class="draft-cell-actions">
                  {#if !isBye}
                    <button
                      type="button"
                      class="btn btn-sm"
                      onclick={() => patchDraftGame(game, { swapColors: true })}
                      title={t('swapColors', lang)}
                    >⇄</button>
                  {/if}
                  <button
                    type="button"
                    class="btn btn-sm"
                    class:btn-primary={game.locked}
                    onclick={() => patchDraftGame(game, { locked: !game.locked })}
                  >
                    {game.locked ? t('unlock', lang) : t('lock', lang)}
                  </button>
                </td>
              {/if}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</div>

{#if openMenu && openMenuGame}
  {@const menuGame = openMenuGame}
  <div
    bind:this={menuEl}
    class="result-popover"
    role="menu"
    tabindex="-1"
    style={`top: ${openMenu.top}px; left: ${openMenu.left}px;`}
    onclick={(e) => e.stopPropagation()}
    onkeydown={(e) => {
      if (e.key === 'Escape') closeMenu(true);
    }}
  >
    {#each rareOptions as opt}
      {#if opt.dividerBefore}
        <div class="pop-divider" role="separator"></div>
      {/if}
      <button
        type="button"
        role="menuitem"
        class="pop-item"
        class:active={menuGame.result === opt.value}
        onclick={() => setResult(menuGame, opt.value, true)}
      >
        <span>{t(opt.labelKey, lang)}</span>
        {#if menuGame.result === opt.value}
          <span class="pop-check">✓</span>
        {/if}
      </button>
    {/each}
  </div>
{/if}

<style>
  .rounds-stack {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .round-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    padding: 10px 14px;
  }
  .round-tabs {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .round-tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 11px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-strong);
    background: var(--surface);
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    color: var(--ink);
  }
  .round-tab.active {
    background: var(--ink);
    border-color: var(--ink);
    color: #fff;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
  }
  .dot-green {
    background: #16a34a;
  }
  .dot-amber {
    background: #d97706;
  }
  .round-bar-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .draft-status-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    background: var(--amber-soft);
    border: 1px solid #fde68a;
    border-radius: var(--radius-sm);
    padding: 9px 14px;
  }
  .draft-status-left {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .status-text {
    font-size: 13.5px;
    font-weight: 500;
    color: var(--amber);
  }
  .pub-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
  }
  .draft-controls {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    padding: 10px 14px;
  }
  .draft-left,
  .draft-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .bye-picker {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .bye-picker .select {
    width: 200px;
    padding: 5px 8px;
    font-size: 13px;
  }
  .warn-list {
    margin: 6px 0 0 18px;
    padding: 0;
    font-size: 13px;
  }

  .th-stone {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .col-tbl {
    width: 48px;
    color: var(--ink-muted);
  }
  .col-hc {
    text-align: center;
    white-space: nowrap;
  }
  .col-res {
    white-space: nowrap;
  }

  .seat-btn {
    border: 1px dashed var(--border-strong);
    background: var(--surface);
    padding: 4px 8px;
    border-radius: var(--radius-sm);
    cursor: pointer;
    font: inherit;
    color: var(--ink);
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .seat-btn:hover {
    border-color: var(--ink);
    background: var(--surface-subtle);
  }
  .seat-btn.swap-selected {
    border-style: solid;
    border-color: var(--ink);
    background: var(--surface-subtle);
    box-shadow: 0 0 0 2px rgba(24, 24, 27, 0.16);
  }

  .seat-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--ink);
  }
  .seat-label .p-name {
    font-weight: 500;
  }
  .seat-label.winner .p-name {
    font-weight: 700;
    color: var(--green);
  }
  .seat-label.loser,
  .seat-label.loser .p-name {
    font-weight: 400;
    color: var(--ink-muted);
  }
  .stone-spacer {
    display: inline-block;
    width: 12px;
    height: 12px;
    flex-shrink: 0;
  }
  .draft-bye {
    padding-left: 9px;
  }
  .bye-label {
    font-style: italic;
    color: var(--ink-muted);
    font-size: 13px;
  }

  .hc-edit {
    display: inline-flex;
    gap: 4px;
    align-items: center;
  }
  .mini-select {
    padding: 3px 5px;
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    background: var(--surface);
    font-size: 12.5px;
  }
  .mini-komi {
    width: 52px;
    padding: 3px 5px;
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    font-size: 12.5px;
  }

  .result-controls {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .result-group {
    display: inline-flex;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    overflow: hidden;
  }
  .res-btn {
    min-width: 36px;
    min-height: 32px;
    border: none;
    border-right: 1px solid var(--border);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    padding: 0 9px;
  }
  .res-btn:last-child {
    border-right: none;
  }
  .res-btn:hover {
    background: var(--surface-subtle);
  }
  .res-btn.active {
    background: var(--green);
    color: #fff;
  }

  .more-btn {
    min-height: 32px;
    padding: 0 8px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink-muted);
    font: inherit;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .more-btn:hover {
    background: var(--surface-subtle);
    color: var(--ink);
  }
  .more-btn.has-rare {
    background: var(--ink);
    border-color: var(--ink);
    color: #fff;
  }

  .result-popover {
    position: fixed;
    z-index: 60;
    width: 200px;
    background: #ffffff;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    box-shadow: 0 8px 24px rgba(24, 24, 27, 0.14);
    padding: 4px;
    display: flex;
    flex-direction: column;
  }
  .pop-item {
    border: none;
    background: transparent;
    color: var(--ink);
    text-align: left;
    padding: 7px 10px;
    border-radius: 4px;
    font: inherit;
    font-size: 13px;
    cursor: pointer;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }
  .pop-item:hover {
    background: var(--surface-subtle);
  }
  .pop-item.active {
    font-weight: 600;
    background: var(--green-soft);
    color: var(--green);
  }
  .pop-check {
    font-size: 12px;
  }
  .pop-divider {
    height: 1px;
    background: var(--border);
    margin: 4px 2px;
  }

  .draft-cell-actions {
    white-space: nowrap;
    text-align: right;
  }
  tr.is-locked {
    background: #fafafa;
  }
  .pre-round-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .pre-round-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 13px;
    color: var(--ink);
  }
  .pre-round-hint {
    font-size: 12.5px;
    color: var(--ink-muted);
  }
  .muted {
    color: var(--ink-muted);
  }
  .small {
    font-size: 13px;
  }
</style>
