import { AddressComponents, GeocodingProvider, LocationCandidate } from './types';
import { calculateVerificationAndConfidence, normalizeStateName } from '../validation/verification';

const GOOGLE_PLACES_NEW_URL = 'https://places.googleapis.com/v1/places:searchText';

// In-memory cache for search & reverse geocoding results
const cache = new Map<string, { data: LocationCandidate[]; timestamp: number }>();
const CACHE_TTL_MS = 1000 * 60 * 60; // 1 hour TTL

export class GooglePlacesProvider implements GeocodingProvider {
  name = 'Google Places API (New)';

  private getApiKey(): string | null {
    const key = process.env.GOOGLE_MAPS_API_KEY;
    return key && key.trim().length > 0 ? key.trim() : null;
  }

  private parseGoogleAddressComponents(rawComponents: Record<string, unknown>[], formatted: string): AddressComponents {
    const components: AddressComponents = {
      country: 'India',
    };

    if (Array.isArray(rawComponents)) {
      for (const comp of rawComponents) {
        const types: string[] = Array.isArray(comp.types) ? (comp.types as string[]) : [];
        const longName: string = typeof comp.longText === 'string' ? comp.longText : typeof comp.long_name === 'string' ? comp.long_name : '';
        const shortName: string = typeof comp.shortText === 'string' ? comp.shortText : typeof comp.short_name === 'string' ? comp.short_name : '';

        if (types.includes('postal_code')) {
          if (/^\d{6}$/.test(longName)) components.pincode = longName;
          else if (/^\d{6}$/.test(shortName)) components.pincode = shortName;
        } else if (types.includes('administrative_area_level_1')) {
          components.state = normalizeStateName(longName) || longName;
        } else if (types.includes('administrative_area_level_2')) {
          components.district = longName;
          if (!components.city) components.city = longName;
        } else if (types.includes('locality')) {
          components.city = longName;
          if (!components.district) components.district = longName;
        } else if (types.includes('sublocality') || types.includes('sublocality_level_1') || types.includes('neighborhood')) {
          components.locality = longName;
        } else if (types.includes('route')) {
          components.road = longName;
        } else if (types.includes('country')) {
          components.country = longName || 'India';
        }
      }
    }

    // Fallback parsing from formattedAddress string if pincode or state not found
    if (!components.pincode) {
      const pinMatch = formatted.match(/\b\d{6}\b/);
      if (pinMatch) components.pincode = pinMatch[0];
    }
    if (!components.state) {
      const parts = formatted.split(',').map((p) => p.trim());
      for (const part of parts) {
        const normalized = normalizeStateName(part.replace(/\b\d{6}\b/, '').trim());
        if (normalized) {
          components.state = normalized;
          break;
        }
      }
    }

    return components;
  }

  private mapGoogleNewItemToCandidate(item: Record<string, unknown>, query: string): LocationCandidate {
    const loc = (item.location || {}) as { latitude?: number; longitude?: number };
    const geomLoc = ((item.geometry as Record<string, unknown>)?.location || {}) as { lat?: number; lng?: number };
    const lat = loc.latitude ?? geomLoc.lat ?? 0;
    const lon = loc.longitude ?? geomLoc.lng ?? 0;

    const dispText = (item.displayName as { text?: string })?.text;
    const formattedAddr = typeof item.formattedAddress === 'string' ? item.formattedAddress : typeof item.formatted_address === 'string' ? item.formatted_address : undefined;
    const itemName = typeof item.name === 'string' ? item.name : undefined;

    const displayName = formattedAddr || dispText || itemName || query;
    const name = dispText || itemName || displayName.split(',')[0] || query;

    const rawComponents = (item.addressComponents || item.address_components || []) as Record<string, unknown>[];
    const addressComponents = this.parseGoogleAddressComponents(rawComponents, displayName);

    const verification = calculateVerificationAndConfidence(query, lat, lon, addressComponents, name);

    let queryType: LocationCandidate['queryType'] = 'PLACE';
    if (/^\d{6}$/.test(query.trim())) {
      queryType = 'PINCODE';
    } else if (/^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(query.trim())) {
      queryType = 'COORDINATES';
    }

    const rawId = typeof item.id === 'string' ? item.id : typeof item.place_id === 'string' ? item.place_id : Math.random().toString(36).substring(7);

    return {
      id: `google-${rawId.replace(/^places\//, '')}`,
      placeId: rawId.replace(/^places\//, ''),
      name,
      displayName,
      lat,
      lon,
      address: addressComponents,
      pincode: addressComponents.pincode || null,
      district: addressComponents.district || addressComponents.city || null,
      state: addressComponents.state || null,
      country: addressComponents.country || 'India',
      digipin: verification.digipin,
      confidenceScore: verification.confidenceScore,
      confidenceLevel: verification.confidenceLevel,
      confidenceBreakdown: verification.confidenceBreakdown,
      verificationStatus: verification.verificationStatus,
      verificationMessage: verification.verificationMessage,
      source: 'Google Places API (New)',
      provider: 'google-places-new',
      queryType,
      rawProviderResponse: item,
    };
  }

  async search(query: string): Promise<LocationCandidate[]> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return [];
    }

