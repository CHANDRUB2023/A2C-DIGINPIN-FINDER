import { AddressComponents, GeocodingProvider, LocationCandidate } from './types';
import { calculateVerificationAndConfidence, normalizeStateName } from '../validation/verification';

const NOMINATIM_BASE_URL = process.env.NOMINATIM_BASE_URL || 'https://nominatim.openstreetmap.org';
const USER_AGENT = 'IndiaLocationIntelligenceApp/1.0 (contact: info@indialocationintelligence.app)';

// In-memory cache for search & reverse geocoding results
const cache = new Map<string, { data: LocationCandidate[]; timestamp: number }>();
const CACHE_TTL_MS = 1000 * 60 * 60; // 1 hour

// Rate limiting state
let lastRequestTime = 0;
const MIN_REQUEST_INTERVAL_MS = 1000; // 1 second compliance with Nominatim TOS

async function rateLimitDelay(): Promise<void> {
  const now = Date.now();
  const elapsed = now - lastRequestTime;
  if (elapsed < MIN_REQUEST_INTERVAL_MS) {
    await new Promise((resolve) => setTimeout(resolve, MIN_REQUEST_INTERVAL_MS - elapsed));
  }
  lastRequestTime = Date.now();
}

export class NominatimProvider implements GeocodingProvider {
  name = 'OpenStreetMap / Nominatim';

  private parseAddress(raw: Record<string, string>): AddressComponents {
    return {
      building: raw.amenity || raw.building || raw.shop || raw.office || raw.historic || raw.tourism,
      road: raw.road || raw.pedestrian || raw.street || raw.highway,
      suburb: raw.suburb || raw.neighbourhood || raw.residential,
      locality: raw.village || raw.town || raw.hamlet || raw.suburb,
      city: raw.city || raw.town || raw.municipality,
      district: raw.state_district || raw.county || raw.district || raw.city_district || raw.city,
      state: normalizeStateName(raw.state) || raw.state,
      pincode: raw.postcode && /^\d{6}$/.test(raw.postcode) ? raw.postcode : undefined,
      country: raw.country || 'India',
      postOffice: raw.post_office,
    };
  }

  private mapNominatimResultToCandidate(item: Record<string, unknown>, query: string): LocationCandidate {
    const lat = parseFloat(item.lat as string);
    const lon = parseFloat(item.lon as string);
    const rawAddress = (item.address as Record<string, string>) || {};
    const addressComponents = this.parseAddress(rawAddress);

    const displayName = (item.display_name as string) || '';
    const name =
      (item.name as string) ||
      (rawAddress.amenity as string) ||
      (rawAddress.building as string) ||
      displayName.split(',')[0] ||
      query;

    const verification = calculateVerificationAndConfidence(query, lat, lon, addressComponents, name);

    let queryType: LocationCandidate['queryType'] = 'PLACE';
    if (/^\d{6}$/.test(query.trim())) {
      queryType = 'PINCODE';
    } else if (/^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(query.trim())) {
      queryType = 'COORDINATES';
    }

    return {
      id: `osm-${item.place_id || item.osm_id || Math.random().toString(36).substring(7)}`,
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
      source: 'OpenStreetMap / Nominatim',
      provider: 'nominatim',
      queryType,
      rawProviderResponse: item,
    };
  }

  async search(query: string): Promise<LocationCandidate[]> {
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];

    const cacheKey = `search:${cleanQuery.toLowerCase()}`;
    const cached = cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
      return cached.data;
    }

    // Check if query is a coordinate pair: e.g. "11.0168, 76.9558"
    const coordMatch = cleanQuery.match(/^(-?\d+(\.\d+)?),\s*(-?\d+(\.\d+)?)$/);
    if (coordMatch) {
      const lat = parseFloat(coordMatch[1]);
      const lon = parseFloat(coordMatch[3]);
      const revCandidate = await this.reverse(lat, lon);
      if (revCandidate) return [revCandidate];
    }

    await rateLimitDelay();

    try {
      let url = `${NOMINATIM_BASE_URL}/search?format=json&addressdetails=1&limit=8&countrycodes=in&q=${encodeURIComponent(
        cleanQuery
      )}`;

      // Special handling for 6-digit Pincodes
      if (/^\d{6}$/.test(cleanQuery)) {
        url = `${NOMINATIM_BASE_URL}/search?format=json&addressdetails=1&limit=8&countrycodes=in&postalcode=${cleanQuery}`;
      }

      const response = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
        },
      });

      if (!response.ok) {
        throw new Error(`Nominatim request failed with status ${response.status}`);
      }

      const data = (await response.json()) as Record<string, unknown>[];
      const candidates = data.map((item) => this.mapNominatimResultToCandidate(item, cleanQuery));

      // Sort by confidence score
      candidates.sort((a, b) => b.confidenceScore - a.confidenceScore);

      cache.set(cacheKey, { data: candidates, timestamp: Date.now() });
      return candidates;
    } catch (error) {
      console.error('Nominatim search error:', error);
      return [];
    }
  }

  async reverse(lat: number, lon: number): Promise<LocationCandidate | null> {
    const cacheKey = `reverse:${lat.toFixed(5)},${lon.toFixed(5)}`;
    const cached = cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS && cached.data.length > 0) {
      return cached.data[0];
    }

    await rateLimitDelay();

    try {
      const url = `${NOMINATIM_BASE_URL}/reverse?format=json&addressdetails=1&lat=${lat}&lon=${lon}`;
      const response = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
        },
      });

      if (!response.ok) {
        throw new Error(`Nominatim reverse geocode failed with status ${response.status}`);
      }

      const item = (await response.json()) as Record<string, unknown>;
      if (!item || item.error) {
        return null;
      }

      const candidate = this.mapNominatimResultToCandidate(item, `${lat}, ${lon}`);
      cache.set(cacheKey, { data: [candidate], timestamp: Date.now() });
      return candidate;
    } catch (error) {
      console.error('Nominatim reverse error:', error);
      return null;
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      await rateLimitDelay();
      const res = await fetch(`${NOMINATIM_BASE_URL}/status?format=json`, {
        headers: { 'User-Agent': USER_AGENT },
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}
