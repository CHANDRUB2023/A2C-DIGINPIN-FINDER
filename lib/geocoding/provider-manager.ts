import { GeocodingProvider, GeocodingResponse, LocationCandidate, QueryType } from './types';
import { NominatimProvider } from './nominatim';
import { GeoapifyProvider } from './geoapify';
import { GooglePlacesProvider } from './google';
import { LocationIQProvider } from './locationiq';
import { calculateHaversineDistance, crossVerifyCandidate } from '../validation/verification';

export class ProviderManager {
  private primaryProvider: GeocodingProvider;
  private secondaryProvider: GeocodingProvider | null = null;
  private fallbackProviders: GeocodingProvider[];

  constructor() {
    const googleKey = process.env.GOOGLE_MAPS_API_KEY;
    const geoapifyKey = process.env.GEOAPIFY_API_KEY;
    const locationiqKey = process.env.LOCATIONIQ_API_KEY;
    const liqFallback = locationiqKey && locationiqKey.trim().length > 0 ? [new LocationIQProvider()] : [];

    if (googleKey && googleKey.trim().length > 0) {
      this.primaryProvider = new GooglePlacesProvider();
      if (geoapifyKey && geoapifyKey.trim().length > 0) {
        this.secondaryProvider = new GeoapifyProvider();
        this.fallbackProviders = [...liqFallback, new NominatimProvider()];
      } else {
        this.secondaryProvider = null;
        this.fallbackProviders = [new GeoapifyProvider(), ...liqFallback, new NominatimProvider()];
      }
    } else if (geoapifyKey && geoapifyKey.trim().length > 0) {
      this.primaryProvider = new GeoapifyProvider();
      this.secondaryProvider = null;
      this.fallbackProviders = [...liqFallback, new NominatimProvider()];
    } else if (locationiqKey && locationiqKey.trim().length > 0) {
      this.primaryProvider = new LocationIQProvider();
      this.secondaryProvider = null;
      this.fallbackProviders = [new NominatimProvider()];
    } else {
      this.primaryProvider = new NominatimProvider();
      this.secondaryProvider = null;
      this.fallbackProviders = [];
    }
  }

  detectQueryType(query: string): QueryType {
    const trimmed = query.trim();
    if (/^\d{6}$/.test(trimmed)) {
      return 'PINCODE';
    }
    if (/^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(trimmed)) {
      return 'COORDINATES';
    }
    if (trimmed.length > 0) {
      return 'PLACE';
    }
    return 'UNKNOWN';
  }

  async search(query: string): Promise<GeocodingResponse> {
    const cleanQuery = query.trim();
    const queryType = this.detectQueryType(cleanQuery);

    if (!cleanQuery) {
      return {
        query: '',
        queryType: 'UNKNOWN',
        candidates: [],
        isAmbiguous: false,
        providerUsed: this.primaryProvider.name,
      };
    }

    try {
      // 1. Primary Search using Google Places API (New)
      let candidates: LocationCandidate[] = [];
      let providerUsed = this.primaryProvider.name;

      try {
        candidates = await this.primaryProvider.search(cleanQuery);
      } catch (err) {
        console.warn('Primary provider search failed:', err);
      }

      // If primary returned 0 results, attempt secondary / fallbacks
      if (candidates.length === 0) {
        if (this.secondaryProvider) {
          try {
            candidates = await this.secondaryProvider.search(cleanQuery);
            if (candidates.length > 0) {
              providerUsed = this.secondaryProvider.name;
            }
          } catch (e) {
            console.warn('Secondary search fallback failed:', e);
          }
        }
        if (candidates.length === 0 && this.fallbackProviders.length > 0) {
          for (const fallback of this.fallbackProviders) {
            try {
              const res = await fallback.search(cleanQuery);
              if (res.length > 0) {
                candidates = res;
                providerUsed = fallback.name;
                break;
              }
            } catch (e) {
              console.warn(`Fallback ${fallback.name} failed:`, e);
            }
          }
        }
      }

      if (candidates.length === 0) {
        return {
          query: cleanQuery,
          queryType,
          candidates: [],
          isAmbiguous: false,
          providerUsed,
          error: 'No reliable location found.',
        };
      }

      // 2. Secondary Verification using Geoapify
      if (this.secondaryProvider && candidates.length > 0) {
        try {
          // Perform verification query on Geoapify using clean query
          const secondaryCandidates = await this.secondaryProvider.search(cleanQuery);

          if (secondaryCandidates.length > 0) {
            // Compare candidates
            candidates = candidates.map((cand) => {
              // Find best matching secondary candidate by distance
              let bestMatch = secondaryCandidates[0];
              let minDist = calculateHaversineDistance(cand.lat, cand.lon, bestMatch.lat, bestMatch.lon);

              for (let i = 1; i < secondaryCandidates.length; i++) {
                const dist = calculateHaversineDistance(cand.lat, cand.lon, secondaryCandidates[i].lat, secondaryCandidates[i].lon);
                if (dist < minDist) {
                  minDist = dist;
                  bestMatch = secondaryCandidates[i];
                }
              }

              return crossVerifyCandidate(cand, bestMatch);
            });
          } else {
            // Geoapify returned no results for secondary verification
            candidates = candidates.map((cand) => ({
              ...cand,
              verificationMessage: cand.verificationMessage || 'Secondary verification unavailable.',
            }));
          }
        } catch (secError) {
          console.warn('Geoapify secondary verification error:', secError);
        }
      }

      // Sort candidates by confidence score
      candidates.sort((a, b) => b.confidenceScore - a.confidenceScore);

      // Flag ambiguity if multiple candidates returned
      const isAmbiguous = candidates.length > 1;

      return {
        query: cleanQuery,
        queryType,
        candidates,
        isAmbiguous,
        providerUsed,
      };
    } catch (error) {
      console.error('Geocoding search failed:', error);
      return {
        query: cleanQuery,
        queryType,
        candidates: [],
        isAmbiguous: false,
        providerUsed: this.primaryProvider.name,
        error: 'Location provider temporarily unavailable. Please try again.',
      };
    }
  }

  async reverse(lat: number, lon: number): Promise<LocationCandidate | null> {
    try {
      const primaryRes = await this.primaryProvider.reverse(lat, lon);
      if (primaryRes) return primaryRes;

      if (this.secondaryProvider) {
        const secondaryRes = await this.secondaryProvider.reverse(lat, lon);
        if (secondaryRes) return secondaryRes;
      }

      for (const fallback of this.fallbackProviders) {
        const fallbackRes = await fallback.reverse(lat, lon);
        if (fallbackRes) return fallbackRes;
      }
      return null;
    } catch (error) {
      console.error('Reverse geocode error:', error);
      return null;
    }
  }

  async checkHealth(): Promise<{ primary: boolean; name: string }> {
    const primaryHealthy = await this.primaryProvider.healthCheck();
    return {
      primary: primaryHealthy,
      name: this.primaryProvider.name,
    };
  }
}

export const providerManager = new ProviderManager();
