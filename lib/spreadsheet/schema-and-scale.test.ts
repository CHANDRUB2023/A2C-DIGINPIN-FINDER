import { describe, it, expect } from 'vitest';
import {
  validateWorksheetSchema,
  generateSchemaReportCsv,
  normalizeHeaderLabel,
} from './schema-validator';
import {
  scanDistrictSheet,
  buildPlaceJobs,
  summarizeEntries,
  runIntegrityAudit,
  generateAuditCsv,
  generateIntegrityAuditCsv,
} from './strict-sheet';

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
