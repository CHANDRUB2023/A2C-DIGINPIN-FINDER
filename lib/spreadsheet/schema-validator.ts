import referenceSchema from '../../config/a2c-reference-schema.json';

export type SchemaCompatibility =
  | 'EXACT MATCH'
  | 'COMPATIBLE WITH DIFFERENCES'
  | 'PARTIALLY COMPATIBLE'
  | 'UNSUPPORTED FORMAT';

export type MismatchType =
  | 'MISSING_HEADING'
  | 'ADDITIONAL_HEADING'
  | 'RENAMED_HEADING'
  | 'REORDERED_COLUMN'
  | 'DUPLICATE_HEADING'
  | 'SPELLING_DIFFERENCE'
  | 'INCORRECT_CATEGORY'
  | 'MISSING_OUTPUT_COLUMN'
  | 'CHANGED_HEADER_LEVEL'
  | 'CHANGED_MERGED_STRUCTURE'
  | 'COLUMN_COUNT_DIFFERENCE';

export interface SchemaMismatch {
  worksheet: string;
  expectedHeading: string;
  detectedHeading: string;
  columnAddress: string;
  mismatchType: MismatchType;
  resolutionStatus: 'MAPPED_SAFELY' | 'SKIPPED_AMBIGUOUS' | 'WARNING_ONLY';
}

export interface MappedGroup {
  category: string;
  canonicalLabel: string;
  parentCategory: string;
  name: number;
  address?: number;
  link: number;
  pin?: number;
  latCol: number;
  lonCol: number;
  target: number;
}

export interface SchemaValidationResult {
  worksheet: string;
  compatibility: SchemaCompatibility;
  totalColumnsDetected: number;
  expectedColumns: number;
  headerRow: number;
  dataStart: number;
  mappedGroups: MappedGroup[];
  unmappedCategories: string[];
  mismatches: SchemaMismatch[];
}

const SPELLING_ALIASES: Record<string, string> = {
  LATIITUDE: 'LATITUDE',
  LAT: 'LATITUDE',
  LONGTITUDE: 'LONGITUDE',
  LONG: 'LONGITUDE',
  LNG: 'LONGITUDE',
  'DIGI PIN': 'DIGIPIN',
  'DIGI-PIN': 'DIGIPIN',
  KMS: 'KM',
  BUSSTAND: 'BUS STAND',
  'SHIK SINGH SHABA': 'SIKH SINGH SABHA',
  'BUDDIST TEMPLE': 'BUDDHIST TEMPLE',
  'SERVICE APTMT': 'SERVICE APARTMENT',
};

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));
}

export function normalizeHeaderLabel(raw: unknown): string {
  const s = decodeHtmlEntities(String(raw == null ? '' : raw))
    .replace(/[\r\n]+/g, ' ')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
  return SPELLING_ALIASES[s] || s;
}

export function rawHeaderLabel(raw: unknown): string {
  return decodeHtmlEntities(String(raw == null ? '' : raw))
    .replace(/[\r\n]+/g, ' ')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

function colLetter(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  }
  return s;
}

