import { parseRank, rankToRating } from '../rank.ts';
import type { Player, RegistrationStatus } from '../types.ts';

export interface CsvImportRowError {
  rowNumber: number;
  message: string;
}

export interface CsvImportResult {
  players: Player[];
  errors: CsvImportRowError[];
}

interface ParsedRow {
  lineNumber: number;
  cells: string[];
}

function detectDelimiter(headerLine: string): ',' | ';' {
  let commas = 0;
  let semis = 0;
  let inQ = false;
  for (let i = 0; i < headerLine.length; i++) {
    const ch = headerLine[i]!;
    if (ch === '"') inQ = !inQ;
    else if (!inQ) {
      if (ch === ',') commas++;
      else if (ch === ';') semis++;
    }
  }
  return semis > commas ? ';' : ',';
}

/**
 * Parse a single CSV line with RFC-4180 quote handling.
 * Returns `unclosedQuote: true` if quotes on this line are unbalanced.
 */
function parseSingleLine(
  line: string,
  delim: ',' | ';',
): { cells: string[]; unclosedQuote: boolean } {
  const cells: string[] = [];
  let field = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQ) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQ = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === delim) {
      cells.push(field.trim());
      field = '';
    } else {
      field += ch;
    }
  }
  cells.push(field.trim());
  return { cells, unclosedQuote: inQ };
}

/**
 * Parse player registration CSV (auto-detecting comma vs semicolon delimiter, supporting
 * LF, CRLF, and CR-only line endings as well as valid RFC-4180 multiline quoted fields).
 * If an unclosed quote leaves the RFC-4180 pass open at EOF, falls back to line-by-line
 * parsing from the failing row so the unclosed-quote line is reported and subsequent rows
 * (even those containing quoted fields) are still recovered.
 */
function parseCsvRows(input: string): { rows: ParsedRow[]; parseErrors: CsvImportRowError[] } {
  const cleaned = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!cleaned.trim()) return { rows: [], parseErrors: [] };

  const lines = cleaned.split('\n');
  const firstNonEmpty = lines.find((l) => l.trim() !== '') ?? '';
  const delim = detectDelimiter(firstNonEmpty);

  const rows: ParsedRow[] = [];
  const parseErrors: CsvImportRowError[] = [];

  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let currentLine = 1;
  let rowStartLine = 1;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\n') currentLine++;
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) {
        rows.push({ lineNumber: rowStartLine, cells: row });
      }
      row = [];
      field = '';
      currentLine++;
      rowStartLine = currentLine;
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    // Unclosed quote detected: recover line-by-line starting from rowStartLine so each
    // unclosed row is reported on its own line and subsequent valid rows are preserved.
    for (let li = rowStartLine - 1; li < lines.length; li++) {
      const line = lines[li]!;
      if (line.trim() === '') continue;
      const { cells, unclosedQuote } = parseSingleLine(line, delim);
      if (unclosedQuote) {
        parseErrors.push({
          rowNumber: li + 1,
          message: 'Unclosed quote in CSV row',
        });
        continue;
      }
      if (cells.some((c) => c !== '')) {
        rows.push({ lineNumber: li + 1, cells });
      }
    }
    return { rows, parseErrors };
  }

  row.push(field.trim());
  if (row.some((cell) => cell !== '')) {
    rows.push({ lineNumber: rowStartLine, cells: row });
  }
  return { rows, parseErrors };
}

function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const HEADER_ALIASES: Record<string, string[]> = {
  lastName: ['lastname', 'surname', 'nachname', 'familyname', 'name'],
  firstName: ['firstname', 'givenname', 'vorname'],
  rank: ['rank', 'gorank', 'grade', 'level', 'spielstarke', 'spielstaerke', 'rang'],
  rating: ['rating', 'gor', 'egfrating', 'egdrating'],
  club: ['club', 'verein', 'stadt', 'city'],
  country: ['country', 'land', 'co', 'nat'],
  egdPin: ['egdpin', 'egfpin', 'pin', 'egdid', 'egfid'],
  status: ['status', 'confirmed', 'checkedin', 'anwesend'],
  rounds: ['rounds', 'participatingrounds', 'runden'],
  previousOrder: [
    'seed',
    'setzplatz',
    'setzliste',
    'seedorder',
    'previousorder',
    'prev',
    'startnr',
    'startnummer',
  ],
};

