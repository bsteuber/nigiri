import { writable } from 'svelte/store';
import type { Criterion } from '../engine/types.ts';

export type Lang = 'de' | 'en';

export const currentLang = writable<Lang | null>(null);

export function setLang(lang: Lang): void {
  currentLang.set(lang);
  if (typeof document !== 'undefined') {
    document.documentElement.lang = lang;
    document.cookie = `nigiri_lang=${lang}; Path=/; Max-Age=31536000; SameSite=Lax`;
    try {
      localStorage.setItem('nigiri_lang', lang);
    } catch {
      // ignore storage errors
    }
  }
}

export function initLang(initial: Lang): void {
  if (typeof window !== 'undefined') {
    const queryLang = new URLSearchParams(window.location.search).get('lang')?.toLowerCase();
    if (queryLang === 'de' || queryLang === 'en') {
      document.documentElement.lang = queryLang;
      currentLang.set(queryLang);
      return;
    }
    try {
      const saved = localStorage.getItem('nigiri_lang');
      if (saved === 'de' || saved === 'en') {
        document.documentElement.lang = saved;
        currentLang.set(saved);
        return;
      }
    } catch {
      // ignore
    }
    document.documentElement.lang = initial;
  }
  currentLang.set(initial);
}

const DICT = {
  // Brand & Navigation
  appSubtitle: {
    de: 'Go-Turnierauslosung & Live-Ergebnisse',
    en: 'Go Tournament Pairing & Live Results',
  },
  dashboard: { de: 'Turniere', en: 'Tournaments' },
  guideLinkPresets: {
    de: 'Details zu Vorlagen & Auslosung →',
    en: 'Preset & pairing details →',
  },
  signIn: { de: 'Anmelden', en: 'Sign in' },
  signOut: { de: 'Abmelden', en: 'Sign out' },
  publicView: { de: 'Öffentliche Ansicht', en: 'Public View' },
  tdDesk: { de: 'Turnierleitung', en: 'TD Desk' },
  backToDashboard: { de: '← Alle Turniere', en: '← All Tournaments' },
  backToTdDesk: { de: '← Zur Turnierleitung', en: '← Back to TD Desk' },

  // Auth & Invites
  loginTitle: { de: 'TD-Anmeldung', en: 'TD Sign In' },
  loginHint: {
    de: 'Der Zugang zur Turnierleitung erfolgt nur auf Einladung.',
    en: 'Tournament Director access is invite-only.',
  },
  email: { de: 'E-Mail', en: 'Email' },
  password: { de: 'Passwort', en: 'Password' },
  name: { de: 'Name', en: 'Name' },
  passwordHint: {
    de: 'Mindestens 10 Zeichen',
    en: 'At least 10 characters',
  },
  inviteTitle: { de: 'TD-Einladung annehmen', en: 'Accept TD Invite' },
  coTdInviteTitle: { de: 'Co-Turnierleitung beitreten', en: 'Join as Co-Tournament Director' },
  inviteInvalid: {
    de: 'Dieser Einladungslink ist ungültig, abgelaufen oder wurde bereits verwendet.',
    en: 'This invite link is invalid, expired, or has already been used.',
  },
  acceptAndCreateAccount: { de: 'Konto erstellen & anmelden', en: 'Create Account & Sign In' },
  acceptAsCurrentUser: { de: 'Als angemeldete/r TD beitreten', en: 'Accept as Signed-In TD' },
  invalidCredentials: {
    de: 'Ungültige E-Mail oder falsches Passwort.',
    en: 'Invalid email or password.',
  },

  // Dashboard
  yourTournaments: { de: 'Deine Turniere', en: 'Your Tournaments' },
  createTournament: { de: 'Neues Turnier anlegen', en: 'Create Tournament' },
  tournamentName: { de: 'Turniername', en: 'Tournament Name' },
  tournamentNamePlaceholder: { de: 'Frühjahrsturnier 2027', en: 'Spring Open 2027' },
  urlSlug: { de: 'URL-Kurzname (Slug)', en: 'URL Slug' },
  urlSlugPlaceholder: { de: 'fruehjahrsturnier-2027', en: 'spring-open-2027' },
  locationPlaceholder: { de: 'Berlin', en: 'Berlin' },
  preset: { de: 'Turnierformat (Vorlage)', en: 'Format Preset' },
  presetClassicMm: {
    de: 'Classic MacMahon (ScoreX · SOS · SOSOS, −2 Vorgabe)',
    en: 'Classic MacMahon (ScoreX · SOS · SOSOS, −2 Handicap)',
  },
  presetEgfMm: {
    de: 'EGF Standard MacMahon (MMS · EGFDC · SOS-1)',
    en: 'EGF Standard MacMahon (MMS · EGFDC · SOS-1)',
  },
  presetSwiss: {
    de: 'Deutsches Schweizer System (2× Kreuz, dann Falten · Gleichauf)',
    en: 'German Swiss (2× Cross, then Fold · Even Games)',
  },
  presetSummaryEgfMm: {
    de: 'Tabelle: MMS → EGFDC → SOS-1 → GoR → Los. Aussetzen: +0,5 MMS, Gesamtpunkte abgerundet (EGF-Regel; 1× Aussetzen = +0 auch für SOS, 2× = +1). Auslosung in Ganzzahl-Gruppen, Vorgabe −1 unter Bar/1d.',
    en: 'Standings: MMS → EGFDC → SOS-1 → GoR → Lottery. Absent: +0.5 MMS, total rounded down (EGF rule; 1 absent = +0 incl. SOS, 2 absent = +1). Whole-point pairing groups, −1 handicap below bar/1d.',
  },
  presetSummaryClassicMm: {
    de: 'Tabelle: ScoreX → SOS → SOSOS (MMS wird mit angezeigt). Aussetzen: +0 ScoreX, +0,5 MMS (zählt für SOS der Gegner; Auslosung rundet Gruppen ab). Vorgabe −2 unter Bar/1k.',
    en: 'Standings: ScoreX → SOS → SOSOS (MMS shown alongside). Absent: +0 ScoreX, +0.5 MMS (counts for opponents’ SOS; pairing groups floor to whole points). −2 handicap below bar/1k.',
  },
  presetSummarySwiss: {
    de: 'Tabelle: Siege (NBW) → SOS → SOSOS. Gleichauf ohne Vorgabe und ohne Vereins-/Ländervermeidung. R1–2: Kreuzpaarung nach Setzliste (oder GoR), Mitte hoch/runter; ab R3: Faltpaarung nach SOS, Höchster runter / Niedrigster hoch. Aussetzen 0, Freilos +1.',
    en: 'Standings: Wins (NBW) → SOS → SOSOS. Even games with no handicap or club/country avoidance. R1–2: Cross (split & slip) by seed list (or GoR), middle draw-up/down; R3+: Fold by SOS, top drawn down / bottom drawn up. Absent 0, bye +1.',
  },
  presetSummaryLegacySwiss: {
    de: 'Aktive Konfiguration nutzt ältere Swiss-Regeln (Split & Slip alle Runden, Mitte hoch/runter). „Vorlage anwenden“ aktualisiert auf Deutsches Schweizer System (2× Kreuz, dann Falten).',
    en: 'Stored config uses legacy Swiss rules (Split & Slip all rounds, middle draw-up/down). Click Apply Preset to switch to German Swiss (2× Cross, then Fold).',
  },
  presetPendingHint: {
    de: 'Noch nicht angewendet — auf „Vorlage anwenden“ klicken.',
    en: 'Not yet applied — click Apply Preset.',
  },
  confirmApplyPresetAfterRounds: {
    de: 'Es wurden bereits Runden ausgelost. Vorlagen-Standardwerte wirklich auf dieses Turnier anwenden?',
    en: 'Rounds have already been paired. Apply preset defaults to this tournament?',
  },
  location: { de: 'Ort', en: 'Location' },
  country: { de: 'Land', en: 'Country' },
  startDate: { de: 'Startdatum', en: 'Start Date' },
  endDate: { de: 'Enddatum', en: 'End Date' },
  roundsCount: { de: 'Runden', en: 'Rounds' },
  confirmedPlayersCount: { de: 'Bestätigt', en: 'Confirmed' },
  publishedRoundShort: { de: 'Veröff. Runde', en: 'Published Rd' },
  noTournamentsYet: {
    de: 'Noch keine Turniere angelegt. Erstelle dein erstes Turnier unten.',
    en: 'No tournaments yet. Create your first tournament below.',
  },
  welcomeGuest: {
    de: 'Nigiri ist die offene Web-Anwendung für Go-Turnierauslosungen, Check-in vor Ort und Live-Ergebnisse.',
    en: 'Nigiri is the open web app for Go tournament pairing, venue check-in, and live public results.',
  },

  // TD Desk Tabs
  tournamentSections: { de: 'Turnierbereiche', en: 'Tournament sections' },
  tabRegistration: { de: 'Anmeldung & Check-in', en: 'Registration & Check-in' },
  tabRounds: { de: 'Runden & Auslosung', en: 'Rounds & Pairings' },
  tabStandings: { de: 'Tabelle', en: 'Standings' },
  tabExports: { de: 'Export & Teilen', en: 'Exports & Sharing' },
  tabExportShort: { de: 'Export', en: 'Export' },
  tabSettings: { de: 'Einstellungen', en: 'Settings' },

  // Offline / Sync Badge
  statusOnline: { de: 'Online', en: 'Online' },
  statusOffline: { de: 'Offline', en: 'Offline' },
  statusPending: { de: 'wartend', en: 'pending' },
  statusSyncing: { de: 'Synchronisiere…', en: 'Syncing…' },
  statusConflict: { de: 'Konflikt', en: 'Conflict' },
  syncNow: { de: 'Jetzt synchronisieren', en: 'Sync now' },
  conflictBannerTitle: {
    de: 'Synchronisationskonflikte erkannt',
    en: 'Sync conflicts detected',
  },
  keepServer: { de: 'Server-Stand behalten', en: 'Keep Server' },
  forceLocal: { de: 'Meine Änderung erzwingen', en: 'Force Mine' },

  // EGD Mirror
  egdMirror: { de: 'EGD-Datenbank', en: 'EGD Mirror' },
  egdPlayersCached: { de: 'Spieler lokal', en: 'players cached' },
  egdRefresh: { de: 'EGD aktualisieren', en: 'Refresh EGD' },
  egdRefreshing: { de: 'Aktualisiere EGD…', en: 'Refreshing EGD…' },
  egdSearchPlaceholder: {
    de: 'EGD-Suche (Name oder 8-stellige PIN)…',
    en: 'Search EGD (name or 8-digit PIN)…',
  },
  egdNeverSynced: { de: 'Noch nicht synchronisiert', en: 'Not synced yet' },

  // Registration & Check-in
  quickCheckIn: { de: 'Check-in', en: 'Check-in' },
  confirmed: { de: 'Bestätigt', en: 'Final' },
  preliminary: { de: 'Vorangemeldet', en: 'Preliminary' },
  addWalkIn: { de: 'Spieler hinzufügen (Walk-in)', en: 'Add Walk-in Player' },
  addPlayer: { de: 'Spieler hinzufügen', en: 'Add player' },
  importData: { de: 'Import', en: 'Import' },
  confirmDeletePlayer: {
    de: 'Spieler wirklich löschen?',
    en: 'Really delete this player?',
  },
  lastName: { de: 'Nachname', en: 'Last Name' },
  firstName: { de: 'Vorname', en: 'First Name' },
  rank: { de: 'Rang', en: 'Rank' },
  rating: { de: 'GoR', en: 'GoR' },
  club: { de: 'Verein', en: 'Club' },
  egdPin: { de: 'EGD-PIN', en: 'EGD PIN' },
  mmAdjust: { de: 'MM-Korrektur', en: 'MM Adjust' },
  supergroup: { de: 'Supergruppe (+1)', en: 'Supergroup (+1)' },
  seedOrder: { de: 'Setzplatz', en: 'Seed #' },
  invalidSeedError: {
    de: 'Setzplatz muss eine ganze Zahl ab 1 sein (oder leer lassen).',
    en: 'Seed must be a positive whole number (or leave blank).',
  },
  participatingRounds: { de: 'Teilnahme-Runden', en: 'Rounds' },
  importCsv: { de: 'CSV importieren', en: 'Import CSV' },
  importXml: { de: 'OpenGotha XML importieren', en: 'Import OpenGotha XML' },
  replaceExisting: { de: 'Bestehende Daten ersetzen', en: 'Replace existing data' },
  importConfigToo: { de: 'Turniereinstellungen mit übernehmen', en: 'Import tournament settings too' },
  filterPlayers: { de: 'Spieler filtern…', en: 'Filter players…' },
  all: { de: 'Alle', en: 'All' },
  save: { de: 'Speichern', en: 'Save' },
  cancel: { de: 'Abbrechen', en: 'Cancel' },
  delete: { de: 'Löschen', en: 'Delete' },
  edit: { de: 'Bearbeiten', en: 'Edit' },
  add: { de: 'Hinzufügen', en: 'Add' },
  pairConstraints: { de: 'Paarungseinschränkungen', en: 'Pair Constraints' },
  forbidden: { de: 'Verboten', en: 'Forbidden' },
  unwanted: { de: 'Unerwünscht', en: 'Unwanted' },

  // Rounds & Pairings
  round: { de: 'Runde', en: 'Round' },
  draft: { de: 'Entwurf', en: 'Draft' },
  draftHidden: { de: 'für Spieler verborgen', en: 'hidden from players' },
  published: { de: 'Veröffentlicht', en: 'Published' },
  generateRound: { de: 'Runde auslosen', en: 'Generate Round' },
  publishRound: { de: 'Runde veröffentlichen', en: 'Publish Round' },
  publishHint: {
    de: 'Entwürfe sind für Spieler und Einbettung unsichtbar, bis du sie ausdrücklich veröffentlichst.',
    en: 'Draft pairings remain strictly hidden on public/embed views until you click Publish.',
  },
  repairUnlocked: { de: 'Nicht gesperrte neu auslosen', en: 'Re-pair Unlocked' },
  undoRound: { de: 'Runde rückgängig machen', en: 'Undo Round' },
  confirmUndoRound: {
    de: 'Diese Runde wirklich vollständig löschen?',
    en: 'Really delete this round and all its pairings?',
  },
  swapModeHint: {
    de: 'Klicke zwei Spieler in dieser Entwurfsrunde an, um sie zu tauschen.',
    en: 'Click any two players in this draft round to swap them.',
  },
  swapPlayers: { de: 'Spieler tauschen', en: 'Swap players' },
  swapPickFirst: {
    de: 'Ersten Spieler zum Tauschen wählen…',
    en: 'Pick first player to swap…',
  },
  swapPickSecond: { de: 'tauschen mit…', en: 'with…' },
  swapCancel: { de: 'Tausch abbrechen', en: 'Cancel swap' },
  selectedForSwap: { de: 'Ausgewählt zum Tausch', en: 'Selected to swap' },
  manualBye: { de: 'Freilos zuweisen', en: 'Assign Manual Bye' },
  roundActions: { de: 'Rundenaktionen', en: 'Round actions' },
  draftBoardEdit: { de: 'Bearbeiten', en: 'Board edit' },
  editHandicap: { de: 'Vorgabe bearbeiten', en: 'Edit handicap' },
  evenGame: { de: 'Gleichauf', en: 'Even' },
  resultsCountLabel: { de: 'Ergebnisse', en: 'results' },
  findPlayerPlaceholder: { de: 'Spieler suchen…', en: 'Find player…' },
  clickWinnerHint: { de: 'Klicken zum Markieren als Sieger', en: 'Click to mark winner' },
  clickClearWinnerHint: { de: 'Erneut klicken zum Löschen', en: 'Click again to clear' },
  resultWhiteWin: { de: 'Weiß gewinnt', en: 'White wins' },
  resultBlackWin: { de: 'Schwarz gewinnt', en: 'Black wins' },
  table: { de: 'Brett', en: 'Board' },
  white: { de: 'Weiß', en: 'White' },
  black: { de: 'Schwarz', en: 'Black' },
  handicap: { de: 'Vorgabe', en: 'HC' },
  result: { de: 'Ergebnis', en: 'Result' },
  bye: { de: 'Freilos', en: 'Bye' },
  lock: { de: 'Sperren', en: 'Lock' },
  unlock: { de: 'Entsperren', en: 'Unlock' },
  swapColors: { de: 'Farben tauschen', en: 'Flip W/B' },
  resWhite: { de: 'W', en: 'W' },
  resBlack: { de: 'S', en: 'B' },
  resJigo: { de: '=', en: '=' },
  resWhiteDef: { de: 'W+', en: 'W+' },
  resBlackDef: { de: 'S+', en: 'B+' },
  resReset: { de: '?', en: '?' },
  resDrawFull: { de: 'Jigo', en: 'Jigo' },
  resWhiteDefFull: { de: 'Weiß kampflos', en: 'W by default' },
  resBlackDefFull: { de: 'Schwarz kampflos', en: 'B by default' },
  resBothLoseFull: { de: '0:0 Beide kampflos', en: '0:0 Both forfeit' },
  resClearFull: { de: 'Ergebnis löschen', en: 'Clear result' },
  moreResults: { de: 'Weitere Ergebnisse', en: 'More results' },
  printPairings: { de: 'Paarungen drucken', en: 'Print Pairings' },
  printWalllist: { de: 'Tabelle drucken', en: 'Print Walllist' },
  warnings: { de: 'Hinweise', en: 'Warnings' },
  pairingWarningSingle: { de: 'Paarungshinweis', en: 'Pairing warning' },
  pairingWarningsTitle: { de: 'Paarungshinweise', en: 'Pairing warnings' },
  criticalWarningsTitle: { de: 'Kritische Paarungshinweise', en: 'Critical pairing warnings' },
  rematchWarningTitle: { de: 'Wiederholungspaarung', en: 'Rematch warning' },
  rematchWarningsTitle: { de: 'Wiederholungspaarungen', en: 'Rematch warnings' },
  rematchWarningSubtitle: {
    de: 'Diese Spieler haben bereits in einer früheren Runde gegeneinander gespielt.',
    en: 'These players have already played each other in an earlier round.',
  },
  forbiddenWarningTitle: { de: 'Verbotene Paarung', en: 'Forbidden pairing' },
  forbiddenWarningsTitle: { de: 'Verbotene Paarungen', en: 'Forbidden pairings' },
  forbiddenWarningSubtitle: {
    de: 'Diese Spieler sind als verbotene Paarung markiert.',
    en: 'These players are marked as a forbidden pair.',
  },
  doubleByeWarningTitle: { de: 'Mehrfaches Freilos', en: 'Repeat bye' },
  doubleByeWarningsTitle: { de: 'Mehrfache Freilose', en: 'Repeat byes' },
  doubleByeWarningSubtitleSingle: {
    de: 'Dieser Spieler hatte bereits ein Freilos in einer früheren Runde.',
    en: 'This player already received a bye in an earlier round.',
  },
  doubleByeWarningSubtitlePlural: {
    de: 'Diese Spieler hatten bereits ein Freilos in einer früheren Runde.',
    en: 'These players already received a bye in an earlier round.',
  },
  incompletePriorBody: {
    de: 'Offene Partien zählen für die Auslosung als 0 Punkte. Trage sie zuerst ein, werte sie kampflos oder lose trotzdem aus und trage sie später nach.',
    en: 'Open games count as 0 points for pairing. Enter them first, mark them as forfeits, or pair anyway and record them later.',
  },
  goToRound: { de: 'Zu Runde', en: 'Go to Round' },
  pairRoundAnyway: { de: 'Trotzdem auslosen', en: 'Pair anyway' },
  noRoundsYet: {
    de: 'Noch keine Runde ausgelost. Bestätige Spieler im Check-in und starte Runde 1.',
    en: 'No rounds paired yet. Confirm players in Check-in and generate Round 1.',
  },

  // Standings
  place: { de: 'Pl.', en: 'Pl.' },
  player: { de: 'Spieler', en: 'Player' },
  noStandingsYet: {
    de: 'Noch keine bestätigten Spieler vorhanden.',
    en: 'No confirmed players yet.',
  },

  // Exports & Sharing
  exportFilesHeading: { de: 'EGD- & OpenGotha-Export', en: 'EGD & OpenGotha Export' },
  downloadEgf: { de: 'EGD-Datei herunterladen', en: 'Download EGD File' },
  downloadOpenGotha: {
    de: 'OpenGotha .xml herunterladen (Backup)',
    en: 'Download OpenGotha .xml (Safety Backup)',
  },
  publicQrHeading: { de: 'Öffentliche Live-Ansicht & QR-Code', en: 'Public Live View & QR Code' },
  embedHeading: { de: 'Website-Einbettung (iframe)', en: 'Club Website Embed (iframe)' },
  copy: { de: 'Kopieren', en: 'Copy' },
  copied: { de: 'Kopiert!', en: 'Copied!' },
  coTdInviteHeading: { de: 'Co-Turnierleitung einladen', en: 'Invite Co-Tournament Director' },
  createCoTdInvite: { de: 'Einmal-Einladungslink erstellen', en: 'Create Single-Use Invite Link' },
  directorsList: { de: 'Turnierleitung', en: 'Tournament Directors' },

  // Settings
  saveSettings: { de: 'Einstellungen speichern', en: 'Save Settings' },
  applyPreset: { de: 'Vorlage anwenden', en: 'Apply Preset' },
  macmahonSection: { de: 'MacMahon-Parameter', en: 'MacMahon Parameters' },
  mmBar: { de: 'Top-Gruppe (Bar)', en: 'Top Group (Bar)' },
  autoMmBar: {
    de: 'Automatische Top-Gruppe (friert bei Runde 1 ein)',
    en: 'Auto top group (freezes on Round 1)',
  },
  autoBarFrozen: { de: 'Eingefroren seit R1', en: 'Frozen since R1' },
  autoBarPreviewPrelim: { de: 'Vorschau (Vorangemeldete)', en: 'Preview (preliminary)' },
  autoBarSupergroupHint: {
    de: 'Große Top-Gruppe — optional Supergruppe (+1) erwägen.',
    en: 'Large top group — consider enabling Supergroup (+1).',
  },
  topGroupSummary: { de: 'Top-Gruppe', en: 'Top group' },
  mmFloor: { de: 'Untergrenze (Floor)', en: 'Lower Floor' },
  enableSupergroup: { de: 'Supergruppe (+1) aktivieren', en: 'Enable Supergroup (+1)' },
  pairByRating: {
    de: 'Auslosung & MacMahon-Startpunkte nach EGD-GoR (statt Rang)',
    en: 'Use EGD rating (GoR) for pairing & MacMahon starting scores',
  },
  handicapSection: { de: 'Vorgaberegeln', en: 'Handicap Rules' },
  hdRankThreshold: { de: 'Keine Vorgabe ab Rang', en: 'No Handicap Above Rank' },
  hdCorrection: { de: 'Vorgabe-Reduktion (−n)', en: 'Handicap Reduction (−n)' },
  hdCeiling: { de: 'Max. Vorgabesteine', en: 'Max Handicap Stones' },
  evenKomi: { de: 'Komi (Gleichauf)', en: 'Even Game Komi' },
  handicapKomi: { de: 'Komi (Vorgabe)', en: 'Handicap Komi' },
  useMmsHandicap: { de: 'Vorgabe nach aktuellem MMS', en: 'Base handicap on current MMS' },
  timeSection: { de: 'Bedenkzeit', en: 'Time System' },
  timeType: { de: 'Modus', en: 'Mode' },
  mainTimeMin: { de: 'Grundzeit (Min.)', en: 'Main Time (min)' },
  incrementSec: { de: 'Fischer-Inkrement (Sek.)', en: 'Fischer Increment (sec)' },
  byoyomiSec: { de: 'Byoyomi (Sek.)', en: 'Byoyomi (sec)' },
  periods: { de: 'Perioden', en: 'Periods' },
  stones: { de: 'Steine', en: 'Stones' },
  tiebreaksSection: { de: 'Feinwertungen (Standings)', en: 'Tie-Break Criteria (Standings)' },
  onlineTournament: { de: 'Online-Turnier', en: 'Online Tournament' },
  publicResultsUrl: {
    de: 'Live-Ergebnis-URL (für Druck-QR)',
    en: 'Live Results URL (for print QR)',
  },
  publicResultsUrlHint: {
    de: 'Optional, z. B. Turnierseite mit eingebetteten Ergebnissen. Leer = Nigiri-Standardseite.',
    en: 'Optional, e.g. tournament webpage with embedded results. Leave blank for Nigiri’s default page.',
  },
  liveResultsQrLabel: { de: 'Live-Ergebnisse', en: 'Live results' },

  // Public & Embed
  liveUpdating: { de: 'Live', en: 'Live' },
  liveReconnecting: { de: 'Verbinde…', en: 'Reconnecting…' },
  confirmedPlayersList: { de: 'Bestätigte Teilnehmer', en: 'Confirmed Players' },
  pairingsTab: { de: 'Paarungen', en: 'Pairings' },
  standingsTab: { de: 'Tabelle', en: 'Standings' },
  playersTab: { de: 'Teilnehmer', en: 'Players' },
  findYourName: { de: 'Name suchen…', en: 'Find your name…' },
  clearSearch: { de: 'Suche löschen', en: 'Clear search' },
  noMatchingBoards: { de: 'Keine passenden Bretter gefunden.', en: 'No matching boards found.' },
  noMatchingPlayers: { de: 'Keine passenden Spieler gefunden.', en: 'No matching players found.' },
  outcomeWon: { de: 'Sieg', en: 'Won' },
  outcomeLost: { de: 'Niederlage', en: 'Lost' },
  outcomeDraw: { de: 'Jigo', en: 'Jigo' },
  outcomeForfeit: { de: 'Kampflos', en: 'Forfeit' },
  outcomePlaying: { de: 'Läuft', en: 'Playing' },
  outcomeSatOut: { de: 'Ausgesetzt', en: 'Sat out' },
  estGor: { de: 'GoR-Prognose', en: 'Est. GoR' },
  noGamesRecorded: { de: 'Noch keine Partien gespielt.', en: 'No games played yet.' },
  playerSingular: { de: 'Spieler', en: 'player' },
  playerPlural: { de: 'Spieler', en: 'players' },
  noPublishedRoundsYet: {
    de: 'Noch keine Runde veröffentlicht.',
    en: 'No round published yet.',
  },
  printNow: { de: 'Drucken', en: 'Print' },
  resultPenHeader: { de: 'Ergebnis', en: 'Result' },
  importCsvSummary: {
    de: 'CSV importiert',
    en: 'CSV imported',
  },
  importXmlSummary: {
    de: 'XML importiert (alle Runden als Entwurf)',
    en: 'XML imported (all rounds staged as draft)',
  },
  egdMatchedLabel: { de: 'EGD zugeordnet', en: 'EGD matched' },
  duplicatesSkipped: { de: 'Duplikate übersprungen', en: 'duplicates skipped' },
  rowErrorsLabel: { de: 'Zeilenfehler', en: 'row errors' },
  offlineSaveFailed: {
    de: 'Offline-Speicherung fehlgeschlagen — Änderung wurde nicht gesichert.',
    en: 'Failed to save offline change — edit was not stored.',
  },
  invitesTitle: { de: 'Neue Turnierleiter einladen', en: 'Invite Tournament Directors' },
  invitesHint: {
    de: 'Einmalige Einladungslinks für neue TD-Konten (können eigene Turniere anlegen).',
    en: 'Single-use invite links for new TD accounts (can create their own tournaments).',
  },
  inviteEmailOptional: { de: 'E-Mail-Bindung (optional)', en: 'Email lock (optional)' },
  inviteEmailPlaceholder: { de: 'name@beispiel.de (leer = jede E-Mail)', en: 'name@example.com (blank = any email)' },
  inviteValidDays: { de: 'Gültigkeit', en: 'Validity' },
  inviteDays7: { de: '7 Tage', en: '7 days' },
  inviteDays14: { de: '14 Tage', en: '14 days' },
  inviteDays30: { de: '30 Tage', en: '30 days' },
  createInviteLink: { de: 'Einladungslink erstellen', en: 'Create Invite Link' },
  copyLink: { de: 'Kopieren', en: 'Copy' },
  pendingInvites: { de: 'Offene Einladungen', en: 'Pending invites' },
  anyEmail: { de: 'Beliebige E-Mail', en: 'Any email' },
  expiresOn: { de: 'bis', en: 'until' },
  revokeInvite: { de: 'Widerrufen', en: 'Revoke' },
  ownerRoleBadge: { de: 'Eigentümer', en: 'Owner' },
  tdRoleBadge: { de: 'TD', en: 'TD' },
  youBadge: { de: 'du', en: 'you' },
  promoteToOwner: { de: 'Zum Eigentümer machen', en: 'Make Owner' },
  demoteToTd: { de: 'Zu TD ändern', en: 'Set as TD' },
  removeDirector: { de: 'Entfernen', en: 'Remove' },
  confirmRemoveDirector: {
    de: 'Diesen Turnierleiter aus dem Turnier entfernen?',
    en: 'Remove this director from the tournament?',
  },
  leaveTournament: { de: 'Turnier verlassen', en: 'Leave tournament' },
  confirmLeaveTournament: {
    de: 'Dieses Turnier wirklich verlassen? Du verlierst den Zugriff auf das TD-Pult.',
    en: 'Leave this tournament? You will lose access to its TD desk.',
  },
  ownerOnlyTeamHint: {
    de: 'Nur Eigentümer können Co-TDs einladen oder verwalten.',
    en: 'Only tournament owners can invite or manage co-TDs.',
  },
  statusSetup: { de: 'Vorbereitung', en: 'Setup' },
  statusInProgress: { de: 'Läuft', en: 'Live' },
  statusFinished: { de: 'Beendet', en: 'Finished' },
  finishedTournaments: { de: 'Beendete Turniere', en: 'Finished tournaments' },
  noActiveTournaments: {
    de: 'Keine laufenden oder geplanten Turniere.',
    en: 'No active or upcoming tournaments.',
  },
  tournamentFinishedBanner: {
    de: 'Dieses Turnier ist beendet — Bearbeiten ist gesperrt, um versehentliche Änderungen zu vermeiden.',
    en: 'This tournament is finished — editing is locked to prevent accidental changes.',
  },
  unlockEditing: { de: 'Zum Bearbeiten entsperren', en: 'Unlock editing' },
  editingUnlockedNotice: {
    de: 'Bearbeitung für diese Sitzung entsperrt.',
    en: 'Editing unlocked for this session.',
  },
  lockEditing: { de: 'Wieder sperren', en: 'Lock again' },
  pastRoundLockedBanner: {
    de: 'Runde abgeschlossen — Ergebnisse sind gesperrt, um versehentliche Änderungen zu vermeiden.',
    en: 'Completed round — results are locked to prevent accidental changes.',
  },
  unlockRound: { de: 'Runde entsperren', en: 'Unlock round' },
  dangerZone: { de: 'Gefahrenbereich', en: 'Danger Zone' },
  deleteTournament: { de: 'Turnier löschen', en: 'Delete Tournament' },
  deleteTournamentHint: {
    de: 'Löscht dieses Turnier mitsamt Spielern und Runden unwiderruflich.',
    en: 'Permanently deletes this tournament along with all players and rounds.',
  },
  deleteTournamentPublishedHint: {
    de: 'Dieses Turnier hat bereits veröffentlichte Runden. Das Löschen macht öffentliche Links (/p/ und /embed/) ungültig. Gib zur Bestätigung den URL-Slug ein:',
    en: 'This tournament has published rounds. Deleting it will break public links (/p/ and /embed/). Type the URL slug to confirm:',
  },
  confirmDeleteTournament: {
    de: 'Dieses Turnier wirklich unwiderruflich löschen?',
    en: 'Permanently delete this tournament? This cannot be undone.',
  },
  typeSlugToDelete: { de: 'Slug zur Bestätigung eingeben', en: 'Type slug to confirm' },
  deleteTournamentConfirmBtn: { de: 'Endgültig löschen', en: 'Delete permanently' },
  resetPasswordTitle: { de: 'Passwort zurücksetzen', en: 'Reset Password' },
  resetPasswordInvalid: {
    de: 'Dieser Link zum Zurücksetzen ist ungültig, abgelaufen oder wurde bereits verwendet.',
    en: 'This password reset link is invalid, expired, or already used.',
  },
  resetPasswordAccount: { de: 'Konto', en: 'Account' },
  newPassword: { de: 'Neues Passwort', en: 'New password' },
  confirmPassword: { de: 'Passwort bestätigen', en: 'Confirm password' },
  passwordsDoNotMatch: {
    de: 'Die Passwörter stimmen nicht überein.',
    en: 'Passwords do not match.',
  },
  resetPasswordSubmit: { de: 'Passwort speichern', en: 'Set New Password' },
} as const;

