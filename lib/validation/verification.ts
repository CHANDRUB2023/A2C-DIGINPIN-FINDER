import { isWithinDigipinBounds, generateDigipin } from '../digipin/digipin';
import { AddressComponents, ConfidenceBreakdown, VerificationStatus, ConfidenceLevel, LocationCandidate } from '../geocoding/types';

// Map of common state variations to canonical Indian State/UT names
const STATE_ALIASES: Record<string, string> = {
  tn: 'Tamil Nadu',
  tamilnadu: 'Tamil Nadu',
  'tamil nadu': 'Tamil Nadu',
  ka: 'Karnataka',
  karnataka: 'Karnataka',
  kl: 'Kerala',
  kerala: 'Kerala',
  mh: 'Maharashtra',
  maharashtra: 'Maharashtra',
  dl: 'Delhi',
  nct: 'Delhi',
  'nct of delhi': 'Delhi',
  delhi: 'Delhi',
  ts: 'Telangana',
  tg: 'Telangana',
  telangana: 'Telangana',
  ap: 'Andhra Pradesh',
  'andhra pradesh': 'Andhra Pradesh',
  wb: 'West Bengal',
  'west bengal': 'West Bengal',
  py: 'Puducherry',
  puducherry: 'Puducherry',
  pondicherry: 'Puducherry',
  rj: 'Rajasthan',
  rajasthan: 'Rajasthan',
  gj: 'Gujarat',
  gujarat: 'Gujarat',
  up: 'Uttar Pradesh',
  'uttar pradesh': 'Uttar Pradesh',
  mp: 'Madhya Pradesh',
  'madhya pradesh': 'Madhya Pradesh',
  pb: 'Punjab',
  punjab: 'Punjab',
  hr: 'Haryana',
  haryana: 'Haryana',
  uk: 'Uttarakhand',
  uttarakhand: 'Uttarakhand',
  hp: 'Himachal Pradesh',
  'himachal pradesh': 'Himachal Pradesh',
  jk: 'Jammu and Kashmir',
  'jammu & kashmir': 'Jammu and Kashmir',
  'jammu and kashmir': 'Jammu and Kashmir',
  ga: 'Goa',
  goa: 'Goa',
  or: 'Odisha',
  orissa: 'Odisha',
  odisha: 'Odisha',
  br: 'Bihar',
  bihar: 'Bihar',
  jh: 'Jharkhand',
  jharkhand: 'Jharkhand',
  as: 'Assam',
  assam: 'Assam',
  ch: 'Chandigarh',
  chandigarh: 'Chandigarh',
};