function resolveColumns(headers: string[]): Record<string, number> {
  const normalized = headers.map(normalizeHeader);
  const map: Record<string, number> = {};
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    for (const alias of aliases) {
      const idx = normalized.indexOf(alias);
      if (idx !== -1) {
        map[field] = idx;
        break;
      }
    }
  }
  return map;
}

/**
 * Parse a pre-registration CSV (club registration exports and generic spreadsheets).
 * Imported players default to `status: 'preliminary'` unless explicitly confirmed.
 */
export function importPlayersCsv(
  csvText: string,
  options: { defaultCountry?: string; defaultStatus?: RegistrationStatus; idPrefix?: string } = {},
): CsvImportResult {
  const { rows, parseErrors } = parseCsvRows(csvText);
  if (rows.length < 2) {
    return { players: [], errors: parseErrors };
  }

  const col = resolveColumns(rows[0]!.cells);
  const players: Player[] = [];
  const errors: CsvImportRowError[] = [...parseErrors];
  const defaultCountry = (options.defaultCountry ?? 'DE').toUpperCase();
  const defaultStatus = options.defaultStatus ?? 'preliminary';
  const idPrefix = options.idPrefix ?? 'csv';

  for (let i = 1; i < rows.length; i++) {
    const parsed = rows[i]!;
    const r = parsed.cells;
    const rowNumber = parsed.lineNumber;
    const get = (k: string): string => {
      const idx = col[k];
      return idx !== undefined ? (r[idx] ?? '').trim() : '';
    };

    let lastName = get('lastName');
    let firstName = get('firstName');
    if (!firstName && lastName.includes(',')) {
      const [ln, fn] = lastName.split(',', 2);
      lastName = (ln ?? '').trim();
      firstName = (fn ?? '').trim();
    }
    if (!lastName && !firstName) {
      errors.push({ rowNumber, message: 'Missing player name' });
      continue;
    }

    const rankStr = get('rank');
    let rank: number;
    try {
      rank = parseRank(rankStr);
    } catch {
      errors.push({ rowNumber, message: `Invalid rank "${rankStr}"` });
      continue;
    }

    const ratingStr = get('rating');
    const parsedRating = ratingStr ? Number.parseInt(ratingStr, 10) : Number.NaN;
    const rating = Number.isFinite(parsedRating) ? parsedRating : rankToRating(rank);

    const statusStr = get('status').toLowerCase();
    let status: RegistrationStatus = defaultStatus;
    if (
      statusStr === 'final' ||
      statusStr === 'confirmed' ||
      statusStr === 'yes' ||
      statusStr === 'ja' ||
      statusStr === '1' ||
      statusStr === 'true'
    ) {
      status = 'final';
    } else if (
      statusStr === 'preliminary' ||
      statusStr === 'pre' ||
      statusStr === 'no' ||
      statusStr === 'nein' ||
      statusStr === '0' ||
      statusStr === 'false'
    ) {
      status = 'preliminary';
    }

    const roundsStr = get('rounds');
    let participatingRounds: number[] | undefined;
    if (roundsStr) {
      const parsedRounds = roundsStr
        .split(/[\s,;]+/)
        .map((s) => Number.parseInt(s, 10))
        .filter((n) => Number.isFinite(n) && n >= 1);
      if (parsedRounds.length > 0) participatingRounds = parsedRounds;
    }

    const pinRaw = get('egdPin').replace(/\D/g, '');
    const egdPin = pinRaw.length === 8 ? pinRaw : undefined;

    const seedStr = get('previousOrder');
    let previousOrder: number | undefined;
    if (seedStr) {
      if (!/^\d+$/.test(seedStr)) {
        errors.push({ rowNumber, message: `Invalid seed "${seedStr}"` });
        continue;
      }
      const parsedSeed = Number.parseInt(seedStr, 10);
      if (!Number.isSafeInteger(parsedSeed) || parsedSeed < 1 || parsedSeed > 999_999) {
        errors.push({ rowNumber, message: `Invalid seed "${seedStr}"` });
        continue;
      }
      previousOrder = parsedSeed;
    }

    players.push({
      id: `${idPrefix}-${i}`,
      lastName,
      firstName,
      rank,
      rating,
      country: (get('country') || defaultCountry).toUpperCase().slice(0, 2),
      club: get('club'),
      egdPin,
      status,
      participatingRounds,
      previousOrder,
    });
  }

  return { players, errors };
}
