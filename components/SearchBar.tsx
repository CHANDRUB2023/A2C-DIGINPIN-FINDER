'use client';

import { useState, useEffect, useRef } from 'react';
import { Search, MapPin, Crosshair, History, Trash2, Loader2, Sparkles } from 'lucide-react';
import { QueryType } from '@/lib/geocoding/types';

interface SearchBarProps {
  initialQuery?: string;
  onSearch: (query: string) => void;
  onUseMyLocation: () => void;
  isLoading: boolean;
}

const RECENT_SEARCHES_KEY = 'india_location_intelligence_recent_v1';

export default function SearchBar({ initialQuery = '', onSearch, onUseMyLocation, isLoading }: SearchBarProps) {
  const [query, setQuery] = useState(initialQuery);
  const [prevInitialQuery, setPrevInitialQuery] = useState(initialQuery);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => {
    if (typeof window === 'undefined') return [];
    try {
      const stored = localStorage.getItem(RECENT_SEARCHES_KEY);
      return stored ? JSON.parse(stored).slice(0, 5) : [];
    } catch {
      return [];
    }
  });
  const [showHistory, setShowHistory] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Sync initialQuery prop changes if parent updates it
  if (initialQuery !== prevInitialQuery) {
    setQuery(initialQuery);
    setPrevInitialQuery(initialQuery);
  }

  // Compute detected type dynamically during render
  const detectedType: QueryType = (() => {
    const trimmed = query.trim();
    if (!trimmed) return 'UNKNOWN';
    if (/^\d{6}$/.test(trimmed)) return 'PINCODE';
    if (/^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(trimmed)) return 'COORDINATES';
    return 'PLACE';
  })();

  // Close history dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setShowHistory(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const saveToHistory = (searchTerm: string) => {
    const trimmed = searchTerm.trim();
    if (!trimmed) return;
    const updated = [trimmed, ...recentSearches.filter((s) => s.toLowerCase() !== trimmed.toLowerCase())].slice(0, 5);
    setRecentSearches(updated);
    try {
      localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(updated));
    } catch (e) {
      console.warn('Unable to save history:', e);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setShowHistory(false);
    saveToHistory(query);
    onSearch(query.trim());
  };

  const handleSelectHistoryItem = (item: string) => {
    setQuery(item);
    setShowHistory(false);
    saveToHistory(item);
    onSearch(item);
  };

  const handleClearHistory = (e: React.MouseEvent) => {
    e.stopPropagation();
    setRecentSearches([]);
    try {
      localStorage.removeItem(RECENT_SEARCHES_KEY);
    } catch (e) {
      console.warn('Unable to clear history:', e);
    }
  };

  const EXAMPLE_QUERIES = [
    'MSV Mahal',
    'Bharathiar University',
    'Coimbatore Railway Station',
    '641046',
    '11.0168, 76.9558',
  ];

  return (
    <div className="w-full relative" ref={dropdownRef}>
      <form onSubmit={handleSubmit} className="relative flex items-center">
        <div className="relative w-full flex items-center">
          <div className="absolute left-4 text-slate-400 pointer-events-none flex items-center gap-1.5">
            <Search className="w-5 h-5 text-blue-600" />
          </div>

          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => setShowHistory(true)}
            placeholder="Search venue, address, landmark, city, pincode (e.g. 641046), or lat,lon..."
            className="w-full pl-12 pr-28 py-3.5 bg-white border border-slate-300 rounded-xl text-slate-900 placeholder-slate-400 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent shadow-sm transition-all"
          />

          {/* Query Type Detector Pill */}
          {detectedType !== 'UNKNOWN' && (
            <div className="absolute right-28 hidden sm:flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
              {detectedType === 'PINCODE' && <MapPin className="w-3 h-3 text-amber-600" />}
              {detectedType === 'COORDINATES' && <Crosshair className="w-3 h-3 text-indigo-600" />}
              {detectedType === 'PLACE' && <Sparkles className="w-3 h-3 text-blue-600" />}
              <span>{detectedType}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={isLoading || !query.trim()}
            className="absolute right-2 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white font-semibold px-4 py-2 rounded-lg text-xs flex items-center gap-1.5 transition-colors cursor-pointer disabled:cursor-not-allowed shadow-sm"
          >
            {isLoading ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Searching...</span>
              </>
            ) : (
              <>
                <span>Search</span>
              </>
            )}
          </button>
        </div>
      </form>

      {/* Quick Location Action Button & Suggestions */}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-xs">
        <div className="flex flex-wrap items-center gap-1.5 text-slate-500">
          <span className="font-semibold text-slate-600">Try:</span>
          {EXAMPLE_QUERIES.map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => {
                setQuery(ex);
                saveToHistory(ex);
                onSearch(ex);
              }}
              className="px-2 py-0.5 bg-slate-100 hover:bg-blue-50 hover:text-blue-600 text-slate-700 rounded-md border border-slate-200 transition-colors cursor-pointer text-[11px] font-medium"
            >
              {ex}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={onUseMyLocation}
          className="text-blue-600 hover:text-blue-800 font-semibold flex items-center gap-1 cursor-pointer transition-colors text-[11px] bg-blue-50 hover:bg-blue-100 px-2.5 py-1 rounded-md border border-blue-200"
        >
          <Crosshair className="w-3.5 h-3.5" />
          <span>Use My Location</span>
        </button>
      </div>

      {/* Recent Search Dropdown */}
      {showHistory && recentSearches.length > 0 && (
        <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-slate-200 rounded-xl shadow-xl z-50 overflow-hidden">
          <div className="px-3 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between">
            <span className="text-xs font-bold text-slate-600 flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-slate-400" />
              Recent Searches
            </span>
            <button
              type="button"
              onClick={handleClearHistory}
              className="text-[11px] text-rose-600 hover:text-rose-700 font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              Clear
            </button>
          </div>
          <div className="divide-y divide-slate-100">
            {recentSearches.map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => handleSelectHistoryItem(item)}
                className="w-full px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-blue-50 hover:text-blue-600 transition-colors flex items-center justify-between cursor-pointer"
              >
                <span className="truncate">{item}</span>
                <span className="text-[10px] text-slate-400">Search again</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
