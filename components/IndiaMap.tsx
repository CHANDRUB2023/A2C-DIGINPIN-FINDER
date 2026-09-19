'use client';

import { useEffect, useState } from 'react';
import { LocationCandidate } from '@/lib/geocoding/types';
import { MapPin, RefreshCw, Layers } from 'lucide-react';
import { formatDigipinDisplay } from '@/lib/digipin/digipin';

interface IndiaMapProps {
  candidates: LocationCandidate[];
  selectedCandidate: LocationCandidate | null;
  onSelectCandidate: (candidate: LocationCandidate) => void;
}

const INDIA_CENTER: [number, number] = [20.5937, 78.9629];
const DEFAULT_ZOOM = 5;

const GOOGLE_API_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || '';

type TileStyle = 'google-roadmap' | 'google-hybrid' | 'google-terrain' | 'carto' | 'osm' | 'topo';

const TILE_PROVIDERS: Record<TileStyle, { name: string; url: string; subdomains?: string[]; attribution: string; maxZoom?: number }> = {
  'google-roadmap': {
    name: 'Google Maps (Roadmap)',
    url: `https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}${GOOGLE_API_KEY ? `&key=${GOOGLE_API_KEY}` : ''}`,
    subdomains: ['0', '1', '2', '3'],
    attribution: '&copy; <a href="https://maps.google.com" target="_blank" rel="noopener noreferrer">Google Maps</a>',
    maxZoom: 20,
  },
  'google-hybrid': {
    name: 'Google Maps (Satellite / Hybrid)',
    url: `https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}${GOOGLE_API_KEY ? `&key=${GOOGLE_API_KEY}` : ''}`,
    subdomains: ['0', '1', '2', '3'],
    attribution: '&copy; <a href="https://maps.google.com" target="_blank" rel="noopener noreferrer">Google Maps</a>',
    maxZoom: 20,
  },
  'google-terrain': {
    name: 'Google Maps (Terrain)',
    url: `https://mt{s}.google.com/vt/lyrs=p&x={x}&y={y}&z={z}${GOOGLE_API_KEY ? `&key=${GOOGLE_API_KEY}` : ''}`,
    subdomains: ['0', '1', '2', '3'],
    attribution: '&copy; <a href="https://maps.google.com" target="_blank" rel="noopener noreferrer">Google Maps</a>',
    maxZoom: 20,
  },
  carto: {
    name: 'CartoDB Positron (Light)',
    url: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/">CARTO</a>',
  },
  osm: {
    name: 'OpenStreetMap Standard',
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  },
  topo: {
    name: 'OpenTopoMap',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution: 'Map data: &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, SRTM | Map style: &copy; <a href="https://opentopomap.org">OpenTopoMap</a>',
  },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function MapController({ useMap, onMapReady }: { useMap: () => any; onMapReady: (map: any) => void }) {
  const map = useMap();
  useEffect(() => {
    onMapReady(map);
  }, [map, onMapReady]);
  return null;
}

export default function IndiaMap({ candidates, selectedCandidate, onSelectCandidate }: IndiaMapProps) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [mapInstance, setMapInstance] = useState<any>(null);
  const [tileStyle, setTileStyle] = useState<TileStyle>('google-roadmap');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [ReactLeaflet, setReactLeaflet] = useState<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [L, setL] = useState<any>(null);

  useEffect(() => {
    let isMounted = true;
    Promise.all([import('react-leaflet'), import('leaflet')]).then(([leafletReact, leafletObj]) => {
      if (isMounted) {
        setReactLeaflet(leafletReact);
        setL(leafletObj.default || leafletObj);
      }
    });
    return () => {
      isMounted = false;
    };
  }, []);

  // Center map on selected candidate or candidates list
  useEffect(() => {
    if (!mapInstance) return;

    if (selectedCandidate) {
      mapInstance.flyTo([selectedCandidate.lat, selectedCandidate.lon], 15, {
        animate: true,
        duration: 1.5,
      });
    } else if (candidates.length > 0) {
      if (candidates.length === 1) {
        mapInstance.flyTo([candidates[0].lat, candidates[0].lon], 13, {
          animate: true,
          duration: 1.2,
        });
      } else {
        const bounds = candidates.map((c) => [c.lat, c.lon] as [number, number]);
        mapInstance.fitBounds(bounds, { padding: [50, 50], maxZoom: 14 });
      }
    }
  }, [selectedCandidate, candidates, mapInstance]);

  const handleResetView = () => {
    if (mapInstance) {
      mapInstance.flyTo(INDIA_CENTER, DEFAULT_ZOOM, { animate: true, duration: 1.2 });
    }
  };

  if (!ReactLeaflet || !L) {
    return (
      <div className="w-full h-full min-h-[450px] bg-slate-100 rounded-xl flex flex-col items-center justify-center text-slate-400 gap-3 border border-slate-200">
        <RefreshCw className="w-8 h-8 animate-spin text-blue-600" />
        <span className="text-sm font-medium text-slate-600">Loading Interactive Leaflet India Map...</span>
      </div>
    );
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { MapContainer, TileLayer, Marker, Popup, useMap } = ReactLeaflet as Record<string, any>;

  const createCustomIcon = (isSelected: boolean) => {
    return L.divIcon({
      className: 'custom-div-icon',
      html: `
        <div class="relative flex items-center justify-center">
          <div class="w-9 h-9 ${
            isSelected ? 'bg-blue-600 text-white ring-4 ring-blue-200' : 'bg-slate-800 text-white'
          } rounded-full flex items-center justify-center shadow-lg transition-transform duration-300 transform hover:scale-110">
            <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>
          </div>
        </div>
      `,
      iconSize: [36, 36],
      iconAnchor: [18, 36],
      popupAnchor: [0, -36],
    });
  };

  const activeTile = TILE_PROVIDERS[tileStyle];

  return (
    <div className="relative w-full h-full min-h-[450px] rounded-xl overflow-hidden border border-slate-200 shadow-sm bg-slate-50 flex flex-col">
      {/* Map Control Bar Overlay */}
      <div className="absolute top-3 right-3 z-[1000] flex gap-2">
        <div className="bg-white/95 backdrop-blur-md border border-slate-200 rounded-lg p-1 shadow-md flex items-center gap-1">
          <Layers className="w-4 h-4 text-slate-500 ml-1.5" />
          <select
            value={tileStyle}
            onChange={(e) => setTileStyle(e.target.value as TileStyle)}
            className="text-xs font-medium text-slate-700 bg-transparent border-none outline-none cursor-pointer pr-1 py-1"
          >
            <option value="google-roadmap">Google Maps (Roadmap)</option>
            <option value="google-hybrid">Google Maps (Satellite / Hybrid)</option>
            <option value="google-terrain">Google Maps (Terrain)</option>
            <option value="carto">CartoDB Positron (Light)</option>
            <option value="osm">Standard OSM</option>
            <option value="topo">Topographic</option>
          </select>
        </div>

        <button
          onClick={handleResetView}
          className="bg-white/95 backdrop-blur-md hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-semibold shadow-md flex items-center gap-1.5 transition-colors cursor-pointer"
          title="Reset Map to Full India View"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Reset India</span>
        </button>
      </div>

      <MapContainer
        center={selectedCandidate ? [selectedCandidate.lat, selectedCandidate.lon] : INDIA_CENTER}
        zoom={selectedCandidate ? 15 : DEFAULT_ZOOM}
        scrollWheelZoom={true}
        className="w-full h-full"
      >
        <MapController useMap={useMap} onMapReady={setMapInstance} />
        <TileLayer
          key={tileStyle}
          url={activeTile.url}
          subdomains={activeTile.subdomains || ['a', 'b', 'c']}
          attribution={activeTile.attribution}
          maxZoom={activeTile.maxZoom || 19}
        />

        {candidates.map((c) => {
          const isSelected = selectedCandidate?.id === c.id;
          return (
            <Marker
              key={c.id}
              position={[c.lat, c.lon]}
              icon={createCustomIcon(isSelected)}
              eventHandlers={{
                click: () => onSelectCandidate(c),
              }}
            >
              <Popup className="custom-popup">
                <div className="p-1.5 max-w-xs">
                  <div className="flex items-center gap-1.5 text-blue-600 font-bold text-sm mb-1">
                    <MapPin className="w-4 h-4 shrink-0" />
                    <span className="truncate">{c.name}</span>
                  </div>
                  <p className="text-xs text-slate-600 line-clamp-2 mb-2">{c.displayName}</p>

                  {c.digipin && (
                    <div className="bg-slate-900 text-slate-100 rounded-md p-1.5 text-center mb-2">
                      <span className="text-[10px] text-slate-400 block uppercase font-medium">Official DIGIPIN</span>
                      <span className="font-mono text-xs font-bold tracking-wider text-emerald-400">{formatDigipinDisplay(c.digipin)}</span>
                    </div>
                  )}

                  <div className="text-[11px] text-slate-500 space-y-0.5 border-t border-slate-100 pt-1.5">
                    <div>
                      <span className="font-semibold">Coords:</span> {c.lat.toFixed(6)}, {c.lon.toFixed(6)}
                    </div>
                    {c.pincode && (
                      <div>
                        <span className="font-semibold">Pincode:</span> {c.pincode}
                      </div>
                    )}
                    {c.state && (
                      <div>
                        <span className="font-semibold">State:</span> {c.state}
                      </div>
                    )}
                  </div>

                  <button
                    onClick={() => onSelectCandidate(c)}
                    className="w-full mt-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold py-1 rounded-md transition-colors cursor-pointer"
                  >
                    View Details
                  </button>
                </div>
              </Popup>
            </Marker>
          );
        })}
      </MapContainer>

      {/* Attribution Footer */}
      <div className="bg-white border-t border-slate-200 px-3 py-1.5 text-[11px] text-slate-500 flex justify-between items-center z-10">
        <span>🇮🇳 Geographic Data: {activeTile.name}</span>
        <span className="font-medium">Coverage: All India & Union Territories</span>
      </div>
    </div>
  );
}
