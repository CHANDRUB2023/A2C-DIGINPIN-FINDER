'use client';

import { useState, useEffect, useRef } from 'react';
import {
  Upload,
  FileSpreadsheet,
  Download,
  Loader2,
  Play,
  Pause,
  RotateCcw,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  Lock,
  Unlock,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import type { BulkResultItem } from '@/app/api/bulk/route';
import {
  parseXlsxArchive,
  readXlsxSheet,
  buildPatchedWorkbook,
  type CellPatchValue,
  type XlsxArchive,
} from '@/lib/spreadsheet/xlsx-xml';
import {
  scanDistrictSheet,
  scanWithManualMapping,
  buildPlaceJobs,
  checkResolveResponse,
  summarizeEntries,
  generateAuditCsv,
  isValidDigipinCode,
  runIntegrityAudit,
  generateIntegrityAuditCsv,
  generateLinkAuditCsv,
  type ManifestEntry,
  type SheetEntry,
  type SheetSummary,
} from '@/lib/spreadsheet/strict-sheet';
import {
  generateSchemaReportCsv,
  type SchemaValidationResult,
} from '@/lib/spreadsheet/schema-validator';
import {
  analyzeWorksheetUniversally,
  type ManualColumnMapping,
  type UniversalSheetAnalysis,
} from '@/lib/spreadsheet/universal-detector';

const PILOT_UNIQUE_PLACE_IDS = 50;
const INTERNAL_BATCH_SIZE = 50;
const MAX_RETRY_ATTEMPTS = 3;

interface SheetCandidateInfo {
  name: string;
  part: string;
  isDistrict: boolean;
  analysis?: UniversalSheetAnalysis;
  values?: string[][];
  formulas?: string[][];
  schema?: SchemaValidationResult;
  error?: string;
}

interface StrictCheckpoint {
  workbookHash: string;
  selectedSheets: string[];
  entries: SheetEntry[];
  updatedAt: string;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const hashBuffer = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export default function BulkProcessor() {
  // Shared upload state
  const [mode, setMode] = useState<'idle' | 'flat' | 'strict'>('idle');
  const [fileName, setFileName] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Flat-file (<= 50 rows) state
  const [isFlatProcessing, setIsFlatProcessing] = useState(false);
  const [flatProgress] = useState(0);
  const [flatResults, setFlatResults] = useState<BulkResultItem[]>([]);

  // Strict / universal workbook state
  const [archive, setArchive] = useState<XlsxArchive | null>(null);
  const [fileFormat, setFileFormat] = useState<'xlsx' | 'xls' | 'csv'>('xlsx');
  const [formatNotice, setFormatNotice] = useState<string | null>(null);
  const [workbookHash, setWorkbookHash] = useState<string>('');
  const [sheetInfos, setSheetInfos] = useState<SheetCandidateInfo[]>([]);
  const [selectedSheets, setSelectedSheets] = useState<string[]>([]);
  const [manualMappings, setManualMappings] = useState<Record<string, ManualColumnMapping>>({});
  const [newHeaderCellsByPart, setNewHeaderCellsByPart] = useState<Record<string, Record<string, string>>>({});
  const [entries, setEntries] = useState<SheetEntry[]>([]);
  const [manifest, setManifest] = useState<ManifestEntry[]>([]);
  const [schemaResults, setSchemaResults] = useState<SchemaValidationResult[]>([]);
  const [apiRequestCount, setApiRequestCount] = useState(0);
  const [currentBatchNum, setCurrentBatchNum] = useState(0);
  const [totalPlannedBatches, setTotalPlannedBatches] = useState(0);
  const [dryRunComplete, setDryRunComplete] = useState(false);
  const [orphanInfo, setOrphanInfo] = useState<Record<string, number[]>>({});

  // Operator session & approval state
  const [sessionStatus, setSessionStatus] = useState<{
    authenticated: boolean;
    exportAllowed: boolean;
    googleConfigured: boolean;
  }>({ authenticated: false, exportAllowed: false, googleConfigured: false });
  const [tokenInput, setTokenInput] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [paidRunApproved, setPaidRunApproved] = useState(false);

  // Batch execution state
  const [isRunning, setIsRunning] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [runMessage, setRunMessage] = useState<string>('');
  const pauseRequestedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/spreadsheet/session', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          setSessionStatus(data);
        }
      })
      .catch(() => {
        // Ignore network errors on mount
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const checkpointKey = (hash: string, sheets: string[]) =>
    `digipin_strict_cp_${hash.slice(0, 16)}_${sheets.slice().sort().join('|')}`;

  const saveCheckpoint = (hash: string, sheets: string[], nextEntries: SheetEntry[]) => {
    try {
      const payload: StrictCheckpoint = {
        workbookHash: hash,
        selectedSheets: sheets,
        entries: nextEntries,
        updatedAt: new Date().toISOString(),
      };
      localStorage.setItem(checkpointKey(hash, sheets), JSON.stringify(payload));
    } catch {
      // Ignore quota errors
    }
  };

  const loadCheckpoint = (hash: string, sheets: string[]): StrictCheckpoint | null => {
    try {
      const raw = localStorage.getItem(checkpointKey(hash, sheets));
      if (!raw) return null;
      const parsed = JSON.parse(raw) as StrictCheckpoint;
      if (parsed.workbookHash !== hash) return null;
      return parsed;
    } catch {
      return null;
    }
  };

  const handleAuthenticate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenInput.trim()) return;
    setAuthLoading(true);
    setErrorBanner(null);
    try {
      const res = await fetch('/api/spreadsheet/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: tokenInput.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorBanner(data.error || 'Authorization failed.');
      } else {
        setSessionStatus(data);
        setTokenInput('');
      }
    } catch {
      setErrorBanner('Failed to reach authorization endpoint.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLogout = async () => {
    await fetch('/api/spreadsheet/session', { method: 'DELETE' });
    setSessionStatus((s) => ({ ...s, authenticated: false }));
    setPaidRunApproved(false);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setErrorBanner(null);
    setFormatNotice(null);
    setFileName(file.name);
    setFlatResults([]);
    setEntries([]);
    setManifest([]);
    setSchemaResults([]);
    setNewHeaderCellsByPart({});
    setDryRunComplete(false);
    setIsPaused(false);
    setRunMessage('');

    try {
      const arrayBuffer = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuffer);
      const lowerName = file.name.toLowerCase();
      const ext: 'xlsx' | 'xls' | 'csv' = lowerName.endsWith('.csv')
        ? 'csv'
        : lowerName.endsWith('.xls')
          ? 'xls'
          : 'xlsx';
      setFileFormat(ext);

      const hash = await sha256Hex(bytes);
      setWorkbookHash(hash);

      let parsedArchive: XlsxArchive | null = null;
      const infos: SheetCandidateInfo[] = [];

      if (ext === 'xlsx') {
        parsedArchive = parseXlsxArchive(bytes);
        for (const s of parsedArchive.sheets) {
          try {
            const { values, formulas } = readXlsxSheet(parsedArchive, s.part);
            const analysis = analyzeWorksheetUniversally(s.name, values);
            infos.push({
              name: s.name,
              part: s.part,
              isDistrict: true,
              analysis,
              values,
              formulas,
              schema: analysis.a2cSchema,
            });
          } catch (err) {
            infos.push({
              name: s.name,
              part: s.part,
              isDistrict: false,
              error: err instanceof Error ? err.message : 'Unable to read worksheet',
            });
          }
        }
      } else {
        setFormatNotice(
          ext === 'csv'
            ? 'CSV format detected: CSV files do not support multiple sheets, styles, or Excel formulas. Enriched output will be exported as a new .xlsx workbook.'
            : 'Legacy .xls format detected: Binary .xls formatting/macros cannot be preserved losslessly. Enriched output will be exported as a new .xlsx workbook.'
        );
        const wb = XLSX.read(arrayBuffer, { type: 'array' });
        for (let sIdx = 0; sIdx < wb.SheetNames.length; sIdx++) {
          const sName = wb.SheetNames[sIdx];
          const ws = wb.Sheets[sName];
          const rawRows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' });
          const values: string[][] = rawRows.map((row) =>
            Array.isArray(row) ? row.map((v) => String(v ?? '')) : []
          );
          const formulas: string[][] = values.map((row) => row.map(() => ''));
          for (const [addr, cellObj] of Object.entries(ws)) {
            if (addr.startsWith('!') || !cellObj || typeof cellObj !== 'object') continue;
            const c = cellObj as { f?: string; l?: { Target?: string } };
            const decoded = XLSX.utils.decode_cell(addr);
            if (!formulas[decoded.r]) formulas[decoded.r] = [];
            if (c.f) formulas[decoded.r][decoded.c] = `=${c.f}`;
            else if (c.l?.Target) formulas[decoded.r][decoded.c] = c.l.Target;
          }
          const analysis = analyzeWorksheetUniversally(sName, values);
          infos.push({
            name: sName,
            part: `sheet-${sIdx + 1}`,
            isDistrict: true,
            analysis,
            values,
            formulas,
            schema: analysis.a2cSchema,
          });
        }
      }

      const initialMappings: Record<string, ManualColumnMapping> = {};
      for (const info of infos) {
        if (info.analysis) {
          initialMappings[info.name] = info.analysis.suggestedMapping;
        }
      }

      setMode('strict');
      setArchive(parsedArchive);
      setSheetInfos(infos);
      setManualMappings(initialMappings);

      const eligibleSheets = infos.filter((i) => i.isDistrict);
      const ramanathapuram = eligibleSheets.find(
        (d) => d.name.trim().toLowerCase() === 'ramanathapuram'
      );
      setSelectedSheets(
        ramanathapuram
          ? [ramanathapuram.name]
          : eligibleSheets.length > 0
            ? [eligibleSheets[0].name]
            : []
      );
      return;
    } catch (error) {
      console.error('Bulk upload error:', error);
      setErrorBanner(
        error instanceof Error ? error.message : 'Failed to parse uploaded workbook.'
      );
    } finally {
      setIsFlatProcessing(false);
    }
  };

  const toggleSheetSelection = (name: string) => {
    setSelectedSheets((prev) =>
      prev.includes(name) ? prev.filter((s) => s !== name) : [...prev, name]
    );
    setDryRunComplete(false);
    setEntries([]);
  };

  const runDryRunValidation = () => {
    if (selectedSheets.length === 0) return;
    setErrorBanner(null);

    const existingCp = loadCheckpoint(workbookHash, selectedSheets);
    const cpMap = new Map<string, SheetEntry>();
    if (existingCp) {
      for (const e of existingCp.entries) {
        cpMap.set(e.id, e);
      }
    }

    const allEntries: SheetEntry[] = [];
    const allManifest: ManifestEntry[] = [];
    const allSchemas: SchemaValidationResult[] = [];
    const nextHeaderCells: Record<string, Record<string, string>> = {};
    const orphans: Record<string, number[]> = {};

    try {
      for (const sheetName of selectedSheets) {
        const info = sheetInfos.find((s) => s.name === sheetName);
        if (!info || !info.values || !info.formulas) {
          throw new Error(`Sheet "${sheetName}" could not be read.`);
        }
        const values = info.values;
        const formulas = info.formulas;
        const mode = info.analysis?.mode;

        const plan =
          mode === 'A2C_DISTRICT'
            ? scanDistrictSheet(sheetName, values, formulas, {
                allowPartialSchema: true,
                allowTextSearchFallback: true,
                workbookId: workbookHash,
              })
            : scanWithManualMapping(
                sheetName,
                values,
                formulas,
                manualMappings[sheetName] || info.analysis!.suggestedMapping,
                { workbookId: workbookHash }
              );

        if (plan.newHeaderCells) {
          nextHeaderCells[info.part] = plan.newHeaderCells;
        }
        if (plan.schemaValidation) allSchemas.push(plan.schemaValidation);
        if (plan.manifest) allManifest.push(...plan.manifest);
        if (plan.orphanRows.length > 0) {
          orphans[sheetName] = plan.orphanRows;
        }
        for (const entry of plan.entries) {
          const prev = cpMap.get(entry.id);
          if (prev && prev.fingerprint === entry.fingerprint) {
            allEntries.push(prev);
          } else {
            allEntries.push(entry);
          }
        }
      }
      setEntries(allEntries);
      setManifest(allManifest);
      setSchemaResults(allSchemas);
      setNewHeaderCellsByPart(nextHeaderCells);
      setOrphanInfo(orphans);
      setDryRunComplete(true);
      setRunMessage(
        existingCp
          ? `Dry-run complete (restored checkpoint from ${new Date(existingCp.updatedAt).toLocaleString()}).`
          : 'Zero-cost dry-run validation complete. Review counts before starting any paid API run.'
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Dry-run validation failed.');
    }
  };

  const executeBatchRun = async (options: {
    maxUniqueIds?: number;
    retryMode?: boolean;
  }) => {
    if (!dryRunComplete) return;
    if (!sessionStatus.authenticated) {
      setErrorBanner('Operator authorization required before running paid API processing.');
      return;
    }
    if (!paidRunApproved) {
      setErrorBanner('Please check the approval box before starting paid API processing.');
      return;
    }

    pauseRequestedRef.current = false;
    setIsRunning(true);
    setIsPaused(false);
    setErrorBanner(null);

    const targetStatuses: SheetEntry['status'][] = options.retryMode
      ? ['RETRY_PENDING', 'FAILED']
      : ['PENDING', 'RETRY_PENDING'];

    const currentEntries = entries.map((e) => ({ ...e }));
    const entryById = new Map(currentEntries.map((e) => [e.id, e]));

    const allJobs = buildPlaceJobs(currentEntries, targetStatuses);
    const jobsToRun =
      options.maxUniqueIds !== undefined ? allJobs.slice(0, options.maxUniqueIds) : allJobs;

    if (jobsToRun.length === 0) {
      setRunMessage('No eligible pending/retry locations remaining.');
      setIsRunning(false);
      return;
    }

    const totalBatches = Math.ceil(jobsToRun.length / INTERNAL_BATCH_SIZE);
    setTotalPlannedBatches(totalBatches);

    try {
      for (let i = 0; i < jobsToRun.length; i += INTERNAL_BATCH_SIZE) {
        if (pauseRequestedRef.current) {
          setIsPaused(true);
          setRunMessage(
            `Paused after processing ${i} of ${jobsToRun.length} unique locations. Checkpoint saved.`
          );
          break;
        }

        const batchNum = Math.floor(i / INTERNAL_BATCH_SIZE) + 1;
        setCurrentBatchNum(batchNum);
        const batch = jobsToRun.slice(i, i + INTERNAL_BATCH_SIZE);
        setRunMessage(
          `Processing batch ${batchNum} of ${totalBatches} (${Math.min(
            i + batch.length,
            jobsToRun.length
          )} / ${jobsToRun.length} unique locations)...`
        );

        let batchResults = null;
        let lastError = 'Request failed';

        for (let attempt = 0; attempt < MAX_RETRY_ATTEMPTS; attempt++) {
          try {
            setApiRequestCount((c) => c + 1);
            const res = await fetch('/api/spreadsheet/web-resolve', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ jobs: batch }),
            });

            if (res.status === 200) {
              const body = await res.json();
              batchResults = checkResolveResponse(batch, body);
              break;
            }

            const errBody = await res.json().catch(() => ({}));
            lastError = errBody.error || `HTTP ${res.status}`;

            if (res.status !== 408 && res.status !== 429 && res.status < 500) {
              throw new Error(lastError);
            }
          } catch (err) {
            lastError = err instanceof Error ? err.message : 'Network error';
            if (
              lastError.includes('Unauthorized') ||
              lastError.includes('Persistent export not enabled') ||
              lastError.includes('not configured')
            ) {
              throw err;
            }
          }

          if (attempt < MAX_RETRY_ATTEMPTS - 1) {
            const jitterMs = Math.floor(Math.random() * 400);
            await new Promise((r) => setTimeout(r, 1000 * Math.pow(2, attempt) + jitterMs));
          }
        }

        if (!batchResults) {
          for (const job of batch) {
            for (const ref of job.refs) {
              const entry = entryById.get(ref.id);
              if (!entry) continue;
              entry.attempts += 1;
              entry.status = entry.attempts >= MAX_RETRY_ATTEMPTS ? 'FAILED' : 'RETRY_PENDING';
              entry.reason = lastError;
              entry.digipin = undefined;
            }
          }
        } else {
          // Verify source fingerprints before accepting any result
          const freshFingerprints = new Map<string, string>();
          for (const sheetName of selectedSheets) {
            const info = sheetInfos.find((s) => s.name === sheetName);
            if (!info || !info.values || !info.formulas) continue;
            const freshPlan =
              info.analysis?.mode === 'A2C_DISTRICT'
                ? scanDistrictSheet(sheetName, info.values, info.formulas, {
                    allowPartialSchema: true,
                    allowTextSearchFallback: true,
                    workbookId: workbookHash,
                  })
                : scanWithManualMapping(
                    sheetName,
                    info.values,
                    info.formulas,
                    manualMappings[sheetName] || info.analysis!.suggestedMapping,
                    { workbookId: workbookHash }
                  );
            for (const fe of freshPlan.entries) {
              freshFingerprints.set(fe.id, fe.fingerprint);
            }
          }

          for (const r of batchResults) {
            const entry = entryById.get(r.id);
            if (!entry) continue;
            entry.attempts += 1;

            if (freshFingerprints.get(entry.id) !== entry.fingerprint) {
              entry.status = 'REVIEW_REQUIRED';
              entry.reason = 'Source cell changed since dry-run; refused write';
              entry.digipin = undefined;
              continue;
            }

            if (r.status === 'VERIFIED' && r.digipin && isValidDigipinCode(r.digipin)) {
              entry.status = 'VERIFIED';
              entry.reason = r.reason;
              entry.digipin = r.digipin;
              entry.verifiedName = r.verifiedName;
              entry.verifiedLat = r.lat;
              entry.verifiedLon = r.lon;
              entry.verifiedPlaceId = r.placeId;
              entry.verifiedMapsUrl = r.verifiedMapsUrl;
              entry.linkStatus = r.linkStatus;
              entry.linkReason = r.linkReason;
              entry.evidence = r.evidence;
            } else if (r.status === 'RETRY_PENDING') {
              entry.status = entry.attempts >= MAX_RETRY_ATTEMPTS ? 'FAILED' : 'RETRY_PENDING';
              entry.reason = r.reason;
              entry.digipin = undefined;
              entry.verifiedLat = undefined;
              entry.verifiedLon = undefined;
              entry.verifiedMapsUrl = undefined;
            } else {
              entry.status = r.status;
              entry.reason = r.reason;
              entry.digipin = undefined;
              entry.verifiedLat = undefined;
              entry.verifiedLon = undefined;
              entry.verifiedMapsUrl = undefined;
              entry.linkStatus = r.linkStatus;
              entry.linkReason = r.linkReason;
            }
          }
        }

        const snapshot = currentEntries.map((e) => ({ ...e }));
        setEntries(snapshot);
        saveCheckpoint(workbookHash, selectedSheets, snapshot);
      }

      if (!pauseRequestedRef.current) {
        const remainingPending = currentEntries.filter((e) =>
          ['PENDING', 'RETRY_PENDING'].includes(e.status)
        ).length;
        setRunMessage(
          remainingPending > 0
            ? `Processed ${jobsToRun.length} unique locations. ${remainingPending} entries still pending (run Full Workbook Mode or Resume to continue).`
            : `Completed all ${jobsToRun.length} unique locations across ${totalBatches} batch(es). Checkpoint saved.`
        );
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Batch processing stopped due to error.');
    } finally {
      setIsRunning(false);
    }
  };

  const handleDownloadUpdatedWorkbook = () => {
    if (entries.length === 0) return;
    setErrorBanner(null);

    try {
      const integrity = runIntegrityAudit(manifest, entries);
      if (!integrity.passed) {
        const failedMsg = integrity.checks
          .filter((c) => !c.passed)
          .map((c) => `${c.check}: ${c.details}`)
          .join('; ');
        setErrorBanner(`Integrity audit blocked export: ${failedMsg}`);
        return;
      }

      const patchesByPart: Record<string, Record<string, CellPatchValue>> = {};
      const nextEntries = entries.map((e) => ({ ...e }));

      for (const sheetName of selectedSheets) {
        const info = sheetInfos.find((s) => s.name === sheetName);
        if (!info || !info.values || !info.formulas) continue;

        const freshPlan =
          info.analysis?.mode === 'A2C_DISTRICT'
            ? scanDistrictSheet(sheetName, info.values, info.formulas, {
                allowPartialSchema: true,
                allowTextSearchFallback: true,
                workbookId: workbookHash,
              })
            : scanWithManualMapping(
                sheetName,
                info.values,
                info.formulas,
                manualMappings[sheetName] || info.analysis!.suggestedMapping,
                { workbookId: workbookHash }
              );
        const freshById = new Map(freshPlan.entries.map((fe) => [fe.id, fe]));
        const patches: Record<string, CellPatchValue> = {};

        const headerAdds = newHeaderCellsByPart[info.part];
        if (headerAdds) {
          for (const [hA1, hTitle] of Object.entries(headerAdds)) {
            patches[hA1] = { value: hTitle, isHeader: true };
          }
        }

        for (const e of nextEntries) {
          if (e.sheet !== sheetName) continue;
          if ((e.status === 'VERIFIED' || e.status === 'APPLIED') && e.digipin) {
            const fresh = freshById.get(e.id);
            if (!fresh || fresh.fingerprint !== e.fingerprint) {
              e.status = 'REVIEW_REQUIRED';
              e.reason = 'Source cell changed before export; write refused';
              e.digipin = undefined;
              e.verifiedLat = undefined;
              e.verifiedLon = undefined;
              continue;
            }
            if (e.needsLat && e.verifiedLat !== undefined) patches[e.latA1] = e.verifiedLat;
            if (e.needsLon && e.verifiedLon !== undefined) patches[e.lonA1] = e.verifiedLon;
            if (e.needsDigipin) patches[e.a1] = e.digipin;
            if (
              e.verifiedMapsUrl &&
              !e.linkHasFormula &&
              (e.linkStatus === 'LINK_CORRECTED' || (e.linkStatus === 'LINK_ADDED' && e.needsLink))
            ) {
              patches[e.linkA1] = {
                value: e.verifiedMapsUrl,
                allowOverwrite: e.linkStatus === 'LINK_CORRECTED',
                isUrl: true,
              };
            }
            e.status = 'APPLIED';
          }
        }

        if (Object.keys(patches).length > 0) {
          patchesByPart[info.part] = patches;
        }
      }

      let outBytes: Uint8Array;
      if (archive && fileFormat === 'xlsx') {
        outBytes = buildPatchedWorkbook(archive, patchesByPart);
      } else {
        // Export .xls / .csv uploads as a clean .xlsx workbook via SheetJS
        const wb = XLSX.utils.book_new();
        for (const info of sheetInfos) {
          const grid = (info.values || []).map((r) => [...r]);
          const patches = patchesByPart[info.part] || {};
          for (const [a1, val] of Object.entries(patches)) {
            const decoded = XLSX.utils.decode_cell(a1);
            while (grid.length <= decoded.r) grid.push([]);
            while (grid[decoded.r].length <= decoded.c) grid[decoded.r].push('');
            grid[decoded.r][decoded.c] =
              typeof val === 'object' ? val.value : String(val);
          }
          const ws = XLSX.utils.aoa_to_sheet(grid);
          XLSX.utils.book_append_sheet(wb, ws, info.name.slice(0, 31));
        }
        const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
        outBytes = new Uint8Array(buf);
      }

      setEntries(nextEntries);
      saveCheckpoint(workbookHash, selectedSheets, nextEntries);

      const copyBytes = new Uint8Array(outBytes.byteLength);
      copyBytes.set(outBytes);
      const blob = new Blob([copyBytes.buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const baseName = (fileName || 'Districts').replace(/\.(xlsx|xls|csv)$/i, '');
      a.href = url;
      a.download = `${baseName}_DIGIPIN_${Date.now()}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Failed to generate verified Excel workbook.'
      );
    }
  };

  const handleDownloadAuditReport = () => {
    if (entries.length === 0) return;
    const csv = generateAuditCsv(entries);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const baseName = (fileName || 'Districts').replace(/\.xlsx$/i, '');
    a.href = url;
    a.download = `${baseName}_Audit_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadSchemaReport = () => {
    if (schemaResults.length === 0) return;
    const csv = generateSchemaReportCsv(schemaResults);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const baseName = (fileName || 'Districts').replace(/\.xlsx$/i, '');
    a.href = url;
    a.download = `${baseName}_Schema_Validation_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadIntegrityReport = () => {
    if (entries.length === 0) return;
    const report = runIntegrityAudit(manifest, entries);
    const csv = generateIntegrityAuditCsv(report);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const baseName = (fileName || 'Districts').replace(/\.xlsx$/i, '');
    a.href = url;
    a.download = `${baseName}_Integrity_Audit_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadLinkAuditReport = () => {
    if (entries.length === 0) return;
    const csv = generateLinkAuditCsv(entries);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const baseName = (fileName || 'Districts').replace(/\.xlsx$/i, '');
    a.href = url;
    a.download = `${baseName}_Link_Correction_Audit_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadFlatResults = () => {
    if (flatResults.length === 0) return;
    const exportRows = flatResults.map((r) => ({
      ID: r.id,
      'Input Query': r.query,
      Status: r.status,
      'Matched Name': r.matchedName || '',
      'Matched Address': r.matchedAddress || '',
      Latitude: r.lat || '',
      Longitude: r.lon || '',
      DIGIPIN: r.digipin || '',
      Pincode: r.pincode || '',
      District: r.district || '',
      State: r.state || '',
      'Confidence Score': r.confidenceScore || 0,
      Source: r.source || '',
      Error: r.error || '',
    }));

    const worksheet = XLSX.utils.json_to_sheet(exportRows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'DIGIPIN_Bulk_Results');
    XLSX.writeFile(workbook, `DIGIPIN_Bulk_Export_${Date.now()}.xlsx`);
  };

  const summary: SheetSummary | null = dryRunComplete ? summarizeEntries(entries) : null;
  const filledCount = summary ? summary.statuses.VERIFIED + summary.statuses.APPLIED : 0;
  const existingCount = summary
    ? summary.statuses.EXISTING_UNVALIDATED +
      summary.statuses.EXISTING_INVALID +
      summary.statuses.EXISTING_FORMULA
    : 0;
  const failedCount = summary ? summary.statuses.FAILED + summary.statuses.NOT_FOUND : 0;
  const pendingCount = summary ? summary.statuses.PENDING + summary.statuses.RETRY_PENDING : 0;
  const retryableCount = summary ? summary.statuses.RETRY_PENDING + summary.statuses.FAILED : 0;

  const linkVerifiedCount = entries.filter((e) => e.linkStatus === 'LINK_VERIFIED').length;
  const linkCorrectedCount = entries.filter((e) => e.linkStatus === 'LINK_CORRECTED').length;
  const linkAddedCount = entries.filter((e) => e.linkStatus === 'LINK_ADDED').length;
  const linkIncorrectDetectedCount = entries.filter(
    (e) => e.linkStatus === 'LINK_CORRECTED' || e.linkStatus === 'LINK_MISMATCH'
  ).length;
  const linkUnverifiedSkippedCount = entries.filter(
    (e) => e.linkStatus === 'LINK_UNVERIFIED' || e.linkStatus === 'EXISTING_COORDINATE_CONFLICT'
  ).length;

  const flatMatchedCount = flatResults.filter((r) => r.status === 'MATCHED').length;
  const flatAmbiguousCount = flatResults.filter((r) => r.status === 'AMBIGUOUS').length;
  const flatFailedCount = flatResults.filter(
    (r) => r.status === 'NOT_FOUND' || r.status === 'VALIDATION_FAILED'
  ).length;

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
      <div className="flex items-center justify-between pb-3 border-b border-slate-100">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold">
            <FileSpreadsheet className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900">Bulk Location DIGIPIN Processor</h3>
            <p className="text-xs text-slate-500">
              Supports 29-group district workbooks (strict Place ID verification) or flat CSV/XLSX (up to 50 rows)
            </p>
          </div>
        </div>
      </div>

      {/* File Upload Drop Area */}
      <div className="border-2 border-dashed border-slate-200 hover:border-blue-400 rounded-xl p-5 text-center bg-slate-50 hover:bg-blue-50/50 transition-colors relative cursor-pointer">
        <input
          type="file"
          accept=".csv, .xlsx, .xls"
          onChange={handleFileUpload}
          disabled={isFlatProcessing || isRunning}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        />
        <div className="flex flex-col items-center justify-center gap-1.5 text-slate-600">
          <Upload className="w-7 h-7 text-blue-600" />
          <span className="text-xs font-bold text-slate-800">
            {fileName ? `Loaded: ${fileName}` : 'Click or drag & drop Excel (.xlsx) or CSV file here'}
          </span>
          <span className="text-[11px] text-slate-400">
            Multi-sheet 29-group district workbooks automatically open in strict verification mode
          </span>
        </div>
      </div>

      {errorBanner && (
        <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
          <span>{errorBanner}</span>
        </div>
      )}

      {/* STRICT / UNIVERSAL WORKBOOK MODE */}
      {mode === 'strict' && sheetInfos.length > 0 && (
        <div className="space-y-4">
          {formatNotice && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900">
              {formatNotice}
            </div>
          )}
          {/* District Selection */}
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800">
                1. Select District Worksheet(s) ({sheetInfos.filter((s) => s.isDistrict).length} detected)
              </span>
              <button
                type="button"
                onClick={() => {
                  const all = sheetInfos.filter((s) => s.isDistrict).map((s) => s.name);
                  setSelectedSheets(selectedSheets.length === all.length ? [] : all);
                  setDryRunComplete(false);
                  setEntries([]);
                }}
                disabled={isRunning}
                className="text-[11px] font-semibold text-blue-700 hover:underline cursor-pointer"
              >
                {selectedSheets.length === sheetInfos.filter((s) => s.isDistrict).length
                  ? 'Clear selection'
                  : 'Select all districts'}
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto">
              {sheetInfos.map((info) => {
                const selected = selectedSheets.includes(info.name);
                return (
                  <button
                    key={info.part}
                    type="button"
                    disabled={!info.isDistrict || isRunning}
                    onClick={() => toggleSheetSelection(info.name)}
                    title={info.isDistrict ? 'Strict 29-group district sheet' : info.error}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                      !info.isDistrict
                        ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                        : selected
                          ? 'bg-blue-600 text-white border-blue-600 cursor-pointer'
                          : 'bg-white text-slate-700 border-slate-200 hover:border-blue-400 cursor-pointer'
                    }`}
                  >
                    {info.name}
                    {!info.isDistrict && ' (untouched)'}
                  </button>
                );
              })}
            </div>

            {/* Manual Column Mapping Panel when any selected sheet needs manual mapping */}
            {selectedSheets.some(
              (sName) =>
                sheetInfos.find((i) => i.name === sName)?.analysis?.mode === 'MANUAL_MAPPING_REQUIRED'
            ) && (
              <div className="p-3 bg-white border border-amber-300 rounded-xl space-y-2.5 text-xs">
                <div className="font-bold text-amber-900">
                  Manual Column Mapping (Non-Standard Format Detected)
                </div>
                {selectedSheets.map((sName) => {
                  const info = sheetInfos.find((i) => i.name === sName);
                  if (!info?.analysis || info.analysis.mode !== 'MANUAL_MAPPING_REQUIRED') return null;
                  const m = manualMappings[sName] || info.analysis.suggestedMapping;
                  const cols = info.analysis.columns;
                  const updateMap = (patch: Partial<ManualColumnMapping>) => {
                    setManualMappings((prev) => ({
                      ...prev,
                      [sName]: { ...m, ...patch },
                    }));
                    setDryRunComplete(false);
                  };
                  return (
                    <div key={sName} className="space-y-2 pt-1 border-t border-amber-100">
                      <div className="font-semibold text-slate-800">
                        Sheet: {sName} (Header Row {m.headerRowIndex + 1})
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        <label className="block">
                          <span className="text-[10px] font-bold text-slate-600 block">Place Name *</span>
                          <select
                            value={m.nameCol}
                            onChange={(e) => updateMap({ nameCol: Number(e.target.value) })}
                            className="w-full border border-slate-300 rounded-lg px-2 py-1 text-[11px]"
                          >
                            {cols.map((c) => (
                              <option key={c.index} value={c.index}>
                                {c.letter}: {c.header}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="block">
                          <span className="text-[10px] font-bold text-slate-600 block">Address</span>
                          <select
                            value={m.addressCol ?? ''}
                            onChange={(e) =>
                              updateMap({
                                addressCol: e.target.value === '' ? undefined : Number(e.target.value),
                              })
                            }
                            className="w-full border border-slate-300 rounded-lg px-2 py-1 text-[11px]"
                          >
                            <option value="">(None)</option>
                            {cols.map((c) => (
                              <option key={c.index} value={c.index}>
                                {c.letter}: {c.header}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="block">
                          <span className="text-[10px] font-bold text-slate-600 block">Google Maps Link</span>
                          <select
                            value={m.linkCol ?? ''}
                            onChange={(e) =>
                              updateMap({
                                linkCol: e.target.value === '' ? undefined : Number(e.target.value),
                              })
                            }
                            className="w-full border border-slate-300 rounded-lg px-2 py-1 text-[11px]"
                          >
                            <option value="">(Create if missing)</option>
                            {cols.map((c) => (
                              <option key={c.index} value={c.index}>
                                {c.letter}: {c.header}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="block">
                          <span className="text-[10px] font-bold text-slate-600 block">Latitude Dest</span>
                          <select
                            value={m.latCol ?? ''}
                            onChange={(e) =>
                              updateMap({
                                latCol: e.target.value === '' ? undefined : Number(e.target.value),
                              })
                            }
                            className="w-full border border-slate-300 rounded-lg px-2 py-1 text-[11px]"
                          >
                            <option value="">(Create new column)</option>
                            {cols.map((c) => (
                              <option key={c.index} value={c.index}>
                                {c.letter}: {c.header}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="block">
                          <span className="text-[10px] font-bold text-slate-600 block">Longitude Dest</span>
                          <select
                            value={m.lonCol ?? ''}
                            onChange={(e) =>
                              updateMap({
                                lonCol: e.target.value === '' ? undefined : Number(e.target.value),
                              })
                            }
                            className="w-full border border-slate-300 rounded-lg px-2 py-1 text-[11px]"
                          >
                            <option value="">(Create new column)</option>
                            {cols.map((c) => (
                              <option key={c.index} value={c.index}>
                                {c.letter}: {c.header}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="block">
                          <span className="text-[10px] font-bold text-slate-600 block">DIGIPIN Dest</span>
                          <select
                            value={m.digipinCol ?? ''}
                            onChange={(e) =>
                              updateMap({
                                digipinCol: e.target.value === '' ? undefined : Number(e.target.value),
                              })
                            }
                            className="w-full border border-slate-300 rounded-lg px-2 py-1 text-[11px]"
                          >
                            <option value="">(Create new column)</option>
                            {cols.map((c) => (
                              <option key={c.index} value={c.index}>
                                {c.letter}: {c.header}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <label className="flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(m.createMissingOutputCols)}
                          onChange={(e) => updateMap({ createMissingOutputCols: e.target.checked })}
                        />
                        <span>
                          Approve creating missing output columns (Latitude, Longitude, DIGIPIN, Google Maps Link) in exported copy
                        </span>
                      </label>
                    </div>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              onClick={runDryRunValidation}
              disabled={selectedSheets.length === 0 || isRunning}
              className="w-full bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white font-bold py-2 rounded-xl text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>Run Zero-Cost Dry-Run Validation ({selectedSheets.length} selected)</span>
            </button>
          </div>

          {/* Dry-Run & Live Progress Dashboard */}
          {summary && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-center">
                  <span className="text-[10px] uppercase font-bold text-slate-500 block">
                    Groups ({summary.totalTargetCells.toLocaleString()} cells)
                  </span>
                  <span className="text-base font-extrabold text-slate-900">{summary.total.toLocaleString()}</span>
                </div>
                <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-xl text-center">
                  <span className="text-[10px] uppercase font-bold text-blue-700 block">Available</span>
                  <span className="text-base font-extrabold text-blue-900">
                    {summary.eligibleLocations.toLocaleString()}
                  </span>
                </div>
                <div className="p-2.5 bg-indigo-50 border border-indigo-200 rounded-xl text-center">
                  <span className="text-[10px] uppercase font-bold text-indigo-700 block">Unique Place IDs</span>
                  <span className="text-base font-extrabold text-indigo-900">
                    {summary.uniqueEligiblePlaceIds.toLocaleString()}
                  </span>
                </div>
                <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-center">
                  <span className="text-[10px] uppercase font-bold text-emerald-700 block">Filled</span>
                  <span className="text-base font-extrabold text-emerald-900">{filledCount.toLocaleString()}</span>
                </div>
                <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-center">
                  <span className="text-[10px] uppercase font-bold text-slate-600 block">Existing</span>
                  <span className="text-base font-extrabold text-slate-800">{existingCount.toLocaleString()}</span>
                </div>
                <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-center">
                  <span className="text-[10px] uppercase font-bold text-slate-500 block">Missing</span>
                  <span className="text-base font-extrabold text-slate-700">
                    {summary.statuses.MISSING_LOCATION.toLocaleString()}
                  </span>
                </div>
                <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-center">
                  <span className="text-[10px] uppercase font-bold text-amber-700 block">Review Required</span>
                  <span className="text-base font-extrabold text-amber-900">
                    {summary.statuses.REVIEW_REQUIRED.toLocaleString()}
                  </span>
                </div>
                <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-center">
                  <span className="text-[10px] uppercase font-bold text-rose-700 block">Failed / Not Found</span>
                  <span className="text-base font-extrabold text-rose-900">{failedCount.toLocaleString()}</span>
                </div>
                <div className="p-2.5 bg-sky-50 border border-sky-200 rounded-xl text-center">
                  <span className="text-[10px] uppercase font-bold text-sky-700 block">Pending</span>
                  <span className="text-base font-extrabold text-sky-900">{pendingCount.toLocaleString()}</span>
                </div>
                <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-center">
                  <span className="text-[10px] uppercase font-bold text-emerald-700 block">
                    Unaccounted (API Reqs: {apiRequestCount})
                  </span>
                  <span className="text-base font-extrabold text-emerald-900">{summary.unaccounted}</span>
                </div>
              </div>

              {schemaResults.length > 0 && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-[11px] space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-slate-800">
                      Schema Compatibility:{' '}
                      {schemaResults.map((s) => `${s.worksheet}: ${s.compatibility}`).join(' | ')}
                    </span>
                    <span className="text-slate-600">
                      Batch: {currentBatchNum}/{totalPlannedBatches || Math.ceil(summary.uniquePendingPlaceIds / 50)}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-3 text-[11px] text-slate-700 pt-1 border-t border-slate-200">
                    <span>Links Retained: <strong>{linkVerifiedCount}</strong></span>
                    <span>Incorrect Detected: <strong>{linkIncorrectDetectedCount}</strong></span>
                    <span>Auto-Corrected: <strong className="text-emerald-700">{linkCorrectedCount}</strong></span>
                    <span>Missing Added: <strong className="text-blue-700">{linkAddedCount}</strong></span>
                    <span>Unverified Skipped: <strong className="text-amber-700">{linkUnverifiedSkippedCount}</strong></span>
                  </div>
                  {schemaResults.some((s) => s.mismatches.length > 0) && (
                    <div className="text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2">
                      Header differences detected ({schemaResults.reduce((n, s) => n + s.mismatches.length, 0)}).
                      Safely mapped groups will proceed; ambiguous columns are skipped. Download Schema Report for details.
                    </div>
                  )}
                </div>
              )}

              {Object.keys(orphanInfo).length > 0 && (
                <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900">
                  Orphan rows detected (no venue name, marked REVIEW_REQUIRED):{' '}
                  {Object.entries(orphanInfo)
                    .map(([s, rows]) => `${s}: rows ${rows.join(', ')}`)
                    .join('; ')}
                </div>
              )}

              {/* Operator Auth & Paid API Controls */}
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    {sessionStatus.authenticated ? (
                      <Unlock className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Lock className="w-3.5 h-3.5 text-slate-500" />
                    )}
                    2. Paid Google Places API Processing ({INTERNAL_BATCH_SIZE} unique locations / batch)
                  </span>
                  {sessionStatus.authenticated && (
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="text-[11px] text-slate-500 hover:text-slate-800 underline cursor-pointer"
                    >
                      Lock session
                    </button>
                  )}
                </div>

                {!sessionStatus.authenticated ? (
                  <form onSubmit={handleAuthenticate} className="flex gap-2">
                    <input
                      type="password"
                      value={tokenInput}
                      onChange={(e) => setTokenInput(e.target.value)}
                      placeholder="Enter server automation token to unlock"
                      className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-blue-500"
                    />
                    <button
                      type="submit"
                      disabled={authLoading || !tokenInput.trim()}
                      className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-xs font-bold rounded-lg cursor-pointer"
                    >
                      {authLoading ? 'Verifying...' : 'Unlock'}
                    </button>
                  </form>
                ) : (
                  <div className="space-y-2.5">
                    <label className="flex items-start gap-2 text-[11px] text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={paidRunApproved}
                        onChange={(e) => setPaidRunApproved(e.target.checked)}
                        disabled={isRunning}
                        className="mt-0.5"
                      />
                      <span>
                        I approve paid Google Places API (New) requests for{' '}
                        <strong>{PILOT_UNIQUE_PLACE_IDS}-location Pilot</strong> or{' '}
                        <strong>Full Workbook Mode</strong> ({INTERNAL_BATCH_SIZE} unique locations per batch).
                      </span>
                    </label>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => executeBatchRun({ maxUniqueIds: PILOT_UNIQUE_PLACE_IDS })}
                        disabled={
                          isRunning ||
                          !paidRunApproved ||
                          summary.uniquePendingPlaceIds === 0 ||
                          !sessionStatus.exportAllowed
                        }
                        className="flex-1 min-w-[140px] bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white font-bold py-2 px-3 rounded-xl text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>Pilot Mode (50 max)</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => executeBatchRun({})}
                        disabled={
                          isRunning ||
                          !paidRunApproved ||
                          summary.uniquePendingPlaceIds === 0 ||
                          !sessionStatus.exportAllowed
                        }
                        className="flex-1 min-w-[160px] bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white font-bold py-2 px-3 rounded-xl text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>
                          {isPaused
                            ? 'Resume Full Workbook'
                            : `Full Workbook Mode (${summary.uniquePendingPlaceIds} unique)`}
                        </span>
                      </button>

                      {isRunning && (
                        <button
                          type="button"
                          onClick={() => {
                            pauseRequestedRef.current = true;
                          }}
                          className="bg-amber-500 hover:bg-amber-600 text-white font-bold py-2 px-3 rounded-xl text-xs flex items-center gap-1.5 cursor-pointer"
                        >
                          <Pause className="w-3.5 h-3.5" />
                          <span>Pause</span>
                        </button>
                      )}

                      {!isRunning && retryableCount > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            executeBatchRun({
                              retryMode: true,
                            })
                          }
                          disabled={!paidRunApproved || !sessionStatus.exportAllowed}
                          className="bg-rose-600 hover:bg-rose-700 disabled:bg-slate-300 text-white font-bold py-2 px-3 rounded-xl text-xs flex items-center gap-1.5 cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Retry Failed ({retryableCount})</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {runMessage && (
                  <div className="text-[11px] font-medium text-slate-700 flex items-center gap-1.5">
                    {isRunning && <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />}
                    <span>{runMessage}</span>
                  </div>
                )}
              </div>

              {/* Download Outputs */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleDownloadUpdatedWorkbook}
                  disabled={isRunning || filledCount === 0}
                  className="bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-400 text-white font-bold py-2.5 px-3 rounded-xl text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Download Updated Excel ({filledCount} filled)</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadAuditReport}
                  disabled={isRunning}
                  className="bg-slate-800 hover:bg-slate-900 disabled:bg-slate-200 text-white font-bold py-2.5 px-3 rounded-xl text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Download Audit Report ({summary.total.toLocaleString()} rows)</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadSchemaReport}
                  disabled={isRunning || schemaResults.length === 0}
                  className="bg-indigo-700 hover:bg-indigo-800 disabled:bg-slate-200 text-white font-bold py-2 px-3 rounded-xl text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Download Schema Validation Report</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadIntegrityReport}
                  disabled={isRunning || entries.length === 0}
                  className="bg-teal-700 hover:bg-teal-800 disabled:bg-slate-200 text-white font-bold py-2 px-3 rounded-xl text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Download Integrity Audit Report</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadLinkAuditReport}
                  disabled={isRunning || entries.length === 0}
                  className="sm:col-span-2 bg-violet-700 hover:bg-violet-800 disabled:bg-slate-200 text-white font-bold py-2 px-3 rounded-xl text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Download Link Correction Audit Report</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* FLAT-FILE MODE (<= 50 rows) */}
      {mode === 'flat' && (
        <>
          {isFlatProcessing && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs text-slate-600 font-semibold">
                <span className="flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                  Processing location batch...
                </span>
                <span>{flatProgress}%</span>
              </div>
              <div className="w-full bg-slate-200 h-2 rounded-full overflow-hidden">
                <div
                  className="bg-blue-600 h-full transition-all duration-300"
                  style={{ width: `${flatProgress}%` }}
                />
              </div>
            </div>
          )}

          {flatResults.length > 0 && (
            <div className="space-y-3 pt-2">
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-center">
                  <span className="text-[10px] uppercase font-bold text-emerald-700 block">Matched</span>
                  <span className="text-lg font-extrabold text-emerald-900">{flatMatchedCount}</span>
                </div>
                <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-center">
                  <span className="text-[10px] uppercase font-bold text-amber-700 block">Ambiguous</span>
                  <span className="text-lg font-extrabold text-amber-900">{flatAmbiguousCount}</span>
                </div>
                <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-center">
                  <span className="text-[10px] uppercase font-bold text-rose-700 block">Not Found / Failed</span>
                  <span className="text-lg font-extrabold text-rose-900">{flatFailedCount}</span>
                </div>
              </div>

              <button
                onClick={handleDownloadFlatResults}
                className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2.5 rounded-xl text-xs flex items-center justify-center gap-2 shadow-sm transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Download Enriched Excel Report ({flatResults.length} rows)</span>
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
