/**
 * Strict 29-group district spreadsheet scanner, job builder, response validator,
 * and audit summarizer. Maps all 3 destination cells per group: Latitude, Longitude, DIGIPIN.
 */

import type {
  LinkVerificationStatus,
  PlaceJob,
  Reference,
  Result,
  VerificationEvidence,
} from '@/lib/geocoding/strict-place';
import {
  validateWorksheetSchema,
  type SchemaValidationResult,
} from './schema-validator';
import type { ManualColumnMapping } from './universal-detector';

export type CellStatus =
  | 'PENDING'
  | 'VERIFIED'
  | 'APPLIED'
  | 'EXISTING_UNVALIDATED'
  | 'EXISTING_INVALID'
  | 'EXISTING_FORMULA'
  | 'MISSING_LOCATION'
  | 'REVIEW_REQUIRED'
  | 'RETRY_PENDING'
  | 'FAILED'
  | 'NOT_FOUND';

export interface GroupLayout {
  category: string;
  name: number;
  address?: number;
  link: number;
  pin?: number;
  latCol: number;
  lonCol: number;
  target: number;
}

export interface SheetLayout {
  headerRow: number;
  dataStart: number;
  groups: GroupLayout[];
}

export interface SheetEntry {
  id: string;
  sheet: string;
  row: number;
  column: number;
  latCol: number;
  lonCol: number;
  latA1: string;
  lonA1: string;
  linkA1: string;
  a1: string;
  category: string;
  placeName: string;
  address: string;
  placeId: string;
  verifiedPlaceId?: string;
  lookupKey?: string;
  expectedText: string;
  pincode?: string;
  lat?: number;
  lon?: number;
  verifiedName?: string;
  verifiedLat?: number;
  verifiedLon?: number;
  digipin?: string;
  existingDigipin?: string;
  originalLink: string;
  urlQueryText?: string;
  verifiedMapsUrl?: string;
  linkStatus?: LinkVerificationStatus;
  linkReason?: string;
  linkHasFormula?: boolean;
  needsLat: boolean;
  needsLon: boolean;
  needsDigipin: boolean;
  needsLink: boolean;
  status: CellStatus;
  reason: string;
  evidence?: VerificationEvidence;
  attempts: number;
  fingerprint: string;
}

export interface SheetScanPlan {
  sheet: string;
  layout: SheetLayout;
  schemaValidation?: SchemaValidationResult;
  manifest?: ManifestEntry[];
  newHeaderCells?: Record<string, string>;
  entries: SheetEntry[];
  orphanRows: number[];
  blankRows: number[];
}

export interface ManifestEntry {
  workbookId: string;
  worksheetId: string;
  row: number;
  category: string;
  nameCell: string;
  addressCell: string;
  mapsUrlCell: string;
  placeId: string;
  latCell: string;
  lonCell: string;
  digipinCell: string;
  originalLat: string;
  originalLon: string;
  originalDigipin: string;
  mappingStatus: 'MAPPED_SAFELY' | 'HEADER_MISMATCH' | 'UNSUPPORTED_MAPPING';
}

export type QualityAuditStatus =
  | 'VERIFIED'
  | 'ALREADY_FILLED'
  | 'DUPLICATE_REUSED'
  | 'MISSING_INPUT'
  | 'INVALID_PLACE_ID'
  | 'LOCATION_MISMATCH'
  | 'AMBIGUOUS_LOCATION'
  | 'EXISTING_VALUE_CONFLICT'
  | 'HEADER_MISMATCH'
  | 'UNSUPPORTED_MAPPING'
  | 'API_ERROR';

export interface IntegrityCheckItem {
  check: string;
  passed: boolean;
  details: string;
}

export interface IntegrityAuditReport {
  passed: boolean;
  timestamp: string;
  totalManifestEntries: number;
  totalAccountedEntries: number;
  checks: IntegrityCheckItem[];
}

export interface SheetSummary {
  total: number;
  totalTargetCells: number;
  accounted: number;
  unaccounted: number;
  uniquePendingPlaceIds: number;
  uniqueEligiblePlaceIds: number;
  eligibleLocations: number;
  statuses: Record<CellStatus, number>;
}

export interface ResolveResponseBody {
  uniquePlaceIds: number;
  references: number;
  results: Result[];
}

const CATEGORIES = [
  'BUSSTAND',
  'TEMPLE',
  'CHURCH',
  'MOSQUE',
  'JAIN TEMPLE',
  'SHIK SINGH SHABA',
  'BUDDIST TEMPLE',
  'HOTEL',
  'LODGE',
  'SERVICE APTMT',
  'RESORT',
  'VEG NAME WITH LOCATION',
  'NON VEG NAME WITH LOCATION',
  'RESTO BARS',
  'CAFE',
  'COFFEE SHOP',
  'DEPARTMENT KIRANA STORE',
  'JEWELLERY SHOP',
  'MALL',
  'CLOTH STORES',
  'GIFT SHOP',
  'SALON',
  'PETROL BUNK',
  'EV STATION',
  'MEDICAL SHOP',
  'NAME',
  'POLICE STATION',
  'FIRE STATION',
];

