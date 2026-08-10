import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GeoapifyProvider } from './geoapify';

describe('GeoapifyProvider', () => {
  const originalEnv = process.env.GEOAPIFY_API_KEY;

  beforeEach(() => {
    delete process.env.GEOAPIFY_API_KEY;
  });

  afterEach(() => {
    process.env.GEOAPIFY_API_KEY = originalEnv;
    vi.restoreAllMocks();
  });

  it('returns empty array when GEOAPIFY_API_KEY is not configured', async () => {
    const provider = new GeoapifyProvider();
    const results = await provider.search('New Delhi');
    expect(results).toEqual([]);
  });

  it('parses Geoapify response correctly when API key is set', async () => {
    process.env.GEOAPIFY_API_KEY = 'test_mock_key';
    const provider = new GeoapifyProvider();

    const mockGeoapifyResponse = {
      features: [
        {
          properties: {
            place_id: 'test_place_123',
            name: 'MSV Mahal',
            formatted: 'MSV Mahal, Race Course Road, Coimbatore, Tamil Nadu 641018, India',
            lat: 11.0016,
            lon: 76.9629,
            street: 'Race Course Road',
            city: 'Coimbatore',
            county: 'Coimbatore',
            state: 'Tamil Nadu',
            postcode: '641018',
            country: 'India',
          },
        },
      ],
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockGeoapifyResponse,
    } as Response);

    const results = await provider.search('MSV Mahal');
    expect(results.length).toBe(1);

    const candidate = results[0];
    expect(candidate.name).toBe('MSV Mahal');
    expect(candidate.lat).toBe(11.0016);
    expect(candidate.lon).toBe(76.9629);
    expect(candidate.pincode).toBe('641018');
    expect(candidate.state).toBe('Tamil Nadu');
    expect(candidate.provider).toBe('geoapify');
    expect(candidate.digipin).toBeDefined();
    expect(candidate.digipin).not.toBeNull();
  });
});
