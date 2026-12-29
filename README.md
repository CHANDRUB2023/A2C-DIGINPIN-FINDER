# 🇮🇳 India Location Intelligence & Official DIGIPIN Platform

A complete, production-ready web application for searching real-world geographic locations across India (venues, landmarks, addresses, pincodes, and coordinates), extracting verified postal components (Pincode, District, State), computing latitude/longitude, generating official 10-character **India Post DIGIPIN** codes locally, rendering Leaflet interactive maps, and exporting location reports.

---

## 🌟 Key Features

1. **Official India Post DIGIPIN Algorithm**:
   - Deterministic 4x4 matrix grid algorithm based on Department of Posts (Govt. of India) & IIT Hyderabad standard.
   - Runs 100% locally offline in TypeScript—no external network dependency on `digipin.org`.
   - Geographic coverage bounding box: Latitude $[2.5^\circ, 38.5^\circ]$ N, Longitude $[63.5^\circ, 99.5^\circ]$ E.
   - Precision: ~3.8m $\times$ 3.8m final cell resolution (Level 10).

2. **Geocoding Abstraction & Provider Layer**:
   - Provider manager with OpenStreetMap / Nominatim integration.
   - Rate limiting compliance (1 request / second), debouncing, custom User-Agent, and local caching.
   - Provider fallback architecture ready for optional Mapbox, Geoapify, or Google Maps keys.

3. **Multi-Candidate & Ambiguity Resolution**:
   - When searching ambiguous names (e.g., *"MSV Mahal"*), displays candidate cards with search confidence scores rather than guessing.
   - Allows explicit candidate selection.

4. **Pincode & Coordinate Search**:
   - Supports 6-digit Pincodes (e.g. `641046`), raw latitude/longitude coordinates (e.g. `11.0168, 76.9558`), and browser device GPS geolocation (`📍 Use My Location`).

5. **Interactive Leaflet India Map**:
   - Dynamic map tiles (CartoDB Light, OpenStreetMap Standard, Topographic).
   - Marker popups displaying official DIGIPIN badges, coordinates, and address info.
   - Smooth `flyTo` animations and Reset India bounds button.

6. **Export & Report Utilities**:
   - One-click copy for DIGIPIN, Coordinates, and Full Address.
   - Professional PDF report generation using `jspdf` and `jspdf-autotable`.
   - Excel spreadsheet export (`xlsx`).
   - Direct external map links (Google Maps, OpenStreetMap).

7. **Bulk Processing Mode**:
   - Batch upload of CSV or Excel spreadsheets.
   - Enriches rows with verified Lat/Lon, District, State, Pincode, and DIGIPIN code.

---

## 🚀 Quick Start & Installation

### Prerequisites
- Node.js 18.x or 20.x installed.

### 1. Installation
```bash
# Clone or navigate to directory
cd C:\Users\chand\.gemini\antigravity-ide\scratch\india-location-intelligence

# Install dependencies (using legacy peer deps for React 19 / Leaflet compatibility)
npm install --legacy-peer-deps
```

### 2. Environment Setup
Create a `.env.local` file (optional, defaults to free Nominatim):
```env
GEOCODING_PROVIDER=nominatim
NOMINATIM_BASE_URL=https://nominatim.openstreetmap.org
```

### 3. Run Development Server
```bash
npm run dev
```
Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## 🧪 Testing

Run the automated Vitest unit test suite covering DIGIPIN encoding, decoding, determinism, cell bounds, and out-of-bounds validation:
```bash
npm test
```

---

## 🏗️ Project Architecture

```
india-location-intelligence/
├── app/
│   ├── page.tsx               # Main Dashboard (Search Mode & Bulk Mode)
│   ├── layout.tsx             # Root Layout
│   ├── globals.css            # Light theme styling & Leaflet overrides
│   └── api/
│       ├── search/route.ts    # Geocoding search API
│       ├── reverse/route.ts   # Reverse geocoding API
│       ├── digipin/route.ts   # Direct DIGIPIN generation API
│       ├── bulk/route.ts      # Batch CSV/XLSX geocoding API
│       └── health/route.ts    # Health check endpoint
│
├── components/
│   ├── SearchBar.tsx          # Search bar with history & GPS trigger
│   ├── SearchResults.tsx      # Multi-candidate selection list
│   ├── IndiaMap.tsx           # Dynamic Leaflet interactive map
│   ├── LocationCard.tsx       # Verified location details & exports
│   ├── DigipinCard.tsx        # Official DIGIPIN display card
│   └── BulkProcessor.tsx      # Batch file uploader & exporter
│
├── lib/
│   ├── digipin/
│   │   ├── digipin.ts         # Official Department of Posts DIGIPIN algorithm
│   │   └── digipin.test.ts    # Vitest unit test suite
│   ├── geocoding/
│   │   ├── types.ts           # Location & candidate TypeScript interfaces
│   │   ├── nominatim.ts       # OpenStreetMap Nominatim provider
│   │   └── provider-manager.ts# Provider abstraction & fallbacks
│   └── validation/
│       └── verification.ts    # State normalization & confidence score calculator
│
├── .env.example
├── package.json
└── README.md
```

---

## 📜 Attribution & Data Sources

- **DIGIPIN Specification**: Department of Posts, Ministry of Communications, Government of India & IIT Hyderabad.
- **Geographic Map Data**: OpenStreetMap contributors & Leaflet.

## Strict district spreadsheet automation

For the 29-group venue-to-fire-station XLSX and Google Sheets workflow, see [Spreadsheet automation](scripts/sheets/README.md). The original site design is unchanged. Use the strict endpoint and dry-run/audit workflow; the generic upload is limited to one flat table of up to 50 rows.