const EMPTY_MARKERS = new Set(['', 'NA', 'N/A', 'NONE', 'NIL', '-', 'NOT AVAILABLE', 'NO']);
const DIGIPIN_CODE_RE = /^[23456789CJKLMPFT]{4}-[23456789CJKLMPFT]{4}-[23456789CJKLMPFT]{2}$/;
const DIGIPIN_RAW_RE = /^[23456789CJKLMPFT]{10}$/;

const clean = (v: unknown): string => String(v == null ? '' : v).trim();
const label = (v: unknown): string => clean(v).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
const present = (v: unknown): boolean => !EMPTY_MARKERS.has(clean(v).toUpperCase());
const cellAt = (rows: string[][], r: number, c: number): string =>
  rows[r] && rows[r][c] != null ? rows[r][c] : '';

export const isValidDigipinCode = (v: string): boolean => DIGIPIN_CODE_RE.test(clean(v));
export const isValidRawDigipin = (v: string): boolean => DIGIPIN_RAW_RE.test(clean(v).replace(/-/g, ''));

export function colIndexToLetter(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  }
  return s;
}

export function extractPlaceId(v: string, formula: string): string {
  const text = `${clean(v)} ${clean(formula)}`;
  const m = text.match(/(?:place_id(?::|%3A|=)|query_place_id=|\/places\/)([A-Za-z0-9_-]{10,255})(?![A-Za-z0-9_-])/i);
  if (m) return m[1];
  const cv = clean(v);
  return /^ChI[A-Za-z0-9_-]{7,252}$/.test(cv) ? cv : '';
}

export function extractMapsQueryFromUrl(rawUrl: string): string {
  const u = clean(rawUrl);
  if (!u) return '';
  try {
    const parsed = new URL(u);
    const q = parsed.searchParams.get('query') || parsed.searchParams.get('q') || '';
    if (q && !/^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(q.trim()) && !/^place_id:/i.test(q.trim())) {
      return decodeURIComponent(q.replace(/\+/g, ' ')).trim();
    }
    const placeMatch = parsed.pathname.match(/\/maps\/place\/([^/@]+)/i);
    if (placeMatch && placeMatch[1]) {
      return decodeURIComponent(placeMatch[1].replace(/\+/g, ' ')).trim();
    }
  } catch {
    // Ignore malformed URL
  }
  return '';
}

function uniqueHeader(row: string[], name: string): number {
  const found: number[] = [];
  row.forEach((v, i) => {
    if (label(v) === name) found.push(i);
  });
  if (found.length !== 1) {
    throw new Error(`Expected exactly one ${name} header; found ${found.length}`);
  }
  return found[0];
}

export function detectDistrictLayout(values: string[][]): SheetLayout {
  const candidates: number[] = [];
  for (let i = 0; i < Math.min(values.length, 12); i++) {
    if ((values[i] || []).some((v) => label(v) === 'NAME OF THE VENUE')) {
      candidates.push(i);
    }
  }
  if (candidates.length !== 1) {
    throw new Error('Venue header not uniquely detected');
  }

  const top = candidates[0];
  const h = values[top];
  const target = uniqueHeader(h, 'DIGIPIN');
  const venue: GroupLayout = {
    category: 'VENUE',
    name: uniqueHeader(h, 'NAME OF THE VENUE'),
    address: uniqueHeader(h, 'ADDRESS'),
    link: uniqueHeader(h, 'LOCATION'),
    pin: uniqueHeader(h, 'PINCODE'),
    latCol: target - 2,
    lonCol: target - 1,
    target,
  };

  if (
    !['LATITUDE', 'LATIITUDE'].includes(label(h[venue.latCol])) ||
    !['LONGITUDE', 'LONGTITUDE'].includes(label(h[venue.lonCol]))
  ) {
    throw new Error('Venue coordinates not adjacent to DIGIPIN');
  }

  const subRows: number[] = [];
  for (let i = top + 1; i < Math.min(top + 7, values.length); i++) {
    if ((values[i] || []).filter((v) => label(v) === 'DIGIPIN').length === 28) {
      subRows.push(i);
    }
  }
  if (subRows.length !== 1) {
    throw new Error('Expected 28 facility DIGIPIN headers on a single detail-header row');
  }

  const sub = subRows[0];
  const row = values[sub];
  const groups: GroupLayout[] = [venue];
  const seen = new Set<string>();

  row.forEach((v, i) => {
    if (label(v) !== 'DIGIPIN') return;
    if (
      !['LATITUDE', 'LATIITUDE'].includes(label(row[i - 2])) ||
      !['LONGITUDE', 'LONGTITUDE'].includes(label(row[i - 1])) ||
      label(row[i - 4]) !== 'LOCATION' ||
      !['KM', 'KMS'].includes(label(row[i - 3]))
    ) {
      throw new Error(`Unexpected facility header layout near ${colIndexToLetter(i)}`);
    }
    let name = i - 5;
    if (label(row[name]) === 'SALON TYPE') name--;
    const category = label(row[name]);
    if (!CATEGORIES.includes(category) || seen.has(category)) {
      throw new Error(`Unexpected/duplicate facility header ${category} at ${colIndexToLetter(i)}`);
    }
    if (category === 'NAME' && label(row[name - 1]) !== 'HOSPITAL TYPE') {
      throw new Error('Hospital name header is ambiguous');
    }
    seen.add(category);
    groups.push({
      category: category === 'NAME' ? 'HOSPITAL' : category,
      name,
      link: i - 4,
      latCol: i - 2,
      lonCol: i - 1,
      target: i,
    });
  });

  if (groups.length !== 29 || seen.size !== 28 || new Set(groups.map((g) => g.target)).size !== 29) {
    throw new Error('29 unique DIGIPIN columns required');
  }

  return { headerRow: top + 1, dataStart: sub + 1, groups };
}

