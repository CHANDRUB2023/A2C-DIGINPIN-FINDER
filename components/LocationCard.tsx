'use client';

import { useState } from 'react';
import { LocationCandidate } from '@/lib/geocoding/types';
import DigipinCard from './DigipinCard';
import { formatDigipinDisplay } from '@/lib/digipin/digipin';
import {
  MapPin,
  Building,
  Mail,
  Compass,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Copy,
  ExternalLink,
  Download,
  FileSpreadsheet,
  Check,
  Globe,
} from 'lucide-react';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';

interface LocationCardProps {
  location: LocationCandidate;
}

export default function LocationCard({ location }: LocationCardProps) {
  const [copyState, setCopyState] = useState<string | null>(null);

  const copyToClipboard = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyState(label);
      setTimeout(() => setCopyState(null), 2000);
    } catch (e) {
      console.error('Copy failed:', e);
    }
  };

  const handleOpenGoogleMaps = () => {
    const url = `https://www.google.com/maps/search/?api=1&query=${location.lat},${location.lon}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleOpenOSM = () => {
    const url = `https://www.openstreetmap.org/?mlat=${location.lat}&mlon=${location.lon}#map=16/${location.lat}/${location.lon}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  // PDF Export
  const handleExportPDF = () => {
    const doc = new jsPDF();

    // Header Title
    doc.setFillColor(37, 99, 235); // Blue
    doc.rect(0, 0, 210, 28, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.text('A2C DIGIPIN REPORT', 14, 18);

    doc.setTextColor(15, 23, 42);
    doc.setFontSize(10);
    doc.text(`Generated on: ${new Date().toLocaleString('en-IN')}`, 14, 36);

    // Location Table
    const tableData = [
      ['Place Name', location.name],
      ['Full Postal Address', location.displayName],
      ['Official DIGIPIN', formatDigipinDisplay(location.digipin) || 'N/A'],
      ['Pincode', location.pincode || 'Not verified'],
      ['District / Locality', location.district || 'N/A'],
      ['State', location.state || 'N/A'],
      ['Country', location.country],
      ['Latitude', location.lat.toFixed(8)],
      ['Longitude', location.lon.toFixed(8)],
      ['Verification Status', location.verificationStatus],
      ['Search Confidence', `${location.confidenceScore}%`],
      ['Data Source', location.source],
    ];

    autoTable(doc, {
      startY: 42,
      head: [['Field', 'Location Detail']],
      body: tableData,
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontStyle: 'bold' },
      styles: { fontSize: 9, cellPadding: 4 },
      columnStyles: { 0: { cellWidth: 50, fontStyle: 'bold' }, 1: { cellWidth: 130 } },
    });

    // Footer
    const finalY = (doc as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || 180;
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(
      'Notice: DIGIPIN is generated using the official India Post 4x4 matrix grid standard. Coordinates are from authoritative geocoding data.',
      14,
      finalY + 15
    );

    doc.save(`DIGIPIN_Report_${location.name.replace(/[^a-zA-Z0-9]/g, '_')}.pdf`);
  };

  // Excel Export
  const handleExportExcel = () => {
    const exportData = [
      {
        'Place Name': location.name,
        'Full Address': location.displayName,
        DIGIPIN: location.digipin || '',
        Pincode: location.pincode || '',
        District: location.district || '',
        State: location.state || '',
        Country: location.country,
        Latitude: location.lat,
        Longitude: location.lon,
        'Verification Status': location.verificationStatus,
        'Confidence Score': location.confidenceScore,
        'Data Source': location.source,
      },
    ];

    const worksheet = XLSX.utils.json_to_sheet(exportData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Location Details');
    XLSX.writeFile(workbook, `DIGIPIN_${location.name.replace(/[^a-zA-Z0-9]/g, '_')}.xlsx`);
  };

  return (
    <div className="space-y-4">
      {/* DIGIPIN Card */}
      <DigipinCard digipin={location.digipin} lat={location.lat} lon={location.lon} />

      {/* Main Location Card */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
        {/* Title & Status Header */}
        <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-slate-100">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-extrabold text-slate-900">{location.name}</h2>
            </div>
            <p className="text-xs text-slate-600 mt-0.5">{location.displayName}</p>
          </div>

          {/* Verification Badge */}
          <div>
            {location.verificationStatus === 'VERIFIED' && (
              <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-300 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span>🟢 VERIFIED</span>
              </span>
            )}
            {location.verificationStatus === 'PARTIALLY_VERIFIED' && (
              <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-300 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                <span>🟡 PARTIALLY VERIFIED</span>
              </span>
            )}
            {location.verificationStatus === 'UNVERIFIED' && (
              <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-rose-100 text-rose-800 border border-rose-300 flex items-center gap-1.5">
                <XCircle className="w-4 h-4 text-rose-600" />
                <span>🔴 UNVERIFIED</span>
              </span>
            )}
          </div>
        </div>

        {/* Provider Disagreement Banner */}
        {location.providerDisagreement && (
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2 text-amber-900 text-xs">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold block text-amber-950">Provider Disagreement</span>
              <p>Location information differs between providers. Please confirm location details on map.</p>
            </div>
          </div>
        )}

        {/* Structured Address Breakdown Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex items-start gap-2.5">
            <Mail className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] text-slate-500 font-semibold uppercase block">Pincode</span>
                {location.pincodeStatus === 'VERIFIED' && (
                  <span className="text-[9px] px-1.5 py-0.2 bg-emerald-100 text-emerald-800 font-extrabold rounded">VERIFIED</span>
                )}
                {location.pincodeStatus === 'CONFLICT' && (
                  <span className="text-[9px] px-1.5 py-0.2 bg-rose-100 text-rose-800 font-extrabold rounded">CONFLICT</span>
                )}
              </div>
              <span className="font-mono font-bold text-slate-900 text-sm">
                {location.pincode || 'Not verified'}
              </span>
            </div>
          </div>

          <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex items-start gap-2.5">
            <Building className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
            <div>
              <span className="text-[10px] text-slate-500 font-semibold uppercase block">District / Locality</span>
              <span className="font-bold text-slate-900">{location.district || 'N/A'}</span>
            </div>
          </div>

          <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex items-start gap-2.5">
            <Globe className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <span className="text-[10px] text-slate-500 font-semibold uppercase block">State / Region</span>
              <span className="font-bold text-slate-900">{location.state || 'N/A'}</span>
            </div>
          </div>

          <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex items-start gap-2.5">
            <Compass className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <span className="text-[10px] text-slate-500 font-semibold uppercase block">Coordinates (Lat, Lon)</span>
              <span className="font-mono font-semibold text-slate-900">
                {location.lat.toFixed(6)}, {location.lon.toFixed(6)}
              </span>
            </div>
          </div>
        </div>

        {/* Source & Accuracy Note */}
        <div className="p-3 bg-blue-50/60 border border-blue-200/80 rounded-xl flex items-center justify-between text-xs text-blue-900">
          <div>
            <span className="font-bold">Source:</span> {location.source}
          </div>
          <div className="flex items-center gap-2">
            <span className="font-bold">Search Confidence:</span> {location.confidenceScore}%
            {location.confidenceLevel && (
              <span className={`px-2 py-0.5 rounded text-[10px] font-extrabold uppercase ${
                location.confidenceLevel === 'HIGH' ? 'bg-emerald-100 text-emerald-800' :
                location.confidenceLevel === 'MEDIUM' ? 'bg-amber-100 text-amber-800' :
                location.confidenceLevel === 'LOW' ? 'bg-orange-100 text-orange-800' :
                'bg-rose-100 text-rose-800'
              }`}>
                {location.confidenceLevel}
              </span>
            )}
          </div>
        </div>

        {/* Action Buttons Toolbar */}
        <div className="space-y-2 pt-2 border-t border-slate-100">
          <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Copy & Export Options</div>
          
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => copyToClipboard(`${location.lat.toFixed(8)}, ${location.lon.toFixed(8)}`, 'coords')}
              className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              {copyState === 'coords' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>Copy Coords</span>
            </button>

            <button
              onClick={() => copyToClipboard(location.displayName, 'address')}
              className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              {copyState === 'address' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>Copy Address</span>
            </button>

            <button
              onClick={handleOpenGoogleMaps}
              className="px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 font-semibold rounded-lg text-xs flex items-center gap-1.5 border border-blue-200 transition-colors cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Google Maps</span>
            </button>

            <button
              onClick={handleOpenOSM}
              className="px-3 py-1.5 bg-slate-50 hover:bg-slate-100 text-slate-700 font-semibold rounded-lg text-xs flex items-center gap-1.5 border border-slate-200 transition-colors cursor-pointer"
            >
              <MapPin className="w-3.5 h-3.5 text-emerald-600" />
              <span>OpenStreetMap</span>
            </button>

            <button
              onClick={handleExportPDF}
              className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold rounded-lg text-xs flex items-center gap-1.5 border border-rose-200 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download PDF Report</span>
            </button>

            <button
              onClick={handleExportExcel}
              className="px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-semibold rounded-lg text-xs flex items-center gap-1.5 border border-emerald-200 transition-colors cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Excel Export</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
