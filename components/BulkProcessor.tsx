'use client';

import { useState } from 'react';
import { Upload, FileSpreadsheet, Download, Loader2 } from 'lucide-react';
import * as XLSX from 'xlsx';
import { BulkResultItem } from '@/app/api/bulk/route';

export default function BulkProcessor() {
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState<BulkResultItem[]>([]);
  const [fileName, setFileName] = useState<string | null>(null);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setFileName(file.name);
    setIsProcessing(true);
    setProgress(10);

    try {
      const data = await file.arrayBuffer();
      const workbook = XLSX.read(data);
      const firstSheetName = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[firstSheetName];
      const jsonRows: Record<string, unknown>[] = XLSX.utils.sheet_to_json(worksheet);

      if (jsonRows.length === 0) {
        alert('Uploaded file is empty.');
        setIsProcessing(false);
        return;
      }

      // The generic uploader is for one flat table only. Never silently truncate a district workbook.
      const rawHeaders = XLSX.utils.sheet_to_json<unknown[]>(worksheet, { header: 1, range: 0, blankrows: false })[0] || [];
      if (workbook.SheetNames.length !== 1 || rawHeaders.some(v => String(v).trim().toUpperCase() === 'NAME OF THE VENUE')) {
        alert('District or multi-sheet workbooks require the strict DIGIPIN spreadsheet automation module. No rows were processed.');
        return;
      }
      if (jsonRows.length > 50) {
        alert('This flat-file uploader supports at most 50 rows per request. Use the strict spreadsheet automation module for a full district workbook. No rows were processed.');
        return;
      }

      // Map every row (not a truncated slice) to BulkQueryItem
      const items = jsonRows.map((r, idx) => {
        const row = r as Record<string, string | number | undefined>;
        const getStr = (...keys: string[]) => {
          for (const k of keys) {
            if (row[k] !== undefined && row[k] !== null) return String(row[k]);
          }
          return '';
        };
        const latVal = getStr('lat', 'latitude', 'Lat');
        const lonVal = getStr('lon', 'longitude', 'Lon');
        return {
          id: getStr('id', 'ID') || `row-${idx + 1}`,
          name: getStr('name', 'Name', 'venue', 'Venue', 'place'),
          address: getStr('address', 'Address', 'street'),
          city: getStr('city', 'City'),
          district: getStr('district', 'District'),
          state: getStr('state', 'State'),
          pincode: getStr('pincode', 'Pincode', 'postalcode'),
          lat: latVal ? parseFloat(latVal) : undefined,
          lon: lonVal ? parseFloat(lonVal) : undefined,
        };
      });

      setProgress(40);

      const response = await fetch('/api/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
      });

      if (!response.ok) {
        throw new Error(`Bulk processing failed with status ${response.status}`);
      }

      const resData = await response.json();
      setResults(resData.results || []);
      setProgress(100);
    } catch (error) {
      console.error('Bulk upload error:', error);
      alert('Failed to process file. Please ensure valid CSV/Excel format.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDownloadResults = () => {
    if (results.length === 0) return;

    const exportRows = results.map((r) => ({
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

  const matchedCount = results.filter((r) => r.status === 'MATCHED').length;
  const ambiguousCount = results.filter((r) => r.status === 'AMBIGUOUS').length;
  const failedCount = results.filter((r) => r.status === 'NOT_FOUND' || r.status === 'VALIDATION_FAILED').length;

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
      <div className="flex items-center justify-between pb-3 border-b border-slate-100">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold">
            <FileSpreadsheet className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900">Bulk Location DIGIPIN Processor</h3>
            <p className="text-xs text-slate-500">Upload CSV or XLSX file to generate DIGIPINs in batch</p>
          </div>
        </div>
      </div>

      {/* File Upload Drop Area */}
      <div className="border-2 border-dashed border-slate-200 hover:border-blue-400 rounded-xl p-6 text-center bg-slate-50 hover:bg-blue-50/50 transition-colors relative cursor-pointer">
        <input
          type="file"
          accept=".csv, .xlsx, .xls"
          onChange={handleFileUpload}
          disabled={isProcessing}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        />
        <div className="flex flex-col items-center justify-center gap-2 text-slate-600">
          <Upload className="w-8 h-8 text-blue-600" />
          <span className="text-xs font-bold text-slate-800">
            {fileName ? `Loaded: ${fileName}` : 'Click or drag & drop CSV or Excel file here'}
          </span>
          <span className="text-[11px] text-slate-400">
            Expected columns: name, address, city, district, state, pincode (or lat, lon)
          </span>
        </div>
      </div>

      {/* Progress Bar */}
      {isProcessing && (
        <div className="space-y-1.5">
          <div className="flex justify-between text-xs text-slate-600 font-semibold">
            <span className="flex items-center gap-1.5">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
              Processing location batch...
            </span>
            <span>{progress}%</span>
          </div>
          <div className="w-full bg-slate-200 h-2 rounded-full overflow-hidden">
            <div className="bg-blue-600 h-full transition-all duration-300" style={{ width: `${progress}%` }} />
          </div>
        </div>
      )}

      {/* Results Summary & Table */}
      {results.length > 0 && (
        <div className="space-y-3 pt-2">
          <div className="grid grid-cols-3 gap-2 text-xs">
            <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-center">
              <span className="text-[10px] uppercase font-bold text-emerald-700 block">Matched</span>
              <span className="text-lg font-extrabold text-emerald-900">{matchedCount}</span>
            </div>
            <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-center">
              <span className="text-[10px] uppercase font-bold text-amber-700 block">Ambiguous</span>
              <span className="text-lg font-extrabold text-amber-900">{ambiguousCount}</span>
            </div>
            <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-center">
              <span className="text-[10px] uppercase font-bold text-rose-700 block">Not Found / Failed</span>
              <span className="text-lg font-extrabold text-rose-900">{failedCount}</span>
            </div>
          </div>

          <button
            onClick={handleDownloadResults}
            className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2.5 rounded-xl text-xs flex items-center justify-center gap-2 shadow-sm transition-colors cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>Download Enriched Excel Report ({results.length} rows)</span>
          </button>
        </div>
      )}
    </div>
  );
}