export function scanDistrictSheet(
  sheet: string,
  values: string[][],
  formulas: string[][] = [],
  options: { allowTextSearchFallback?: boolean; allowPartialSchema?: boolean; workbookId?: string } = {}
): SheetScanPlan {
  const schemaValidation = validateWorksheetSchema(sheet, values);
  let layout: SheetLayout;
  if (options.allowPartialSchema && schemaValidation.mappedGroups.length > 0) {
    layout = {
      headerRow: schemaValidation.headerRow,
      dataStart: schemaValidation.dataStart,
      groups: schemaValidation.mappedGroups.map((mg) => ({
        category: mg.category,
        name: mg.name,
        address: mg.address,
        link: mg.link,
        pin: mg.pin,
        latCol: mg.latCol,
        lonCol: mg.lonCol,
        target: mg.target,
      })),
    };
  } else {
    layout = detectDistrictLayout(values);
  }
  const entries: SheetEntry[] = [];
  const manifest: ManifestEntry[] = [];
  const orphanRows: number[] = [];
  const blankRows: number[] = [];
  const workbookId = options.workbookId || 'workbook';

  for (let r = layout.dataStart; r < values.length; r++) {
    const row = values[r] || [];
    const frow = formulas[r] || [];
    if (!row.some((v) => clean(v) !== '') && !frow.some((v) => clean(v) !== '')) {
      blankRows.push(r + 1);
      continue;
    }

    const orphan = !present(cellAt(values, r, layout.groups[0].name));
    if (orphan) orphanRows.push(r + 1);

    for (const g of layout.groups) {
      const name = clean(cellAt(values, r, g.name));
      const address = g.address === undefined ? '' : clean(cellAt(values, r, g.address));
      const link = clean(cellAt(values, r, g.link));
      const linkFormula = clean(cellAt(formulas, r, g.link));
      const existing = clean(cellAt(values, r, g.target));
      const targetFormula = clean(cellAt(formulas, r, g.target));
      const latStr = clean(cellAt(values, r, g.latCol));
      const latFormula = clean(cellAt(formulas, r, g.latCol));
      const lonStr = clean(cellAt(values, r, g.lonCol));
      const lonFormula = clean(cellAt(formulas, r, g.lonCol));
      const expectedText = [name, address].filter(present).join(', ');
      const explicitPin = g.pin === undefined ? '' : clean(cellAt(values, r, g.pin));
      const pins = [...new Set(expectedText.match(/\b\d{6}\b/g) || [])];
      const pincode = /^\d{6}$/.test(explicitPin)
        ? explicitPin
        : pins.length === 1
          ? pins[0]
          : undefined;
      const pid = extractPlaceId(link, linkFormula);
      const latA1 = colIndexToLetter(g.latCol) + (r + 1);
      const lonA1 = colIndexToLetter(g.lonCol) + (r + 1);
      const linkA1 = colIndexToLetter(g.link) + (r + 1);
      const a1 = colIndexToLetter(g.target) + (r + 1);
      const id = `${sheet}!${a1}`;
      const linkHasFormula = linkFormula.trim().startsWith('=');
      const originalLink = link || (linkFormula && !linkHasFormula ? linkFormula.trim() : '');
      const urlQueryText = extractMapsQueryFromUrl(originalLink);

      const fingerprint = JSON.stringify([
        g.category,
        name,
        address,
        link,
        linkFormula,
        explicitPin,
        latStr,
        latFormula,
        lonStr,
        lonFormula,
        existing,
        targetFormula,
      ]);

      const hasAnyFormula = Boolean(targetFormula || latFormula || lonFormula);
      const hasLat = latStr !== '';
      const hasLon = lonStr !== '';
      const hasPin = existing !== '';
      const coordsValid =
        hasLat &&
        hasLon &&
        Number.isFinite(Number(latStr)) &&
        Number.isFinite(Number(lonStr));

      let status: CellStatus = 'PENDING';
      let reason = '';
      let needsLat = !hasLat;
      let needsLon = !hasLon;
      let needsDigipin = !hasPin;
      let lookupKey: string | undefined;

      if (hasAnyFormula) {
        status = 'EXISTING_FORMULA';
        reason = 'Target Lat/Lon/DIGIPIN contains a formula; preserved';
        needsLat = false;
        needsLon = false;
        needsDigipin = false;
      } else if (hasLat && hasLon && hasPin) {
        status = coordsValid && isValidRawDigipin(existing) ? 'EXISTING_UNVALIDATED' : 'EXISTING_INVALID';
        reason = 'Existing Lat/Lon/DIGIPIN preserved; no overwrite';
        needsLat = false;
        needsLon = false;
        needsDigipin = false;
      } else if (!hasLat && !hasLon && hasPin && !isValidRawDigipin(existing)) {
        status = 'EXISTING_INVALID';
        reason = 'Existing DIGIPIN format is invalid; manual review';
        needsLat = false;
        needsLon = false;
        needsDigipin = false;
      } else if (hasPin && !hasLat && !hasLon && ![name, address, link, linkFormula].some(present)) {
        status = isValidRawDigipin(existing) ? 'EXISTING_UNVALIDATED' : 'EXISTING_INVALID';
        reason = 'Existing target preserved; no independent location validation';
        needsLat = false;
        needsLon = false;
        needsDigipin = false;
      } else if (orphan) {
        status = 'REVIEW_REQUIRED';
        reason = 'Row has data but no venue name';
      } else if (![name, address, link, linkFormula, latStr, lonStr].some(present)) {
        status = 'MISSING_LOCATION';
        reason = 'No source location in this group';
      } else if (hasLat !== hasLon || (hasLat && !coordsValid)) {
        status = 'REVIEW_REQUIRED';
        reason = 'Incomplete or invalid source coordinates';
      } else if (!pid && !expectedText) {
        status = 'REVIEW_REQUIRED';
        reason = 'Missing usable Place ID or source name';
      } else if (!pid && expectedText) {
        if (options.allowTextSearchFallback) {
          lookupKey = `TEXT:${expectedText.toLowerCase()}`;
          status = 'PENDING';
          reason = originalLink
            ? 'Maps link lacks Place ID (e.g. search/shortened URL); queued for Place Name + Address verification'
            : 'Missing Maps link; queued for Place Name + Address verification';
        } else {
          status = 'REVIEW_REQUIRED';
          reason = 'Missing usable Place ID or source name';
        }
      } else if (pins.length > 1 || (pincode && pins.length > 0 && !pins.includes(pincode))) {
        status = 'REVIEW_REQUIRED';
        reason = 'Conflicting or multiple source pincodes';
      }

      entries.push({
        id,
        sheet,
        row: r + 1,
        column: g.target + 1,
        latCol: g.latCol + 1,
        lonCol: g.lonCol + 1,
        latA1,
        lonA1,
        linkA1,
        a1,
        category: g.category,
        placeName: name,
        address,
        placeId: pid,
        ...(lookupKey ? { lookupKey } : {}),
        expectedText,
        pincode,
        ...(coordsValid ? { lat: Number(latStr), lon: Number(lonStr) } : {}),
        ...(hasPin ? { existingDigipin: existing } : {}),
        originalLink,
        ...(urlQueryText ? { urlQueryText } : {}),
        linkHasFormula,
        needsLat,
        needsLon,
        needsDigipin,
        needsLink: !originalLink && !linkHasFormula,
        status,
        reason,
        attempts: 0,
        fingerprint,
      });

      manifest.push({
        workbookId,
        worksheetId: sheet,
        row: r + 1,
        category: g.category,
        nameCell: colIndexToLetter(g.name) + (r + 1),
        addressCell: g.address !== undefined ? colIndexToLetter(g.address) + (r + 1) : '',
        mapsUrlCell: colIndexToLetter(g.link) + (r + 1),
        placeId: pid,
        latCell: latA1,
        lonCell: lonA1,
        digipinCell: a1,
        originalLat: latStr,
        originalLon: lonStr,
        originalDigipin: existing,
        mappingStatus: 'MAPPED_SAFELY',
      });
    }
  }

  return { sheet, layout, schemaValidation, manifest, entries, orphanRows, blankRows };
}

