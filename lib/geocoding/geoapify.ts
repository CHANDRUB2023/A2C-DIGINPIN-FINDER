import { AddressComponents, GeocodingProvider, LocationCandidate } from './types';
import { calculateVerificationAndConfidence, normalizeStateName } from '../validation/verification';

const GEOAPIFY_BASE_URL = 'https://api.geoapify.com/v1/geocode';

// In-memory cache for search & reverse geocoding results
const cache = new Map<string, { data: LocationCandidate[]; timestamp: number }>();
const CACHE_TTL_MS = 1000 * 60 * 60; // 1 hour TTL

export class GeoapifyProvider implements GeocodingProvider {
  name = 'Geoapify';

  private getApiKey(): string | null {
    const key = process.env.GEOAPIFY_API_KEY;
    return key && key.trim().length > 0 ? key.trim() : null;
  }

  private parseAddress(props: Record<string, unknown>): AddressComponents {
    const str = (k: string) => (typeof props[k] === 'string' ? (props[k] as string) : undefined);
    const building = str('building') || str('name') || str('address_line1');
    const road = str('street') || str('road');
    const suburb = str('suburb') || str('district') || str('neighbourhood');
    const locality = str('suburb') || str('village') || str('town');
    const city = str('city') || str('town') || str('municipality');
    const district = str('county') || str('district') || str('city');
    const stateRaw = str('state');
    const state = normalizeStateName(stateRaw) || stateRaw;
    const postcode = str('postcode');
    const pincode = postcode && /^\d{6}$/.test(postcode) ? postcode : undefined;

    return {
      building,
      road,
      suburb,
      locality,
      city,
      district,
      state,
      pincode,
      country: str('country') || 'India',
    };
  }

  private mapGeoapifyFeatureToCandidate(feature: Record<string, unknown>, query: string): LocationCandidate {
    const props = ((feature.properties as Record<string, unknown>) || {}) as Record<string, unknown>;
    const lat = typeof props.lat === 'number' ? props.lat : parseFloat(String(props.lat));
    const lon = typeof props.lon === 'number' ? props.lon : parseFloat(String(props.lon));
    const addressComponents = this.parseAddress(props);

    const displayName = (props.formatted as string) || (props.address_line1 as string) || query;
    const name = (props.name as string) || (props.address_line1 as string) || displayName.split(',')[0] || query;

    const verification = calculateVerificationAndConfidence(query, lat, lon, addressComponents, name);

    let queryType: LocationCandidate['queryType'] = 'PLACE';
    if (/^\d{6}$/.test(query.trim())) {
      queryType = 'PINCODE';
    } else if (/^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(query.trim())) {
      queryType = 'COORDINATES';
    }

    const placeId = (props.place_id as string) || Math.random().toString(36).substring(7);

    return {
      id: `geoapify-${placeId}`,
      name,
      displayName,
      lat,
      lon,
      address: addressComponents,
      pincode: addressComponents.pincode || null,
      district: addressComponents.district || null,
      state: addressComponents.state || null,
      country: addressComponents.country || 'India',
      digipin: verification.digipin,
      confidenceScore: verification.confidenceScore,
      confidenceLevel: verification.confidenceLevel,
      confidenceBreakdown: verification.confidenceBreakdown,
      verificationStatus: verification.verificationStatus,
      verificationMessage: verification.verificationMessage,
      pincodeStatus: verification.pincodeStatus,
      source: 'Geoapify Geocoding API',
      provider: 'geoapify',
      queryType,
      rawProviderResponse: feature,
    };
  }

  async search(query: string): Promise<LocationCandidate[]> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return [];
    }

    const cleanQuery = query.trim();
    if (!cleanQuery) return [];

    const cacheKey = `geoapify:search:${cleanQuery.toLowerCase()}`;
    const cached = cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
      return cached.data;
    }

    try {
      const url = `${GEOAPIFY_BASE_URL}/search?text=${encodeURIComponent(
        cleanQuery
      )}&filter=countrycode:in&limit=8&apiKey=${apiKey}`;

      const response = await fetch(url, {
        headers: { Accept: 'application/json' },
      });

      if (!response.ok) {
        console.warn(`Geoapify API request failed with status ${response.status}`);
        return [];
      }

      const data = await response.json();
      const features: Record<string, unknown>[] = data.features || [];
      const candidates = features.map((feat) => this.mapGeoapifyFeatureToCandidate(feat, cleanQuery));

      candidates.sort((a: LocationCandidate, b: LocationCandidate) => b.confidenceScore - a.confidenceScore);

      cache.set(cacheKey, { data: candidates, timestamp: Date.now() });
      return candidates;
    } catch (error) {
      console.error('Geoapify search error:', error);
      return [];
    }
  }

  async reverse(lat: number, lon: number): Promise<LocationCandidate | null> {
    const apiKey = this.getApiKey();
    if (!apiKey) return null;

    const cacheKey = `geoapify:reverse:${lat.toFixed(5)},${lon.toFixed(5)}`;
    const cached = cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS && cached.data.length > 0) {
      return cached.data[0];
    }

    try {
      const url = `${GEOAPIFY_BASE_URL}/reverse?lat=${lat}&lon=${lon}&apiKey=${apiKey}`;
      const response = await fetch(url, {
        headers: { Accept: 'application/json' },
      });

      if (!response.ok) return null;

      const data = await response.json();
      const features: Record<string, unknown>[] = data.features || [];
      if (features.length === 0) return null;

      const candidate = this.mapGeoapifyFeatureToCandidate(features[0], `${lat}, ${lon}`);
      cache.set(cacheKey, { data: [candidate], timestamp: Date.now() });
      return candidate;
    } catch (error) {
      console.error('Geoapify reverse error:', error);
      return null;
    }
  }

  async healthCheck(): Promise<boolean> {
    const apiKey = this.getApiKey();
    if (!apiKey) return false;

    try {
      const res = await fetch(`${GEOAPIFY_BASE_URL}/search?text=Delhi&limit=1&apiKey=${apiKey}`);
      return res.ok;
    } catch {
      return false;
    }
  }
}
