import { createTournamentConfig } from '../presets.ts';
import { formatRank, parseRank, rankToRating } from '../rank.ts';
import type { Criterion, Game, GameResult, Player, TimeSystem, TournamentConfig } from '../types.ts';

function xmlEscape(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function xmlUnescape(str: string): string {
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function ogResultFromNigiri(r: GameResult): string {
  switch (r) {
    case 'white':
      return 'RESULT_WHITEWINS';
    case 'black':
      return 'RESULT_BLACKWINS';
    case 'jigo':
      return 'RESULT_EQUAL';
    case 'both_win':
      return 'RESULT_BOTHWIN';
    case 'both_lose':
      return 'RESULT_BOTHLOSE';
    case 'white_by_default':
      return 'RESULT_WHITEWINS_BYDEF';
    case 'black_by_default':
      return 'RESULT_BLACKWINS_BYDEF';
    default:
      return 'RESULT_UNKNOWN';
  }
}

function nigiriResultFromOg(r: string): GameResult {
  switch (r) {
    case 'RESULT_WHITEWINS':
      return 'white';
    case 'RESULT_BLACKWINS':
      return 'black';
    case 'RESULT_EQUAL':
      return 'jigo';
    case 'RESULT_BOTHWIN':
      return 'both_win';
    case 'RESULT_BOTHLOSE':
      return 'both_lose';
    case 'RESULT_WHITEWINS_BYDEF':
      return 'white_by_default';
    case 'RESULT_BLACKWINS_BYDEF':
      return 'black_by_default';
    default:
      return 'unknown';
  }
}

/** Canonical OpenGotha key: strip all whitespace and uppercase. */
function canonicalOgKey(lastName: string, firstName: string): string {
  return `${lastName}${firstName}`.replace(/\s+/g, '').toUpperCase();
}

function normalizeOgRefKey(rawKey: string): string {
  return rawKey.replace(/\s+/g, '').toUpperCase();
}

const CRITERION_TO_OG: Partial<Record<Criterion, string>> = {
  NONE: 'NULL',
  RANK: 'Rank',
  RATING: 'Rating',
  SOSWM1: 'SOSW-1',
  SOSWM2: 'SOSW-2',
  SOSMM1: 'SOSM-1',
  SOSMM2: 'SOSM-2',
};

const OG_TO_CRITERION: Record<string, Criterion> = {
  NULL: 'NONE',
  NONE: 'NONE',
  RANK: 'RANK',
  RATING: 'RATING',
  NBW: 'NBW',
  MMS: 'MMS',
  SCOREX: 'SCOREX',
  SOSW: 'SOSW',
  'SOSW-1': 'SOSWM1',
  SOSWM1: 'SOSWM1',
  'SOSW-2': 'SOSWM2',
  SOSWM2: 'SOSWM2',
  SOSOSW: 'SOSOSW',
  SODOSW: 'SODOSW',
  CUSSW: 'CUSSW',
  SOSM: 'SOSM',
  'SOSM-1': 'SOSMM1',
  SOSMM1: 'SOSMM1',
  'SOSM-2': 'SOSMM2',
  SOSMM2: 'SOSMM2',
  SOSOSM: 'SOSOSM',
  SODOSM: 'SODOSM',
  CUSSM: 'CUSSM',
  EGFDC: 'EGFDC',
  PREV: 'PREV',
  LOTTERY: 'LOTTERY',
};

function ogCriterionName(c: Criterion): string {
  return CRITERION_TO_OG[c] ?? c;
}

function parseOgCriterion(raw: string): Criterion | null {
  return OG_TO_CRITERION[raw.trim().toUpperCase()] ?? null;
}

function ogComplementaryTimeSystem(ts: TimeSystem): string {
  switch (ts.type) {
    case 'fischer':
      return 'FISCHER';
    case 'japanese':
      return 'STDBYOYOMI';
    case 'canadian':
      return 'CANBYOYOMI';
    case 'sudden_death':
      return 'SUDDENDEATH';
  }
}

function participatingString(p: Player, totalRounds: number): string {
  const maxSlots = Math.max(20, totalRounds);
  let out = '';
  for (let r = 1; r <= maxSlots; r++) {
    const plays =
      r <= totalRounds
        ? p.participatingRounds === undefined || p.participatingRounds.includes(r)
        : true;
    out += plays ? '1' : '0';
  }
  return out;
}

/**
 * Export tournament state to an OpenGotha / Pairgoth-compatible `.xml` file for venue backup
 * and interoperability. Automatically disambiguates colliding canonical player keys on export.
 */
function ogSeedMethod(m: TournamentConfig['main']['seedSystem1']): string {
  switch (m) {
    case 'split_and_slip':
      return 'SPLITANDSLIP';
    case 'split_and_fold':
      return 'SPLITANDFOLD';
    case 'split_and_random':
      return 'SPLITANDRANDOM';
  }
}

function ogDuddMode(m: TournamentConfig['main']['drawUpDownUpperMode']): string {
  switch (m) {
    case 'top':
      return 'TOP';
    case 'middle':
      return 'MID';
    case 'bottom':
      return 'BOT';
  }
}

export function exportOpenGothaXml(
  players: ReadonlyArray<Player>,
  games: ReadonlyArray<Game>,
  config: TournamentConfig,
): string {
  // Build collision-free exported player names & canonical keys
  const usedKeys = new Set<string>();
  const exportedPlayers = new Map<string, { lastName: string; firstName: string; key: string }>();

  for (const p of players) {
    let firstName = p.firstName;
    let key = canonicalOgKey(p.lastName, firstName);
    let suffix = 2;
    while (usedKeys.has(key)) {
      firstName = `${p.firstName} (${suffix++})`.trim();
      key = canonicalOgKey(p.lastName, firstName);
    }
    usedKeys.add(key);
    exportedPlayers.set(p.id, { lastName: p.lastName, firstName, key });
  }

  const saveDT = Date.now();
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
    `<Tournament dataVersion="201" externalIPAddress="" fullVersionNumber="Nigiri" runningMode="SAL" saveDT="${saveDT}">`,
    '  <Players>',
  ];

  for (const p of players) {
    const exp = exportedPlayers.get(p.id)!;
    const status = p.status === 'final' ? 'FIN' : 'PRE';
    const smms = (p.mmAdjust ?? 0) + (config.macmahon.supergroupEnabled && p.supergroup ? 1 : 0);
    const attrs = [
      `club="${xmlEscape(p.club)}"`,
      `country="${xmlEscape(p.country.toUpperCase())}"`,
      `egfPin="${xmlEscape(p.egdPin ?? '')}"`,
      `firstName="${xmlEscape(exp.firstName)}"`,
      `grade="${xmlEscape(formatRank(p.rank, true))}"`,
      `name="${xmlEscape(exp.lastName)}"`,
      `participating="${participatingString(p, config.totalRounds)}"`,
      `rank="${xmlEscape(formatRank(p.rank, true))}"`,
      `rating="${Math.round(p.rating)}"`,
      `ratingOrigin="${p.egdPin ? 'EGF' : 'INI'}"`,
      `registeringStatus="${status}"`,
      `smmsCorrection="${smms}"`,
    ];
    if (p.previousOrder !== undefined) {
      attrs.push(`previousOrder="${Math.round(p.previousOrder)}"`);
    }
    lines.push(`    <Player ${attrs.join(' ')}/>`);
  }

  lines.push('  </Players>');
  lines.push('  <Games>');

  const byeGames: Game[] = [];
  for (const g of games) {
    if (g.blackId === null) {
      byeGames.push(g);
      continue;
    }
    const white = exportedPlayers.get(g.whiteId);
    const black = exportedPlayers.get(g.blackId);
    if (!white || !black) continue;
    const attrs = [
      `blackPlayer="${xmlEscape(black.key)}"`,
      `handicap="${g.handicap}"`,
      `knownColor="true"`,
      `result="${ogResultFromNigiri(g.result)}"`,
      `roundNumber="${g.round}"`,
      `tableNumber="${g.table}"`,
      `whitePlayer="${xmlEscape(white.key)}"`,
    ];
    lines.push(`    <Game ${attrs.join(' ')}/>`);
  }
  lines.push('  </Games>');

  // Always emit <ByePlayers> (required by OpenGotha / Pairgoth XSD)
  lines.push('  <ByePlayers>');
  for (const g of byeGames) {
    const exp = exportedPlayers.get(g.whiteId);
    if (!exp) continue;
    lines.push(`    <ByePlayer player="${xmlEscape(exp.key)}" roundNumber="${g.round}"/>`);
  }
  lines.push('  </ByePlayers>');

  const ts = config.timeSystem;
  const pairingTypeStr = config.system === 'macmahon' ? 'MAC_MAHON' : 'SWISS';
  const genBar = config.system === 'macmahon' ? formatRank(config.macmahon.mmBar, true) : '9D';
  const genFloor = config.system === 'macmahon' ? formatRank(config.macmahon.mmFloor, true) : '30K';
  const defSecCrit = config.system === 'macmahon' ? Math.round(config.main.scoreWeight) : 20000000000000;

  lines.push('  <TournamentParameterSet>');
  lines.push(
    `    <GeneralParameterSet bInternet="${config.online}" basicTime="${Math.round(ts.mainTimeSeconds / 60)}" beginDate="${xmlEscape(config.startDate)}" canByoYomiTime="${ts.type === 'canadian' ? (ts.byoyomiSeconds ?? 0) : 0}" complementaryTimeSystem="${ogComplementaryTimeSystem(ts)}" country="${xmlEscape(config.country.toUpperCase())}" director="" endDate="${xmlEscape(config.endDate)}" fischerTime="${ts.type === 'fischer' ? (ts.incrementSeconds ?? 0) : 0}" genCountNotPlayedGamesAsHalfPoint="false" genMMBar="${xmlEscape(genBar)}" genMMFloor="${xmlEscape(genFloor)}" genMMS2ValueAbsent="${Math.round(config.main.mmsValueAbsent * 2)}" genMMS2ValueBye="2" genMMZero="30K" genNBW2ValueAbsent="${Math.round(config.main.nbwValueAbsent * 2)}" genNBW2ValueBye="2" genRoundDownNBWMMS="${config.main.roundDownScore}" komi="${config.handicap.evenKomi}" location="${xmlEscape(config.location)}" name="${xmlEscape(config.name)}" nbMovesCanTime="${ts.type === 'canadian' ? (ts.stones ?? 0) : 0}" numberOfCategories="1" numberOfRounds="${config.totalRounds}" pairingType="${pairingTypeStr}" rules="AGA" shortName="${xmlEscape(config.name)}" size="19" stdByoYomiTime="${ts.type === 'japanese' ? (ts.byoyomiSeconds ?? 0) : 0}"/>`,
  );
  lines.push(
    `    <HandicapParameterSet hdBasedOnMMS="${config.handicap.useMMS}" hdCeiling="${config.handicap.ceiling}" hdCorrection="${config.handicap.correction}" hdNoHdRankThreshold="${xmlEscape(formatRank(config.handicap.rankThreshold, true))}"/>`,
  );
  lines.push('    <PlacementParameterSet>');
  lines.push('      <PlacementCriteria>');
  for (let i = 0; i < 6; i++) {
    const crit = config.placementCriteria[i];
    const name = crit ? ogCriterionName(crit) : 'NULL';
    lines.push(`        <PlacementCriterion name="${xmlEscape(name)}" number="${i + 1}"/>`);
  }
  lines.push('      </PlacementCriteria>');
  lines.push('    </PlacementParameterSet>');
  lines.push(
    `    <PairingParameterSet paiBaAvoidDuplGame="${Math.round(config.base.dupWeight)}" paiBaBalanceWB="${Math.round(config.base.colorBalanceWeight)}" paiBaDeterministic="${config.base.deterministic}" paiBaRandom="${Math.round(config.base.randomWeight)}" paiMaAdditionalPlacementCritSystem1="${xmlEscape(ogCriterionName(config.main.additionalPlacementCritSystem1))}" paiMaAdditionalPlacementCritSystem2="${xmlEscape(ogCriterionName(config.main.additionalPlacementCritSystem2))}" paiMaAvoidMixingCategories="20000000000000" paiMaCompensateDUDD="${config.main.compensateDrawUpDown}" paiMaDUDDLowerMode="${ogDuddMode(config.main.drawUpDownLowerMode)}" paiMaDUDDUpperMode="${ogDuddMode(config.main.drawUpDownUpperMode)}" paiMaDUDDWeight="${Math.round(config.main.drawUpDownWeight)}" paiMaLastRoundForSeedSystem1="${config.main.lastRoundForSeedSystem1}" paiMaMaximizeSeeding="${Math.round(config.main.seedingWeight)}" paiMaMinimizeScoreDifference="${Math.round(config.main.scoreWeight)}" paiMaSeedSystem1="${ogSeedMethod(config.main.seedSystem1)}" paiMaSeedSystem2="${ogSeedMethod(config.main.seedSystem2)}" paiSeAvoidSameGeo="${Math.round(config.geo.avoidSameGeo)}" paiSeBarThresholdActive="${config.secondary.barThresholdActive}" paiSeDefSecCrit="${defSecCrit}" paiSeMinimizeHandicap="0" paiSeNbWinsThresholdActive="${config.secondary.nbWinsThresholdActive}" paiSePreferMMSDiffRatherThanSameClub="${config.geo.preferMMSDiffRatherThanSameClub}" paiSePreferMMSDiffRatherThanSameCountry="${config.geo.preferMMSDiffRatherThanSameCountry}" paiSeRankThreshold="${xmlEscape(formatRank(config.secondary.rankSecThreshold, true))}" paiStandardNX1Factor="${config.base.nx1}"/>`,
  );
  lines.push('    <DPParameterSet displayClCol="true" displayCoCol="true" displayIndGamesInMatches="true" displayNPPlayers="false" displayNumCol="true" displayPlCol="true" gameFormat="short" playerSortType="name" showByePlayer="true" showNotFinallyRegisteredPlayers="true" showNotPairedPlayers="true" showNotParticipatingPlayers="false" showPlayerClub="true" showPlayerCountry="false" showPlayerGrade="true"/>');
  lines.push('    <PublishParameterSet exportToLocalFile="true" htmlAutoScroll="false" print="false"/>');
  lines.push('  </TournamentParameterSet>');
  lines.push('  <TeamTournamentParameterSet>');
  lines.push('    <TeamGeneralParameterSet teamSize="4"/>');
  lines.push('    <TeamPlacementParameterSet>');
  lines.push('      <PlacementCriteria>');
  lines.push('        <PlacementCriterion name="TEAMP" number="1"/>');
  lines.push('        <PlacementCriterion name="BDW" number="2"/>');
  lines.push('        <PlacementCriterion name="NULL" number="3"/>');
  lines.push('        <PlacementCriterion name="NULL" number="4"/>');
  lines.push('        <PlacementCriterion name="NULL" number="5"/>');
  lines.push('        <PlacementCriterion name="NULL" number="6"/>');
  lines.push('      </PlacementCriteria>');
  lines.push('    </TeamPlacementParameterSet>');
  lines.push('  </TeamTournamentParameterSet>');
  lines.push('</Tournament>');

  return `${lines.join('\n')}\n`;
}

/** Parse both double-quoted and single-quoted XML attributes. */
function parseAttributes(tagBody: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tagBody)) !== null) {
    const val = m[2] !== undefined ? m[2] : (m[3] ?? '');
    attrs[m[1]!] = xmlUnescape(val);
  }
  return attrs;
}