export function scanWithManualMapping(
  sheet: string,
  values: string[][],
  formulas: string[][] = [],
  mapping: ManualColumnMapping,
  options: { workbookId?: string } = {}
): SheetScanPlan {
  const maxExistingCol = values.reduce((m, r) => Math.max(m, r ? r.length : 0), 0);
  let nextCol = maxExistingCol;
  const newHeaderCells: Record<string, string> = {};
  const headerRowNum = mapping.headerRowIndex + 1;

  const allocCol = (explicit: number | undefined, title: string): number => {
    if (explicit !== undefined) return explicit;
    if (!mapping.createMissingOutputCols) {
      throw new Error(`Missing ${title} destination column; enable column creation or select a column.`);
    }
    const idx = nextCol++;
    newHeaderCells[colIndexToLetter(idx) + headerRowNum] = title;
    return idx;
  };

  const latCol = allocCol(mapping.latCol, 'Latitude');
  const lonCol = allocCol(mapping.lonCol, 'Longitude');
  const digipinCol = allocCol(mapping.digipinCol, 'DIGIPIN');
  const linkCol = mapping.linkCol !== undefined ? mapping.linkCol : mapping.createMissingOutputCols ? allocCol(undefined, 'Google Maps Link') : -1;

  const layout: SheetLayout = {
    headerRow: headerRowNum,
    dataStart: mapping.headerRowIndex + 1,
    groups: [
      {
        category: 'VENUE',
        name: mapping.nameCol,
        address: mapping.addressCol,
        link: linkCol,
        pin: mapping.pincodeCol,
        latCol,
        lonCol,
        target: digipinCol,
      },
    ],
  };

  const entries: SheetEntry[] = [];
  const manifest: ManifestEntry[] = [];
  const orphanRows: number[] = [];
  const blankRows: number[] = [];
  const workbookId = options.workbookId || 'workbook';

  for (let r = layout.dataStart; r < values.length; r++) {
    const row = values[r] || [];
    const frow = formulas[r] || [];
    if (!row.some((v) => clean(v) !== '') && !frow.some((v) => clean(v) !== '')) {
      blankRows.push(r + 1);
      continue;
    }

    const name = clean(cellAt(values, r, mapping.nameCol));
    const address = mapping.addressCol !== undefined ? clean(cellAt(values, r, mapping.addressCol)) : '';
    const link = linkCol >= 0 ? clean(cellAt(values, r, linkCol)) : '';
    const linkFormula = linkCol >= 0 ? clean(cellAt(formulas, r, linkCol)) : '';
    const existing = clean(cellAt(values, r, digipinCol));
    const targetFormula = clean(cellAt(formulas, r, digipinCol));
    const latStr = clean(cellAt(values, r, latCol));
    const latFormula = clean(cellAt(formulas, r, latCol));
    const lonStr = clean(cellAt(values, r, lonCol));
    const lonFormula = clean(cellAt(formulas, r, lonCol));
    const explicitPin = mapping.pincodeCol !== undefined ? clean(cellAt(values, r, mapping.pincodeCol)) : '';

    const expectedText = [name, address, explicitPin].filter(present).join(', ');
    const pins = [...new Set(expectedText.match(/\b\d{6}\b/g) || [])];
    const pincode = /^\d{6}$/.test(explicitPin)
      ? explicitPin
      : pins.length === 1
        ? pins[0]
        : undefined;
    const pid = extractPlaceId(link, linkFormula);
    const latA1 = colIndexToLetter(latCol) + (r + 1);
    const lonA1 = colIndexToLetter(lonCol) + (r + 1);
    const linkA1 = linkCol >= 0 ? colIndexToLetter(linkCol) + (r + 1) : '';
    const a1 = colIndexToLetter(digipinCol) + (r + 1);
    const id = `${sheet}!${a1}`;
    const linkHasFormula = linkFormula.trim().startsWith('=');
    const originalLink = link || (linkFormula && !linkHasFormula ? linkFormula.trim() : '');
    const urlQueryText = extractMapsQueryFromUrl(originalLink);

    const fingerprint = JSON.stringify([
      'VENUE',
      name,
      address,
      link,
      linkFormula,
      explicitPin,
      latStr,
      latFormula,
      lonStr,
      lonFormula,
      existing,
      targetFormula,
    ]);

    const hasAnyFormula = Boolean(targetFormula || latFormula || lonFormula);
    const hasLat = latStr !== '';
    const hasLon = lonStr !== '';
    const hasPin = existing !== '';
    const coordsValid =
      hasLat &&
      hasLon &&
      Number.isFinite(Number(latStr)) &&
      Number.isFinite(Number(lonStr));

    let status: CellStatus = 'PENDING';
    let reason = '';
    let needsLat = !hasLat;
    let needsLon = !hasLon;
    let needsDigipin = !hasPin;
    let lookupKey: string | undefined;

    if (hasAnyFormula) {
      status = 'EXISTING_FORMULA';
      reason = 'Target Lat/Lon/DIGIPIN contains a formula; preserved';
      needsLat = false;
      needsLon = false;
      needsDigipin = false;
    } else if (hasLat && hasLon && hasPin) {
      status = coordsValid && isValidRawDigipin(existing) ? 'EXISTING_UNVALIDATED' : 'EXISTING_INVALID';
      reason = 'Existing Lat/Lon/DIGIPIN preserved; no overwrite';
      needsLat = false;
      needsLon = false;
      needsDigipin = false;
    } else if (!hasLat && !hasLon && hasPin && !isValidRawDigipin(existing)) {
      status = 'EXISTING_INVALID';
      reason = 'Existing DIGIPIN format is invalid; manual review';
      needsLat = false;
      needsLon = false;
      needsDigipin = false;
    } else if (![name, address, link, linkFormula, latStr, lonStr].some(present)) {
      status = 'MISSING_LOCATION';
      reason = 'No source location in this row';
    } else if (hasLat !== hasLon || (hasLat && !coordsValid)) {
      status = 'REVIEW_REQUIRED';
      reason = 'Incomplete or invalid source coordinates';
    } else if (!pid && !expectedText) {
      status = 'REVIEW_REQUIRED';
      reason = 'Missing usable Place ID or source name';
    } else if (!pid && expectedText) {
      lookupKey = `TEXT:${expectedText.toLowerCase()}`;
      status = 'PENDING';
      reason = 'Queued for Place Name + Address verification';
    } else if (pins.length > 1 || (pincode && pins.length > 0 && !pins.includes(pincode))) {
      status = 'REVIEW_REQUIRED';
      reason = 'Conflicting or multiple source pincodes';
    }

    entries.push({
      id,
      sheet,
      row: r + 1,
      column: digipinCol + 1,
      latCol: latCol + 1,
      lonCol: lonCol + 1,
      latA1,
      lonA1,
      linkA1,
      a1,
      category: 'VENUE',
      placeName: name,
      address,
      placeId: pid,
      ...(lookupKey ? { lookupKey } : {}),
      expectedText,
      pincode,
      ...(coordsValid ? { lat: Number(latStr), lon: Number(lonStr) } : {}),
      ...(hasPin ? { existingDigipin: existing } : {}),
      originalLink,
      ...(urlQueryText ? { urlQueryText } : {}),
      linkHasFormula,
      needsLat,
      needsLon,
      needsDigipin,
      needsLink: linkCol >= 0 && !originalLink && !linkHasFormula,
      status,
      reason,
      attempts: 0,
      fingerprint,
    });

    manifest.push({
      workbookId,
      worksheetId: sheet,
      row: r + 1,
      category: 'VENUE',
      nameCell: colIndexToLetter(mapping.nameCol) + (r + 1),
      addressCell: mapping.addressCol !== undefined ? colIndexToLetter(mapping.addressCol) + (r + 1) : '',
      mapsUrlCell: linkA1,
      placeId: pid,
      latCell: latA1,
      lonCell: lonA1,
      digipinCell: a1,
      originalLat: latStr,
      originalLon: lonStr,
      originalDigipin: existing,
      mappingStatus: 'MAPPED_SAFELY',
    });
  }

  return {
    sheet,
    layout,
    schemaValidation: validateWorksheetSchema(sheet, values),
    manifest,
    ...(Object.keys(newHeaderCells).length > 0 ? { newHeaderCells } : {}),
    entries,
    orphanRows,
    blankRows,
  };
}

