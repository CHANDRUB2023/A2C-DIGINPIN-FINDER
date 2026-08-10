'use client';

import { useState, useEffect, useCallback } from 'react';
import SearchBar from '@/components/SearchBar';
import SearchResults from '@/components/SearchResults';
import LocationCard from '@/components/LocationCard';
import IndiaMap from '@/components/IndiaMap';
import BulkProcessor from '@/components/BulkProcessor';
import { LocationCandidate, GeocodingResponse } from '@/lib/geocoding/types';
import { MapPin, Search, AlertCircle, FileSpreadsheet } from 'lucide-react';

export default function HomePage() {
  const [query, setQuery] = useState('');
  const [candidates, setCandidates] = useState<LocationCandidate[]>([]);
  const [selectedCandidate, setSelectedCandidate] = useState<LocationCandidate | null>(null);
  const [isAmbiguous, setIsAmbiguous] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'search' | 'bulk'>('search');

  const handleSearch = useCallback(async (searchTerm: string) => {
    if (!searchTerm.trim()) return;
    setIsLoading(true);
    setErrorMessage(null);
    setQuery(searchTerm);
    setCandidates([]);
    setSelectedCandidate(null);

    try {
      const response = await fetch(`/api/search?q=${encodeURIComponent(searchTerm.trim())}`);
      if (!response.ok) {
        throw new Error('Search failed');
      }
      const data: GeocodingResponse = await response.json();

      if (data.error) {
        setErrorMessage(data.error);
        setCandidates([]);
        setSelectedCandidate(null);
      } else if (!data.candidates || data.candidates.length === 0) {
        setErrorMessage('No verified location found. Try adding city, district, or state.');
        setCandidates([]);
        setSelectedCandidate(null);
      } else {
        setCandidates(data.candidates);
        setIsAmbiguous(data.isAmbiguous);

        // If not ambiguous or single result, automatically select the top result
        if (!data.isAmbiguous || data.candidates.length === 1) {
          setSelectedCandidate(data.candidates[0]);
        } else {
          // If ambiguous, user must select candidate from SearchResults list
          setSelectedCandidate(null);
        }
      }
    } catch (e) {
      console.error('Search error:', e);
      setErrorMessage('Location provider temporarily unavailable. Please try again.');
      setCandidates([]);
      setSelectedCandidate(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Default initial search on mount (e.g. MSV Mahal as requested)
  useEffect(() => {
    const timer = setTimeout(() => {
      handleSearch('MSV Mahal');
    }, 0);
    return () => clearTimeout(timer);
  }, [handleSearch]);

  const handleUseMyLocation = () => {
    if (!navigator.geolocation) {
      alert('Geolocation is not supported by your browser.');
      return;
    }

    setIsLoading(true);
    setErrorMessage(null);

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const lat = position.coords.latitude;
        const lon = position.coords.longitude;
        setQuery(`${lat.toFixed(6)}, ${lon.toFixed(6)}`);

        try {
          const res = await fetch(`/api/reverse?lat=${lat}&lon=${lon}`);
          if (res.ok) {
            const candidate: LocationCandidate = await res.json();
            setCandidates([candidate]);
            setSelectedCandidate(candidate);
            setIsAmbiguous(false);
          } else {
            // Generate DIGIPIN directly for current location
            const digipinRes = await fetch(`/api/digipin?lat=${lat}&lon=${lon}`);
            const digipinData = await digipinRes.json();

            const fallbackCandidate: LocationCandidate = {
              id: `user-loc-${Date.now()}`,
              name: 'My Current Location',
              displayName: `Coordinates: ${lat.toFixed(6)}, ${lon.toFixed(6)}`,
              lat,
              lon,
              address: { country: 'India' },
              pincode: null,
              district: null,
              state: null,
              country: 'India',
              digipin: digipinData.digipin || null,
              confidenceScore: 100,
              confidenceLevel: digipinData.isValid ? 'HIGH' : 'UNVERIFIED',
              confidenceBreakdown: {
                nameMatch: true,
                addressMatch: false,
                validCoords: true,
                inIndiaBoundary: true,
                pincodeVerified: false,
              },
              verificationStatus: digipinData.isValid ? 'PARTIALLY_VERIFIED' : 'UNVERIFIED',
              verificationMessage: 'Coordinates obtained via device GPS.',
              source: 'Device GPS Geolocation',
              provider: 'browser-gps',
              queryType: 'COORDINATES',
            };
            setCandidates([fallbackCandidate]);
            setSelectedCandidate(fallbackCandidate);
          }
        } catch (e) {
          console.error('GPS reverse geocode error:', e);
          setErrorMessage('Unable to reverse geocode current GPS location.');
        } finally {
          setIsLoading(false);
        }
      },
      (error) => {
        setIsLoading(false);
        alert(`Location permission denied or unavailable: ${error.message}`);
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  return (
    <main className="min-h-screen bg-slate-100 flex flex-col font-sans text-slate-900">
      {/* Header Bar */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-40 shadow-xs">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-blue-600 to-indigo-600 text-white flex items-center justify-center shadow-md font-extrabold text-xl">
              🇮🇳
            </div>
            <div>
              <h1 className="text-base sm:text-lg font-extrabold text-slate-900 leading-tight">
                A2C DIGIPIN Finder
              </h1>
              <p className="text-xs text-slate-500 font-medium">
                Official Department of Posts (India Post) DIGIPIN 4x4 Grid Standard
              </p>
            </div>
          </div>

          {/* Tab Controls */}
          <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200 text-xs font-bold">
            <button
              onClick={() => setActiveTab('search')}
              className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 ${
                activeTab === 'search'
                  ? 'bg-white text-blue-600 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Search className="w-3.5 h-3.5" />
              <span>Location Search</span>
            </button>
            <button
              onClick={() => setActiveTab('bulk')}
              className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 ${
                activeTab === 'bulk'
                  ? 'bg-white text-indigo-600 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Bulk Processing</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Body */}
      <div className="max-w-7xl mx-auto w-full px-4 sm:px-6 py-5 flex-1 flex flex-col">
        {activeTab === 'search' ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start flex-1">
            {/* Left Control Panel (40% desktop / 5 cols) */}
            <div className="lg:col-span-5 space-y-4">
              {/* Search Bar */}
              <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
                <SearchBar
                  initialQuery={query}
                  onSearch={handleSearch}
                  onUseMyLocation={handleUseMyLocation}
                  isLoading={isLoading}
                />
              </div>

              {/* Error Alert */}
              {errorMessage && (
                <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl flex items-start gap-3 text-rose-900">
                  <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                  <div className="text-xs">
                    <span className="font-bold block text-rose-950">Location Notice</span>
                    <p className="mt-0.5">{errorMessage}</p>
                  </div>
                </div>
              )}

              {/* Multi-Candidate Results (If any) */}
              {candidates.length > 1 && (
                <SearchResults
                  candidates={candidates}
                  selectedCandidate={selectedCandidate}
                  onSelectCandidate={(c) => setSelectedCandidate(c)}
                  isAmbiguous={isAmbiguous}
                />
              )}

              {/* Selected Location Card & DIGIPIN */}
              {selectedCandidate ? (
                <LocationCard location={selectedCandidate} />
              ) : !isLoading && !errorMessage ? (
                <div className="p-8 bg-white border border-slate-200 rounded-2xl text-center text-slate-400 space-y-2">
                  <MapPin className="w-10 h-10 text-slate-300 mx-auto" />
                  <h4 className="text-sm font-bold text-slate-700">Search Any Location in India</h4>
                  <p className="text-xs text-slate-500 max-w-xs mx-auto">
                    Type a venue name, address, pincode, or latitude & longitude coordinates above.
                  </p>
                </div>
              ) : null}
            </div>

            {/* Right Map View (60% desktop / 7 cols) */}
            <div className="lg:col-span-7 h-[500px] lg:h-[720px] sticky top-20">
              <IndiaMap
                candidates={candidates}
                selectedCandidate={selectedCandidate}
                onSelectCandidate={(c) => setSelectedCandidate(c)}
              />
            </div>
          </div>
        ) : (
          <div className="max-w-3xl mx-auto w-full py-4">
            <BulkProcessor />
          </div>
        )}
      </div>

      {/* Footer */}
      <footer className="bg-white border-t border-slate-200 mt-auto py-3 text-xs text-slate-500 text-center">
        <div className="max-w-7xl mx-auto px-4 flex flex-wrap items-center justify-between gap-2">
          <span>🇮🇳 A2C DIGIPIN Finder</span>
          <span>Department of Posts / IIT Hyderabad DIGIPIN Open Standard</span>
        </div>
      </footer>
    </main>
  );
}