export type TranslationKey = keyof typeof DICT;

export function t(key: TranslationKey, lang: Lang): string {
  return DICT[key][lang];
}

const CRITERION_LABELS: Record<Criterion, { de: string; en: string }> = {
  NONE: { de: '— (Keine)', en: '— (None)' },
  SCOREX: { de: 'ScoreX (MacMahon)', en: 'ScoreX (MacMahon)' },
  MMS: { de: 'MMS (MacMahon-Punkte)', en: 'MMS (MacMahon Score)' },
  NBW: { de: 'NBW (Siege)', en: 'NBW (Wins)' },
  EGFDC: { de: 'Direkter Vergleich (EGFDC)', en: 'Direct Comparison (EGFDC)' },
  SOSM: { de: 'SOS (MacMahon)', en: 'SOS (MacMahon)' },
  SOSMM1: { de: 'SOS-1 (schlechtester Gegner gestr.)', en: 'SOS-1 (drop lowest opp.)' },
  SOSMM2: { de: 'SOS-2 (2 schlechteste Gegner gestr.)', en: 'SOS-2 (drop 2 lowest opp.)' },
  SOSOSM: { de: 'SOSOS (MacMahon)', en: 'SOSOS (MacMahon)' },
  SODOSM: { de: 'SODOS (MacMahon)', en: 'SODOS (MacMahon)' },
  CUSSM: { de: 'Kumulative Punkte (MacMahon)', en: 'Cumulative Score (MacMahon)' },
  SOSW: { de: 'SOS (Siege / Schweizer)', en: 'SOS (Wins / Swiss)' },
  SOSWM1: { de: 'SOS-1 (Siege, 1 gestr.)', en: 'SOS-1 (Wins, drop lowest)' },
  SOSWM2: { de: 'SOS-2 (Siege, 2 gestr.)', en: 'SOS-2 (Wins, drop 2 lowest)' },
  SOSOSW: { de: 'SOSOS (Siege / Schweizer)', en: 'SOSOS (Wins / Swiss)' },
  SODOSW: { de: 'SODOS (Siege / Schweizer)', en: 'SODOS (Wins / Swiss)' },
  CUSSW: { de: 'Kumulative Siege (Schweizer)', en: 'Cumulative Wins (Swiss)' },
  RATING: { de: 'Ausgangs-GoR', en: 'Pre-tournament GoR' },
  RANK: { de: 'Spielstärke (Rang)', en: 'Declared Rank' },
  PREV: { de: 'Vorherige Platzierung', en: 'Previous Order' },
  LOTTERY: { de: 'Losentscheid', en: 'Lottery (Random)' },
};