export function buildPlaceJobs(
  entries: SheetEntry[],
  statuses: CellStatus[] = ['PENDING', 'RETRY_PENDING']
): PlaceJob[] {
  const allowed = new Set(statuses);
  const byKey = new Map<string, PlaceJob>();

  for (const e of entries) {
    if (!allowed.has(e.status)) continue;
    const key = e.placeId || e.lookupKey;
    if (!key) continue;

    let job = byKey.get(key);
    if (!job) {
      job = e.placeId ? { placeId: e.placeId, refs: [] } : { lookupKey: key, refs: [] };
      byKey.set(key, job);
    }
    const ref: Reference = {
      id: e.id,
      expectedText: e.expectedText,
      ...(e.placeName ? { placeName: e.placeName } : {}),
      ...(e.address ? { address: e.address } : {}),
      ...(e.pincode ? { pincode: e.pincode } : {}),
      ...(e.lat !== undefined && e.lon !== undefined ? { lat: e.lat, lon: e.lon } : {}),
      ...(e.originalLink ? { originalUrl: e.originalLink } : {}),
      ...(e.urlQueryText ? { urlQueryText: e.urlQueryText } : {}),
    };
    job.refs.push(ref);
  }
  return [...byKey.values()];
}

export function checkResolveResponse(batch: PlaceJob[], body: unknown): Result[] {
  const expected = new Map<string, string>();
  for (const job of batch) {
    for (const ref of job.refs) {
      if (expected.has(ref.id)) throw new Error('Duplicate requested cell');
      expected.set(ref.id, job.placeId || job.lookupKey || '');
    }
  }

  const parsed = body as Partial<ResolveResponseBody> | null;
  if (
    !parsed ||
    !Array.isArray(parsed.results) ||
    parsed.references !== expected.size ||
    parsed.uniquePlaceIds !== batch.length ||
    parsed.results.length !== expected.size
  ) {
    throw new Error('Incomplete API response; no cells from batch may be written');
  }

  const seen = new Set<string>();
  for (const r of parsed.results) {
    const exp = expected.get(r?.id);
    if (
      !r ||
      exp === undefined ||
      (r.placeId !== exp && r.originalPlaceId !== exp && r.lookupKey !== exp) ||
      seen.has(r.id) ||
      !['VERIFIED', 'REVIEW_REQUIRED', 'NOT_FOUND', 'RETRY_PENDING', 'FAILED'].includes(r.status)
    ) {
      throw new Error('Mismatched API response; no cells from batch may be written');
    }
    if (r.status === 'VERIFIED') {
      if (!r.digipin || !isValidDigipinCode(r.digipin)) {
        throw new Error('Invalid verified DIGIPIN in response');
      }
      if (
        (r.lat !== undefined && !Number.isFinite(r.lat)) ||
        (r.lon !== undefined && !Number.isFinite(r.lon))
      ) {
        throw new Error('Invalid verified coordinates in response');
      }
    } else if (r.digipin || r.lat !== undefined || r.lon !== undefined) {
      throw new Error('Unverified response must not contain coordinates or DIGIPIN');
    }
    seen.add(r.id);
  }

  return parsed.results;
}

