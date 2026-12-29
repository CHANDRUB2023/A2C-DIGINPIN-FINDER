/**
 * XML-preserving XLSX reader & cell patcher (Browser + Node compatible via `fflate`).
 * Mirrors `scripts/sheets/excel.py`:
 * - Never re-serializes unrelated ZIP parts, styles, merged cells, formulas, or other sheets.
 * - Reads cell values, formulas, shared strings, and worksheet hyperlink relationships.
 * - Patches only targeted blank `<c>` cells with `t="inlineStr"` and verifies every write.
 */

import { unzipSync, zipSync } from 'fflate';

const DIGIPIN_CODE_RE = /^[23456789CJKLMPFT]{4}-[23456789CJKLMPFT]{4}-[23456789CJKLMPFT]{2}$/;

export interface WorkbookSheetInfo {
  name: string;
  part: string;
}

export interface XlsxArchive {
  files: Record<string, Uint8Array>;
  sheets: WorkbookSheetInfo[];
  sharedStrings: string[];
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function getAttr(attrs: string, name: string): string {
  const m = attrs.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`));
  return m ? decodeXmlEntities(m[1]) : '';
}

function columnIndexFromA1(a1: string): number {
  const m = a1.match(/^[A-Z]+/);
  if (!m) throw new Error(`Invalid cell reference: ${a1}`);
  let n = 0;
  for (const ch of m[0]) {
    n = n * 26 + ch.charCodeAt(0) - 64;
  }
  return n - 1;
}

function normalizeZipPath(baseDir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = `${baseDir}/${target}`.split('/');
  const resolved: string[] = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') resolved.pop();
    else resolved.push(p);
  }
  return resolved.join('/');
}

function extractTextRuns(xmlFragment: string): string {
  const parts: string[] = [];
  const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let m: RegExpExecArray | null;
  while ((m = tRe.exec(xmlFragment)) !== null) {
    parts.push(decodeXmlEntities(m[1]));
  }
  return parts.join('');
}

export function parseXlsxArchive(bytes: Uint8Array): XlsxArchive {
  const files = unzipSync(bytes);
  const decoder = new TextDecoder('utf-8');

  const wbBytes = files['xl/workbook.xml'];
  const relsBytes = files['xl/_rels/workbook.xml.rels'];
  if (!wbBytes || !relsBytes) {
    throw new Error('Invalid XLSX: missing workbook.xml or workbook.xml.rels');
  }

  const wbXml = decoder.decode(wbBytes);
  const relsXml = decoder.decode(relsBytes);

  const relTargets = new Map<string, string>();
  const relRe = /<Relationship\b([^>]*?)\/?>/g;
  let rm: RegExpExecArray | null;
  while ((rm = relRe.exec(relsXml)) !== null) {
    const id = getAttr(rm[1], 'Id');
    const target = getAttr(rm[1], 'Target');
    if (id && target) relTargets.set(id, target);
  }

  const sheets: WorkbookSheetInfo[] = [];
  const sheetRe = /<sheet\b([^>]*?)\/?>/g;
  let sm: RegExpExecArray | null;
  while ((sm = sheetRe.exec(wbXml)) !== null) {
    const name = getAttr(sm[1], 'name');
    const rId = getAttr(sm[1], 'r:id');
    const target = relTargets.get(rId);
    if (!name || !target) continue;
    const part = normalizeZipPath('xl', target);
    if (part.startsWith('xl/worksheets/')) {
      sheets.push({ name, part });
    }
  }

  const sharedStrings: string[] = [];
  if (files['xl/sharedStrings.xml']) {
    const ssXml = decoder.decode(files['xl/sharedStrings.xml']);
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let sim: RegExpExecArray | null;
    while ((sim = siRe.exec(ssXml)) !== null) {
      sharedStrings.push(extractTextRuns(sim[1]));
    }
  }

  return { files, sheets, sharedStrings };
}

export function readXlsxSheet(
  archive: XlsxArchive,
  part: string
): { values: string[][]; formulas: string[][]; hyperlinks: Record<string, string> } {
  const xmlBytes = archive.files[part];
  if (!xmlBytes) throw new Error(`Worksheet part not found: ${part}`);
  const xml = new TextDecoder('utf-8').decode(xmlBytes);

  const values: string[][] = [];
  const formulas: string[][] = [];
  const hyperlinks: Record<string, string> = {};

  const rowRe = /<row\b([^>]*?)>([\s\S]*?)<\/row>/g;
  const cellRe = /<c\b([^>]*?)(?:\s*\/>|>([\s\S]*?)<\/c>)/g;

  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRe.exec(xml)) !== null) {
    const rowNumStr = getAttr(rowMatch[1], 'r');
    if (!rowNumStr) continue;
    const r = Number(rowNumStr) - 1;
    const rowBody = rowMatch[2];
    const rowv: string[] = [];
    const rowf: string[] = [];

    cellRe.lastIndex = 0;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(rowBody)) !== null) {
      const attrs = cellMatch[1];
      const body = cellMatch[2] || '';
      const ref = getAttr(attrs, 'r');
      if (!ref) throw new Error('Missing cell reference in worksheet XML');
      const j = columnIndexFromA1(ref);
      const typ = getAttr(attrs, 't');

      const vMatch = body.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/);
      const fMatch = body.match(/<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/);

      let value = vMatch ? decodeXmlEntities(vMatch[1]) : '';
      if (typ === 's' && value !== '') {
        value = archive.sharedStrings[Number(value)] ?? '';
      } else if (typ === 'inlineStr') {
        value = extractTextRuns(body);
      }

      while (rowv.length <= j) {
        rowv.push('');
        rowf.push('');
      }
      rowv[j] = value;
      rowf[j] = fMatch ? `=${decodeXmlEntities(fMatch[1])}` : '';
    }

    if (rowv.some(Boolean) || rowf.some(Boolean)) {
      while (values.length <= r) {
        values.push([]);
        formulas.push([]);
      }
      values[r] = rowv;
      formulas[r] = rowf;
    }
  }

  // Enrich hyperlink relationships (e.g. Google Maps links with friendly display text)
  const dir = part.slice(0, part.lastIndexOf('/'));
  const base = part.slice(part.lastIndexOf('/') + 1);
  const relPart = `${dir}/_rels/${base}.rels`;
  const relBytes = archive.files[relPart];
  if (relBytes) {
    const relXml = new TextDecoder('utf-8').decode(relBytes);
    const linkTargets = new Map<string, string>();
    const relRe = /<Relationship\b([^>]*?)\/?>/g;
    let rm: RegExpExecArray | null;
    while ((rm = relRe.exec(relXml)) !== null) {
      const id = getAttr(rm[1], 'Id');
      const target = getAttr(rm[1], 'Target');
      if (id && target) linkTargets.set(id, target);
    }

    const hlRe = /<hyperlink\b([^>]*?)\/?>/g;
    let hm: RegExpExecArray | null;
    while ((hm = hlRe.exec(xml)) !== null) {
      const a1 = getAttr(hm[1], 'ref');
      const rId = getAttr(hm[1], 'r:id');
      const dest = linkTargets.get(rId) || '';
      if (!/^[A-Z]+\d+$/.test(a1) || !dest) continue;
      hyperlinks[a1] = dest;
      const r = Number(a1.match(/\d+/)![0]) - 1;
      const j = columnIndexFromA1(a1);
      if (
        r < values.length &&
        j < (values[r]?.length ?? 0) &&
        !/place_id|query_place_id|\/places\//i.test(values[r][j])
      ) {
        formulas[r][j] = `${formulas[r][j]} ${dest}`;
      }
    }
  }

  return { values, formulas, hyperlinks };
}

export type CellPatchObject = {
  value: string;
  allowOverwrite?: boolean;
  isUrl?: boolean;
  isHeader?: boolean;
};

export type CellPatchValue = string | number | CellPatchObject;

const VERIFIED_MAPS_URL_RE = /^https:\/\/www\.google\.com\/maps\/place\/\?q=place_id:[A-Za-z0-9_%-]{10,255}$/;

function encodeXmlText(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function patchSheetXml(
  xmlBytes: Uint8Array,
  patches: Record<string, CellPatchValue>
): Uint8Array {
  const entries = Object.entries(patches);
  if (entries.length === 0) return xmlBytes;

  const byRow = new Map<number, Map<string, CellPatchValue>>();
  for (const [a1, val] of entries) {
    if (typeof val === 'number') {
      if (!Number.isFinite(val)) {
        throw new Error(`Invalid numeric coordinate for ${a1}: ${val}`);
      }
    } else if (typeof val === 'object') {
      if (val.isUrl && !VERIFIED_MAPS_URL_RE.test(val.value)) {
        throw new Error(`Invalid verified Google Maps URL for ${a1}: ${val.value}`);
      }
    } else if (!DIGIPIN_CODE_RE.test(val)) {
      throw new Error(`Invalid output DIGIPIN: ${val}`);
    }
    const rowNum = Number(a1.match(/\d+/)?.[0]);
    if (!Number.isFinite(rowNum)) throw new Error(`Invalid cell reference: ${a1}`);
    let rowMap = byRow.get(rowNum);
    if (!rowMap) {
      rowMap = new Map();
      byRow.set(rowNum, rowMap);
    }
    rowMap.set(a1, val);
  }

  const content = new TextDecoder('utf-8').decode(xmlBytes);
  const written = new Set<string>();

  const makePatchedCell = (a1: string, val: CellPatchValue, attrs?: string): string => {
    const cleanAttrs = (attrs || ` r="${a1}"`).replace(/\s+t="[^"]*"/g, '').replace(/\s*\/$/, '').trimEnd();
    if (typeof val === 'number') {
      return `<c${cleanAttrs}><v>${val}</v></c>`;
    }
    const strVal = typeof val === 'object' ? val.value : val;
    return `<c${cleanAttrs} t="inlineStr"><is><t>${encodeXmlText(strVal)}</t></is></c>`;
  };

  const rowRe = /<row\b([^>]*?\br="(\d+)"[^>]*?)>([\s\S]*?)<\/row>/g;
  const cellRe = /<c\b([^>]*?\br="([A-Z]+\d+)"[^>]*?)(?:\s*\/>|>([\s\S]*?)<\/c>)/g;

  const out = content.replace(rowRe, (fullRow, rowAttrs, rowNumStr, rowBody) => {
    const wanted = byRow.get(Number(rowNumStr));
    if (!wanted) return fullRow;

    const remaining = new Map(wanted);
    const chunks: string[] = [];
    let cursor = 0;

    cellRe.lastIndex = 0;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = cellRe.exec(rowBody)) !== null) {
      chunks.push(rowBody.slice(cursor, cMatch.index));
      const cAttrs = cMatch[1];
      const ref = cMatch[2];
      const cBody = cMatch[3] || '';

      const sortedKeys = [...remaining.keys()].sort((a, b) => columnIndexFromA1(a) - columnIndexFromA1(b));
      for (const a1 of sortedKeys) {
        if (columnIndexFromA1(a1) < columnIndexFromA1(ref)) {
          chunks.push(makePatchedCell(a1, remaining.get(a1)!));
          remaining.delete(a1);
          written.add(a1);
        }
      }

      if (remaining.has(ref)) {
        const patchVal = remaining.get(ref)!;
        const allowOverwrite = typeof patchVal === 'object' && Boolean(patchVal.allowOverwrite);
        const hasFormula = /<f\b/.test(cBody);
        if (hasFormula || (!allowOverwrite && cBody.trim() && !/^\s*(?:<v\s*\/>|<v>\s*<\/v>)\s*$/.test(cBody))) {
          throw new Error(`Target is not a physically blank cell: ${ref}`);
        }
        chunks.push(makePatchedCell(ref, patchVal, cAttrs));
        remaining.delete(ref);
        written.add(ref);
      } else {
        chunks.push(cMatch[0]);
      }

      cursor = cMatch.index + cMatch[0].length;
    }

    const leftoverKeys = [...remaining.keys()].sort((a, b) => columnIndexFromA1(a) - columnIndexFromA1(b));
    for (const a1 of leftoverKeys) {
      chunks.push(makePatchedCell(a1, remaining.get(a1)!));
      written.add(a1);
    }

    chunks.push(rowBody.slice(cursor));
    return `<row${rowAttrs}>${chunks.join('')}</row>`;
  });

  if (written.size !== entries.length) {
    throw new Error('Not every requested target cell could be located; refused export');
  }

  return new TextEncoder().encode(out);
}

function patchSheetHyperlinksAndRels(
  sheetXmlStr: string,
  relsBytes: Uint8Array | undefined,
  urlPatches: Record<string, string>
): { sheetXml: string; relsBytes: Uint8Array } {
  const decoder = new TextDecoder('utf-8');
  let relsXml = relsBytes
    ? decoder.decode(relsBytes)
    : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';

  // Collect existing relationship IDs
  const existingRelIds = new Set<string>();
  const relTagRe = /<Relationship\b([^>]*?)\/?>/g;
  let rm: RegExpExecArray | null;
  while ((rm = relTagRe.exec(relsXml)) !== null) {
    const id = getAttr(rm[1], 'Id');
    if (id) existingRelIds.add(id);
  }

  // Count how many <hyperlink> tags use each rId
  const ridUsageCount = new Map<string, number>();
  const hlTagRe = /<hyperlink\b([^>]*?)\/?>/g;
  let hm: RegExpExecArray | null;
  while ((hm = hlTagRe.exec(sheetXmlStr)) !== null) {
    const rid = getAttr(hm[1], 'r:id');
    if (rid) ridUsageCount.set(rid, (ridUsageCount.get(rid) || 0) + 1);
  }

  let nextIdx = 1;
  const allocRid = (): string => {
    while (existingRelIds.has(`rIdDigipin${nextIdx}`)) nextIdx++;
    const id = `rIdDigipin${nextIdx++}`;
    existingRelIds.add(id);
    return id;
  };

  let outSheet = sheetXmlStr;
  const newRels: string[] = [];
  const newHyperlinks: string[] = [];

  for (const [a1, targetUrl] of Object.entries(urlPatches)) {
    const encodedUrl = encodeXmlText(targetUrl);
    const cellHlRe = new RegExp(`<hyperlink\\b([^>]*\\bref="${a1}"[^>]*?)\\/?>`);
    const existingHl = outSheet.match(cellHlRe);

    if (existingHl) {
      const existingRid = getAttr(existingHl[1], 'r:id');
      const isShared = existingRid ? (ridUsageCount.get(existingRid) || 0) > 1 : true;
      if (existingRid && !isShared) {
        // Update Target in relsXml in place
        const relEntryRe = new RegExp(`(<Relationship\\b[^>]*\\bId="${existingRid}"[^>]*?\\bTarget=")([^"]*)("[^>]*?>)`);
        if (relEntryRe.test(relsXml)) {
          relsXml = relsXml.replace(relEntryRe, `$1${encodedUrl}$3`);
        } else {
          newRels.push(
            `<Relationship Id="${existingRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${encodedUrl}" TargetMode="External"/>`
          );
        }
      } else {
        // Shared or missing rId: allocate a dedicated rId for this cell
        const newRid = allocRid();
        if (existingRid) ridUsageCount.set(existingRid, (ridUsageCount.get(existingRid) || 1) - 1);
        newRels.push(
          `<Relationship Id="${newRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${encodedUrl}" TargetMode="External"/>`
        );
        const updatedAttrs = existingHl[1].includes('r:id=')
          ? existingHl[1].replace(/\br:id="[^"]*"/, `r:id="${newRid}"`)
          : `${existingHl[1]} r:id="${newRid}"`;
        outSheet = outSheet.replace(cellHlRe, `<hyperlink${updatedAttrs}/>`);
      }
    } else {
      const newRid = allocRid();
      newRels.push(
        `<Relationship Id="${newRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${encodedUrl}" TargetMode="External"/>`
      );
      newHyperlinks.push(`<hyperlink ref="${a1}" r:id="${newRid}"/>`);
    }
  }

  if (newRels.length > 0) {
    relsXml = relsXml.replace('</Relationships>', `${newRels.join('')}</Relationships>`);
  }

  if (newHyperlinks.length > 0) {
    if (!outSheet.includes('xmlns:r=')) {
      outSheet = outSheet.replace(
        '<worksheet',
        '<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
      );
    }
    if (outSheet.includes('</hyperlinks>')) {
      outSheet = outSheet.replace('</hyperlinks>', `${newHyperlinks.join('')}</hyperlinks>`);
    } else if (outSheet.includes('</mergeCells>')) {
      outSheet = outSheet.replace('</mergeCells>', `</mergeCells><hyperlinks>${newHyperlinks.join('')}</hyperlinks>`);
    } else if (outSheet.includes('</sheetData>')) {
      outSheet = outSheet.replace('</sheetData>', `</sheetData><hyperlinks>${newHyperlinks.join('')}</hyperlinks>`);
    } else {
      outSheet = outSheet.replace('</worksheet>', `<hyperlinks>${newHyperlinks.join('')}</hyperlinks></worksheet>`);
    }
  }

  return {
    sheetXml: outSheet,
    relsBytes: new TextEncoder().encode(relsXml),
  };
}

