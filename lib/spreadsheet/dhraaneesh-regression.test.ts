import { describe, it, expect } from 'vitest';
import { zipSync, unzipSync } from 'fflate';
import {
  scanDistrictSheet,
  buildPlaceJobs,
  checkResolveResponse,
  summarizeEntries,
  extractMapsQueryFromUrl,
} from './strict-sheet';
import { validateWorksheetSchema } from './schema-validator';
import { parseXlsxArchive, readXlsxSheet, buildPatchedWorkbook } from './xlsx-xml';
import { resolvePlace } from '../geocoding/strict-place';
import { generateDigipin } from '../digipin/digipin';

function build207Col30GroupWorkbookGrid(rowsCount = 10): string[][] {
  const cols = 207;
  const top = Array(cols).fill('');
  const sub = Array(cols).fill('');
  top[1] = 'PINCODE';
  top[5] = 'NAME OF THE VENUE';
  top[6] = 'ADDRESS';
  top[7] = 'LOCATION';
  top[13] = 'LATITUDE';
  top[14] = 'LONGTITUDE';
  top[15] = 'DIGIPIN';

  // 29 facility groups + 1 VENUE = 30 groups total (including FLOWER SHOP & BOUQUET SHOP)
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
    'FLOWER SHOP',
    'BOUQUET SHOP',
  ];

  // Place 29 facility groups starting at col 29 (accounting for extra HOSPITAL TYPE column)
  let colCursor = 29;
  const bases: number[] = [];
  for (let i = 0; i < types.length; i++) {
    if (types[i] === 'NAME') {
      sub[colCursor] = 'HOSPITAL TYPE';
      colCursor += 1;
    }
    const base = colCursor;
    bases.push(base);
    sub[base] = types[i];
    sub[base + 1] = 'LOCATION';
    sub[base + 2] = 'KM';
    sub[base + 3] = 'LATITUDE';
    sub[base + 4] = 'LONGITUDE';
    sub[base + 5] = 'DIGIPIN';
    colCursor += 6;
  }

  const values: string[][] = [top, [], sub];
  for (let r = 0; r < rowsCount; r++) {
    const row = Array(cols).fill('');
    row[1] = '623501';
    row[5] = `MSV Mahal ${r + 1}`;
    row[6] = `Main Road ${r + 1}, Ramanathapuram 623501`;
    row[7] = `https://www.google.com/maps/search/?api=1&query=MSV+Mahal+${r + 1}+Ramanathapuram`;
    for (let i = 0; i < types.length; i++) {
      const base = bases[i];
      row[base] = `${types[i]} ${r + 1}, Ramanathapuram`;
      row[base + 1] = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
        `${types[i]} ${r + 1} Ramanathapuram`
      )}`;
    }
    values.push(row);
  }
  return values;
}

describe('207-column, 30-group, 300-entry regression (FLOWER SHOP & BOUQUET SHOP + Search URLs)', () => {
  it('detects all 30 location groups and accounts for all 300 entries without skipping', () => {
    const grid = build207Col30GroupWorkbookGrid(10);
    const schema = validateWorksheetSchema('Sheet1', grid);
    expect(schema.mappedGroups).toHaveLength(30);
    expect(schema.mappedGroups.some((g) => g.category === 'FLOWER SHOP')).toBe(true);
    expect(schema.mappedGroups.some((g) => g.category === 'BOUQUET SHOP')).toBe(true);

    const plan = scanDistrictSheet('Sheet1', grid, [], {
      allowPartialSchema: true,
      allowTextSearchFallback: true,
    });
    expect(plan.entries).toHaveLength(300);

    const summary = summarizeEntries(plan.entries);
    expect(summary.total).toBe(300);
    expect(summary.accounted).toBe(300);
    expect(summary.unaccounted).toBe(0);
    expect(summary.statuses.PENDING).toBe(300);

    const jobs = buildPlaceJobs(plan.entries);
    expect(jobs).toHaveLength(300);
    expect(extractMapsQueryFromUrl(plan.entries[0].originalLink)).toBe('MSV Mahal 1 Ramanathapuram');
  });

  it('batches 49, 50, 51, and 101 unique locations into consecutive 50-location batches', () => {
    const makeEntries = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `S!P${i + 4}`,
        sheet: 'S',
        row: i + 4,
        column: 16,
        latCol: 14,
        lonCol: 15,
        latA1: `N${i + 4}`,
        lonA1: `O${i + 4}`,
        linkA1: `H${i + 4}`,
        a1: `P${i + 4}`,
        category: 'VENUE',
        placeName: `Place ${i}`,
        address: 'Ramanathapuram 623501',
        placeId: `ChIJ_UNIQUE_${String(i).padStart(6, '0')}`,
        expectedText: `Place ${i}, Ramanathapuram 623501`,
        originalLink: '',
        needsLat: true,
        needsLon: true,
        needsDigipin: true,
        needsLink: true,
        status: 'PENDING' as const,
        reason: '',
        attempts: 0,
        fingerprint: String(i),
      }));

    expect(Math.ceil(buildPlaceJobs(makeEntries(49)).length / 50)).toBe(1);
    expect(Math.ceil(buildPlaceJobs(makeEntries(50)).length / 50)).toBe(1);
    expect(Math.ceil(buildPlaceJobs(makeEntries(51)).length / 50)).toBe(2);
    expect(Math.ceil(buildPlaceJobs(makeEntries(101)).length / 50)).toBe(3);
  });

  it('accepts auto-corrected Place IDs in checkResolveResponse via originalPlaceId', async () => {
    const oldPid = 'ChIJ_OLD_WRONG_123';
    const newPid = 'ChIJ_NEW_VERIFIED_456';
    const batch = [
      {
        placeId: oldPid,
        refs: [{ id: 'S!P4', expectedText: 'Sri Murugan Flower Shop, Ramanathapuram', originalUrl: `https://www.google.com/maps/place/?q=place_id:${oldPid}` }],
      },
    ];
    const results = await resolvePlace(
      batch[0],
      'test-key',
      generateDigipin,
      async (url) => {
        if (String(url).includes(oldPid)) return new Response(JSON.stringify({}), { status: 404 });
        return new Response(
          JSON.stringify({
            places: [
              {
                id: newPid,
                displayName: { text: 'Sri Murugan Flower Shop' },
                formattedAddress: 'Bazaar Street, Ramanathapuram, Tamil Nadu 623501, India',
                location: { latitude: 9.3642, longitude: 78.8391 },
                types: ['florist'],
                addressComponents: [
                  { types: ['country'], shortText: 'IN' },
                  { types: ['postal_code'], longText: '623501' },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      },
      { autoCorrectLinks: true }
    );

    expect(results[0].status).toBe('VERIFIED');
    expect(results[0].placeId).toBe(newPid);
    expect(results[0].originalPlaceId).toBe(oldPid);
    expect(results[0].linkStatus).toBe('LINK_CORRECTED');

    const checked = checkResolveResponse(batch, {
      uniquePlaceIds: 1,
      references: 1,
      results,
    });
    expect(checked).toHaveLength(1);
  });

  it('updates both displayed URL AND native XLSX hyperlink relationship (even when rId is shared)', () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const xlsxBytes = zipSync({
      'xl/workbook.xml': enc(
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'
      ),
      'xl/_rels/workbook.xml.rels': enc(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'
      ),
      'xl/worksheets/sheet1.xml': enc(
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData><row r="4"><c r="H4" t="inlineStr"><is><t>https://maps.google.com/?q=old</t></is></c><c r="N4"/><c r="O4"/><c r="P4"/></row><row r="5"><c r="H5" t="inlineStr"><is><t>https://maps.google.com/?q=old</t></is></c></row></sheetData><hyperlinks><hyperlink ref="H4" r:id="rIdShared"/><hyperlink ref="H5" r:id="rIdShared"/></hyperlinks></worksheet>'
      ),
      'xl/worksheets/_rels/sheet1.xml.rels': enc(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdShared" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://maps.google.com/?q=old" TargetMode="External"/></Relationships>'
      ),
    });

    const newUrl = 'https://www.google.com/maps/place/?q=place_id:ChIJ_NEW_VERIFIED_456';
    const archive = parseXlsxArchive(xlsxBytes);
    const patched = buildPatchedWorkbook(archive, {
      'xl/worksheets/sheet1.xml': {
        H4: { value: newUrl, allowOverwrite: true, isUrl: true },
        N4: 9.3642,
        O4: 78.8391,
        P4: 'MC8T-J94K-LT',
      },
    });

    const outArchive = parseXlsxArchive(patched);
    const { values, hyperlinks } = readXlsxSheet(outArchive, 'xl/worksheets/sheet1.xml');
    expect(values[3][7]).toBe(newUrl);
    expect(hyperlinks['H4']).toBe(newUrl);
    // Shared H5 must remain pointing to the original URL!
    expect(hyperlinks['H5']).toBe('https://maps.google.com/?q=old');
    expect(unzipSync(patched)['xl/worksheets/_rels/sheet1.xml.rels']).toBeDefined();
  });
});
