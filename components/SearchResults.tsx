'use client';

import { LocationCandidate } from '@/lib/geocoding/types';
import { MapPin, ShieldCheck, ChevronRight, AlertCircle } from 'lucide-react';

interface SearchResultsProps {
  candidates: LocationCandidate[];
  selectedCandidate: LocationCandidate | null;
  onSelectCandidate: (candidate: LocationCandidate) => void;
  isAmbiguous: boolean;
}

export default function SearchResults({
  candidates,
  selectedCandidate,
  onSelectCandidate,
  isAmbiguous,
}: SearchResultsProps) {
  if (!candidates || candidates.length === 0) return null;

  return (
    <div className="space-y-3">
      {/* Ambiguity Header Notice */}
      {isAmbiguous && (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2.5 text-amber-800">
          <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="text-xs">
            <span className="font-bold text-amber-900 block">Multiple Locations Found</span>
            <p>
              Multiple locations match your search. Please select the correct candidate below to generate its official DIGIPIN.
            </p>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between px-1">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
          {candidates.length} Candidate Location{candidates.length > 1 ? 's' : ''} Found
        </h3>
        <span className="text-[11px] text-slate-400 font-medium">Ranked by Search Confidence</span>
      </div>

      <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
        {candidates.map((c) => {
          const isSelected = selectedCandidate?.id === c.id;
          return (
            <div
              key={c.id}
              onClick={() => onSelectCandidate(c)}
              className={`p-3.5 rounded-xl border transition-all cursor-pointer ${
                isSelected
                  ? 'bg-blue-50/80 border-blue-500 ring-2 ring-blue-200 shadow-sm'
                  : 'bg-white border-slate-200 hover:border-slate-300 hover:shadow-md'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2.5">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                      isSelected ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    <MapPin className="w-4 h-4" />
                  </div>

                  <div>
                    <h4 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                      <span>{c.name}</span>
                    </h4>
                    <p className="text-xs text-slate-600 line-clamp-2 mt-0.5">{c.displayName}</p>

                    <div className="flex flex-wrap items-center gap-2 mt-2 text-[11px]">
                      {c.pincode ? (
                        <span className="px-2 py-0.5 bg-slate-100 border border-slate-200 rounded text-slate-700 font-mono font-semibold">
                          PIN: {c.pincode}
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 bg-amber-50 border border-amber-200 rounded text-amber-700 font-medium">
                          Pincode: Unverified
                        </span>
                      )}

                      {c.state && (
                        <span className="px-2 py-0.5 bg-slate-100 border border-slate-200 rounded text-slate-700 font-medium">
                          {c.state}
                        </span>
                      )}

                      <span className="px-2 py-0.5 bg-indigo-50 border border-indigo-100 text-indigo-700 rounded text-[10px] font-semibold">
                        {c.source}
                      </span>

                      <span className="text-slate-400 font-mono">
                        {c.lat.toFixed(4)}, {c.lon.toFixed(4)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-col items-end shrink-0 gap-1.5">
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold flex items-center gap-1 ${
                      c.confidenceScore >= 80
                        ? 'bg-emerald-100 text-emerald-800'
                        : c.confidenceScore >= 50
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    <ShieldCheck className="w-3 h-3" />
                    <span>Score: {c.confidenceScore}%</span>
                  </span>

                  <button
                    type="button"
                    className={`text-xs font-semibold px-2.5 py-1 rounded-lg flex items-center gap-1 transition-colors ${
                      isSelected
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                    }`}
                  >
                    <span>{isSelected ? 'Selected' : 'Select'}</span>
                    <ChevronRight className="w-3 h-3" />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