export function criterionLabel(c: Criterion, lang: Lang): string {
  return CRITERION_LABELS[c]?.[lang] ?? c;
}

const CRITERION_SHORT_LABELS: Record<Criterion, { de: string; en: string }> = {
  NONE: { de: '—', en: '—' },
  SCOREX: { de: 'ScoreX', en: 'ScoreX' },
  MMS: { de: 'MMS', en: 'MMS' },
  NBW: { de: 'Siege', en: 'Wins' },
  EGFDC: { de: 'DC', en: 'DC' },
  SOSM: { de: 'SOS', en: 'SOS' },
  SOSMM1: { de: 'SOS-1', en: 'SOS-1' },
  SOSMM2: { de: 'SOS-2', en: 'SOS-2' },
  SOSOSM: { de: 'SOSOS', en: 'SOSOS' },
  SODOSM: { de: 'SODOS', en: 'SODOS' },
  CUSSM: { de: 'CUSS', en: 'CUSS' },
  SOSW: { de: 'SOS', en: 'SOS' },
  SOSWM1: { de: 'SOS-1', en: 'SOS-1' },
  SOSWM2: { de: 'SOS-2', en: 'SOS-2' },
  SOSOSW: { de: 'SOSOS', en: 'SOSOS' },
  SODOSW: { de: 'SODOS', en: 'SODOS' },
  CUSSW: { de: 'CUSS', en: 'CUSS' },
  RATING: { de: 'GoR', en: 'GoR' },
  RANK: { de: 'Rang', en: 'Rank' },
  PREV: { de: 'Vor.', en: 'Prev' },
  LOTTERY: { de: 'Los', en: 'Lot' },
};

export function criterionShortLabel(c: Criterion, lang: Lang): string {
  return CRITERION_SHORT_LABELS[c]?.[lang] ?? c;
}
