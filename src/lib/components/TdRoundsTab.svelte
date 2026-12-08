<script lang="ts">
  import { tick } from 'svelte';
  import { computeKomi } from '../../engine/handicap.ts';
  import { computeAutoMmBar } from '../../engine/macmahon.ts';
  import { effectiveRank, formatRank } from '../../engine/rank.ts';
  import type { GameResult } from '../../engine/types.ts';
  import type { FullTdTournamentState, StoredGame, StoredPlayer } from '../../server/tournaments.ts';
  import { ApiError, apiJson } from '$lib/api.ts';
  import { t, type Lang } from '$lib/i18n.ts';
  import { isPastCompletedRound } from '$lib/lifecycle.ts';
  import type { createOfflineQueue } from '$lib/offline.ts';
  import {
    findIncompletePublishedRounds,
    findRematchWarningsByGame,
    formatIncompletePriorPromptTitle,
    formatPairingWarning,
    formatRematchChip,
    formatRematchTooltip,
    reconcileRoundWarnings,
  } from '$lib/warnings.ts';
  import GoStone from './GoStone.svelte';

  let {
    state: tdState,
    lang,
    offlineQueue,
    locked = false,
    selectedRoundNum = $bindable(0),
    onRefresh,
    onOptimisticGameResult,
  }: {
    state: FullTdTournamentState;
    lang: Lang;
    offlineQueue: ReturnType<typeof createOfflineQueue>;
    locked?: boolean;
    selectedRoundNum?: number;
    onRefresh: () => Promise<void>;
    onOptimisticGameResult: (gameId: string, result: GameResult, version?: number) => void;
  } = $props();

  const slug = $derived(tdState.tournament.slug);
  const maxRound = $derived(tdState.rounds.reduce((m, r) => Math.max(m, r.roundNumber), 0));
  const hasDraft = $derived(tdState.rounds.some((r) => r.status === 'draft'));

  let pendingSelectedRound = $state<number | null>(null);

  $effect(() => {
    if (
      pendingSelectedRound !== null &&
      tdState.rounds.some((r) => r.roundNumber === pendingSelectedRound)
    ) {
      selectedRoundNum = pendingSelectedRound;
      pendingSelectedRound = null;
      return;
    }
    if (selectedRoundNum === 0 || !tdState.rounds.some((r) => r.roundNumber === selectedRoundNum)) {
      selectedRoundNum = maxRound;
    }
  });

  const activeRound = $derived(
    tdState.rounds.find((r) => r.roundNumber === selectedRoundNum) ?? null,
  );
  const isDraft = $derived(activeRound?.status === 'draft');
  const priorRounds = $derived(
    activeRound ? tdState.rounds.filter((r) => r.roundNumber < activeRound.roundNumber) : [],
  );

  // Per-round safety latch for earlier completed rounds (re-locks whenever switching away)
  let unlockedRoundNum = $state<number | null>(null);
  let lastSeenRoundNum = $state<number>(0);
  $effect(() => {
    if (selectedRoundNum !== lastSeenRoundNum) {
      lastSeenRoundNum = selectedRoundNum;
      unlockedRoundNum = null;
    }
  });

  const isPastRoundLocked = $derived(
    !locked &&
      activeRound !== null &&
      isPastCompletedRound(activeRound, maxRound) &&
      unlockedRoundNum !== activeRound.roundNumber,
  );
  const isRoundReadOnly = $derived(locked || isPastRoundLocked);

  const playerMap = $derived.by(() => {
    const map = new Map<string, StoredPlayer>();
    for (const p of tdState.players) map.set(p.id, p);
    return map;
  });

  const formattedWarnings = $derived.by(() => {
    if (!activeRound) return [];
    const reconciled = reconcileRoundWarnings(activeRound, priorRounds);
    if (reconciled.length === 0) return [];
    return reconciled.map((w) =>
      formatPairingWarning(w, lang, {
        playerMap,
        roundGames: activeRound.games,
        priorRounds,
      }),
    );
  });

  const dangerWarnings = $derived(formattedWarnings.filter((w) => w.severity === 'danger'));
  const otherWarnings = $derived(
    isDraft ? formattedWarnings.filter((w) => w.severity !== 'danger') : [],
  );
  const rematchByGameId = $derived(
    activeRound ? findRematchWarningsByGame(activeRound, priorRounds) : new Map(),
  );

  const dangerBannerMeta = $derived.by(() => {
    const count = dangerWarnings.length;
    if (count === 0) return { title: '', subtitle: '' };
    const codes = new Set(dangerWarnings.map((w) => w.code));
    if (codes.size === 1) {
      const only = dangerWarnings[0]!.code;
      if (only === 'REMATCH') {
        return {
          title:
            count === 1
              ? t('rematchWarningTitle', lang)
              : `${t('rematchWarningsTitle', lang)} (${count})`,
          subtitle: t('rematchWarningSubtitle', lang),
        };
      }
      if (only === 'FORBIDDEN_BROKEN') {
        return {
          title:
            count === 1
              ? t('forbiddenWarningTitle', lang)
              : `${t('forbiddenWarningsTitle', lang)} (${count})`,
          subtitle: t('forbiddenWarningSubtitle', lang),
        };
      }
      if (only === 'DOUBLE_BYE') {
        return {
          title:
            count === 1
              ? t('doubleByeWarningTitle', lang)
              : `${t('doubleByeWarningsTitle', lang)} (${count})`,
          subtitle:
            count === 1
              ? t('doubleByeWarningSubtitleSingle', lang)
              : t('doubleByeWarningSubtitlePlural', lang),
        };
      }
    }
    return {
      title: `${t('criticalWarningsTitle', lang)} (${count})`,
      subtitle: '',
    };
  });

  const incompletePublishedRounds = $derived(findIncompletePublishedRounds(tdState.rounds));
  const incompletePriorForActiveDraft = $derived(
    activeRound && isDraft
      ? findIncompletePublishedRounds(tdState.rounds, activeRound.roundNumber)
      : [],
  );

  let confirmIncompletePair = $state(false);
  $effect(() => {
    if (incompletePublishedRounds.length === 0 || hasDraft || locked) {
      confirmIncompletePair = false;
    }
  });

  let busy = $state(false);
  let feedback = $state<{ kind: 'success' | 'error'; text: string } | null>(null);
  let searchQuery = $state('');

  // Explicit swap mode in draft rounds
  let swapMode = $state(false);
  let swapSource = $state<{ gameId: string; seat: 'white' | 'black'; name: string } | null>(null);
  let manualByeSelection = $state('');

  // Fixed-positioned popovers (table scroll never clips them)
  let openResultMenu = $state<{ gameId: string; top: number; left: number } | null>(null);
  let openHcMenu = $state<{ gameId: string; top: number; left: number } | null>(null);
  let openRoundMenu = $state<{ top: number; left: number } | null>(null);

  let menuTriggerEl: HTMLElement | null = null;
  let resultMenuEl = $state<HTMLDivElement | null>(null);
  let hcMenuEl = $state<HTMLDivElement | null>(null);
  let roundMenuEl = $state<HTMLDivElement | null>(null);

  // Per-game save serialization so rapid result clicks never self-conflict on stale version
  const inFlightGames = new Set<string>();
  const pendingResultByGame = new Map<string, GameResult>();

  const openResultGame = $derived(
    openResultMenu && activeRound
      ? activeRound.games.find((g) => g.id === openResultMenu!.gameId) ?? null
      : null,
  );

  const openHcGame = $derived(
    openHcMenu && activeRound
      ? activeRound.games.find((g) => g.id === openHcMenu!.gameId) ?? null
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

  const canAssignManualBye = $derived(
    Boolean(isDraft && activeConfirmedForRound.length % 2 === 1),
  );
  const canUndoActiveRound = $derived(Boolean(activeRound && activeRound.roundNumber === maxRound));
  const hasRoundMenuActions = $derived(
    isDraft ? canAssignManualBye || canUndoActiveRound : canUndoActiveRound,
  );

  const normalizedQuery = $derived(searchQuery.trim().toLowerCase());

  function getPlayer(id: string | null): StoredPlayer | null {
    if (!id) return null;
    return playerMap.get(id) ?? null;
  }

  function matchesQuery(id: string | null, q: string): boolean {
    if (!id || !q) return false;
    const p = playerMap.get(id);
    if (!p) return false;
    const full = `${p.lastName} ${p.firstName} ${p.firstName} ${p.lastName} ${p.club}`.toLowerCase();
    return full.includes(q);
  }

  const visibleGames = $derived.by(() => {
    if (!activeRound) return [];
    if (!normalizedQuery) return activeRound.games;
    return activeRound.games.filter(
      (g) => matchesQuery(g.whiteId, normalizedQuery) || matchesQuery(g.blackId, normalizedQuery),
    );
  });

  const resultsProgress = $derived.by(() => {
    if (!activeRound) return { recorded: 0, total: 0 };
    let recorded = 0;
    let total = 0;
    for (const g of activeRound.games) {
      if (g.blackId === null) continue;
      total += 1;
      if (g.result !== 'unknown') recorded += 1;
    }
    return { recorded, total };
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

  function isWhiteWinner(g: StoredGame): boolean {
    return (
      g.blackId !== null &&
      (g.result === 'white' || g.result === 'white_by_default' || g.result === 'both_win')
    );
  }

  function isBlackWinner(g: StoredGame): boolean {
    return (
      g.blackId !== null &&
      (g.result === 'black' || g.result === 'black_by_default' || g.result === 'both_win')
    );
  }

  function isDefaultWin(g: StoredGame, side: 'white' | 'black'): boolean {
    if (g.blackId === null) return false;
    return side === 'white'
      ? g.result === 'white_by_default'
      : g.result === 'black_by_default';
  }

  function isDraw(g: StoredGame): boolean {
    return g.blackId !== null && g.result === 'jigo';
  }

  function isIntegerKomiGame(g: StoredGame): boolean {
    return Number.isInteger(computeKomi(g.handicap, tdState.tournament.config.handicap));
  }

  const hasIntegerKomiInRound = $derived(
    activeRound
      ? activeRound.games.some((g) => g.blackId !== null && isIntegerKomiGame(g))
      : false,
  );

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

  function computePopoverPos(rect: DOMRect, width: number, height: number) {
    const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;
    const left = Math.max(8, Math.min(rect.right - width, viewportW - width - 8));
    const spaceBelow = viewportH - rect.bottom;
    const top = spaceBelow >= height + 8 ? rect.bottom + 4 : Math.max(8, rect.top - height - 4);
    return { top, left };
  }

  function closeAllMenus(restoreFocus = false) {
    const trigger = menuTriggerEl;
    openResultMenu = null;
    openHcMenu = null;
    openRoundMenu = null;
    if (restoreFocus && trigger && trigger.isConnected) {
      trigger.focus();
    }
    menuTriggerEl = null;
  }

  function exitSwapMode() {
    swapMode = false;
    swapSource = null;
  }

  function toggleSwapMode() {
    closeAllMenus();
    if (swapMode) {
      exitSwapMode();
    } else {
      swapMode = true;
      swapSource = null;
    }
  }

  async function toggleResultMenu(e: MouseEvent, game: StoredGame) {
    e.stopPropagation();
    if (openResultMenu?.gameId === game.id) {
      closeAllMenus(true);
      return;
    }
    closeAllMenus();
    const btn = e.currentTarget as HTMLElement;
    menuTriggerEl = btn;
    const pos = computePopoverPos(btn.getBoundingClientRect(), 200, 204);
    openResultMenu = { gameId: game.id, ...pos };
    await tick();
    resultMenuEl?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
  }

  async function toggleHcMenu(e: MouseEvent, game: StoredGame) {
    e.stopPropagation();
    if (openHcMenu?.gameId === game.id) {
      closeAllMenus(true);
      return;
    }
    closeAllMenus();
    const btn = e.currentTarget as HTMLElement;
    menuTriggerEl = btn;
    const pos = computePopoverPos(btn.getBoundingClientRect(), 184, 168);
    openHcMenu = { gameId: game.id, ...pos };
    await tick();
    hcMenuEl?.querySelector<HTMLButtonElement>('button')?.focus();
  }

  async function toggleRoundMenu(e: MouseEvent) {
    e.stopPropagation();
    if (openRoundMenu) {
      closeAllMenus(true);
      return;
    }
    closeAllMenus();
    const btn = e.currentTarget as HTMLElement;
    menuTriggerEl = btn;
    const height = canAssignManualBye ? 168 : 64;
    const width = canAssignManualBye ? 250 : 210;
    const pos = computePopoverPos(btn.getBoundingClientRect(), width, height);
    openRoundMenu = pos;
    await tick();
    roundMenuEl?.querySelector<HTMLElement>('select, button')?.focus();
  }

  $effect(() => {
    const anyMenuOpen = Boolean(openResultMenu || openHcMenu || openRoundMenu);
    if ((!anyMenuOpen && !swapMode) || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (anyMenuOpen) {
          closeAllMenus(true);
        } else if (swapMode) {
          exitSwapMode();
        }
      }
    };
    const onPointer = () => {
      if (anyMenuOpen) closeAllMenus(false);
    };
    const onScroll = (e: Event) => {
      if (!anyMenuOpen) return;
      const target = e.target;
      if (
        target instanceof Node &&
        ((resultMenuEl && resultMenuEl.contains(target)) ||
          (hcMenuEl && hcMenuEl.contains(target)) ||
          (roundMenuEl && roundMenuEl.contains(target)))
      ) {
        return;
      }
      closeAllMenus(false);
    };
    const onResize = () => {
      if (anyMenuOpen) closeAllMenus(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('click', onPointer);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('click', onPointer);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  });

  function handleMenuKeydown(e: KeyboardEvent, container: HTMLElement | null) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeAllMenus(true);
      return;
    }
    if (!container) return;
    const items = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled)',
      ),
    );
    if (items.length === 0) return;
    const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      items[(currentIdx + 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      items[(currentIdx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1]?.focus();
    }
  }

  function handlePopoverFocusOut(e: FocusEvent) {
    const container = e.currentTarget as HTMLElement | null;
    const next = e.relatedTarget;
    if (
      container &&
      next instanceof Node &&
      !container.contains(next) &&
      !(menuTriggerEl && menuTriggerEl.contains(next))
    ) {
      closeAllMenus(false);
    }
  }

  // Exit swap mode & close menus if round leaves draft or becomes read-only
  $effect(() => {
    if ((!isDraft || isRoundReadOnly) && swapMode) {
      exitSwapMode();
    }
    if (isRoundReadOnly) {
      closeAllMenus(false);
    }
  });

  function requestGenerateNextRound() {
    if (locked || busy) return;
    if (incompletePublishedRounds.length > 0) {
      closeAllMenus();
      confirmIncompletePair = true;
      return;
    }
    void generateNextRound(false);
  }

  async function generateNextRound(allowIncompletePriorRounds = false) {
    if (locked) return;
    const expectedRoundNumber = maxRound + 1;
    const confirmedIncompleteRounds = allowIncompletePriorRounds
      ? incompletePublishedRounds.map((r) => ({
          roundNumber: r.roundNumber,
          openCount: r.openCount,
          ...(r.tables ? { tables: [...r.tables] } : {}),
        }))
      : undefined;
    confirmIncompletePair = false;
    busy = true;
    feedback = null;
    closeAllMenus();
    try {
      const res = await apiJson<{ round: { roundNumber: number } }>(
        `/api/tournaments/${encodeURIComponent(slug)}/rounds`,
        {
          method: 'POST',
          body: JSON.stringify({
            expectedRoundNumber,
            ...(allowIncompletePriorRounds
              ? { allowIncompletePriorRounds: true, confirmedIncompleteRounds }
              : {}),
          }),
        },
      );
      pendingSelectedRound = res.round.roundNumber;
      exitSwapMode();
      await onRefresh();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'incomplete_prior_rounds') {
        await onRefresh();
        confirmIncompletePair = true;
      } else if (err instanceof ApiError && err.code === 'round_conflict') {
        await onRefresh();
        feedback = { kind: 'error', text: err.message };
      } else {
        feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
      }
    } finally {
      busy = false;
    }
  }

  async function publishActiveRound() {
    if (locked || !activeRound) return;
    busy = true;
    feedback = null;
    closeAllMenus();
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
      exitSwapMode();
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
    if (locked || !activeRound) return;
    busy = true;
    feedback = null;
    closeAllMenus();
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
      exitSwapMode();
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
      await onRefresh();
    } finally {
      busy = false;
    }
  }

  async function assignManualBye() {
    if (locked || !activeRound || !manualByeSelection) return;
    busy = true;
    feedback = null;
    closeAllMenus();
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
      exitSwapMode();
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
      await onRefresh();
    } finally {
      busy = false;
    }
  }

  async function undoActiveRound() {
    if (isRoundReadOnly || !activeRound) return;
    closeAllMenus();
    if (typeof window !== 'undefined' && !window.confirm(t('confirmUndoRound', lang))) return;
    busy = true;
    feedback = null;
    try {
      const removedRoundNumber = activeRound.roundNumber;
      await apiJson(
        `/api/tournaments/${encodeURIComponent(slug)}/rounds/${removedRoundNumber}?drawId=${encodeURIComponent(activeRound.drawId)}&version=${activeRound.version}`,
        { method: 'DELETE' },
      );
      exitSwapMode();
      await onRefresh();
      selectedRoundNum = Math.max(0, removedRoundNumber - 1);
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
      await onRefresh();
    } finally {
      busy = false;
    }
  }

  async function handleSwapSeatClick(game: StoredGame, seat: 'white' | 'black') {
    if (locked || !activeRound || activeRound.status !== 'draft' || !swapMode) return;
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
      exitSwapMode();
      await onRefresh();
    } catch (err) {
      feedback = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
      await onRefresh();
    } finally {
      busy = false;
    }
  }

  async function patchDraftGame(game: StoredGame, patch: Record<string, unknown>) {
    if (locked) return;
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

  function handleWinnerClick(game: StoredGame, side: 'white' | 'black') {
    if (isRoundReadOnly || game.blackId === null || isDraft) return;
    const isAlreadyWinner = side === 'white' ? isWhiteWinner(game) : isBlackWinner(game);
    const nextResult: GameResult = isAlreadyWinner ? 'unknown' : side;
    void setResult(game, nextResult);
  }

  function toggleQuickResult(game: StoredGame, target: 'white' | 'black' | 'jigo') {
    if (isRoundReadOnly || game.blackId === null || isDraft) return;
    const nextResult: GameResult = game.result === target ? 'unknown' : target;
    void setResult(game, nextResult);
  }

  async function setResult(game: StoredGame, result: GameResult, restoreMenuFocus = false) {
    if (isRoundReadOnly) return;
    closeAllMenus(restoreMenuFocus);
    onOptimisticGameResult(game.id, result);

    const formatLabel = (r: GameResult) =>
      `R${game.round} B${game.table}: ${pName(game.whiteId)} vs ${pName(game.blackId)} → ${r}`;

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

  {#if !activeRound}
    <div class="pre-round-box">
      <div class="pre-round-top">
        <div class="muted">{t('noRoundsYet', lang)}</div>
        {#if !locked && !hasDraft && maxRound < tdState.tournament.config.totalRounds}
          <button type="button" class="btn btn-primary btn-sm" disabled={busy} onclick={() => generateNextRound(false)}>
            + {t('generateRound', lang)} 1
          </button>
        {/if}
      </div>
      {#if preRoundTopGroup}
        <div class="pre-round-bar">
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
    <!-- Round Pills + Search Toolbar (mirrors Public View) -->
    <div class="pairings-toolbar">
      <div class="round-pills">
        {#each tdState.rounds as r}
          <button
            type="button"
            class="round-pill"
            class:active={r.roundNumber === selectedRoundNum}
            onclick={() => {
              pendingSelectedRound = null;
              selectedRoundNum = r.roundNumber;
              exitSwapMode();
              closeAllMenus();
            }}
          >
            <span>{t('round', lang)} {r.roundNumber}</span>
            {#if r.status === 'draft'}
              <span class="dot-amber" aria-label={t('draft', lang)}></span>
            {/if}
          </button>
        {/each}
        {#if !locked && !hasDraft && maxRound < tdState.tournament.config.totalRounds}
          <button
            type="button"
            class="round-pill round-pill-add"
            disabled={busy}
            onclick={requestGenerateNextRound}
          >+ {t('round', lang)} {maxRound + 1}</button>
        {/if}
      </div>

      <div class="toolbar-right">
        {#if !isDraft && resultsProgress.total > 0}
          <span class="results-progress">
            {resultsProgress.recorded} / {resultsProgress.total} {t('resultsCountLabel', lang)}
          </span>
        {/if}

        <div class="search-wrap">
          <input
            type="search"
            class="search-input"
            bind:value={searchQuery}
            placeholder={t('findPlayerPlaceholder', lang)}
            aria-label={t('findPlayerPlaceholder', lang)}
          />
          {#if searchQuery}
            <button
              type="button"
              class="search-clear"
              aria-label={t('clearSearch', lang)}
              onclick={() => (searchQuery = '')}
            >×</button>
          {/if}
        </div>

        {#if !isDraft && !isRoundReadOnly && hasRoundMenuActions}
          <button
            type="button"
            class="more-btn"
            aria-haspopup="menu"
            aria-expanded={openRoundMenu !== null}
            aria-label={t('roundActions', lang)}
            title={t('roundActions', lang)}
            onclick={toggleRoundMenu}
          >···</button>
        {/if}
      </div>
    </div>

    {#if confirmIncompletePair && incompletePublishedRounds.length > 0 && !hasDraft && !locked}
      {@const firstIncompleteRound = incompletePublishedRounds[0]!.roundNumber}
      <div class="alert alert-warn alert-warn-panel incomplete-pair-confirm" role="alert">
        <div class="warn-header">
          <strong>{formatIncompletePriorPromptTitle(incompletePublishedRounds, lang)}</strong>
        </div>
        <p class="incomplete-pair-body">{t('incompletePriorBody', lang)}</p>
        <div class="incomplete-pair-actions">
          {#if selectedRoundNum !== firstIncompleteRound}
            <button
              type="button"
              class="btn btn-sm"
              disabled={busy}
              onclick={() => {
                confirmIncompletePair = false;
                searchQuery = '';
                pendingSelectedRound = null;
                selectedRoundNum = firstIncompleteRound;
                exitSwapMode();
                closeAllMenus();
              }}
            >
              {t('goToRound', lang)} {firstIncompleteRound}
            </button>
          {/if}
          <button
            type="button"
            class="btn btn-primary btn-sm"
            disabled={busy}
            onclick={() => generateNextRound(true)}
          >
            {t('pairRoundAnyway', lang)} ({t('round', lang)} {maxRound + 1})
          </button>
          <button
            type="button"
            class="btn btn-sm"
            disabled={busy}
            onclick={() => {
              confirmIncompletePair = false;
            }}
          >
            {t('cancel', lang)}
          </button>
        </div>
      </div>
    {/if}

    {#if isPastRoundLocked}
      <div class="past-round-lock-bar" role="status">
        <span class="past-round-lock-text">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="11" width="18" height="11" rx="2" />
            <path d="M7 11V7a5 5 0 0 1 10 0v4" />
          </svg>
          <span>{t('pastRoundLockedBanner', lang)}</span>
        </span>
        <button
          type="button"
          class="btn btn-sm"
          onclick={() => (unlockedRoundNum = activeRound.roundNumber)}
        >
          {t('unlockRound', lang)}
        </button>
      </div>
    {/if}

    <!-- Single Unified Draft Bar -->
    {#if isDraft}
      <div class="draft-bar">
        <div class="draft-left">
          <span class="badge badge-amber">{t('draft', lang)}</span>
          <span class="draft-status-text">
            {#if swapMode}
              {#if swapSource}
                {#if lang === 'en'}
                  Swap <strong>{swapSource.name}</strong> {t('swapPickSecond', lang)}
                {:else}
                  <strong>{swapSource.name}</strong> {t('swapPickSecond', lang)}
                {/if}
              {:else}
                {t('swapPickFirst', lang)}
              {/if}
            {:else}
              {t('round', lang)} {activeRound.roundNumber} — {t('draftHidden', lang)}
            {/if}
          </span>
        </div>

        <div class="draft-actions">
          <button
            type="button"
            class="btn btn-sm"
            class:btn-primary={swapMode}
            disabled={busy || locked}
            onclick={toggleSwapMode}
          >
            ⇄ {swapMode ? t('swapCancel', lang) : t('swapPlayers', lang)}
          </button>

          <button type="button" class="btn btn-sm" disabled={busy || locked} onclick={repairUnlocked}>
            {t('repairUnlocked', lang)}
          </button>

          {#if !locked && hasRoundMenuActions}
            <button
              type="button"
              class="more-btn"
              aria-haspopup="menu"
              aria-expanded={openRoundMenu !== null}
              aria-label={t('roundActions', lang)}
              title={t('roundActions', lang)}
              onclick={toggleRoundMenu}
            >···</button>
          {/if}

          <button type="button" class="btn btn-success btn-sm" disabled={busy || locked} onclick={publishActiveRound}>
            {t('publishRound', lang)} {activeRound.roundNumber}
          </button>
        </div>
      </div>
    {/if}

    <!-- High-Severity Pairing Warnings (kept on both draft and published rounds) -->
    {#if dangerWarnings.length > 0}
      <div class="alert alert-rematch" role="alert">
        <div class="warn-header warn-header-danger">
          <svg
            class="warn-icon"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
            <line x1="12" y1="9" x2="12" y2="13" />
            <line x1="12" y1="17" x2="12.01" y2="17" />
          </svg>
          <strong>{dangerBannerMeta.title}</strong>
          {#if dangerBannerMeta.subtitle}
            <span class="warn-subtitle">{dangerBannerMeta.subtitle}</span>
          {/if}
        </div>
        <ul class="warn-list">
          {#each dangerWarnings as w}
            <li class="warn-item">
              <span class="warn-chip warn-chip-danger">{w.label}</span>
              {#if w.boardLabel}
                <span class="warn-board-tag">{w.boardLabel}</span>
              {/if}
              <span class="warn-text">
                {#if w.playersText}
                  <strong>{w.playersText}</strong> — {w.detail}
                {:else}
                  {w.detail}
                {/if}
              </span>
            </li>
          {/each}
        </ul>
      </div>
    {/if}

    <!-- Draft-Only Standard Pairing Warnings (dropped on publish) -->
    {#if isDraft && otherWarnings.length > 0}
      <div class="alert alert-warn alert-warn-panel">
        <div class="warn-header">
          <strong>
            {otherWarnings.length === 1
              ? t('pairingWarningSingle', lang)
              : `${t('pairingWarningsTitle', lang)} (${otherWarnings.length})`}
          </strong>
        </div>
        <ul class="warn-list">
          {#each otherWarnings as w}
            <li class="warn-item">
              <span class="warn-chip warn-chip-caution">{w.label}</span>
              {#if w.boardLabel}
                <span class="warn-board-tag">{w.boardLabel}</span>
              {/if}
              <span class="warn-text">
                {#if w.playersText}
                  <strong>{w.playersText}</strong> — {w.detail}
                {:else}
                  {w.detail}
                {/if}
              </span>
              {#if w.code === 'INCOMPLETE_PRIOR_ROUND' && incompletePriorForActiveDraft.length > 0}
                {@const jumpRound = incompletePriorForActiveDraft[0]!.roundNumber}
                <button
                  type="button"
                  class="warn-jump-link"
                  onclick={() => {
                    searchQuery = '';
                    pendingSelectedRound = null;
                    selectedRoundNum = jumpRound;
                    exitSwapMode();
                    closeAllMenus();
                  }}
                >
                  {t('goToRound', lang)} {jumpRound} →
                </button>
              {/if}
            </li>
          {/each}
        </ul>
      </div>
    {/if}

    <!-- Pairings Table (mirrors Public View) -->
    <div class="table-wrap pairings-wrap">
      <table class="data-table pairings-table">
        <thead>
          <tr>
            <th class="col-board">{t('table', lang)}</th>
            <th class="col-white">
              <span class="th-stone">
                <GoStone color="white" size="sm" />
                <span>{t('white', lang)}</span>
              </span>
            </th>
            <th class="col-black">
              <span class="th-stone">
                <GoStone color="black" size="sm" />
                <span>{t('black', lang)}</span>
              </span>
            </th>
            <th class="col-actions" class:col-actions-results={!isDraft}>
              {#if isDraft}
                {t('draftBoardEdit', lang)}
              {:else}
                {t('result', lang)}
              {/if}
            </th>
          </tr>
        </thead>
        <tbody>
          {#if visibleGames.length === 0}
            <tr class="no-match-row">
              <td colspan="4" class="no-match">{t('noMatchingBoards', lang)}</td>
            </tr>
          {:else}
            {#each visibleGames as game (game.id)}
              {@const isBye = game.blackId === null}
              {@const wp = getPlayer(game.whiteId)}
              {@const bp = getPlayer(game.blackId)}
              {@const wMatch = normalizedQuery ? matchesQuery(game.whiteId, normalizedQuery) : false}
              {@const bMatch = normalizedQuery ? matchesQuery(game.blackId, normalizedQuery) : false}
              {@const wWin = isWhiteWinner(game)}
              {@const bWin = isBlackWinner(game)}
              {@const wDef = isDefaultWin(game, 'white')}
              {@const bDef = isDefaultWin(game, 'black')}
              {@const draw = isDraw(game)}
              {@const showJigoBox = !isBye && isIntegerKomiGame(game)}
              {@const rareShort =
                showJigoBox && game.result === 'jigo' ? null : rareResultShort(game.result)}
              {@const rematchInfo = rematchByGameId.get(game.id) ?? null}
              <tr
                class:row-match={wMatch || bMatch}
                class:is-locked={isDraft && game.locked}
                class:row-rematch={rematchInfo !== null}
              >
                <td class="col-board">{isBye ? '' : game.table}</td>

                <!-- White Seat -->
                <td class="col-white">
                  <div class="player-cell" class:matched-player={wMatch}>
                    {#if isDraft && swapMode && !locked}
                      <button
                        type="button"
                        class="player-pill player-pill-swap"
                        class:swap-selected={swapSource?.gameId === game.id && swapSource?.seat === 'white'}
                        onclick={() => handleSwapSeatClick(game, 'white')}
                      >
                        {#if !isBye}
                          <GoStone color="white" size="sm" />
                        {:else}
                          <span class="stone-spacer" aria-hidden="true"></span>
                        {/if}
                        <span class="p-name">
                          {#if wp}
                            <strong>{wp.lastName}</strong>{#if wp.firstName}{' '}{wp.firstName}{/if}
                          {:else}
                            —
                          {/if}
                        </span>
                      </button>
                    {:else if !isDraft && !isBye && !isRoundReadOnly}
                      <button
                        type="button"
                        class="player-pill player-pill-clickable"
                        class:player-pill-win={wWin}
                        class:player-pill-default={wDef}
                        class:player-pill-draw={draw}
                        aria-pressed={wWin}
                        title={wWin ? t('clickClearWinnerHint', lang) : t('clickWinnerHint', lang)}
                        onclick={() => handleWinnerClick(game, 'white')}
                      >
                        <GoStone color="white" size="sm" />
                        <span class="sr-only">{t('white', lang)} </span>
                        <span class="p-name">
                          {#if wp}
                            <strong>{wp.lastName}</strong>{#if wp.firstName}{' '}{wp.firstName}{/if}
                          {:else}
                            —
                          {/if}
                        </span>
                        {#if wWin}
                          <span class="sr-only"> {t('outcomeWon', lang)}</span>
                        {/if}
                      </button>
                    {:else}
                      <span
                        class="player-pill"
                        class:player-pill-win={wWin}
                        class:player-pill-default={wDef}
                        class:player-pill-draw={draw}
                      >
                        {#if !isBye}
                          <GoStone color="white" size="sm" />
                        {:else}
                          <span class="stone-spacer" aria-hidden="true"></span>
                        {/if}
                        <span class="p-name">
                          {#if wp}
                            <strong>{wp.lastName}</strong>{#if wp.firstName}{' '}{wp.firstName}{/if}
                          {:else}
                            —
                          {/if}
                        </span>
                      </span>
                    {/if}
                    {#if wp}
                      <span class="p-rank">{formatRank(wp.rank)}</span>
                    {/if}
                  </div>
                </td>

                <!-- Black Seat -->
                <td class="col-black">
                  {#if isBye}
                    <div class="player-cell">
                      <span class="player-pill">
                        <span class="stone-spacer" aria-hidden="true"></span>
                        <span class="bye-text">{t('bye', lang)}</span>
                      </span>
                    </div>
                  {:else}
                    <div class="player-cell" class:matched-player={bMatch}>
                      {#if isDraft && swapMode && !locked}
                        <button
                          type="button"
                          class="player-pill player-pill-swap"
                          class:swap-selected={swapSource?.gameId === game.id && swapSource?.seat === 'black'}
                          onclick={() => handleSwapSeatClick(game, 'black')}
                        >
                          <GoStone color="black" size="sm" />
                          <span class="p-name">
                            {#if bp}
                              <strong>{bp.lastName}</strong>{#if bp.firstName}{' '}{bp.firstName}{/if}
                            {:else}
                              —
                            {/if}
                          </span>
                        </button>
                      {:else if !isDraft && !isRoundReadOnly}
                        <button
                          type="button"
                          class="player-pill player-pill-clickable"
                          class:player-pill-win={bWin}
                          class:player-pill-default={bDef}
                          class:player-pill-draw={draw}
                          aria-pressed={bWin}
                          title={bWin ? t('clickClearWinnerHint', lang) : t('clickWinnerHint', lang)}
                          onclick={() => handleWinnerClick(game, 'black')}
                        >
                          <GoStone color="black" size="sm" />
                          <span class="sr-only">{t('black', lang)} </span>
                          <span class="p-name">
                            {#if bp}
                              <strong>{bp.lastName}</strong>{#if bp.firstName}{' '}{bp.firstName}{/if}
                            {:else}
                              —
                            {/if}
                          </span>
                          {#if bWin}
                            <span class="sr-only"> {t('outcomeWon', lang)}</span>
                          {/if}
                        </button>
                      {:else}
                        <span
                          class="player-pill"
                          class:player-pill-win={bWin}
                          class:player-pill-default={bDef}
                          class:player-pill-draw={draw}
                        >
                          <GoStone color="black" size="sm" />
                          <span class="p-name">
                            {#if bp}
                              <strong>{bp.lastName}</strong>{#if bp.firstName}{' '}{bp.firstName}{/if}
                            {:else}
                              —
                            {/if}
                          </span>
                        </span>
                      {/if}
                      {#if bp}
                        <span class="p-rank">{formatRank(bp.rank)}</span>
                      {/if}
                      {#if !isDraft && game.handicap > 0}
                        <span class="hc-chip">H{game.handicap}</span>
                      {/if}
                    </div>
                  {/if}
                </td>

                <!-- Right Actions Column -->
                <td class="col-actions" class:col-actions-results={!isDraft}>
                  {#if isDraft}
                    <div class="draft-row-actions">
                      {#if rematchInfo}
                        <span
                          class="rematch-chip"
                          title={formatRematchTooltip(rematchInfo.previousRounds, lang)}
                        >
                          {formatRematchChip(rematchInfo.previousRounds, lang)}
                        </span>
                      {/if}
                      {#if !isBye}
                        <button
                          type="button"
                          class="hc-edit-chip"
                          class:has-hc={game.handicap > 0}
                          class:active={openHcMenu?.gameId === game.id}
                          aria-haspopup="menu"
                          aria-expanded={openHcMenu?.gameId === game.id}
                          title={t('editHandicap', lang)}
                          disabled={locked}
                          onclick={(e) => toggleHcMenu(e, game)}
                        >
                          {game.handicap > 0 ? `H${game.handicap}` : '—'}
                        </button>
                        <button
                          type="button"
                          class="row-icon-btn"
                          disabled={locked}
                          onclick={() => patchDraftGame(game, { swapColors: true })}
                          title={t('swapColors', lang)}
                          aria-label={t('swapColors', lang)}
                        >⇄</button>
                      {/if}
                      <button
                        type="button"
                        class="row-icon-btn"
                        class:locked={game.locked}
                        aria-pressed={game.locked}
                        title={game.locked ? t('unlock', lang) : t('lock', lang)}
                        aria-label={game.locked ? t('unlock', lang) : t('lock', lang)}
                        disabled={locked}
                        onclick={() => patchDraftGame(game, { locked: !game.locked })}
                      >
                        {#if game.locked}
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <rect x="3" y="11" width="18" height="11" rx="2" />
                            <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                          </svg>
                        {:else}
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <rect x="3" y="11" width="18" height="11" rx="2" />
                            <path d="M7 11V7a5 5 0 0 1 9.9-1" />
                          </svg>
                        {/if}
                      </button>
                    </div>
                  {:else if !isBye}
                    <div class="published-row-actions">
                      <div class="res-cb-group" role="group" aria-label={t('result', lang)}>
                        <button
                          type="button"
                          class="res-cb"
                          class:checked={game.result === 'white'}
                          aria-pressed={game.result === 'white'}
                          aria-label={t('resultWhiteWin', lang)}
                          title={game.result === 'white'
                            ? t('clickClearWinnerHint', lang)
                            : t('resultWhiteWin', lang)}
                          disabled={isRoundReadOnly}
                          onclick={() => toggleQuickResult(game, 'white')}
                        >
                          <span class="res-cb-box" aria-hidden="true">
                            {#if game.result === 'white'}
                              <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                <polyline points="2.2 6.3 4.9 9 9.8 3.2" />
                              </svg>
                            {/if}
                          </span>
                          <span>{t('resWhite', lang)}</span>
                        </button>
                        <button
                          type="button"
                          class="res-cb"
                          class:checked={game.result === 'black'}
                          aria-pressed={game.result === 'black'}
                          aria-label={t('resultBlackWin', lang)}
                          title={game.result === 'black'
                            ? t('clickClearWinnerHint', lang)
                            : t('resultBlackWin', lang)}
                          disabled={isRoundReadOnly}
                          onclick={() => toggleQuickResult(game, 'black')}
                        >
                          <span class="res-cb-box" aria-hidden="true">
                            {#if game.result === 'black'}
                              <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                <polyline points="2.2 6.3 4.9 9 9.8 3.2" />
                              </svg>
                            {/if}
                          </span>
                          <span>{t('resBlack', lang)}</span>
                        </button>
                        {#if showJigoBox}
                          <button
                            type="button"
                            class="res-cb res-cb-jigo"
                            class:checked={game.result === 'jigo'}
                            aria-pressed={game.result === 'jigo'}
                            aria-label={t('resDrawFull', lang)}
                            title={game.result === 'jigo'
                              ? t('clickClearWinnerHint', lang)
                              : t('resDrawFull', lang)}
                            disabled={isRoundReadOnly}
                            onclick={() => toggleQuickResult(game, 'jigo')}
                          >
                            <span class="res-cb-box" aria-hidden="true">
                              {#if game.result === 'jigo'}
                                <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                  <polyline points="2.2 6.3 4.9 9 9.8 3.2" />
                                </svg>
                              {/if}
                            </span>
                            <span>{t('resDrawFull', lang)}</span>
                          </button>
                        {:else if hasIntegerKomiInRound}
                          <span class="res-cb-jigo-spacer" aria-hidden="true"></span>
                        {/if}
                      </div>
                      <button
                        type="button"
                        class="more-btn"
                        class:has-rare={rareShort !== null}
                        aria-haspopup="menu"
                        aria-expanded={openResultMenu?.gameId === game.id}
                        aria-label={t('moreResults', lang)}
                        title={t('moreResults', lang)}
                        disabled={isRoundReadOnly}
                        onclick={(e) => toggleResultMenu(e, game)}
                      >
                        {#if rareShort}
                          <span class="rare-badge">{rareShort}</span>
                        {/if}
                        <span>···</span>
                      </button>
                      {#if rematchInfo}
                        <span
                          class="rematch-chip"
                          title={formatRematchTooltip(rematchInfo.previousRounds, lang)}
                        >
                          {formatRematchChip(rematchInfo.previousRounds, lang)}
                        </span>
                      {/if}
                    </div>
                  {/if}
                </td>
              </tr>
            {/each}
          {/if}
        </tbody>
      </table>
    </div>
  {/if}
</div>

<!-- Published Rare Results Popover -->
{#if openResultMenu && openResultGame}
  {@const menuGame = openResultGame}
  <div
    bind:this={resultMenuEl}
    class="popover"
    role="menu"
    tabindex="-1"
    style={`top: ${openResultMenu.top}px; left: ${openResultMenu.left}px; width: 200px;`}
    onclick={(e) => e.stopPropagation()}
    onkeydown={(e) => handleMenuKeydown(e, resultMenuEl)}
    onfocusout={handlePopoverFocusOut}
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

<!-- Draft Handicap Popover -->
{#if openHcMenu && openHcGame}
  {@const hcGame = openHcGame}
  <div
    bind:this={hcMenuEl}
    class="popover hc-popover"
    role="menu"
    aria-label={t('editHandicap', lang)}
    tabindex="-1"
    style={`top: ${openHcMenu.top}px; left: ${openHcMenu.left}px; width: 184px;`}
    onclick={(e) => e.stopPropagation()}
    onkeydown={(e) => handleMenuKeydown(e, hcMenuEl)}
    onfocusout={handlePopoverFocusOut}
  >
    <div class="hc-pop-title">{t('handicap', lang)}</div>
    <div class="hc-grid">
      {#each [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as h}
        <button
          type="button"
          role="menuitemradio"
          aria-checked={hcGame.handicap === h}
          class="hc-opt"
          class:active={hcGame.handicap === h}
          onclick={() => {
            closeAllMenus(true);
            void patchDraftGame(hcGame, { handicap: h });
          }}
        >
          {h === 0 ? t('evenGame', lang) : `H${h}`}
        </button>
      {/each}
    </div>
  </div>
{/if}

<!-- Round Actions Popover (Manual Bye + Undo Round) -->
{#if openRoundMenu && activeRound}
  <div
    bind:this={roundMenuEl}
    class="popover"
    role={canAssignManualBye ? 'dialog' : 'menu'}
    aria-label={t('roundActions', lang)}
    tabindex="-1"
    style={`top: ${openRoundMenu.top}px; left: ${openRoundMenu.left}px; width: ${canAssignManualBye ? 250 : 210}px;`}
    onclick={(e) => e.stopPropagation()}
    onkeydown={(e) => {
      if (canAssignManualBye) {
        if (e.key === 'Escape') closeAllMenus(true);
      } else {
        handleMenuKeydown(e, roundMenuEl);
      }
    }}
    onfocusout={handlePopoverFocusOut}
  >
    {#if canAssignManualBye}
      <div class="round-menu-bye">
        <div class="round-menu-label">{t('manualBye', lang)}</div>
        <div class="bye-picker">
          <select class="select bye-select" bind:value={manualByeSelection}>
            <option value="">— {t('player', lang)} —</option>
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
      </div>
      {#if canUndoActiveRound}
        <div class="pop-divider" role="separator"></div>
      {/if}
    {/if}

    {#if canUndoActiveRound}
      <button
        type="button"
        role="menuitem"
        class="pop-item pop-danger"
        disabled={busy}
        onclick={undoActiveRound}
      >
        <span>{t('undoRound', lang)} ({t('round', lang)} {activeRound.roundNumber})</span>
      </button>
    {/if}
  </div>
{/if}

<style>
  .rounds-stack {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .pre-round-box {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px 16px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-subtle);
  }
  .pre-round-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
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

  .pairings-toolbar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .round-pills {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    align-items: center;
  }
  .round-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: 1px solid var(--border-strong);
    background: var(--surface);
    color: var(--ink);
    border-radius: 6px;
    padding: 5px 11px;
    font: inherit;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
  }
  .round-pill:hover:not(:disabled) {
    background: var(--surface-subtle);
  }
  .round-pill.active {
    background: var(--ink);
    border-color: var(--ink);
    color: #ffffff;
  }
  .round-pill-add {
    border-style: dashed;
    color: #3f3f46;
  }
  .dot-amber {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #d97706;
  }

  .toolbar-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .results-progress {
    font-size: 12.5px;
    color: var(--ink-muted);
    white-space: nowrap;
  }
  .search-wrap {
    position: relative;
    width: 210px;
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

  .draft-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    background: var(--amber-soft);
    border: 1px solid #fde68a;
    border-radius: var(--radius-sm);
    padding: 8px 12px;
  }
  .draft-left {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .draft-status-text {
    font-size: 13px;
    color: var(--amber);
  }
  .draft-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .alert-rematch {
    background: var(--red-soft);
    border: 1px solid #fca5a5;
    border-left: 4px solid var(--red);
    color: var(--red);
  }
  .alert-warn-panel {
    border-left: 3px solid #d97706;
  }
  .warn-header {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 13.5px;
  }
  .warn-header-danger {
    font-size: 14px;
  }
  .warn-icon {
    flex-shrink: 0;
  }
  .warn-subtitle {
    font-size: 12.5px;
    font-weight: 400;
    opacity: 0.9;
  }
  .warn-list {
    list-style: none;
    margin: 8px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 13px;
  }
  .warn-item {
    display: flex;
    align-items: baseline;
    gap: 7px;
    flex-wrap: wrap;
    line-height: 1.4;
  }
  .warn-chip {
    display: inline-flex;
    align-items: center;
    padding: 1px 7px;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 600;
    white-space: nowrap;
  }
  .warn-chip-danger {
    background: var(--red);
    color: #ffffff;
  }
  .warn-chip-caution {
    background: #fef3c7;
    border: 1px solid #fcd34d;
    color: var(--amber);
  }
  .warn-board-tag {
    font-size: 12px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    opacity: 0.85;
    white-space: nowrap;
  }
  .warn-text {
    min-width: 0;
  }
  .warn-jump-link {
    background: none;
    border: none;
    padding: 0 2px;
    font: inherit;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--amber);
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
    white-space: nowrap;
  }
  .warn-jump-link:hover {
    opacity: 0.8;
  }
  .incomplete-pair-confirm {
    margin-bottom: 10px;
  }
  .incomplete-pair-body {
    margin: 6px 0 0;
    font-size: 13px;
    line-height: 1.45;
  }
  .incomplete-pair-actions {
    margin-top: 10px;
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  /* Pairings Table (mirrors PublicViewContent.svelte) */
  .th-stone {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding-left: 8px;
  }
  .pairings-table th.col-board,
  .pairings-table td.col-board {
    width: 52px;
    text-align: right;
    padding-right: 12px;
    color: var(--ink-muted);
    font-family: var(--font-sans);
    font-variant-numeric: tabular-nums;
  }
  .pairings-table td.col-white,
  .pairings-table td.col-black {
    padding-top: 6px;
    padding-bottom: 6px;
  }
  .pairings-table th.col-actions,
  .pairings-table td.col-actions {
    text-align: right;
    white-space: nowrap;
    width: 1%;
  }
  .pairings-table th.col-actions-results,
  .pairings-table td.col-actions-results {
    text-align: left;
    padding-right: 12px;
  }

  .player-cell {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--ink);
    max-width: 100%;
    min-width: 0;
  }
  .player-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 8px;
    border-radius: 5px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--ink);
    font: inherit;
    line-height: 1.3;
    min-width: 0;
    max-width: 100%;
    text-align: left;
  }
  .player-pill-clickable {
    cursor: pointer;
    transition: background-color 0.1s, border-color 0.1s;
    -webkit-tap-highlight-color: transparent;
  }
  .player-pill-clickable:focus:not(:focus-visible),
  .player-pill-swap:focus:not(:focus-visible) {
    outline: none;
  }
  .player-pill-clickable:focus-visible,
  .player-pill-swap:focus-visible {
    outline: 2px solid var(--win-accent);
    outline-offset: 1px;
  }
  .player-pill-clickable:not(.player-pill-win):not(.player-pill-draw):active {
    background: rgba(30, 64, 104, 0.1);
  }
  .player-pill-win {
    background: var(--win-bg);
    border-color: var(--win-border);
    color: var(--ink);
  }
  .player-pill-default {
    border-style: dashed;
  }
  .player-pill-draw {
    background: #f4f4f5;
    border-color: #d4d4d8;
    color: #3f3f46;
  }
  .player-pill-swap {
    cursor: pointer;
    border: 1px dashed var(--border-strong);
    background: var(--surface);
    transition: background-color 0.1s, border-color 0.1s;
    -webkit-tap-highlight-color: transparent;
  }
  .player-pill-swap.swap-selected {
    border-style: solid;
    border-color: var(--ink);
    background: var(--surface-subtle);
    box-shadow: 0 0 0 2px rgba(24, 24, 27, 0.16);
  }
  @media (hover: hover) and (pointer: fine) {
    .player-pill-clickable:not(.player-pill-win):not(.player-pill-draw):hover {
      background: rgba(30, 64, 104, 0.06);
    }
    .player-pill-clickable.player-pill-win:hover {
      background: #e1ecf7;
      border-color: #9bb8d8;
    }
    .player-pill-clickable.player-pill-draw:hover {
      border-color: #a1a1aa;
    }
    .player-pill-swap:not(.swap-selected):hover {
      border-color: var(--ink);
      background: var(--surface-subtle);
    }
  }
  .p-name {
    font-weight: 400;
    color: inherit;
    min-width: 0;
  }
  .p-name strong {
    font-weight: 700;
  }
  .p-rank {
    font-family: var(--font-sans);
    font-variant-numeric: tabular-nums;
    font-size: 12.5px;
    color: var(--ink-muted);
    flex-shrink: 0;
  }
  .hc-chip {
    display: inline-block;
    font-family: var(--font-sans);
    font-variant-numeric: tabular-nums;
    font-size: 11px;
    font-weight: 600;
    color: #52525b;
    background: #f4f4f5;
    border: 1px solid #e4e4e7;
    border-radius: 4px;
    padding: 0 5px;
    line-height: 1.45;
    flex-shrink: 0;
  }
  .row-match td {
    background: #fafafa;
  }
  .matched-player .p-name {
    text-decoration: underline;
    text-decoration-color: var(--win-accent);
    text-decoration-thickness: 1.5px;
    text-underline-offset: 2px;
  }
  tr.is-locked td {
    background: #fafafa;
  }
  tr.row-rematch td {
    background: var(--red-soft);
  }
  tr.row-rematch td.col-board {
    box-shadow: inset 3px 0 0 var(--red);
    color: var(--red);
    font-weight: 600;
  }
  .rematch-chip {
    display: inline-flex;
    align-items: center;
    height: 22px;
    padding: 0 7px;
    border-radius: 999px;
    background: var(--red);
    color: #ffffff;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.01em;
    white-space: nowrap;
  }
  .published-row-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .stone-spacer {
    display: inline-block;
    width: 12px;
    height: 12px;
    flex-shrink: 0;
  }
  .bye-text {
    font-style: italic;
    color: var(--ink-muted);
    font-size: 13px;
  }
  .no-match {
    color: var(--ink-muted);
    font-size: 14px;
    padding: 16px 12px;
  }

  /* Row controls */
  .draft-row-actions {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .hc-edit-chip {
    height: 26px;
    min-width: 34px;
    padding: 0 7px;
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    background: var(--surface);
    color: var(--ink-muted);
    font: inherit;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
  }
  .hc-edit-chip.has-hc {
    color: var(--ink);
    font-weight: 600;
    background: var(--surface-subtle);
  }
  .hc-edit-chip:hover,
  .hc-edit-chip.active {
    background: var(--surface-subtle);
    border-color: var(--ink);
    color: var(--ink);
  }
  .row-icon-btn {
    height: 26px;
    min-width: 26px;
    padding: 0 6px;
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    background: var(--surface);
    color: #52525b;
    font: inherit;
    font-size: 12.5px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .row-icon-btn:hover {
    background: var(--surface-subtle);
    color: var(--ink);
  }
  .row-icon-btn.locked {
    background: var(--ink);
    border-color: var(--ink);
    color: #ffffff;
  }

  .res-cb-group {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .res-cb {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 28px;
    min-width: 45px;
    padding: 0 8px 0 6px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.1s, border-color 0.1s;
    -webkit-tap-highlight-color: transparent;
  }
  .res-cb:focus:not(:focus-visible),
  .more-btn:focus:not(:focus-visible) {
    outline: none;
  }
  .res-cb:focus-visible,
  .more-btn:focus-visible {
    outline: 2px solid var(--win-accent);
    outline-offset: 1px;
  }
  .res-cb-box {
    width: 14px;
    height: 14px;
    border-radius: 3px;
    border: 1.5px solid #a1a1aa;
    background: var(--surface);
    color: #ffffff;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    transition: background-color 0.1s, border-color 0.1s;
  }
  .res-cb.checked {
    background: var(--win-bg);
    border-color: var(--win-border);
    color: var(--ink);
  }
  .res-cb.checked .res-cb-box {
    background: var(--win-accent);
    border-color: var(--win-accent);
  }
  .res-cb-jigo {
    min-width: 62px;
  }
  .res-cb-jigo.checked {
    background: #f4f4f5;
    border-color: #a1a1aa;
    color: #3f3f46;
  }
  .res-cb-jigo.checked .res-cb-box {
    background: #52525b;
    border-color: #52525b;
  }
  .res-cb-jigo-spacer {
    display: inline-block;
    width: 62px;
    flex-shrink: 0;
  }

  .more-btn {
    height: 28px;
    padding: 0 8px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink-muted);
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    -webkit-tap-highlight-color: transparent;
  }
  .more-btn.has-rare {
    background: var(--ink);
    border-color: var(--ink);
    color: #ffffff;
  }
  @media (hover: hover) and (pointer: fine) {
    .res-cb:not(.checked):hover {
      background: var(--surface-subtle);
      border-color: #a1a1aa;
    }
    .res-cb:not(.checked):hover .res-cb-box {
      border-color: #71717a;
    }
    .res-cb.checked:not(.res-cb-jigo):hover {
      background: #e1ecf7;
      border-color: #9bb8d8;
    }
    .res-cb-jigo.checked:hover {
      border-color: #71717a;
    }
    .more-btn:not(.has-rare):hover {
      background: var(--surface-subtle);
      color: var(--ink);
    }
  }
  .rare-badge {
    font-variant-numeric: tabular-nums;
  }

  /* Fixed Popovers */
  .popover {
    position: fixed;
    z-index: 60;
    background: var(--surface);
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
    background: var(--win-bg);
    color: var(--win-accent);
  }
  .pop-item.pop-danger {
    color: var(--red);
  }
  .pop-item.pop-danger:hover {
    background: var(--red-soft);
  }
  .pop-check {
    font-size: 12px;
  }
  .pop-divider {
    height: 1px;
    background: var(--border);
    margin: 4px 2px;
  }

  .hc-popover {
    padding: 8px;
    gap: 6px;
  }
  .hc-pop-title {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--ink-muted);
    padding: 0 2px;
  }
  .hc-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 4px;
  }
  .hc-opt {
    border: 1px solid var(--border-strong);
    background: var(--surface);
    color: var(--ink);
    border-radius: 4px;
    padding: 5px 6px;
    font: inherit;
    font-size: 12.5px;
    font-weight: 500;
    cursor: pointer;
    text-align: center;
  }
  .hc-opt:first-child {
    grid-column: 1 / -1;
  }
  .hc-opt:hover {
    background: var(--surface-subtle);
    border-color: var(--ink);
  }
  .hc-opt.active {
    background: var(--ink);
    border-color: var(--ink);
    color: #ffffff;
    font-weight: 600;
  }

  .round-menu-bye {
    padding: 6px 6px 4px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .round-menu-label {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-muted);
  }
  .bye-picker {
    display: flex;
    gap: 5px;
    align-items: center;
  }
  .bye-select {
    flex: 1;
    min-width: 0;
    padding: 4px 7px;
    font-size: 12.5px;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
  .muted {
    color: var(--ink-muted);
  }

  @media (max-width: 640px) {
    .pairings-toolbar {
      flex-direction: column;
      align-items: stretch;
      gap: 8px;
    }
    .toolbar-right {
      justify-content: space-between;
    }
    .search-wrap {
      flex: 1;
      width: auto;
    }
    .pairings-wrap {
      overflow-x: hidden;
    }
    .pairings-table,
    .pairings-table tbody {
      display: block;
      width: 100%;
    }
    .pairings-table thead {
      display: none;
    }
    .pairings-table tbody tr {
      display: grid;
      grid-template-columns: 28px minmax(0, 1fr) auto;
      column-gap: 6px;
      row-gap: 3px;
      padding: 7px 10px 7px 6px;
      border-bottom: 1px solid var(--border);
      align-items: center;
    }
    .pairings-table tbody tr:last-child {
      border-bottom: none;
    }
    .pairings-table tbody tr.no-match-row {
      display: block;
      padding: 0;
    }
    .pairings-table td {
      display: block;
      border-bottom: none;
      padding: 0;
      min-width: 0;
    }
    .pairings-table td.col-board {
      grid-column: 1;
      grid-row: 1 / span 2;
      width: auto;
      padding: 0;
      text-align: center;
      font-size: 12.5px;
    }
    .pairings-table td.col-white {
      grid-column: 2;
      grid-row: 1;
      padding: 0;
    }
    .pairings-table td.col-black {
      grid-column: 2;
      grid-row: 2;
      padding: 0;
    }
    .pairings-table td.col-actions,
    .pairings-table td.col-actions-results {
      grid-column: 3;
      grid-row: 1 / span 2;
      width: auto;
      text-align: right;
      padding-right: 0;
    }
    .published-row-actions {
      justify-content: flex-end;
      flex-wrap: wrap;
      gap: 4px;
    }
    .res-cb-group {
      gap: 4px;
    }
    .res-cb {
      height: 30px;
      min-width: 39px;
      padding: 0 6px 0 5px;
      gap: 4px;
      font-size: 12px;
    }
    .res-cb-jigo {
      min-width: 54px;
    }
    .res-cb-jigo-spacer {
      display: none;
    }
    .more-btn {
      height: 30px;
      padding: 0 6px;
    }
    .player-cell {
      display: flex;
      width: 100%;
      gap: 5px;
    }
    .p-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .p-rank {
      font-size: 12px;
    }
  }
  .past-round-lock-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    padding: 7px 12px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    background: var(--surface-subtle);
    color: var(--ink-muted);
    font-size: 13px;
  }
  .past-round-lock-text {
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }
  .res-cb:disabled,
  .more-btn:disabled,
  .hc-edit-chip:disabled,
  .row-icon-btn:disabled {
    cursor: default;
    opacity: 0.55;
  }
  .res-cb:disabled.checked {
    opacity: 0.92;
  }
</style>
