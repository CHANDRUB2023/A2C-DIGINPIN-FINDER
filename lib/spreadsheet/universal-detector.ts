import {
  normalizeHeaderLabel,
  validateWorksheetSchema,
  type SchemaValidationResult,
} from './schema-validator';

export type SheetDetectionMode =
  | 'A2C_DISTRICT'
  | 'GENERAL_AUTO'
  | 'MANUAL_MAPPING_REQUIRED';

export interface ColumnOption {
  index: number;
  letter: string;
  header: string;
}

export interface ManualColumnMapping {
  headerRowIndex: number;
  nameCol: number;
  addressCol?: number;
  pincodeCol?: number;
  linkCol?: number;
  latCol?: number;
  lonCol?: number;
  digipinCol?: number;
  createMissingOutputCols?: boolean;
}

export interface UniversalSheetAnalysis {
  worksheet: string;
  mode: SheetDetectionMode;
  a2cSchema?: SchemaValidationResult;
  headerRowIndex: number;
  columns: ColumnOption[];
  suggestedMapping: ManualColumnMapping;
  missingOutputColumns: ('lat' | 'lon' | 'digipin' | 'link')[];
  warnings: string[];
}

function colLetter(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  }
  return s;
}

const NAME_HEADERS = new Set([
  'NAME OF THE VENUE',
  'PLACE NAME',
  'VENUE NAME',
  'VENUE',
  'NAME',
  'LOCATION NAME',
  'BUSINESS NAME',
  'FACILITY NAME',
  'FACILITY',
  'SITE NAME',
  'TITLE',
]);

const ADDRESS_HEADERS = new Set([
  'FULL ADDRESS',
  'ADDRESS',
  'STREET ADDRESS',
  'STREET',
  'LOCATION ADDRESS',
  'PLACE ADDRESS',
  'CITY',
  'DISTRICT',
  'STATE',
  'LOCALITY',
  'AREA',
]);

const PINCODE_HEADERS = new Set(['PINCODE', 'PIN CODE', 'POSTAL CODE', 'ZIP', 'ZIP CODE']);

const LINK_HEADERS = new Set([
  'GOOGLE MAPS LINK',
  'MAPS LINK',
  'MAPS URL',
  'GOOGLE MAPS URL',
  'MAP LINK',
  'MAP URL',
  'LOCATION',
  'URL',
  'LINK',
  'GOOGLE PLACE ID',
  'PLACE ID',
]);

const LAT_HEADERS = new Set(['LATITUDE', 'LATIITUDE', 'LAT']);
const LON_HEADERS = new Set(['LONGITUDE', 'LONGTITUDE', 'LONG', 'LNG']);
const DIGIPIN_HEADERS = new Set(['DIGIPIN', 'DIGI PIN', 'DIGI-PIN', 'DIGITAL PIN']);

function scoreHeaderRow(row: string[]): number {
  let score = 0;
  for (const cell of row) {
    const norm = normalizeHeaderLabel(cell);
    if (!norm) continue;
    if (NAME_HEADERS.has(norm)) score += 3;
    else if (ADDRESS_HEADERS.has(norm)) score += 2;
    else if (LINK_HEADERS.has(norm)) score += 2;
    else if (LAT_HEADERS.has(norm) || LON_HEADERS.has(norm) || DIGIPIN_HEADERS.has(norm)) score += 3;
    else if (PINCODE_HEADERS.has(norm)) score += 1;
  }
  return score;
}

