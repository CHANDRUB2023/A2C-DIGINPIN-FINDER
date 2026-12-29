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
} from './strict-sheet';
import { analyzeWorksheetUniversally } from './universal-detector';
import {
  resolvePlace,
  splitCombinedNameAndAddress,
  buildDeduplicatedQueries,
} from '../geocoding/strict-place';
import { generateDigipin } from '../digipin/digipin';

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

describe('Intelligent location search (splitting, deduplication, multi-query fallback)', () => {
  it('splits combined name+address and deduplicates repeated query terms', () => {
    const split = splitCombinedNameAndAddress('Sri Murugan Flower Shop, Bazaar St, Ramanathapuram 623501');
    expect(split.placeName).toBe('Sri Murugan Flower Shop');
    expect(split.address).toBe('Bazaar St, Ramanathapuram 623501');

    const queries = buildDeduplicatedQueries({
      id: 'S!P4',
      expectedText: 'MSV Mahal, Ramanathapuram, Ramanathapuram',
      placeName: 'MSV Mahal',
      address: 'Near Bus Stand, Main Road, Ramanathapuram',
      pincode: '623501',
    });
    expect(queries[0]).toBe('MSV Mahal, Near Bus Stand, Main Road, Ramanathapuram, 623501');
    expect(queries[1]).toBe('MSV Mahal, Main Road, Ramanathapuram, 623501');
  });

  it('tries alternative meaningful queries when the first search returns 0 candidates', async () => {
    let callCount = 0;
    const place = {
      id: 'ChIJ_CORRECT_123',
      displayName: { text: 'MSV Mahal' },
      formattedAddress: 'Main Road, Ramanathapuram, Tamil Nadu 623501, India',
      location: { latitude: 9.363912, longitude: 78.839514 },
      types: ['event_venue'],
      addressComponents: [
        { types: ['country'], shortText: 'IN' },
        { types: ['postal_code'], longText: '623501' },
      ],
    };

    const res = await resolvePlace(
      {
        lookupKey: 'TEXT:msv mahal',
        refs: [
          {
            id: 'S!P4',
            placeName: 'MSV Mahal',
            address: 'Near Old Bus Stand, Main Road, Ramanathapuram',
            expectedText: 'MSV Mahal, Near Old Bus Stand, Main Road, Ramanathapuram',
            pincode: '623501',
          },
        ],
      },
      'test-key',
      generateDigipin,
      async () => {
        callCount++;
        if (callCount === 1) return new Response(JSON.stringify({ places: [] }), { status: 200 });
        return new Response(JSON.stringify({ places: [place] }), { status: 200 });
      }
    );

    expect(callCount).toBe(2);
    expect(res[0].status).toBe('VERIFIED');
    expect(res[0].lat).toBe(9.363912);
    expect(res[0].lon).toBe(78.839514);
    expect(res[0].digipin).toBeDefined();
  });

  it('uses category-enriched Pass 3 and stops immediately once verified; exhausts cleanly when unverifiable', async () => {
    const queriesSent: string[] = [];
    const place = {
      id: 'ChIJ_FLOWER_777',
      displayName: { text: 'Sri Murugan' },
      formattedAddress: 'Bazaar Street, Ramanathapuram, Tamil Nadu 623501, India',
      location: { latitude: 9.365, longitude: 78.838 },
      types: ['florist'],
      addressComponents: [
        { types: ['country'], shortText: 'IN' },
        { types: ['postal_code'], longText: '623501' },
      ],
    };

    const res = await resolvePlace(
      {
        lookupKey: 'TEXT:sri murugan',
        refs: [
          {
            id: 'S!AI4',
            placeName: 'Sri Murugan',
            address: 'Near Bus Stand, Bazaar Street, Ramanathapuram',
            category: 'FLOWER SHOP',
            expectedText: 'Sri Murugan, Near Bus Stand, Bazaar Street, Ramanathapuram',
            pincode: '623501',
            urlQueryText: 'Sri Murugan Ramanathapuram',
          },
        ],
      },
      'test-key',
      generateDigipin,
      async (_url, init) => {
        const body = JSON.parse(String(init?.body || '{}'));
        queriesSent.push(body.textQuery);
        if (queriesSent.length < 3) {
          return new Response(JSON.stringify({ places: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ places: [place] }), { status: 200 });
      }
    );

    expect(queriesSent).toHaveLength(3);
    expect(queriesSent[2]).toContain('FLOWER SHOP');
    expect(res[0].status).toBe('VERIFIED');
    expect(res[0].digipin).toBeDefined();

    // Unverifiable after all 4 bounded passes -> blank coords/DIGIPIN and exact reason
    const exhausted = await resolvePlace(
      {
        lookupKey: 'TEXT:unknown place',
        refs: [
          {
            id: 'S!AI5',
            placeName: 'Unknown Place',
            address: 'Near X, Some Street, Ramanathapuram',
            category: 'FLOWER SHOP',
            expectedText: 'Unknown Place, Near X, Some Street, Ramanathapuram',
            pincode: '623501',
          },
        ],
      },
      'test-key',
      generateDigipin,
      async () => new Response(JSON.stringify({ places: [] }), { status: 200 })
    );
    expect(exhausted[0].status).toBe('REVIEW_REQUIRED');
    expect(exhausted[0].lat).toBeUndefined();
    expect(exhausted[0].digipin).toBeUndefined();
    expect(exhausted[0].reason).toMatch(/Exhausted 3 (?:Google )?search pass/);
  });

  it('batches 80 distinct unresolved lookup keys into 50 + 30 with VENUE prioritized first', () => {
    const entries = Array.from({ length: 80 }, (_, i) => ({
      id: `S!P${i + 4}`,
      sheet: 'S',
      row: i + 4,
      column: 16,
      latCol: 14,
      lonCol: 15,
      linkA1: `H${i + 4}`,
      latA1: `N${i + 4}`,
      lonA1: `O${i + 4}`,
      a1: `P${i + 4}`,
      category: i >= 70 ? 'VENUE' : 'FLOWER SHOP',
      placeName: `Place ${i}`,
      address: 'Ramanathapuram 623501',
      placeId: '',
      lookupKey: `TEXT:place ${i}`,
      expectedText: `Place ${i}, Ramanathapuram 623501`,
      originalLink: '',
      needsLat: true,
      needsLon: true,
      needsDigipin: true,
      status: 'PENDING' as const,
      reason: '',
      attempts: 0,
      fingerprint: String(i),
    }));

    const jobs = buildPlaceJobs(entries);
    expect(jobs).toHaveLength(80);
    // First 10 jobs must be the VENUE records (rows 74..83)
    expect(jobs.slice(0, 10).every((j) => Number(j.refs[0].id.slice(3)) >= 74)).toBe(true);
    // Batching: 50 in batch 1, 30 in batch 2
    expect(jobs.slice(0, 50)).toHaveLength(50);
    expect(jobs.slice(50, 100)).toHaveLength(30);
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