export function normalizeStateName(rawState?: string): string | null {
  if (!rawState) return null;
  const clean = rawState.trim().toLowerCase();
  if (STATE_ALIASES[clean]) {
    return STATE_ALIASES[clean];
  }
  // Title case fallback
  return rawState
    .trim()
    .split(' ')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

export function validateIndiaBoundary(lat: number, lon: number): boolean {
  if (typeof lat !== 'number' || typeof lon !== 'number' || isNaN(lat) || isNaN(lon)) {
    return false;
  }
  return isWithinDigipinBounds(lat, lon);
}

/**
 * Haversine formula to compute great-circle distance between two geographic coordinates in meters.
 */
export function calculateHaversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000; // Earth radius in meters
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export interface VerificationResult {
  confidenceScore: number;
  confidenceLevel: ConfidenceLevel;
  confidenceBreakdown: ConfidenceBreakdown;
  verificationStatus: VerificationStatus;
  verificationMessage: string;
  pincodeStatus: 'VERIFIED' | 'CONFLICT' | 'UNVERIFIED';
  digipin: string | null;
}

export function calculateVerificationAndConfidence(
  query: string,
  lat: number,
  lon: number,
  address: AddressComponents,
  rawName: string
): VerificationResult {
  const inIndia = validateIndiaBoundary(lat, lon);
  const digipinRes = generateDigipin(lat, lon);
  const digipinCode = digipinRes.isValid ? digipinRes.digipin : null;

  const hasPincode = !!(address.pincode && /^\d{6}$/.test(address.pincode.trim()));
  const pincodeStatus: 'VERIFIED' | 'CONFLICT' | 'UNVERIFIED' = hasPincode ? 'VERIFIED' : 'UNVERIFIED';

  const hasState = !!(address.state || normalizeStateName(address.state));
  const hasDistrict = !!(address.district || address.city || address.suburb);

  // Calculate search query match against returned name / address
  const cleanQuery = query.toLowerCase().trim();
  const cleanName = rawName.toLowerCase().trim();
  const nameMatch = cleanName.includes(cleanQuery) || cleanQuery.includes(cleanName) || query === '';

  // Breakdown metrics
  const confidenceBreakdown: ConfidenceBreakdown = {
    nameMatch,
    addressMatch: hasDistrict && hasState,
    validCoords: typeof lat === 'number' && typeof lon === 'number' && !isNaN(lat) && !isNaN(lon),
    inIndiaBoundary: inIndia,
    pincodeVerified: hasPincode,
  };

  // Weighted scoring rules (Do not mark HIGH confidence based ONLY on name matching)
  let score = 0;
  if (confidenceBreakdown.validCoords) score += 20;
  if (confidenceBreakdown.inIndiaBoundary) score += 20;
  if (confidenceBreakdown.nameMatch) score += 20;
  if (confidenceBreakdown.addressMatch) score += 20;
  if (confidenceBreakdown.pincodeVerified) score += 20;

  let confidenceLevel: ConfidenceLevel = 'UNVERIFIED';
  let verificationStatus: VerificationStatus = 'UNVERIFIED';
  let verificationMessage = 'Unable to verify this location.';

  if (!inIndia || !confidenceBreakdown.validCoords) {
    confidenceLevel = 'UNVERIFIED';
    verificationStatus = 'UNVERIFIED';
    verificationMessage = 'Location falls outside India boundaries or coordinate data is invalid.';
  } else {
    if (score >= 80 && hasPincode && hasState) {
      confidenceLevel = 'HIGH';
      verificationStatus = 'VERIFIED';
      verificationMessage = 'High-confidence location match verified with DIGIPIN, Pincode, and District.';
    } else if (score >= 50) {
      confidenceLevel = 'MEDIUM';
      verificationStatus = 'PARTIALLY_VERIFIED';
      verificationMessage = 'Medium-confidence match; valid coordinates and DIGIPIN available.';
    } else if (score >= 20) {
      confidenceLevel = 'LOW';
      verificationStatus = 'PARTIALLY_VERIFIED';
      verificationMessage = 'Low-confidence match; please verify address details.';
    } else {
      confidenceLevel = 'UNVERIFIED';
      verificationStatus = 'UNVERIFIED';
      verificationMessage = 'Location could not be sufficiently verified.';
    }
  }

  // If unverified, suppress DIGIPIN generation to avoid misleading output
  const finalDigipin = confidenceLevel === 'UNVERIFIED' ? null : digipinCode;

  return {
    confidenceScore: score,
    confidenceLevel,
    confidenceBreakdown,
    verificationStatus,
    verificationMessage,
    pincodeStatus,
    digipin: finalDigipin,
  };
}

/**
 * Cross-verifies a primary candidate against a secondary provider candidate.
 */
export function crossVerifyCandidate(
  primary: LocationCandidate,
  secondary: LocationCandidate
): LocationCandidate {
  const distanceMeters = calculateHaversineDistance(primary.lat, primary.lon, secondary.lat, secondary.lon);
  const updated = { ...primary, distanceDeltaMeters: Math.round(distanceMeters) };

  // Check pincode match
  if (primary.pincode && secondary.pincode && primary.pincode !== secondary.pincode) {
    updated.pincodeStatus = 'CONFLICT';
  }

  if (distanceMeters <= 1000) {
    // Strong agreement between Google Places (New) and Geoapify
    updated.confidenceScore = Math.min(100, updated.confidenceScore + 20);
    updated.confidenceLevel = 'HIGH';
    updated.verificationStatus = 'VERIFIED';
    updated.providerDisagreement = false;
    updated.verificationMessage = `Cross-verified with Geoapify (Distance delta: ${Math.round(distanceMeters)}m).`;
  } else if (distanceMeters <= 5000) {
    // Moderate agreement
    updated.confidenceScore = Math.min(100, updated.confidenceScore + 10);
    updated.providerDisagreement = false;
    updated.verificationMessage = `Secondary verification confirmed nearby (${(distanceMeters / 1000).toFixed(1)}km apart).`;
  } else {
    // Provider disagreement
    updated.providerDisagreement = true;
    updated.confidenceLevel = 'MEDIUM';
    updated.verificationStatus = 'PARTIALLY_VERIFIED';
    updated.verificationMessage = 'Location information differs between providers.';
  }

  return updated;
}