export function buildPatchedWorkbook(
  archive: XlsxArchive,
  patchesByPart: Record<string, Record<string, CellPatchValue>>
): Uint8Array {
  const nextFiles: Record<string, Uint8Array> = { ...archive.files };

  for (const [part, patches] of Object.entries(patchesByPart)) {
    if (!patches || Object.keys(patches).length === 0) continue;
    const origBytes = archive.files[part];
    if (!origBytes) throw new Error(`Worksheet part not found: ${part}`);

    let patchedSheetBytes = patchSheetXml(origBytes, patches);

    const urlPatches: Record<string, string> = {};
    for (const [a1, val] of Object.entries(patches)) {
      if (typeof val === 'object' && val.isUrl) {
        urlPatches[a1] = val.value;
      }
    }

    if (Object.keys(urlPatches).length > 0) {
      const dir = part.slice(0, part.lastIndexOf('/'));
      const base = part.slice(part.lastIndexOf('/') + 1);
      const relPart = `${dir}/_rels/${base}.rels`;
      const { sheetXml, relsBytes } = patchSheetHyperlinksAndRels(
        new TextDecoder('utf-8').decode(patchedSheetBytes),
        nextFiles[relPart],
        urlPatches
      );
      patchedSheetBytes = new TextEncoder().encode(sheetXml);
      nextFiles[relPart] = relsBytes;
    }

    nextFiles[part] = patchedSheetBytes;
  }

  const outBytes = zipSync(nextFiles, { level: 6 });

  // Verify every written cell AND every native hyperlink target by re-parsing the output archive
  const verifyArchive = parseXlsxArchive(outBytes);
  for (const [part, patches] of Object.entries(patchesByPart)) {
    if (!patches || Object.keys(patches).length === 0) continue;
    const { values, hyperlinks } = readXlsxSheet(verifyArchive, part);
    for (const [a1, expectedVal] of Object.entries(patches)) {
      const r = Number(a1.match(/\d+/)![0]) - 1;
      const c = columnIndexFromA1(a1);
      const actual = values[r]?.[c] ?? '';
      if (typeof expectedVal === 'number') {
        if (Math.abs(Number(actual) - expectedVal) > 1e-12) {
          throw new Error(`Write verification failed at ${part}!${a1}: expected ${expectedVal}, got ${actual}`);
        }
      } else {
        const expectedStr = typeof expectedVal === 'object' ? expectedVal.value : expectedVal;
        if (actual !== expectedStr) {
          throw new Error(`Write verification failed at ${part}!${a1}: expected ${expectedStr}, got ${actual}`);
        }
        if (typeof expectedVal === 'object' && expectedVal.isUrl) {
          if (hyperlinks[a1] !== expectedStr) {
            throw new Error(
              `Native hyperlink verification failed at ${part}!${a1}: expected ${expectedStr}, got ${hyperlinks[a1] || '(missing)'}`
            );
          }
        }
      }
    }
  }

  return outBytes;
}