export interface OpenGothaImportResult {
  config: TournamentConfig;
  players: Player[];
  games: Game[];
  warnings: string[];
}

function parseOgSeedMethod(raw: string | undefined): TournamentConfig['main']['seedSystem1'] | null {
  switch ((raw ?? '').trim().toUpperCase()) {
    case 'SPLITANDSLIP':
      return 'split_and_slip';
    case 'SPLITANDFOLD':
      return 'split_and_fold';
    case 'SPLITANDRANDOM':
      return 'split_and_random';
    default:
      return null;
  }
}

function parseOgDuddMode(raw: string | undefined): TournamentConfig['main']['drawUpDownUpperMode'] | null {
  switch ((raw ?? '').trim().toUpperCase()) {
    case 'TOP':
      return 'top';
    case 'MID':
    case 'MIDDLE':
      return 'middle';
    case 'BOT':
    case 'BOTTOM':
      return 'bottom';
    default:
      return null;
  }
}

/**
 * Import an OpenGotha / Pairgoth `.xml` tournament file into Nigiri's data structures.
 */
export function importOpenGothaXml(xml: string): OpenGothaImportResult {
  const warnings: string[] = [];
  const generalMatch = xml.match(/<GeneralParameterSet\s+([^>]*?)\/?>/);
  const general = generalMatch ? parseAttributes(generalMatch[1]!) : {};
  const hdMatch = xml.match(/<HandicapParameterSet\s+([^>]*?)\/?>/);
  const hd = hdMatch ? parseAttributes(hdMatch[1]!) : {};
  const dpMatch = xml.match(/<DPParameterSet\s+([^>]*?)\/?>/);
  const dp = dpMatch ? parseAttributes(dpMatch[1]!) : {};
  const pairingMatch = xml.match(/<PairingParameterSet\s+([^>]*?)\/?>/);
  const pai = pairingMatch ? parseAttributes(pairingMatch[1]!) : {};

  // Parse individual PlacementCriteria (scoped to <PlacementParameterSet>, excluding team criteria)
  const parsedCriteria: Array<{ num: number; crit: Criterion }> = [];
  const placementBlock =
    xml.match(/<PlacementParameterSet(?:\s[^>]*)?>([\s\S]*?)<\/PlacementParameterSet\s*>/)?.[1] ?? '';
  const critRe = /<PlacementCriterion\s+([^>]*?)\/?>/g;
  let cm: RegExpExecArray | null;
  let critIdx = 1;
  while ((cm = critRe.exec(placementBlock)) !== null) {
    const a = parseAttributes(cm[1]!);
    const parsed = a.name ? parseOgCriterion(a.name) : null;
    if (parsed && parsed !== 'NONE') {
      const num = Number.parseInt(a.number ?? String(critIdx), 10) || critIdx;
      parsedCriteria.push({ num, crit: parsed });
    }
    critIdx++;
  }
  parsedCriteria.sort((a, b) => a.num - b.num);
  const placementCriteria = parsedCriteria.map((c) => c.crit);

  const totalRounds = Number.parseInt(general.numberOfRounds ?? '5', 10) || 5;

  // Determine system: explicit pairingType first, then primary placement criterion
  let isSwiss: boolean;
  if (general.pairingType) {
    isSwiss = general.pairingType.toUpperCase() === 'SWISS';
  } else if (placementCriteria.length > 0) {
    isSwiss = placementCriteria[0] === 'NBW';
  } else {
    isSwiss = false;
  }

  // Parse time system
  const basicMin = Number.parseInt(general.basicTime ?? '45', 10) || 45;
  const compSys = (general.complementaryTimeSystem ?? '').toUpperCase();
  let timeSystem: TimeSystem;
  if (compSys === 'FISCHER') {
    timeSystem = {
      type: 'fischer',
      mainTimeSeconds: basicMin * 60,
      incrementSeconds: Number.parseInt(general.fischerTime ?? '15', 10) || 0,
    };
  } else if (compSys === 'STDBYOYOMI') {
    timeSystem = {
      type: 'japanese',
      mainTimeSeconds: basicMin * 60,
      byoyomiSeconds: Number.parseInt(general.stdByoYomiTime ?? '30', 10) || 0,
      periods: 3,
    };
  } else if (compSys === 'CANBYOYOMI') {
    timeSystem = {
      type: 'canadian',
      mainTimeSeconds: basicMin * 60,
      byoyomiSeconds: Number.parseInt(general.canByoYomiTime ?? '300', 10) || 0,
      stones: Number.parseInt(general.nbMovesCanTime ?? '15', 10) || 15,
    };
  } else if (compSys === 'SUDDENDEATH') {
    timeSystem = { type: 'sudden_death', mainTimeSeconds: basicMin * 60 };
  } else {
    timeSystem = { type: 'fischer', mainTimeSeconds: basicMin * 60, incrementSeconds: 15 };
  }

  const config = createTournamentConfig(isSwiss ? 'swiss' : 'classic-macmahon', {
    name: general.name || general.shortName || 'Imported Tournament',
    location: general.location || '',
    country: (general.country || 'DE').toUpperCase(),
    online: general.bInternet === 'true',
    startDate: general.beginDate || new Date().toISOString().slice(0, 10),
    endDate: general.endDate || general.beginDate || new Date().toISOString().slice(0, 10),
    totalRounds,
    timeSystem,
  });

  if (placementCriteria.length > 0) {
    config.placementCriteria = placementCriteria;
  }

  if (general.genMMS2ValueAbsent !== undefined) {
    const v = Number.parseInt(general.genMMS2ValueAbsent, 10);
    if (Number.isFinite(v)) config.main.mmsValueAbsent = v / 2;
  }
  if (general.genNBW2ValueAbsent !== undefined) {
    const v = Number.parseInt(general.genNBW2ValueAbsent, 10);
    if (Number.isFinite(v)) config.main.nbwValueAbsent = v / 2;
  }
  if (general.genRoundDownNBWMMS !== undefined) {
    config.main.roundDownScore = general.genRoundDownNBWMMS === 'true';
  }

  // Restore pairing parameters when present (so legacy Swiss backups don't silently flip to German Swiss)
  const seedSys1 = parseOgSeedMethod(pai.paiMaSeedSystem1);
  if (seedSys1) config.main.seedSystem1 = seedSys1;
  const seedSys2 = parseOgSeedMethod(pai.paiMaSeedSystem2);
  if (seedSys2) config.main.seedSystem2 = seedSys2;
  if (pai.paiMaLastRoundForSeedSystem1 !== undefined) {
    const lr = Number.parseInt(pai.paiMaLastRoundForSeedSystem1, 10);
    if (Number.isFinite(lr) && lr >= 0) config.main.lastRoundForSeedSystem1 = lr;
  }
  const addCrit1 = pai.paiMaAdditionalPlacementCritSystem1
    ? parseOgCriterion(pai.paiMaAdditionalPlacementCritSystem1)
    : null;
  if (addCrit1) config.main.additionalPlacementCritSystem1 = addCrit1;
  const addCrit2 = pai.paiMaAdditionalPlacementCritSystem2
    ? parseOgCriterion(pai.paiMaAdditionalPlacementCritSystem2)
    : null;
  if (addCrit2) config.main.additionalPlacementCritSystem2 = addCrit2;
  const duddUpper = parseOgDuddMode(pai.paiMaDUDDUpperMode);
  if (duddUpper) config.main.drawUpDownUpperMode = duddUpper;
  const duddLower = parseOgDuddMode(pai.paiMaDUDDLowerMode);
  if (duddLower) config.main.drawUpDownLowerMode = duddLower;
  if (
    isSwiss &&
    pairingMatch &&
    !(
      config.main.seedSystem1 === 'split_and_slip' &&
      config.main.seedSystem2 === 'split_and_fold' &&
      config.main.drawUpDownUpperMode === 'top' &&
      config.main.drawUpDownLowerMode === 'bottom' &&
      config.main.additionalPlacementCritSystem1 === 'PREV'
    )
  ) {
    config.main.drawUpDownUpperModeSystem1 = undefined;
    config.main.drawUpDownLowerModeSystem1 = undefined;
    config.main.seedSystem1ByMainScoreOnly = false;
  }

  const barStr = general.genMMBar ?? dp.genMMBar;
  const floorStr = general.genMMFloor ?? dp.genMMFloor;
  if (!isSwiss) {
    config.macmahon.autoBar = false;
  }
  if (barStr && !isSwiss) {
    try {
      config.macmahon.mmBar = parseRank(barStr);
    } catch {
      warnings.push(`Ignored unparseable genMMBar "${barStr}"`);
    }
  }
  if (floorStr && !isSwiss) {
    try {
      config.macmahon.mmFloor = parseRank(floorStr);
    } catch {
      warnings.push(`Ignored unparseable genMMFloor "${floorStr}"`);
    }
  }

  if (hd.hdCeiling !== undefined) config.handicap.ceiling = Number.parseInt(hd.hdCeiling, 10) || 0;
  if (hd.hdCorrection !== undefined) {
    config.handicap.correction = Number.parseInt(hd.hdCorrection, 10) || 0;
  }
  if (hd.hdBasedOnMMS !== undefined) config.handicap.useMMS = hd.hdBasedOnMMS === 'true';
  if (hd.hdNoHdRankThreshold) {
    try {
      config.handicap.rankThreshold = parseRank(hd.hdNoHdRankThreshold);
    } catch {
      warnings.push(`Ignored unparseable hdNoHdRankThreshold "${hd.hdNoHdRankThreshold}"`);
    }
  }
  if (general.komi !== undefined) {
    const k = Number.parseFloat(general.komi);
    if (Number.isFinite(k)) config.handicap.evenKomi = k;
  }

  const players: Player[] = [];
  const playerByOgKey = new Map<string, Player>();
  const ambiguousKeys = new Set<string>();
  const playerRe = /<Player\s+([^>]*?)\/?>/g;
  let pm: RegExpExecArray | null;
  let pIdx = 1;
  while ((pm = playerRe.exec(xml)) !== null) {
    const a = parseAttributes(pm[1]!);
    const rankStr = a.rank || a.grade || '10k';
    let rank = -10;
    try {
      rank = parseRank(rankStr);
    } catch {
      warnings.push(`Invalid rank "${rankStr}" for player ${a.name ?? ''} ${a.firstName ?? ''}; defaulted to 10k`);
      rank = -10;
    }
    const parsedRating = Number.parseInt(a.rating ?? '', 10);
    const rating = Number.isFinite(parsedRating) ? parsedRating : rankToRating(rank);
    const partStr = a.participating ?? '';
    let participatingRounds: number[] | undefined;
    if (partStr.length >= totalRounds) {
      const rounds: number[] = [];
      for (let r = 1; r <= totalRounds; r++) {
        if (partStr[r - 1] !== '0') rounds.push(r);
      }
      if (rounds.length < totalRounds) {
        participatingRounds = rounds;
      }
    }
    const smms = Number.parseInt(a.smmsCorrection ?? '0', 10) || 0;
    let previousOrder: number | undefined;
    if (a.previousOrder !== undefined && a.previousOrder.trim() !== '') {
      const trimmedPrev = a.previousOrder.trim();
      const parsedPrev = /^\d+$/.test(trimmedPrev) ? Number.parseInt(trimmedPrev, 10) : Number.NaN;
      if (Number.isSafeInteger(parsedPrev) && parsedPrev >= 1 && parsedPrev <= 999_999) {
        previousOrder = parsedPrev;
      } else {
        warnings.push(
          `Ignored invalid previousOrder "${a.previousOrder}" for player ${a.name ?? ''} ${a.firstName ?? ''}`,
        );
      }
    }
    const player: Player = {
      id: `p${pIdx++}`,
      lastName: a.name ?? '',
      firstName: a.firstName ?? '',
      rank,
      rating,
      country: (a.country ?? 'DE').toUpperCase(),
      club: a.club ?? '',
      egdPin: a.egfPin || undefined,
      status: a.registeringStatus === 'PRE' ? 'preliminary' : 'final',
      mmAdjust: smms !== 0 ? smms : undefined,
      participatingRounds,
      previousOrder,
    };
    players.push(player);
    const key = canonicalOgKey(player.lastName, player.firstName);
    if (ambiguousKeys.has(key) || playerByOgKey.has(key)) {
      ambiguousKeys.add(key);
      playerByOgKey.delete(key);
      warnings.push(`Duplicate canonical OpenGotha player key "${key}"`);
    } else {
      playerByOgKey.set(key, player);
    }
  }

  const games: Game[] = [];
  const gameRe = /<Game\s+([^>]*?)\/?>/g;
  let gm: RegExpExecArray | null;
  let gIdx = 1;
  while ((gm = gameRe.exec(xml)) !== null) {
    const a = parseAttributes(gm[1]!);
    const wKey = normalizeOgRefKey(a.whitePlayer ?? '');
    const bKey = normalizeOgRefKey(a.blackPlayer ?? '');
    if (ambiguousKeys.has(wKey) || ambiguousKeys.has(bKey)) {
      warnings.push(
        `Skipped ambiguous game in round ${a.roundNumber ?? '?'}: white="${a.whitePlayer ?? ''}" black="${a.blackPlayer ?? ''}"`,
      );
      continue;
    }
    const white = playerByOgKey.get(wKey);
    const black = playerByOgKey.get(bKey);
    if (!white || !black || white.id === black.id) {
      warnings.push(
        `Skipped unresolved game in round ${a.roundNumber ?? '?'}: white="${a.whitePlayer ?? ''}" black="${a.blackPlayer ?? ''}"`,
      );
      continue;
    }
    const round = Number.parseInt(a.roundNumber ?? '1', 10) || 1;
    const table = Number.parseInt(a.tableNumber ?? '1', 10) || 1;
    const handicap = Number.parseInt(a.handicap ?? '0', 10) || 0;
    games.push({
      id: `g${gIdx++}`,
      round,
      table,
      whiteId: white.id,
      blackId: black.id,
      handicap,
      result: nigiriResultFromOg(a.result ?? 'RESULT_UNKNOWN'),
    });
  }

  const byeRe = /<ByePlayer\s+([^>]*?)\/?>/g;
  let bm: RegExpExecArray | null;
  while ((bm = byeRe.exec(xml)) !== null) {
    const a = parseAttributes(bm[1]!);
    const pKey = normalizeOgRefKey(a.player ?? '');
    if (ambiguousKeys.has(pKey)) {
      warnings.push(`Skipped ambiguous bye in round ${a.roundNumber ?? '?'}: player="${a.player ?? ''}"`);
      continue;
    }
    const p = playerByOgKey.get(pKey);
    if (!p) {
      warnings.push(`Skipped unresolved bye in round ${a.roundNumber ?? '?'}: player="${a.player ?? ''}"`);
      continue;
    }
    const round = Number.parseInt(a.roundNumber ?? '1', 10) || 1;
    games.push({
      id: `bye-${round}-${p.id}`,
      round,
      table: 0,
      whiteId: p.id,
      blackId: null,
      handicap: 0,
      result: 'white',
    });
  }

  return { config, players, games, warnings };
}