export function analyzeWorksheetUniversally(
  worksheet: string,
  values: string[][]
): UniversalSheetAnalysis {
  const warnings: string[] = [];

  // 1. Try canonical / partial A2C 29-group district detection first
  const a2cSchema = validateWorksheetSchema(worksheet, values);
  if (a2cSchema.compatibility !== 'UNSUPPORTED FORMAT' && a2cSchema.mappedGroups.length > 0) {
    const venue = a2cSchema.mappedGroups[0];
    return {
      worksheet,
      mode: 'A2C_DISTRICT',
      a2cSchema,
      headerRowIndex: a2cSchema.headerRow - 1,
      columns: [],
      suggestedMapping: {
        headerRowIndex: a2cSchema.headerRow - 1,
        nameCol: venue.name,
        addressCol: venue.address,
        pincodeCol: venue.pin,
        linkCol: venue.link,
        latCol: venue.latCol,
        lonCol: venue.lonCol,
        digipinCol: venue.target,
      },
      missingOutputColumns: [],
      warnings:
        a2cSchema.compatibility === 'EXACT MATCH'
          ? []
          : [
              `Schema is ${a2cSchema.compatibility} (${a2cSchema.mappedGroups.length} of 29 groups mapped safely; ${a2cSchema.mismatches.length} mismatch alert(s)).`,
            ],
    };
  }

  // 2. Dynamic general table header detection (any column count, order, or header row)
  let bestRowIdx = 0;
  let bestScore = -1;
  for (let i = 0; i < Math.min(values.length, 25); i++) {
    const row = values[i] || [];
    const s = scoreHeaderRow(row);
    if (s > bestScore) {
      bestScore = s;
      bestRowIdx = i;
    }
  }

  const headerRow = values[bestRowIdx] || [];
  const maxCols = Math.max(
    headerRow.length,
    ...values.slice(bestRowIdx + 1, bestRowIdx + 10).map((r) => (r ? r.length : 0))
  );

  const columns: ColumnOption[] = [];
  for (let c = 0; c < maxCols; c++) {
    const raw = String(headerRow[c] ?? '').trim();
    columns.push({
      index: c,
      letter: colLetter(c),
      header: raw || `Column ${colLetter(c)}`,
    });
  }

  const findFirst = (set: Set<string>): number | undefined => {
    for (let c = 0; c < headerRow.length; c++) {
      if (set.has(normalizeHeaderLabel(headerRow[c]))) return c;
    }
    return undefined;
  };

  const nameCol = findFirst(NAME_HEADERS);
  const addressCol = findFirst(ADDRESS_HEADERS);
  const pincodeCol = findFirst(PINCODE_HEADERS);
  const linkCol = findFirst(LINK_HEADERS);
  const latCol = findFirst(LAT_HEADERS);
  const lonCol = findFirst(LON_HEADERS);
  const digipinCol = findFirst(DIGIPIN_HEADERS);

  const missingOutputColumns: ('lat' | 'lon' | 'digipin' | 'link')[] = [];
  if (latCol === undefined) missingOutputColumns.push('lat');
  if (lonCol === undefined) missingOutputColumns.push('lon');
  if (digipinCol === undefined) missingOutputColumns.push('digipin');
  if (linkCol === undefined) missingOutputColumns.push('link');

  const suggestedMapping: ManualColumnMapping = {
    headerRowIndex: bestRowIdx,
    nameCol: nameCol ?? 0,
    addressCol,
    pincodeCol,
    linkCol,
    latCol,
    lonCol,
    digipinCol,
    createMissingOutputCols: missingOutputColumns.length > 0,
  };

  const hasIdentitySource = nameCol !== undefined || addressCol !== undefined || linkCol !== undefined;
  const hasAllCoreOutputs = latCol !== undefined && lonCol !== undefined && digipinCol !== undefined;

  if (hasIdentitySource && hasAllCoreOutputs && nameCol !== undefined) {
    warnings.push(
      `General location table detected (header row ${bestRowIdx + 1}, ${maxCols} columns).`
    );
    return {
      worksheet,
      mode: 'GENERAL_AUTO',
      a2cSchema,
      headerRowIndex: bestRowIdx,
      columns,
      suggestedMapping,
      missingOutputColumns,
      warnings,
    };
  }

  warnings.push(
    nameCol === undefined
      ? 'Could not uniquely identify Place Name column automatically. Please confirm column mapping.'
      : `Detected Place Name column (${colLetter(nameCol)}), but one or more output columns (Latitude, Longitude, DIGIPIN) are missing. Confirm mapping or approve creating missing output columns.`
  );

  return {
    worksheet,
    mode: 'MANUAL_MAPPING_REQUIRED',
    a2cSchema,
    headerRowIndex: bestRowIdx,
    columns,
    suggestedMapping,
    missingOutputColumns,
    warnings,
  };
}
