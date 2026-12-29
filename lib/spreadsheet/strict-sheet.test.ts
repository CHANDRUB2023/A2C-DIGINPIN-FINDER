import { describe, it, expect } from 'vitest';
import { zipSync, unzipSync } from 'fflate';
import {
  scanDistrictSheet,
  buildPlaceJobs,
  checkResolveResponse,
  summarizeEntries,
  generateAuditCsv,
  colIndexToLetter,
} from './strict-sheet';
import {
  parseXlsxArchive,
  readXlsxSheet,
  patchSheetXml,
  buildPatchedWorkbook,
} from './xlsx-xml';
import {
  createSessionCookieValue,
  verifySessionCookieValue,
  verifyAutomationToken,
} from './session-auth';

function buildSampleDistrictGrid(rowsCount = 67): string[][] {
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

  const link = 'https://www.google.com/maps/place/?q=place_id:ChIJ_TEST_1234';
  const values: string[][] = [top, [], sub];
  for (let i = 0; i < rowsCount; i++) {
    const r = Array(201).fill('');
    r[1] = '623501';
    r[5] = 'Test Venue';
    r[6] = 'Test address 623501';
    r[7] = link;
    for (let j = 0; j < targets.length; j++) {
      const c = targets[j];
      r[c - (types[j] === 'SALON' ? 6 : 5)] = 'Test Facility, Test area 623501';
      r[c - 4] = link;
    }
    values.push(r);
  }
  return values;
}

describe('strict-sheet scanner & audit', () => {
  it('reconciles 67 x 29 = 1,943 cells and deduplicates Place IDs', () => {
    const plan = scanDistrictSheet('Ramanathapuram', buildSampleDistrictGrid(67));
    expect(plan.entries).toHaveLength(1943);
    expect(plan.entries[28].a1).toBe('GR4');
    expect(plan.entries[plan.entries.length - 1].a1).toBe('GR70');

    const jobs = buildPlaceJobs(plan.entries);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].refs).toHaveLength(1943);

    const summary = summarizeEntries(plan.entries);
    expect(summary.total).toBe(1943);
    expect(summary.accounted).toBe(1943);
    expect(summary.unaccounted).toBe(0);
  });

  it('detects relocated columns and fails closed on missing headers', () => {
    const shifted = buildSampleDistrictGrid(2).map((r) => ['', ...r]);
    const plan = scanDistrictSheet('District', shifted);
    expect(plan.entries[0].a1).toBe('Q4');
    expect(plan.entries[28].a1).toBe('GS4');

    const broken = buildSampleDistrictGrid(2);
    broken[2][34] = 'BROKEN';
    expect(() => scanDistrictSheet('District', broken)).toThrow(/28 facility/);
  });

  it('protects formulas, existing codes, missing groups, conflicting pins, and orphan rows', () => {
    const v = buildSampleDistrictGrid(2);
    v[3][15] = 'MC8T-J94K-LT'; // existing valid code
    v[3][29] = ''; // missing group
    v[3][30] = '';
    v[3][35] = 'Hospital 623501 and 623502'; // conflicting pins
    v[4][5] = ''; // orphan row (no venue name)
    const f: string[][] = [];
    f[3] = [];
    f[3][40] = '=IF(TRUE,"","")';

    const plan = scanDistrictSheet('Ramanathapuram', v, f);
    const byA1 = Object.fromEntries(plan.entries.map((e) => [e.a1, e]));
    expect(byA1.P4.status).toBe('EXISTING_UNVALIDATED');
    expect(byA1.AI4.status).toBe('MISSING_LOCATION');
    expect(byA1.AO4.status).toBe('EXISTING_FORMULA');
    expect(byA1.AU5.status).toBe('REVIEW_REQUIRED');
    expect(plan.orphanRows).toEqual([5]);

    const summary = summarizeEntries(plan.entries);
    expect(summary.unaccounted).toBe(0);
    const csv = generateAuditCsv(plan.entries);
    expect(csv.split('\r\n').length).toBe(plan.entries.length + 1);
  });

  it('rejects incomplete, duplicate, or mismatched API responses', () => {
    const batch = [{ placeId: 'ChIJ_TEST_1234', refs: [{ id: 'S!P4', expectedText: 'A' }, { id: 'S!P5', expectedText: 'B' }] }];
    const good = (id: string) => ({
      placeId: 'ChIJ_TEST_1234',
      id,
      status: 'VERIFIED' as const,
      reason: 'ok',
      digipin: 'MC8T-J94K-LT',
    });

    expect(
      checkResolveResponse(batch, { uniquePlaceIds: 1, references: 2, results: [good('S!P4'), good('S!P5')] })
    ).toHaveLength(2);
    expect(() =>
      checkResolveResponse(batch, { uniquePlaceIds: 1, references: 2, results: [good('S!P4')] })
    ).toThrow();
    expect(() =>
      checkResolveResponse(batch, { uniquePlaceIds: 1, references: 2, results: [good('S!P4'), good('S!P4')] })
    ).toThrow();
    expect(() =>
      checkResolveResponse(batch, {
        uniquePlaceIds: 1,
        references: 2,
        results: [good('S!P4'), { ...good('S!P5'), digipin: 'BAD' }],
      })
    ).toThrow();
  });
});

