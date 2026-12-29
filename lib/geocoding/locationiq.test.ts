import { describe, it, expect } from 'vitest';
import {
  LocationIQRateLimiter,
  mapLocationIQToEntityPlace,
  searchLocationIQAsEntityPlaces,
  LocationIQProvider,
} from './locationiq';
import { mergeDuplicateCandidates } from './entity-resolution';
import { resolvePlace } from './strict-place';
import { generateDigipin } from '../digipin/digipin';

describe('LocationIQ provider & free-tier rate limiter', () => {
  it('normalizes LocationIQ POI items and flags broad boundary/locality items', () => {
    const poi = mapLocationIQToEntityPlace({
      place_id: '12345',
      osm_type: 'node',
      osm_id: '98765',
      lat: '9.363912',
      lon: '78.839514',
      display_name: 'MSV Mahal, Main Road, Ramanathapuram, Tamil Nadu, 623501, India',
      class: 'amenity',
      type: 'events_venue',
      namedetails: { name: 'MSV Mahal' },
      address: { country_code: 'in', postcode: '623501' },
    });
    expect(poi).not.toBeNull();
    expect(poi?.osmKey).toBe('node:98765');
    expect(poi?.displayName?.text).toBe('MSV Mahal');
    expect(poi?.types).toContain('events_venue');

    const broad = mapLocationIQToEntityPlace({
      place_id: '999',
      lat: '9.36',
      lon: '78.83',
      display_name: 'Ramanathapuram, Tamil Nadu, India',
      class: 'boundary',
      type: 'administrative',
      address: { country_code: 'in' },
    });
    expect(broad?.types).toContain('locality');
  });

  it('enforces conservative per-minute and daily safety budgets', async () => {
    const limiter = new LocationIQRateLimiter(0, 2, 3);
    expect((await limiter.acquire()).allowed).toBe(true);
    expect((await limiter.acquire()).allowed).toBe(true);
    // 3rd in same minute blocked by per-minute cap (2)
    const minBlocked = await limiter.acquire();
    expect(minBlocked.allowed).toBe(false);
    expect(minBlocked.reason).toMatch(/minute/i);

    const dailyLimiter = new LocationIQRateLimiter(0, 50, 1);
    expect((await dailyLimiter.acquire()).allowed).toBe(true);
    const dayBlocked = await dailyLimiter.acquire();
    expect(dayBlocked.allowed).toBe(false);
    expect(dayBlocked.reason).toMatch(/daily/i);
  });

  it('gracefully handles missing API key, HTTP 429, and timeouts', async () => {
    const orig = process.env.LOCATIONIQ_API_KEY;
    delete process.env.LOCATIONIQ_API_KEY;
    const provider = new LocationIQProvider();
    expect(await provider.search('Ramanathapuram')).toEqual([]);
    expect(await provider.healthCheck()).toBe(false);
    if (orig !== undefined) process.env.LOCATIONIQ_API_KEY = orig;

    const rateLimited = await searchLocationIQAsEntityPlaces('MSV Mahal', 'test-key', {
      request: async () => new Response('Rate Limited', { status: 429 }),
    });
    expect(rateLimited.httpStatus).toBe(429);
    expect(rateLimited.rateLimited).toBe(true);

    const timedOut = await searchLocationIQAsEntityPlaces('MSV Mahal', 'test-key', {
      request: async () => {
        throw new Error('Timeout');
      },
    });
    expect(timedOut.httpStatus).toBe(503);
    expect(timedOut.places).toEqual([]);
  });

  it('treats Geoapify and LocationIQ results with the same OSM feature as shared evidence', () => {
    const fromGeoapify = {
      id: 'geo_1',
      osmKey: 'node:555111',
      displayName: { text: 'Sri Lakshmi Flower Shop' },
      formattedAddress: 'Bazaar Street, Ramanathapuram 623501',
      location: { latitude: 9.364, longitude: 78.839 },
      types: ['florist'],
    };
    const fromLocationIQ = {
      id: 'liq_2',
      osmKey: 'node:555111',
      displayName: { text: 'Sri Lakshmi Flower Shop' },
      formattedAddress: 'Bazaar Street, Ramanathapuram 623501',
      location: { latitude: 9.364, longitude: 78.839 },
      types: ['florist'],
    };
    const merged = mergeDuplicateCandidates([fromGeoapify, fromLocationIQ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('geo_1');
  });

  it('executes Google -> Geoapify -> LocationIQ fallback and tracks provider provenance', async () => {
    const liqCandidate = {
      id: 'liq_101',
      osmKey: 'node:101',
      displayName: { text: 'Sri Lakshmi Flower Shop' },
      formattedAddress: 'Bazaar Street, Ramanathapuram, Tamil Nadu 623501, India',
      location: { latitude: 9.3645, longitude: 78.8392 },
      types: ['florist'],
      addressComponents: [
        { types: ['country'], shortText: 'IN' },
        { types: ['postal_code'], longText: '623501' },
      ],
    };

    const res = await resolvePlace(
      {
        lookupKey: 'TEXT:sri lakshmi flower shop',
        refs: [
          {
            id: 'Sheet1!AI4',
            placeName: 'Sri Lakshmi Flower Shop',
            address: 'Bazaar Street, Ramanathapuram',
            category: 'FLOWER SHOP',
            expectedText: 'Sri Lakshmi Flower Shop, Bazaar Street, Ramanathapuram',
            pincode: '623501',
          },
        ],
      },
      'google-key',
      generateDigipin,
      // Google returns 0 candidates
      async () => new Response(JSON.stringify({ places: [] }), { status: 200 }),
      {
        maxSearchPasses: 1,
        geoapifyKey: 'geo-key',
        locationiqKey: 'liq-key',
        geoapifySearch: async () => ({ places: [], httpStatus: 200 }),
        locationiqSearch: async () => ({ places: [liqCandidate], httpStatus: 200 }),
      }
    );

    expect(res[0].status).toBe('VERIFIED');
    expect(res[0].providerUsed).toBe('LOCATIONIQ');
    expect(res[0].providerRequests).toEqual({ google: 1, geoapify: 2, locationiq: 1 });
    expect(res[0].digipin).toBeDefined();
  });
});
