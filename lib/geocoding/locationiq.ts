import { AddressComponents, GeocodingProvider, LocationCandidate } from './types';
import { calculateVerificationAndConfidence, normalizeStateName } from '../validation/verification';
import type { EntityPlace } from './entity-resolution.ts';

const LOCATIONIQ_BASE_URL = 'https://us1.locationiq.com/v1';

// Conservative operational limits (below LocationIQ free tier: 5000/day, 60/min, 2/sec)
export const LOCATIONIQ_MAX_PER_MINUTE = 50;
export const LOCATIONIQ_MIN_INTERVAL_MS = 550;
export const LOCATIONIQ_DEFAULT_DAILY_BUDGET = 4500;

export class LocationIQRateLimiter {
  private lastRequestAt = 0;
  private minuteTimestamps: number[] = [];
  private dayKey = '';
  private dayCount = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly minIntervalMs = LOCATIONIQ_MIN_INTERVAL_MS,
    private readonly maxPerMinute = LOCATIONIQ_MAX_PER_MINUTE,
    private readonly dailyBudget = Number(process.env.LOCATIONIQ_DAILY_BUDGET || LOCATIONIQ_DEFAULT_DAILY_BUDGET)
  ) {}

  private resetDayIfNeeded(now: number) {
    const today = new Date(now).toISOString().slice(0, 10);
    if (today !== this.dayKey) {
      this.dayKey = today;
      this.dayCount = 0;
    }
  }

  getStatus(now = Date.now()) {
    this.resetDayIfNeeded(now);
    const activeMin = this.minuteTimestamps.filter((t) => now - t < 60_000);
    return {
      requestsToday: this.dayCount,
      dailyBudget: this.dailyBudget,
      remainingDailyBudget: Math.max(0, this.dailyBudget - this.dayCount),
      requestsLastMinute: activeMin.length,
      remainingMinuteBudget: Math.max(0, this.maxPerMinute - activeMin.length),
    };
  }

  async acquire(): Promise<{ allowed: boolean; reason?: string }> {
    let release!: () => void;
    const prev = this.queue;
    this.queue = new Promise<void>((res) => {
      release = res;
    });
    await prev;

    try {
      const now = Date.now();
      this.resetDayIfNeeded(now);
      if (this.dayCount >= this.dailyBudget) {
        return { allowed: false, reason: 'LocationIQ daily safety budget exhausted' };
      }

      this.minuteTimestamps = this.minuteTimestamps.filter((t) => now - t < 60_000);
      if (this.minuteTimestamps.length >= this.maxPerMinute) {
        return { allowed: false, reason: 'LocationIQ per-minute limit (50/min) reached' };
      }

      const elapsed = now - this.lastRequestAt;
      if (elapsed < this.minIntervalMs) {
        await new Promise((r) => setTimeout(r, this.minIntervalMs - elapsed));
      }

      const stamp = Date.now();
      this.lastRequestAt = stamp;
      this.minuteTimestamps.push(stamp);
      this.dayCount += 1;
      return { allowed: true };
    } finally {
      release();
    }
  }
}

export const locationIQRateLimiter = new LocationIQRateLimiter();

export interface LocationIQRiskItem {
  place_id?: string | number;
  osm_type?: string;
  osm_id?: string | number;
  lat?: string | number;
  lon?: string | number;
  display_name?: string;
  class?: string;
  type?: string;
  address?: Record<string, string | undefined>;
  namedetails?: Record<string, string | undefined>;
}

const BROAD_OSM_CLASSES = new Set(['boundary', 'place']);
const BROAD_OSM_TYPES = new Set([
  'administrative',
  'country',
  'state',
  'county',
  'district',
  'city',
  'town',
  'village',
  'postcode',
  'suburb',
  'neighbourhood',
]);

export function mapLocationIQToEntityPlace(item: LocationIQRiskItem): EntityPlace | null {
  const lat = typeof item.lat === 'number' ? item.lat : parseFloat(String(item.lat ?? ''));
  const lon = typeof item.lon === 'number' ? item.lon : parseFloat(String(item.lon ?? ''));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const osmClass = String(item.class || '').toLowerCase();
  const osmType = String(item.type || '').toLowerCase();
  const isBroad = BROAD_OSM_CLASSES.has(osmClass) || BROAD_OSM_TYPES.has(osmType);

  const addr = item.address || {};
  const countryCode = String(addr.country_code || '').toUpperCase() || 'IN';
  const postcode = addr.postcode && /^\d{6}$/.test(addr.postcode.trim()) ? addr.postcode.trim() : undefined;

  const displayName =
    item.namedetails?.name ||
    addr[osmType] ||
    addr.amenity ||
    addr.shop ||
    addr.building ||
    (item.display_name ? item.display_name.split(',')[0].trim() : '');

  const types: string[] = [];
  if (isBroad) {
    types.push('locality', 'political');
  } else {
    if (osmType) types.push(osmType);
    if (osmClass && osmClass !== osmType) types.push(osmClass);
    if (types.length === 0) types.push('store');
  }

  const osmKey =
    item.osm_type && item.osm_id ? `${String(item.osm_type).toLowerCase()}:${item.osm_id}` : undefined;

  return {
    id: `liq_${item.place_id ?? osmKey ?? `${lat}_${lon}`}`,
    ...(osmKey ? { osmKey } : {}),
    displayName: { text: displayName },
    formattedAddress: item.display_name || '',
    location: { latitude: lat, longitude: lon },
    types,
    addressComponents: [
      { types: ['country'], shortText: countryCode },
      ...(postcode ? [{ types: ['postal_code'], longText: postcode, shortText: postcode }] : []),
    ],
  };
}

