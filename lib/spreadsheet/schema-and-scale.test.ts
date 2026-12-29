import { describe, it, expect } from 'vitest';
import {
  validateWorksheetSchema,
  generateSchemaReportCsv,
  normalizeHeaderLabel,
} from './schema-validator';
import {
  scanDistrictSheet,
  scanWithManualMapping,
  buildPlaceJobs,
  summarizeEntries,
  runIntegrityAudit,
  generateAuditCsv,
  generateIntegrityAuditCsv,
  generateLinkAuditCsv,
} from './strict-sheet';
import { analyzeWorksheetUniversally } from './universal-detector';
import { resolvePlace } from '../geocoding/strict-place';
import { generateDigipin } from '../digipin/digipin';
import { parseXlsxArchive, buildPatchedWorkbook, readXlsxSheet } from './xlsx-xml';
import { zipSync } from 'fflate';

function buildCanonicalGrid(rowsCount: number): string[][] {
  const top = Array(201).fill('');
  const sub = Array(201).fill('');
  top[1] = 'PINCODE';
  top[5] = 'NAME OF THE VENUE';
  top[6] = 'ADDRESS';
  top[7] = 'LOCATION';
  top[13] = 'LATITUDE';
  top[14] = 'LONGTITUDE';
  top[15] = 'DIGIPIN';

  const types = [
    'BUSSTAND',
    'TEMPLE',
    'CHURCH',
    'MOSQUE',
    'JAIN TEMPLE',
    'SHIK (SINGH SHABA)',
    'BUDDIST TEMPLE',
    'HOTEL',
    'LODGE',
    'SERVICE APTMT',
    'RESORT',
    'VEG NAME WITH LOCATION',
    'NON - VEG NAME WITH LOCATION',
    'RESTO BARS',
    'CAFE',
    'COFFEE SHOP',
    'DEPARTMENT/ KIRANA STORE',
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
  const targets = [
    35, 41, 47, 53, 59, 65, 71, 77, 83, 89, 95, 101, 107, 113, 119, 125, 131, 137, 143, 149, 155,
    162, 168, 174, 180, 187, 193, 200,
  ].map((x) => x - 1);

  for (let i = 0; i < types.length; i++) {
    const c = targets[i];
    sub[c - 5] = types[i];
    if (types[i] === 'SALON') {
      sub[c - 6] = 'SALON';
      sub[c - 5] = 'SALON TYPE';
    }
    if (types[i] === 'NAME') sub[c - 6] = 'HOSPITAL TYPE';
    sub[c - 4] = 'LOCATION';
    sub[c - 3] = 'KM';
    sub[c - 2] = 'LATITUDE';
    sub[c - 1] = 'LONGITUDE';
    sub[c] = 'DIGIPIN';
  }

  const values: string[][] = [top, [], sub];
  for (let i = 0; i < rowsCount; i++) {
    const r = Array(201).fill('');
    r[1] = '623501';
    r[5] = `Venue ${i + 1}`;
    r[6] = `Main Road ${i + 1}, Ramanathapuram 623501`;
    r[7] = `https://www.google.com/maps/place/?q=place_id:ChIJ_ROW_${i % 40}`;
    for (let j = 0; j < targets.length; j++) {
      const c = targets[j];
      r[c - (types[j] === 'SALON' ? 6 : 5)] = `Facility ${j + 1}, Area ${i + 1} 623501`;
      r[c - 4] = `https://www.google.com/maps/place/?q=place_id:ChIJ_FAC_${(i + j) % 50}`;
    }
    values.push(r);
  }
  return values;
}

describe('A2C canonical schema validation & mismatch detection', () => {
  it('classifies canonical 201-column 29-group grid as EXACT MATCH', () => {
    const grid = buildCanonicalGrid(5);
    const res = validateWorksheetSchema('Ramanathapuram', grid);
    expect(res.compatibility).toBe('EXACT MATCH');
    expect(res.mappedGroups).toHaveLength(29);
    expect(res.unmappedCategories).toHaveLength(0);
    expect(res.mismatches).toHaveLength(0);
  });

  it('normalizes HTML entities, line breaks, and spelling variations as COMPATIBLE WITH DIFFERENCES', () => {
    const grid = buildCanonicalGrid(2);
    grid[2][29] = 'BUS\nSTAND';
    grid[2][32] = 'LAT';
    grid[2][33] = 'LNG';
    grid[2][34] = 'DIGI-PIN';
    expect(normalizeHeaderLabel('BUS&amp;STAND\n')).toBe('BUS STAND');

    const res = validateWorksheetSchema('DistrictA', grid);
    expect(res.compatibility).toBe('COMPATIBLE WITH DIFFERENCES');
    expect(res.mappedGroups).toHaveLength(29);
    expect(res.mismatches.some((m) => m.mismatchType === 'SPELLING_DIFFERENCE')).toBe(true);
  });

  it('marks PARTIALLY COMPATIBLE when a group is missing/broken and still scans remaining groups', () => {
    const grid = buildCanonicalGrid(3);
    grid[2][34] = 'NOT_DIGIPIN'; // break Bus Stand DIGIPIN header

    const res = validateWorksheetSchema('PartialSheet', grid);
    expect(res.compatibility).toBe('PARTIALLY COMPATIBLE');
    expect(res.mappedGroups).toHaveLength(28);
    expect(res.unmappedCategories).toContain('BUSSTAND');

    const plan = scanDistrictSheet('PartialSheet', grid, [], { allowPartialSchema: true });
    expect(plan.entries).toHaveLength(3 * 28);
    const csv = generateSchemaReportCsv([res]);
    expect(csv).toContain('PARTIALLY COMPATIBLE');
  });

  it('marks UNSUPPORTED FORMAT when Venue header is missing', () => {
    const grid = [['Col1', 'Col2'], ['A', 'B']];
    const res = validateWorksheetSchema('RandomSheet', grid);
    expect(res.compatibility).toBe('UNSUPPORTED FORMAT');
    expect(res.mappedGroups).toHaveLength(0);
  });
});

describe('Large-scale workbook processing (10, 50, 500, 1000 rows) & integrity audit', () => {
  it.each([10, 50, 500, 1000])(
    'scans %i rows (x 29 groups), deduplicates Place IDs, and passes integrity audit',
    (rowCount) => {
      const grid = buildCanonicalGrid(rowCount);
      const plan = scanDistrictSheet('ScaleTest', grid, [], {
        allowPartialSchema: true,
        workbookId: `wb-${rowCount}`,
      });

      expect(plan.entries).toHaveLength(rowCount * 29);
      const summary = summarizeEntries(plan.entries);
      expect(summary.totalTargetCells).toBe(rowCount * 29 * 3);
      expect(summary.unaccounted).toBe(0);

      const jobs = buildPlaceJobs(plan.entries);
      // Deduplicated Place IDs are <= 90 despite up to 29,000 entries
      expect(jobs.length).toBeLessThanOrEqual(90);

      const audit = runIntegrityAudit(plan.manifest || [], plan.entries);
      expect(audit.passed).toBe(true);
      const auditCsv = generateIntegrityAuditCsv(audit);
      expect(auditCsv).toContain('100% Manifest Coverage');
    }
  );

  it('prevents formula injection in exported audit CSV', () => {
    const grid = buildCanonicalGrid(1);
    grid[3][5] = '=CMD("calc")';
    const plan = scanDistrictSheet('SecTest', grid);
    const csv = generateAuditCsv(plan.entries);
    expect(csv).toContain("'=CMD");
  });
});

describe('Google Maps link verification & auto-correction', () => {
  it('retains LINK_VERIFIED for valid Place ID and auto-corrects 404/wrong Place ID to LINK_CORRECTED', async () => {
    const correctPlace = {
      id: 'ChIJ_CORRECT_123',
      displayName: { text: 'MSV Mahal' },
      formattedAddress: '12 Main Road, Ramanathapuram, Tamil Nadu 623501, India',
      location: { latitude: 9.363912, longitude: 78.839514 },
      types: ['event_venue'],
      addressComponents: [
        { types: ['country'], shortText: 'IN' },
        { types: ['postal_code'], longText: '623501' },
      ],
    };

    const wrongPlace = {
      id: 'ChIJ_WRONG_999',
      displayName: { text: 'Unrelated Bakery' },
      formattedAddress: 'Chennai, Tamil Nadu 600001, India',
      location: { latitude: 13.0827, longitude: 80.2707 },
      types: ['bakery'],
      addressComponents: [
        { types: ['country'], shortText: 'IN' },
        { types: ['postal_code'], longText: '600001' },
      ],
    };

    // 1. Valid Place ID -> LINK_VERIFIED
    const verified = await resolvePlace(
      {
        placeId: 'ChIJ_CORRECT_123',
        refs: [
          {
            id: 'S!P4',
            expectedText: 'MSV Mahal, Main Road, Ramanathapuram 623501',
            pincode: '623501',
            originalUrl: 'https://www.google.com/maps/place/?q=place_id:ChIJ_CORRECT_123',
          },
        ],
      },
      'test-key',
      generateDigipin,
      async () => new Response(JSON.stringify(correctPlace), { status: 200 }),
      { autoCorrectLinks: true }
    );
    expect(verified[0].status).toBe('VERIFIED');
    expect(verified[0].linkStatus).toBe('LINK_VERIFIED');
    expect(verified[0].verifiedMapsUrl).toBe('https://www.google.com/maps/place/?q=place_id:ChIJ_CORRECT_123');

    // 2. Wrong Place ID pointing to unrelated place -> auto-corrected via Text Search to LINK_CORRECTED
    const corrected = await resolvePlace(
      {
        placeId: 'ChIJ_WRONG_999',
        refs: [
          {
            id: 'S!P5',
            expectedText: 'MSV Mahal, Main Road, Ramanathapuram 623501',
            pincode: '623501',
            originalUrl: 'https://www.google.com/maps/place/?q=place_id:ChIJ_WRONG_999',
          },
        ],
      },
      'test-key',
      generateDigipin,
      async (url) => {
        if (String(url).includes('places/ChIJ_WRONG_999')) {
          return new Response(JSON.stringify(wrongPlace), { status: 200 });
        }
        return new Response(JSON.stringify({ places: [correctPlace] }), { status: 200 });
      },
      { autoCorrectLinks: true }
    );
    expect(corrected[0].status).toBe('VERIFIED');
    expect(corrected[0].placeId).toBe('ChIJ_CORRECT_123');
    expect(corrected[0].linkStatus).toBe('LINK_CORRECTED');
    expect(corrected[0].verifiedMapsUrl).toBe('https://www.google.com/maps/place/?q=place_id:ChIJ_CORRECT_123');

    // 3. Broken (404) Place ID -> auto-corrected via Text Search to LINK_CORRECTED
    const brokenFixed = await resolvePlace(
      {
        placeId: 'ChIJ_BROKEN_404',
        refs: [
          {
            id: 'S!P6',
            expectedText: 'MSV Mahal, Main Road, Ramanathapuram 623501',
            pincode: '623501',
            originalUrl: 'https://www.google.com/maps/place/?q=place_id:ChIJ_BROKEN_404',
          },
        ],
      },
      'test-key',
      generateDigipin,
      async (url) => {
        if (String(url).includes('places/ChIJ_BROKEN_404')) {
          return new Response(JSON.stringify({}), { status: 404 });
        }
        return new Response(JSON.stringify({ places: [correctPlace] }), { status: 200 });
      },
      { autoCorrectLinks: true }
    );
    expect(brokenFixed[0].status).toBe('VERIFIED');
    expect(brokenFixed[0].linkStatus).toBe('LINK_CORRECTED');
  });

  it('queues shortened Maps URLs and generates LINK_ADDED / LINK_CORRECTED + patches link cells in XLSX', async () => {
    const grid = buildCanonicalGrid(1);
    grid[3][7] = 'https://maps.app.goo.gl/short123'; // shortened URL without Place ID
    const plan = scanDistrictSheet('Ramanathapuram', grid, [], { allowTextSearchFallback: true });
    expect(plan.entries[0].status).toBe('PENDING');
    expect(plan.entries[0].linkA1).toBe('H4');

    const enc = (s: string) => new TextEncoder().encode(s);
    const xlsxBytes = zipSync({
      'xl/workbook.xml': enc(
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Ramanathapuram" sheetId="1" r:id="rId1"/></sheets></workbook>'
      ),
      'xl/_rels/workbook.xml.rels': enc(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'
      ),
      'xl/worksheets/sheet1.xml': enc(
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="4"><c r="H4" t="inlineStr"><is><t>https://maps.app.goo.gl/short123</t></is></c></row></sheetData></worksheet>'
      ),
    });

    const archive = parseXlsxArchive(xlsxBytes);
    const patched = buildPatchedWorkbook(archive, {
      'xl/worksheets/sheet1.xml': {
        H4: {
          value: 'https://www.google.com/maps/place/?q=place_id:ChIJ_CORRECT_123',
          allowOverwrite: true,
          isUrl: true,
        },
        N4: 9.363912,
        O4: 78.839514,
        P4: 'MC8T-J94K-LT',
      },
    });

    const verifiedArchive = parseXlsxArchive(patched);
    const { values } = readXlsxSheet(verifiedArchive, 'xl/worksheets/sheet1.xml');
    expect(values[3][7]).toBe('https://www.google.com/maps/place/?q=place_id:ChIJ_CORRECT_123');
    expect(values[3][15]).toBe('MC8T-J94K-LT');

    const csv = generateLinkAuditCsv(plan.entries);
    expect(csv).toContain('Target Cell Address');
    expect(csv).toContain('H4');
  });
});

describe('Universal file compatibility & manual column mapping', () => {
  it('auto-detects simple Name + Address + Lat/Lon/DIGIPIN table in any column order', () => {
    const simpleGrid = [
      ['Notes', 'DIGIPIN', 'Place Name', 'Longitude', 'Full Address', 'Latitude'],
      ['Row 1', '', 'MSV Mahal', '', 'Main Road, Ramanathapuram 623501', ''],
      ['Row 2', '', 'District Hospital', '', 'Hospital Rd, Ramanathapuram 623501', ''],
    ];

    const analysis = analyzeWorksheetUniversally('Sample_10_Locations', simpleGrid);
    expect(analysis.mode).toBe('GENERAL_AUTO');
    expect(analysis.suggestedMapping.nameCol).toBe(2);
    expect(analysis.suggestedMapping.addressCol).toBe(4);
    expect(analysis.suggestedMapping.latCol).toBe(5);
    expect(analysis.suggestedMapping.lonCol).toBe(3);
    expect(analysis.suggestedMapping.digipinCol).toBe(1);

    const plan = scanWithManualMapping('Sample_10_Locations', simpleGrid, [], analysis.suggestedMapping);
    expect(plan.entries).toHaveLength(2);
    expect(plan.entries[0].latA1).toBe('F2');
    expect(plan.entries[0].lonA1).toBe('D2');
    expect(plan.entries[0].a1).toBe('B2');
  });

  it('requests manual mapping when output columns are missing and creates them when approved', () => {
    const noOutputsGrid = [
      ['Venue Name', 'Address'],
      ['MSV Mahal', 'Ramanathapuram 623501'],
    ];

    const analysis = analyzeWorksheetUniversally('CustomSheet', noOutputsGrid);
    expect(analysis.mode).toBe('MANUAL_MAPPING_REQUIRED');
    expect(analysis.missingOutputColumns).toEqual(['lat', 'lon', 'digipin', 'link']);

    const plan = scanWithManualMapping('CustomSheet', noOutputsGrid, [], {
      ...analysis.suggestedMapping,
      createMissingOutputCols: true,
    });
    expect(plan.newHeaderCells).toEqual({
      C1: 'Latitude',
      D1: 'Longitude',
      E1: 'DIGIPIN',
      F1: 'Google Maps Link',
    });
    expect(plan.entries[0].latA1).toBe('C2');
    expect(plan.entries[0].lonA1).toBe('D2');
    expect(plan.entries[0].a1).toBe('E2');
    expect(plan.entries[0].linkA1).toBe('F2');
  });
});