export function validateWorksheetSchema(
  worksheet: string,
  values: string[][]
): SchemaValidationResult {
  const mismatches: SchemaMismatch[] = [];
  const mappedGroups: MappedGroup[] = [];
  const unmappedCategories: string[] = [];

  const maxCols = values.reduce((m, r) => Math.max(m, r ? r.length : 0), 0);
  if (maxCols !== referenceSchema.totalColumns) {
    mismatches.push({
      worksheet,
      expectedHeading: `${referenceSchema.totalColumns} columns`,
      detectedHeading: `${maxCols} columns`,
      columnAddress: '-',
      mismatchType: 'COLUMN_COUNT_DIFFERENCE',
      resolutionStatus: 'WARNING_ONLY',
    });
  }

  // Locate Venue header row (supports different header row numbers)
  const venueRows: number[] = [];
  for (let i = 0; i < Math.min(values.length, 15); i++) {
    if ((values[i] || []).some((v) => normalizeHeaderLabel(v) === 'NAME OF THE VENUE')) {
      venueRows.push(i);
    }
  }

  if (venueRows.length !== 1) {
    mismatches.push({
      worksheet,
      expectedHeading: 'NAME OF THE VENUE',
      detectedHeading: venueRows.length === 0 ? '(missing)' : `(found ${venueRows.length} rows)`,
      columnAddress: '-',
      mismatchType: venueRows.length === 0 ? 'MISSING_HEADING' : 'DUPLICATE_HEADING',
      resolutionStatus: 'SKIPPED_AMBIGUOUS',
    });
    return {
      worksheet,
      compatibility: 'UNSUPPORTED FORMAT',
      totalColumnsDetected: maxCols,
      expectedColumns: referenceSchema.totalColumns,
      headerRow: 0,
      dataStart: 0,
      mappedGroups: [],
      unmappedCategories: ['VENUE', ...referenceSchema.facilityGroups.map((g) => g.category)],
      mismatches,
    };
  }

  const topIdx = venueRows[0];
  if (topIdx !== 0) {
    mismatches.push({
      worksheet,
      expectedHeading: 'Row 1 top header',
      detectedHeading: `Row ${topIdx + 1} top header`,
      columnAddress: `Row ${topIdx + 1}`,
      mismatchType: 'CHANGED_HEADER_LEVEL',
      resolutionStatus: 'WARNING_ONLY',
    });
  }

  const topRow = values[topIdx] || [];
  const findUnique = (targetNorm: string): number => {
    const idxs: number[] = [];
    topRow.forEach((v, i) => {
      if (normalizeHeaderLabel(v) === targetNorm) idxs.push(i);
    });
    if (idxs.length > 1) {
      mismatches.push({
        worksheet,
        expectedHeading: targetNorm,
        detectedHeading: `Duplicate (${idxs.length}x)`,
        columnAddress: idxs.map(colLetter).join(', '),
        mismatchType: 'DUPLICATE_HEADING',
        resolutionStatus: 'SKIPPED_AMBIGUOUS',
      });
      return -1;
    }
    if (idxs.length === 0) return -1;
    return idxs[0];
  };

  // Map Venue group
  const vName = findUnique('NAME OF THE VENUE');
  const vAddr = findUnique('ADDRESS');
  const vLink = findUnique('LOCATION');
  const vPin = findUnique('PINCODE');
  const vDigipin = findUnique('DIGIPIN');

  if (vName >= 0 && vLink >= 0 && vDigipin >= 2) {
    const vLat = vDigipin - 2;
    const vLon = vDigipin - 1;
    const latOk = normalizeHeaderLabel(topRow[vLat]) === 'LATITUDE';
    const lonOk = normalizeHeaderLabel(topRow[vLon]) === 'LONGITUDE';
    if (latOk && lonOk) {
      if (rawHeaderLabel(topRow[vLon]) !== 'LONGTITUDE' && rawHeaderLabel(topRow[vLon]) !== 'LONGITUDE') {
        mismatches.push({
          worksheet,
          expectedHeading: 'LONGITUDE',
          detectedHeading: String(topRow[vLon] || ''),
          columnAddress: colLetter(vLon),
          mismatchType: 'SPELLING_DIFFERENCE',
          resolutionStatus: 'MAPPED_SAFELY',
        });
      }
      mappedGroups.push({
        category: 'VENUE',
        canonicalLabel: 'Main Venue',
        parentCategory: 'VENUE',
        name: vName,
        address: vAddr >= 0 ? vAddr : undefined,
        link: vLink,
        pin: vPin >= 0 ? vPin : undefined,
        latCol: vLat,
        lonCol: vLon,
        target: vDigipin,
      });
    } else {
      unmappedCategories.push('VENUE');
      mismatches.push({
        worksheet,
        expectedHeading: 'LATITUDE, LONGITUDE adjacent to DIGIPIN',
        detectedHeading: `${topRow[vLat] || '(blank)'}, ${topRow[vLon] || '(blank)'}`,
        columnAddress: `${colLetter(vLat)}:${colLetter(vDigipin)}`,
        mismatchType: 'MISSING_OUTPUT_COLUMN',
        resolutionStatus: 'SKIPPED_AMBIGUOUS',
      });
    }
  } else {
    unmappedCategories.push('VENUE');
    mismatches.push({
      worksheet,
      expectedHeading: 'VENUE group headers',
      detectedHeading: 'Missing required VENUE columns',
      columnAddress: '-',
      mismatchType: 'MISSING_OUTPUT_COLUMN',
      resolutionStatus: 'SKIPPED_AMBIGUOUS',
    });
  }

  // Locate sub-header row with facility DIGIPIN columns
  let subIdx = -1;
  let bestCount = 0;
  for (let i = topIdx + 1; i < Math.min(topIdx + 7, values.length); i++) {
    const cnt = (values[i] || []).filter((v) => normalizeHeaderLabel(v) === 'DIGIPIN').length;
    if (cnt > bestCount) {
      bestCount = cnt;
      subIdx = i;
    }
  }

  if (subIdx < 0 || bestCount === 0) {
    return {
      worksheet,
      compatibility: mappedGroups.length > 0 ? 'PARTIALLY COMPATIBLE' : 'UNSUPPORTED FORMAT',
      totalColumnsDetected: maxCols,
      expectedColumns: referenceSchema.totalColumns,
      headerRow: topIdx + 1,
      dataStart: topIdx + 2,
      mappedGroups,
      unmappedCategories: [
        ...unmappedCategories,
        ...referenceSchema.facilityGroups.map((g) => g.category),
      ],
      mismatches,
    };
  }

  const subRow = values[subIdx] || [];
  const seenCategories = new Set<string>();
  const refByRaw = new Map<string, (typeof referenceSchema.facilityGroups)[number]>();
  const refByNorm = new Map<string, (typeof referenceSchema.facilityGroups)[number]>();
  for (const fg of referenceSchema.facilityGroups) {
    refByRaw.set(rawHeaderLabel(fg.rawNameHeader), fg);
    refByNorm.set(normalizeHeaderLabel(fg.rawNameHeader), fg);
    refByNorm.set(normalizeHeaderLabel(fg.category), fg);
    refByNorm.set(normalizeHeaderLabel(fg.canonicalLabel), fg);
  }

  subRow.forEach((v, i) => {
    if (normalizeHeaderLabel(v) !== 'DIGIPIN') return;
    if (i < 5) return;
    const latOk = normalizeHeaderLabel(subRow[i - 2]) === 'LATITUDE';
    const lonOk = normalizeHeaderLabel(subRow[i - 1]) === 'LONGITUDE';
    const locOk = normalizeHeaderLabel(subRow[i - 4]) === 'LOCATION';
    const kmOk = normalizeHeaderLabel(subRow[i - 3]) === 'KM';

    if (!latOk || !lonOk || !locOk || !kmOk) {
      mismatches.push({
        worksheet,
        expectedHeading: 'LOCATION, KM, LATITUDE, LONGITUDE, DIGIPIN',
        detectedHeading: [subRow[i - 4], subRow[i - 3], subRow[i - 2], subRow[i - 1], v].join(' | '),
        columnAddress: `${colLetter(i - 4)}:${colLetter(i)}`,
        mismatchType: 'MISSING_OUTPUT_COLUMN',
        resolutionStatus: 'SKIPPED_AMBIGUOUS',
      });
      return;
    }

    let nameIdx = i - 5;
    if (normalizeHeaderLabel(subRow[nameIdx]) === 'SALON TYPE') nameIdx--;
    const rawCat = rawHeaderLabel(subRow[nameIdx]);
    const normCat = normalizeHeaderLabel(subRow[nameIdx]);

    const ref = refByRaw.get(rawCat) || refByNorm.get(normCat);
    if (!ref) {
      if (!rawCat || seenCategories.has(rawCat)) {
        mismatches.push({
          worksheet,
          expectedHeading: 'Unique facility category',
          detectedHeading: String(subRow[nameIdx] || '(blank)'),
          columnAddress: colLetter(nameIdx),
          mismatchType: rawCat ? 'DUPLICATE_HEADING' : 'MISSING_HEADING',
          resolutionStatus: 'SKIPPED_AMBIGUOUS',
        });
        return;
      }
      // Additional valid category (e.g., FLOWER SHOP, BOUQUET SHOP): map safely with alert!
      seenCategories.add(rawCat);
      mismatches.push({
        worksheet,
        expectedHeading: 'Canonical A2C category',
        detectedHeading: String(subRow[nameIdx]),
        columnAddress: colLetter(nameIdx),
        mismatchType: 'ADDITIONAL_HEADING',
        resolutionStatus: 'MAPPED_SAFELY',
      });
      mappedGroups.push({
        category: rawCat,
        canonicalLabel: String(subRow[nameIdx]).trim(),
        parentCategory: 'ADDITIONAL',
        name: nameIdx,
        link: i - 4,
        latCol: i - 2,
        lonCol: i - 1,
        target: i,
      });
      return;
    }

    if (ref.category === 'HOSPITAL' && normalizeHeaderLabel(subRow[nameIdx - 1]) !== 'HOSPITAL TYPE') {
      mismatches.push({
        worksheet,
        expectedHeading: 'HOSPITAL TYPE + NAME',
        detectedHeading: String(subRow[nameIdx - 1] || '(blank)'),
        columnAddress: colLetter(nameIdx - 1),
        mismatchType: 'INCORRECT_CATEGORY',
        resolutionStatus: 'SKIPPED_AMBIGUOUS',
      });
      return;
    }

    if (seenCategories.has(ref.category)) {
      mismatches.push({
        worksheet,
        expectedHeading: ref.rawNameHeader,
        detectedHeading: `Duplicate ${String(subRow[nameIdx])}`,
        columnAddress: colLetter(nameIdx),
        mismatchType: 'DUPLICATE_HEADING',
        resolutionStatus: 'SKIPPED_AMBIGUOUS',
      });
      return;
    }

    if (rawCat !== rawHeaderLabel(ref.rawNameHeader)) {
      mismatches.push({
        worksheet,
        expectedHeading: ref.rawNameHeader,
        detectedHeading: String(subRow[nameIdx]),
        columnAddress: colLetter(nameIdx),
        mismatchType: 'SPELLING_DIFFERENCE',
        resolutionStatus: 'MAPPED_SAFELY',
      });
    }

    seenCategories.add(ref.category);
    mappedGroups.push({
      category: ref.category,
      canonicalLabel: ref.canonicalLabel,
      parentCategory: ref.parentCategory,
      name: nameIdx,
      link: i - 4,
      latCol: i - 2,
      lonCol: i - 1,
      target: i,
    });
  });

  for (const fg of referenceSchema.facilityGroups) {
    if (!seenCategories.has(fg.category)) {
      unmappedCategories.push(fg.category);
      mismatches.push({
        worksheet,
        expectedHeading: fg.rawNameHeader,
        detectedHeading: '(missing)',
        columnAddress: '-',
        mismatchType: 'MISSING_HEADING',
        resolutionStatus: 'SKIPPED_AMBIGUOUS',
      });
    }
  }

  let compatibility: SchemaCompatibility = 'EXACT MATCH';
  if (mappedGroups.length === 0) {
    compatibility = 'UNSUPPORTED FORMAT';
  } else if (unmappedCategories.length > 0 || mismatches.some((m) => m.resolutionStatus === 'SKIPPED_AMBIGUOUS')) {
    compatibility = 'PARTIALLY COMPATIBLE';
  } else if (mismatches.length > 0) {
    compatibility = 'COMPATIBLE WITH DIFFERENCES';
  }

  return {
    worksheet,
    compatibility,
    totalColumnsDetected: maxCols,
    expectedColumns: referenceSchema.totalColumns,
    headerRow: topIdx + 1,
    dataStart: subIdx + 1,
    mappedGroups,
    unmappedCategories,
    mismatches,
  };
}