export async function searchLocationIQAsEntityPlaces(
  query: string,
  apiKey: string,
  options: { biasLat?: number; biasLon?: number; request?: typeof fetch } = {}
): Promise<{
  places: EntityPlace[];
  httpStatus: number;
  rateLimited?: boolean;
  quotaExhausted?: boolean;
}> {
  const gate = await locationIQRateLimiter.acquire();
  if (!gate.allowed) {
    const isDaily = Boolean(gate.reason?.includes('daily'));
    return {
      places: [],
      httpStatus: 429,
      rateLimited: !isDaily,
      quotaExhausted: isDaily,
    };
  }

  const req = options.request || fetch;
  const params = new URLSearchParams({
    key: apiKey,
    q: query,
    format: 'json',
    addressdetails: '1',
    namedetails: '1',
    countrycodes: 'in',
    limit: '5',
  });

  if (
    typeof options.biasLat === 'number' &&
    typeof options.biasLon === 'number' &&
    Number.isFinite(options.biasLat) &&
    Number.isFinite(options.biasLon)
  ) {
    const dLat = 0.15;
    const dLon = 0.15;
    params.set(
      'viewbox',
      `${options.biasLon - dLon},${options.biasLat + dLat},${options.biasLon + dLon},${options.biasLat - dLat}`
    );
  }

  try {
    const res = await req(`${LOCATIONIQ_BASE_URL}/search?${params.toString()}`, {
      method: 'GET',
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });

    if (res.status === 404) return { places: [], httpStatus: 404 };
    if (res.status === 429) return { places: [], httpStatus: 429, rateLimited: true };
    if (!res.ok) return { places: [], httpStatus: res.status };

    const raw = (await res.json()) as LocationIQRiskItem[];
    if (!Array.isArray(raw)) return { places: [], httpStatus: 200 };

    const places = raw
      .map(mapLocationIQToEntityPlace)
      .filter((p): p is EntityPlace => p !== null);
    return { places, httpStatus: 200 };
  } catch {
    return { places: [], httpStatus: 503 };
  }
}

export class LocationIQProvider implements GeocodingProvider {
  name = 'LocationIQ';

  private getApiKey(): string | null {
    const key = process.env.LOCATIONIQ_API_KEY?.trim();
    return key && key.length > 0 ? key : null;
  }

  private mapToCandidate(item: LocationIQRiskItem, query: string): LocationCandidate | null {
    const lat = typeof item.lat === 'number' ? item.lat : parseFloat(String(item.lat ?? ''));
    const lon = typeof item.lon === 'number' ? item.lon : parseFloat(String(item.lon ?? ''));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

    const addr = item.address || {};
    const displayName = item.display_name || query;
    const name = item.namedetails?.name || displayName.split(',')[0].trim() || query;
    const addressComponents: AddressComponents = {
      pincode: addr.postcode && /^\d{6}$/.test(addr.postcode.trim()) ? addr.postcode.trim() : undefined,
      state: normalizeStateName(addr.state) || addr.state,
      district: addr.state_district || addr.county || addr.city,
      city: addr.city || addr.town || addr.village || addr.state_district,
      locality: addr.suburb || addr.neighbourhood || addr.village,
      road: addr.road,
      country: addr.country || 'India',
    };

    const verification = calculateVerificationAndConfidence(query, lat, lon, addressComponents, name);
    return {
      id: `liq-${item.place_id ?? `${lat}-${lon}`}`,
      placeId: String(item.place_id ?? ''),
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
      source: 'LocationIQ Geocoding API',
      provider: 'locationiq',
      queryType: /^\d{6}$/.test(query.trim()) ? 'PINCODE' : 'PLACE',
    };
  }

  async search(query: string): Promise<LocationCandidate[]> {
    const apiKey = this.getApiKey();
    if (!apiKey) return [];
    const gate = await locationIQRateLimiter.acquire();
    if (!gate.allowed) return [];

    const params = new URLSearchParams({
      key: apiKey,
      q: query,
      format: 'json',
      addressdetails: '1',
      namedetails: '1',
      countrycodes: 'in',
      limit: '5',
    });

    const res = await fetch(`${LOCATIONIQ_BASE_URL}/search?${params.toString()}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as LocationIQRiskItem[];
    if (!Array.isArray(data)) return [];
    return data
      .map((item) => this.mapToCandidate(item, query))
      .filter((c): c is LocationCandidate => c !== null);
  }

  async reverse(lat: number, lon: number): Promise<LocationCandidate | null> {
    const apiKey = this.getApiKey();
    if (!apiKey) return null;
    const gate = await locationIQRateLimiter.acquire();
    if (!gate.allowed) return null;

    const params = new URLSearchParams({
      key: apiKey,
      lat: String(lat),
      lon: String(lon),
      format: 'json',
      addressdetails: '1',
    });

    const res = await fetch(`${LOCATIONIQ_BASE_URL}/reverse?${params.toString()}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const item = (await res.json()) as LocationIQRiskItem;
    return this.mapToCandidate(item, `${lat}, ${lon}`);
  }

  async healthCheck(): Promise<boolean> {
    const apiKey = this.getApiKey();
    if (!apiKey) return false;
    try {
      const res = await fetch(
        `${LOCATIONIQ_BASE_URL}/search?key=${encodeURIComponent(apiKey)}&q=Delhi&format=json&limit=1`,
        { cache: 'no-store', signal: AbortSignal.timeout(5000) }
      );
      return res.ok;
    } catch {
      return false;
    }
  }
}
