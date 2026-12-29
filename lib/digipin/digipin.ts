/**
 * Official India Post / IIT Hyderabad DIGIPIN (Digital Postal Index Number) Engine
 * 
 * Bounding Box: Latitude [2.5°, 38.5°] N, Longitude [63.5°, 99.5°] E
 * Grid: 4x4 matrix over 10 hierarchical levels (~3.8m x 3.8m cell resolution at level 10).
 * 
 * Matrix Symbol mapping:
 * Row 0 (Top / Max Lat): ['F', 'C', '9', '8']
 * Row 1                : ['J', '3', '2', '7']
 * Row 2                : ['K', '4', '5', '6']
 * Row 3 (Bottom/Min Lat): ['L', 'M', 'P', 'T']
 * 
 * Col 0 (West / Min Lon) -> Col 3 (East / Max Lon)
 */

export interface DigipinBounds {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

export interface DigipinResult {
  digipin: string;           // e.g. "F3-K9-27-LM-PT"
  rawCode: string;           // e.g. "F3K927LMPT"
  bounds: DigipinBounds;     // Bounding box of the final ~4m x 4m cell
  centerLat: number;
  centerLon: number;
  isValid: true;
}

export interface DigipinError {
  isValid: false;
  error: string;
}

export const DIGIPIN_BOUNDS: DigipinBounds = {
  minLat: 2.5,
  maxLat: 38.5,
  minLon: 63.5,
  maxLon: 99.5,
};

export const DIGIPIN_GRID: string[][] = [
  ['F', 'C', '9', '8'],
  ['J', '3', '2', '7'],
  ['K', '4', '5', '6'],
  ['L', 'M', 'P', 'T'],
];

/**
 * Validates if the given latitude and longitude are within supported India Post DIGIPIN coverage.
 */
export function isWithinDigipinBounds(lat: number, lon: number): boolean {
  if (typeof lat !== 'number' || typeof lon !== 'number' || isNaN(lat) || isNaN(lon)) {
    return false;
  }
  return (
    lat >= DIGIPIN_BOUNDS.minLat &&
    lat <= DIGIPIN_BOUNDS.maxLat &&
    lon >= DIGIPIN_BOUNDS.minLon &&
    lon <= DIGIPIN_BOUNDS.maxLon
  );
}

/**
 * Encodes geographic coordinates (Latitude, Longitude) into an official 10-character DIGIPIN code.
 */
export function generateDigipin(lat: number, lon: number): DigipinResult | DigipinError {
  if (!isWithinDigipinBounds(lat, lon)) {
    return {
      isValid: false,
      error: `Coordinates (${lat.toFixed(6)}, ${lon.toFixed(6)}) fall outside the supported DIGIPIN geographic coverage of India.`,
    };
  }

  let minLat = DIGIPIN_BOUNDS.minLat;
  let maxLat = DIGIPIN_BOUNDS.maxLat;
  let minLon = DIGIPIN_BOUNDS.minLon;
  let maxLon = DIGIPIN_BOUNDS.maxLon;

  const codeChars: string[] = [];

  for (let level = 0; level < 10; level++) {
    const latStep = (maxLat - minLat) / 4;
    const lonStep = (maxLon - minLon) / 4;

    // Calculate row index from top (maxLat) to bottom (minLat)
    // A coordinate on an internal horizontal boundary belongs to the north grid.
    let row = Math.ceil((maxLat - lat) / latStep) - 1;
    if (row >= 4) row = 3;
    if (row < 0) row = 0;

    // Calculate column index from left (minLon) to right (maxLon)
    let col = Math.floor((lon - minLon) / lonStep);
    if (col >= 4) col = 3;
    if (col < 0) col = 0;

    const char = DIGIPIN_GRID[row][col];
    codeChars.push(char);

    // Update bounds for next grid level
    const nextMaxLat = maxLat - row * latStep;
    const nextMinLat = nextMaxLat - latStep;
    const nextMinLon = minLon + col * lonStep;
    const nextMaxLon = nextMinLon + lonStep;

    maxLat = nextMaxLat;
    minLat = nextMinLat;
    minLon = nextMinLon;
    maxLon = nextMaxLon;
  }

  const rawCode = codeChars.join('');
  const formatted = `${rawCode.slice(0, 2)}-${rawCode.slice(2, 4)}-${rawCode.slice(4, 6)}-${rawCode.slice(6, 8)}-${rawCode.slice(8, 10)}`;

  return {
    digipin: formatted,
    rawCode,
    bounds: {
      minLat,
      maxLat,
      minLon,
      maxLon,
    },
    centerLat: (minLat + maxLat) / 2,
    centerLon: (minLon + maxLon) / 2,
    isValid: true,
  };
}

/**
 * Decodes an official 10-character DIGIPIN back into center coordinates and bounding box.
 */
export function decodeDigipin(digipinCode: string): (DigipinResult & { isValid: true }) | DigipinError {
  if (!digipinCode || typeof digipinCode !== 'string') {
    return { isValid: false, error: 'Invalid DIGIPIN code string.' };
  }

  const cleanCode = digipinCode.replace(/[^A-Z0-9]/gi, '').toUpperCase();
  if (cleanCode.length !== 10) {
    return { isValid: false, error: 'DIGIPIN must contain exactly 10 alphanumeric characters.' };
  }

  let minLat = DIGIPIN_BOUNDS.minLat;
  let maxLat = DIGIPIN_BOUNDS.maxLat;
  let minLon = DIGIPIN_BOUNDS.minLon;
  let maxLon = DIGIPIN_BOUNDS.maxLon;

  for (let i = 0; i < 10; i++) {
    const char = cleanCode[i];
    let foundRow = -1;
    let foundCol = -1;

    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        if (DIGIPIN_GRID[r][c] === char) {
          foundRow = r;
          foundCol = c;
          break;
        }
      }
      if (foundRow !== -1) break;
    }

    if (foundRow === -1 || foundCol === -1) {
      return { isValid: false, error: `Invalid character '${char}' in DIGIPIN code.` };
    }

    const latStep = (maxLat - minLat) / 4;
    const lonStep = (maxLon - minLon) / 4;

    const nextMaxLat = maxLat - foundRow * latStep;
    const nextMinLat = nextMaxLat - latStep;
    const nextMinLon = minLon + foundCol * lonStep;
    const nextMaxLon = nextMinLon + lonStep;

    maxLat = nextMaxLat;
    minLat = nextMinLat;
    minLon = nextMinLon;
    maxLon = nextMaxLon;
  }

  const formatted = `${cleanCode.slice(0, 2)}-${cleanCode.slice(2, 4)}-${cleanCode.slice(4, 6)}-${cleanCode.slice(6, 8)}-${cleanCode.slice(8, 10)}`;

  return {
    digipin: formatted,
    rawCode: cleanCode,
    bounds: { minLat, maxLat, minLon, maxLon },
    centerLat: (minLat + maxLat) / 2,
    centerLon: (minLon + maxLon) / 2,
    isValid: true,
  };
}

/**
 * Formats a DIGIPIN for UI display as XXXX-XXXX-XX (e.g. M2CM-KL5J-FM).
 * 
 * Rules:
 * - Remove all existing hyphens from the DIGIPIN first.
 * - Display the first 4 characters.
 * - Add a hyphen.
 * - Display the next 4 characters.
 * - Add a hyphen.
 * - Display the final 2 characters.
 */
export function formatDigipinDisplay(digipin: string | null | undefined): string {
  if (!digipin) return '';
  const clean = digipin.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (clean.length !== 10) return digipin;
  return `${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(8, 10)}`;
}

