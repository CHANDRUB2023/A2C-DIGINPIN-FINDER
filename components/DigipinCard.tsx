'use client';

import { useState } from 'react';
import { Lock, Copy, Check, Info } from 'lucide-react';
import { formatDigipinDisplay } from '@/lib/digipin/digipin';

interface DigipinCardProps {
  digipin: string | null;
  lat: number;
  lon: number;
}

export default function DigipinCard({ digipin, lat, lon }: DigipinCardProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!digipin) return;
    try {
      await navigator.clipboard.writeText(digipin);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      console.error('Failed to copy DIGIPIN:', e);
    }
  };

  if (!digipin) {
    return (
      <div className="p-4 bg-slate-100 border border-slate-200 rounded-xl text-center">
        <span className="text-xs text-slate-500 font-medium">DIGIPIN unavailable for this location.</span>
      </div>
    );
  }

  return (
    <div className="p-5 bg-gradient-to-br from-slate-900 via-slate-800 to-indigo-950 text-white rounded-2xl shadow-xl border border-slate-700/50 relative overflow-hidden">
      {/* Background Subtle Grid Pattern */}
      <div className="absolute inset-0 bg-[linear-gradient(to_right,#1e293b15_1px,transparent_1px),linear-gradient(to_bottom,#1e293b15_1px,transparent_1px)] bg-[size:16px_16px] pointer-events-none" />

      <div className="relative z-10">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center justify-center">
              <Lock className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                Official India Post DIGIPIN
              </h3>
              <span className="text-[10px] text-slate-400">Digital Postal Index Number</span>
            </div>
          </div>

          <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
            Official 4x4 Grid
          </span>
        </div>

        {/* Code Display Box */}
        <div className="bg-slate-950/80 border border-slate-700/80 rounded-xl p-4 text-center my-3 shadow-inner">
          <div className="font-mono text-2xl sm:text-3xl font-extrabold tracking-widest text-emerald-400 drop-shadow-sm select-all">
            {formatDigipinDisplay(digipin)}
          </div>
          <div className="text-[11px] text-slate-400 font-mono mt-1">
            Cell Resolution: ~3.8m × 3.8m | Lat {lat.toFixed(6)}, Lon {lon.toFixed(6)}
          </div>
        </div>

        {/* Actions & Attribution */}
        <div className="flex items-center justify-between gap-2 mt-4 pt-3 border-t border-slate-700/50">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <Info className="w-3.5 h-3.5 text-blue-400 shrink-0" />
            <span>Generated locally using official India Post specification.</span>
          </div>

          <button
            type="button"
            onClick={handleCopy}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-md ${
              copied
                ? 'bg-emerald-500 text-slate-950 font-extrabold'
                : 'bg-blue-600 hover:bg-blue-500 text-white'
            }`}
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5" />
                <span>Copied!</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Copy DIGIPIN</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