const ALL_STATUSES: CellStatus[] = [
  'PENDING',
  'VERIFIED',
  'APPLIED',
  'EXISTING_UNVALIDATED',
  'EXISTING_INVALID',
  'EXISTING_FORMULA',
  'MISSING_LOCATION',
  'REVIEW_REQUIRED',
  'RETRY_PENDING',
  'FAILED',
  'NOT_FOUND',
];

export function summarizeEntries(entries: SheetEntry[]): SheetSummary {
  const statuses = Object.fromEntries(ALL_STATUSES.map((s) => [s, 0])) as Record<CellStatus, number>;
  const eligibleKeys = new Set<string>();
  let eligibleLocations = 0;

  for (const e of entries) {
    statuses[e.status] = (statuses[e.status] || 0) + 1;
    const key = e.placeId || e.lookupKey;
    if (key && e.expectedText && e.status !== 'MISSING_LOCATION') {
      if (['PENDING', 'RETRY_PENDING', 'VERIFIED', 'APPLIED', 'NOT_FOUND', 'FAILED'].includes(e.status)) {
        eligibleLocations++;
        eligibleKeys.add(key);
      }
    }
  }

  const accounted = Object.values(statuses).reduce((a, b) => a + b, 0);
  const pendingJobs = buildPlaceJobs(entries, ['PENDING', 'RETRY_PENDING']);

  return {
    total: entries.length,
    totalTargetCells: entries.length * 3,
    accounted,
    unaccounted: entries.length - accounted,
    uniquePendingPlaceIds: pendingJobs.length,
    uniqueEligiblePlaceIds: eligibleKeys.size,
    eligibleLocations,
    statuses,
  };
}