    const cleanQuery = query.trim();
    if (!cleanQuery) return [];

    const cacheKey = `google:search:${cleanQuery.toLowerCase()}`;
    const cached = cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
      return cached.data;
    }

    try {
      const response = await fetch(GOOGLE_PLACES_NEW_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask':
            'places.id,places.displayName,places.formattedAddress,places.location,places.addressComponents,places.types',
        },
        body: JSON.stringify({
          textQuery: cleanQuery,
          regionCode: 'IN',
        }),
      });

      if (response.ok) {
        const data = await response.json();
        const places: Record<string, unknown>[] = data.places || [];

        const candidates: LocationCandidate[] = places
          .map((item: Record<string, unknown>) => this.mapGoogleNewItemToCandidate(item, cleanQuery))
          .filter((c: LocationCandidate) => c.country.toLowerCase().includes('india') || c.country === 'IN');

        if (candidates.length > 0) {
          candidates.sort((a: LocationCandidate, b: LocationCandidate) => b.confidenceScore - a.confidenceScore);
          cache.set(cacheKey, { data: candidates, timestamp: Date.now() });
          return candidates;
        }
      } else {
        console.warn(`Google Places (New) request failed with status: ${response.status}, trying Geocoding API`);
      }
    } catch (error) {
      console.warn('Google Places (New) search error, attempting Geocoding API fallback:', error);
    }

    // Fallback to Google Geocoding API (supported by standard Google Maps API keys)
    try {
      const geoUrl = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(cleanQuery)}&components=country:IN&key=${apiKey}`;
      const geoRes = await fetch(geoUrl, {
        headers: { Accept: 'application/json' },
      });

      if (geoRes.ok) {
        const geoData = await geoRes.json();
        if (geoData.status === 'OK' && Array.isArray(geoData.results)) {
          const candidates: LocationCandidate[] = geoData.results
            .map((item: Record<string, unknown>) => this.mapGoogleNewItemToCandidate(item, cleanQuery))
            .filter((c: LocationCandidate) => c.country.toLowerCase().includes('india') || c.country === 'IN');

          candidates.sort((a: LocationCandidate, b: LocationCandidate) => b.confidenceScore - a.confidenceScore);
          cache.set(cacheKey, { data: candidates, timestamp: Date.now() });
          return candidates;
        }
      }
    } catch (fallbackErr) {
      console.error('Google Geocoding fallback error:', fallbackErr);
    }

    return [];
  }

  async reverse(lat: number, lon: number): Promise<LocationCandidate | null> {
    const apiKey = this.getApiKey();
    if (!apiKey) return null;

    const cacheKey = `google:reverse:${lat.toFixed(5)},${lon.toFixed(5)}`;
    const cached = cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS && cached.data.length > 0) {
      return cached.data[0];
    }

    try {
      const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lon}&key=${apiKey}`;
      const response = await fetch(url, {
        headers: { Accept: 'application/json' },
      });

      if (!response.ok) return null;

      const data = await response.json();
      const results: Record<string, unknown>[] = data.results || [];
      if (results.length === 0) return null;

      const candidate = this.mapGoogleNewItemToCandidate(results[0], `${lat}, ${lon}`);
      cache.set(cacheKey, { data: [candidate], timestamp: Date.now() });
      return candidate;
    } catch (error) {
      console.error('Google reverse geocode error:', error);
      return null;
    }
  }

  async healthCheck(): Promise<boolean> {
    const apiKey = this.getApiKey();
    if (!apiKey) return false;
    try {
      const res = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?address=Delhi&key=${apiKey}`);
      if (res.ok) {
        const d = await res.json();
        return d.status === 'OK' || d.status === 'ZERO_RESULTS';
      }
      return false;
    } catch {
      return false;
    }
  }
}