describe('xlsx-xml multi-sheet preservation & patching', () => {
  function makeTestXlsx(): Uint8Array {
    const enc = (s: string) => new TextEncoder().encode(s);
    const workbookXml = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Ramanathapuram" sheetId="1" r:id="rId1"/><sheet name="Summary" sheetId="2" r:id="rId2"/></sheets></workbook>`;
    const wbRels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>`;
    const sheet1 = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData><row r="4"><c r="A4" t="inlineStr"><is><t>Original</t></is></c><c r="P4" s="7"/><c r="Q4"><f>1+2</f><v>3</v></c></row></sheetData><hyperlinks><hyperlink ref="H4" r:id="rIdLink1"/></hyperlinks></worksheet>`;
    const sheet1Rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdLink1" Target="https://www.google.com/maps/place/?q=place_id:ChIJ_TEST_1234"/></Relationships>`;
    const sheet2 = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Untouched</t></is></c></row></sheetData></worksheet>`;

    return zipSync({
      'xl/workbook.xml': enc(workbookXml),
      'xl/_rels/workbook.xml.rels': enc(wbRels),
      'xl/worksheets/sheet1.xml': enc(sheet1),
      'xl/worksheets/_rels/sheet1.xml.rels': enc(sheet1Rels),
      'xl/worksheets/sheet2.xml': enc(sheet2),
    });
  }

  it('preserves untouched sheets, formulas, styles, and verifies written DIGIPINs', () => {
    const origBytes = makeTestXlsx();
    const origCopy = new Uint8Array(origBytes);
    const archive = parseXlsxArchive(origBytes);

    expect(archive.sheets.map((s) => s.name)).toEqual(['Ramanathapuram', 'Summary']);
    const { formulas } = readXlsxSheet(archive, 'xl/worksheets/sheet1.xml');
    expect(formulas[3][16]).toBe('=1+2');

    const patchedBytes = buildPatchedWorkbook(archive, {
      'xl/worksheets/sheet1.xml': { P4: 'MC8T-J94K-LT' },
    });

    // Original buffer untouched
    expect(origBytes).toEqual(origCopy);

    const outFiles = unzipSync(patchedBytes);
    expect(outFiles['xl/worksheets/sheet2.xml']).toEqual(archive.files['xl/worksheets/sheet2.xml']);

    const outSheet1 = new TextDecoder().decode(outFiles['xl/worksheets/sheet1.xml']);
    expect(outSheet1).toContain('<c r="P4" s="7" t="inlineStr"><is><t>MC8T-J94K-LT</t></is></c>');
    expect(outSheet1).toContain('<c r="Q4"><f>1+2</f><v>3</v></c>');
  });

  it('refuses to overwrite formula or nonblank cells', () => {
    const archive = parseXlsxArchive(makeTestXlsx());
    expect(() =>
      patchSheetXml(archive.files['xl/worksheets/sheet1.xml'], { Q4: 'MC8T-J94K-LT' })
    ).toThrow(/not a physically blank cell/);
    expect(() =>
      patchSheetXml(archive.files['xl/worksheets/sheet1.xml'], { A4: 'MC8T-J94K-LT' })
    ).toThrow(/not a physically blank cell/);
  });

  it('maps column index to Excel letter accurately', () => {
    expect(colIndexToLetter(0)).toBe('A');
    expect(colIndexToLetter(15)).toBe('P');
    expect(colIndexToLetter(199)).toBe('GR');
  });
});

describe('session-auth cookie & token verification', () => {
  it('signs and verifies operator session cookies securely', () => {
    const secret = '0123456789abcdef0123456789abcdef';
    expect(verifyAutomationToken(secret, secret)).toBe(true);
    expect(verifyAutomationToken('wrong', secret)).toBe(false);

    const cookie = createSessionCookieValue(secret, 60);
    expect(verifySessionCookieValue(cookie, secret)).toBe(true);
    expect(verifySessionCookieValue(cookie + 'tamper', secret)).toBe(false);
    expect(verifySessionCookieValue(cookie, 'different-secret-0123456789abcdef')).toBe(false);
  });
});