function csvEscape(v: string): string {
  if (/[",\r\n]/.test(v)) return `"${v.replace(/"/g, '""')}"`;
  return v;
}

export function generateSchemaReportCsv(results: SchemaValidationResult[]): string {
  const header = [
    'Worksheet',
    'Compatibility',
    'Expected Heading',
    'Detected Heading',
    'Column Address',
    'Mismatch Type',
    'Resolution Status',
  ];
  const rows: string[] = [header.join(',')];
  for (const r of results) {
    if (r.mismatches.length === 0) {
      rows.push(
        [
          csvEscape(r.worksheet),
          csvEscape(r.compatibility),
          csvEscape('All 29 groups / 201 columns'),
          csvEscape('Exact match'),
          csvEscape('A:GR'),
          csvEscape('NONE'),
          csvEscape('MAPPED_SAFELY'),
        ].join(',')
      );
    } else {
      for (const m of r.mismatches) {
        rows.push(
          [
            csvEscape(m.worksheet),
            csvEscape(r.compatibility),
            csvEscape(m.expectedHeading),
            csvEscape(m.detectedHeading),
            csvEscape(m.columnAddress),
            csvEscape(m.mismatchType),
            csvEscape(m.resolutionStatus),
          ].join(',')
        );
      }
    }
  }
  return rows.join('\r\n');
}