function csvEscape(v: string | number | undefined): string {
  let s = String(v ?? '');
  // Prevent spreadsheet formula injection on exported CSV text fields
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toQualityAuditStatus(e: SheetEntry, seenPlaceIds: Set<string>): QualityAuditStatus {
  if (e.status === 'VERIFIED' || e.status === 'APPLIED') {
    if (e.placeId && seenPlaceIds.has(e.placeId)) return 'DUPLICATE_REUSED';
    if (e.placeId) seenPlaceIds.add(e.placeId);
    return 'VERIFIED';
  }
  if (e.status === 'EXISTING_UNVALIDATED' || e.status === 'EXISTING_FORMULA') return 'ALREADY_FILLED';
  if (e.status === 'EXISTING_INVALID') return 'EXISTING_VALUE_CONFLICT';
  if (e.status === 'MISSING_LOCATION') return 'MISSING_INPUT';
  if (e.status === 'NOT_FOUND') return 'INVALID_PLACE_ID';
  if (e.status === 'FAILED' || e.status === 'RETRY_PENDING') return 'API_ERROR';
  if (e.status === 'REVIEW_REQUIRED') {
    if (/pincode|address|name|country|coordinate|different digipin/i.test(e.reason)) {
      return 'LOCATION_MISMATCH';
    }
    return 'AMBIGUOUS_LOCATION';
  }
  return 'API_ERROR';
}

export function runIntegrityAudit(
  manifest: ManifestEntry[],
  entries: SheetEntry[]
): IntegrityAuditReport {
  const byId = new Map(entries.map((e) => [`${e.sheet}!${e.a1}`, e]));
  const allAccounted = manifest.every((m) => byId.has(`${m.worksheetId}!${m.digipinCell}`));
  const noOverwrittenProtected = entries.every(
    (e) =>
      !['EXISTING_FORMULA', 'EXISTING_UNVALIDATED', 'EXISTING_INVALID'].includes(e.status) ||
      (e.verifiedLat === undefined && e.verifiedLon === undefined && !e.digipin)
  );
  const allVerifiedHaveCoordsAndPin = entries.every(
    (e) =>
      !['VERIFIED', 'APPLIED'].includes(e.status) ||
      (typeof e.verifiedLat === 'number' &&
        typeof e.verifiedLon === 'number' &&
        Boolean(e.digipin) &&
        isValidDigipinCode(e.digipin!))
  );
  const noUnmappedWritten = entries.every(
    (e) => ['VERIFIED', 'APPLIED'].includes(e.status) || !e.digipin
  );

  const checks: IntegrityCheckItem[] = [
    {
      check: '100% Manifest Coverage',
      passed: allAccounted && manifest.length === entries.length,
      details: `${entries.length} of ${manifest.length} manifest entries accounted`,
    },
    {
      check: 'Existing & Formula Cell Protection',
      passed: noOverwrittenProtected,
      details: noOverwrittenProtected
        ? 'Zero existing values or formulas modified'
        : 'Protected cell modification detected',
    },
    {
      check: 'Verified Lat/Lon/DIGIPIN Consistency',
      passed: allVerifiedHaveCoordsAndPin,
      details: allVerifiedHaveCoordsAndPin
        ? 'All verified entries have valid numeric coordinates and official DIGIPIN'
        : 'Verified entry missing valid coordinates or DIGIPIN',
    },
    {
      check: 'No Unverified Writes',
      passed: noUnmappedWritten,
      details: noUnmappedWritten
        ? 'Zero unverified or ambiguous cells populated'
        : 'Unverified entry has output DIGIPIN',
    },
  ];

  return {
    passed: checks.every((c) => c.passed),
    timestamp: new Date().toISOString(),
    totalManifestEntries: manifest.length,
    totalAccountedEntries: entries.length,
    checks,
  };
}

export function generateIntegrityAuditCsv(report: IntegrityAuditReport): string {
  const header = ['Check', 'Passed', 'Details', 'Timestamp'];
  const rows = [
    header.join(','),
    ...report.checks.map((c) =>
      [
        csvEscape(c.check),
        csvEscape(c.passed ? 'PASS' : 'FAIL'),
        csvEscape(c.details),
        csvEscape(report.timestamp),
      ].join(',')
    ),
  ];
  return rows.join('\r\n');
}

export function generateLinkAuditCsv(entries: SheetEntry[]): string {
  const header = [
    'Worksheet',
    'Row',
    'Category',
    'Place Name and Address',
    'Original Maps Link',
    'Original Place ID',
    'Verified Replacement Link',
    'Verified Place ID',
    'Target Cell Address',
    'Correction Reason',
    'Verification Status',
  ];
  const rows = [
    header.join(','),
    ...entries.map((e) =>
      [
        csvEscape(e.sheet),
        csvEscape(e.row),
        csvEscape(e.category),
        csvEscape(e.expectedText),
        csvEscape(e.originalLink),
        csvEscape(e.placeId),
        csvEscape(e.verifiedMapsUrl || ''),
        csvEscape(e.verifiedPlaceId || ''),
        csvEscape(e.linkA1),
        csvEscape(e.linkReason || e.reason),
        csvEscape(e.linkStatus || (e.originalLink ? 'LINK_UNVERIFIED' : 'LINK_UNVERIFIED')),
      ].join(',')
    ),
  ];
  return rows.join('\r\n');
}

export function generateAuditCsv(entries: SheetEntry[]): string {
  const header = [
    'Worksheet',
    'Row',
    'Category',
    'Source Place Name',
    'Source Address',
    'Place ID',
    'Lat Cell',
    'Lon Cell',
    'DIGIPIN Cell',
    'Status',
    'Verified Name',
    'Verified Lat',
    'Verified Lon',
    'Generated DIGIPIN',
    'Attempts',
    'Evidence',
    'Reason',
  ];
  const rows = [
    header.join(','),
    ...entries.map((e) =>
      [
        csvEscape(e.sheet),
        csvEscape(e.row),
        csvEscape(e.category),
        csvEscape(e.placeName),
        csvEscape(e.address),
        csvEscape(e.placeId || e.lookupKey || ''),
        csvEscape(e.latA1),
        csvEscape(e.lonA1),
        csvEscape(e.a1),
        csvEscape(e.status),
        csvEscape(e.verifiedName || ''),
        csvEscape(e.verifiedLat !== undefined ? e.verifiedLat : ''),
        csvEscape(e.verifiedLon !== undefined ? e.verifiedLon : ''),
        csvEscape(e.digipin || e.existingDigipin || ''),
        csvEscape(e.attempts),
        csvEscape(e.evidence ? `${e.evidence.source}|${e.evidence.coordSource}` : ''),
        csvEscape(e.reason),
      ].join(',')
    ),
  ];
  return rows.join('\r\n');
}
