export type VerificationStatus = 'VERIFIED' | 'PARTIALLY_VERIFIED' | 'UNVERIFIED';

export type ConfidenceLevel = 'HIGH' | 'MEDIUM' | 'LOW' | 'UNVERIFIED';

export type QueryType = 'PLACE' | 'PINCODE' | 'COORDINATES' | 'UNKNOWN';

export interface AddressComponents {
  building?: string;
  road?: string;
  suburb?: string;
  locality?: string;
  city?: string;
  district?: string;
  state?: string;
  pincode?: string;
  country?: string;
  postOffice?: string;
}

export interface ConfidenceBreakdown {
  nameMatch: boolean;
  addressMatch: boolean;
  validCoords: boolean;
  inIndiaBoundary: boolean;
  pincodeVerified: boolean;
}

export interface LocationCandidate {
  id: string;
  placeId?: string;
  name: string;
  displayName: string;
  lat: number;
  lon: number;
  address: AddressComponents;
  pincode: string | null;
  district: string | null;
  state: string | null;
  country: string;
  digipin: string | null;
  confidenceScore: number; // 0 to 100 Search Confidence
  confidenceLevel: ConfidenceLevel;
  confidenceBreakdown: ConfidenceBreakdown;
  verificationStatus: VerificationStatus;
  verificationMessage: string;
  source: string;
  provider: string;
  queryType: QueryType;
  pincodeStatus?: 'VERIFIED' | 'CONFLICT' | 'UNVERIFIED';
  distanceDeltaMeters?: number;
  providerDisagreement?: boolean;
  rawProviderResponse?: Record<string, unknown>;
}

export interface GeocodingResponse {
  query: string;
  queryType: QueryType;
  candidates: LocationCandidate[];
  isAmbiguous: boolean;
  providerUsed: string;
  error?: string;
}

export interface GeocodingProvider {
  name: string;
  search(query: string): Promise<LocationCandidate[]>;
  reverse(lat: number, lon: number): Promise<LocationCandidate | null>;
  healthCheck(): Promise<boolean>;
}
