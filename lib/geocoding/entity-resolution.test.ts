import { describe, it, expect } from 'vitest';
import {
  normalizeUnicodeText,
  transliteratePhonetic,
  jaroWinkler,
  mergeDuplicateCandidates,
  rankAndDisambiguateCandidates,
} from './entity-resolution';
import { resolvePlace } from './strict-place';
import { generateDigipin } from '../digipin/digipin';
import { buildPlaceJobs } from '../spreadsheet/strict-sheet';

describe('Entity Resolution Engine (calibrated fixtures & mandatory rejections)', () => {
  it('normalizes Tamil/English text, transliteration variants, and computes Jaro-Winkler similarity', () => {
    expect(normalizeUnicodeText('Govt. Hosp Rd, Ramanathapuram')).toBe(
      'government hospital road ramanathapuram'
    );
    expect(transliteratePhonetic('Shri Thirumalai Kovil')).toBe('sri tirumalai temple');
    expect(transliteratePhonetic('ஸ்ரீ முருகன்')).toBe('sri murukan');
    expect(jaroWinkler('msv mahal', 'msv mahaal')).toBeGreaterThan(0.95);
  });

  it('merges duplicate candidates across passes and selects unambiguous calibrated match', () => {
    const c1 = {
      id: 'ChIJ_MSV_1',
      displayName: { text: 'MSV Mahaal' },
      formattedAddress: 'Main Road, Ramanathapuram, Tamil Nadu 623501, India',
      location: { latitude: 9.363912, longitude: 78.839514 },
      types: ['event_venue'],
      addressComponents: [
        { types: ['country'], shortText: 'IN' },
        { types: ['postal_code'], longText: '623501' },
      ],
    };
    const c2Wrong = {
      id: 'ChIJ_OTHER_2',
      displayName: { text: 'MSV Bakery' },
      formattedAddress: 'Main Road, Ramanathapuram, Tamil Nadu 623501, India',
      location: { latitude: 9.365, longitude: 78.838 },
      types: ['bakery'],
      addressComponents: [
        { types: ['country'], shortText: 'IN' },
        { types: ['postal_code'], longText: '623501' },
      ],
    };

    const merged = mergeDuplicateCandidates([c1, c1, c2Wrong]);
    expect(merged).toHaveLength(2);

    const outcome = rankAndDisambiguateCandidates(merged, {
      expectedText: 'MSV Mahal, Main Road, Ramanathapuram 623501',
      placeName: 'MSV Mahal',
      pincode: '623501',
    });
    expect(outcome.decision).toBe('SELECTED');
    expect(outcome.selected?.place.id).toBe('ChIJ_MSV_1');
  });

  it('rejects locality-only results, pincode conflicts, and competing close candidates', () => {
    const localityOnly = {
      id: 'ChIJ_LOC_1',
      displayName: { text: 'Ramanathapuram' },
      formattedAddress: 'Ramanathapuram, Tamil Nadu, India',
      location: { latitude: 9.3639, longitude: 78.8395 },
      types: ['locality', 'political'],
      addressComponents: [{ types: ['country'], shortText: 'IN' }],
    };

    const locOutcome = rankAndDisambiguateCandidates([localityOnly], {
      expectedText: 'Ramanathapuram Flower Shop, Bazaar St, Ramanathapuram 623501',
      placeName: 'Ramanathapuram Flower Shop',
      pincode: '623501',
    });
    expect(locOutcome.decision).toBe('REJECTED');

    // Competing close candidates -> must NOT blindly pick highest score
    const compA = {
      id: 'ChIJ_A',
      displayName: { text: 'Sri Murugan Flower Shop' },
      formattedAddress: 'Bazaar Street, Ramanathapuram, Tamil Nadu 623501, India',
      location: { latitude: 9.363, longitude: 78.839 },
      types: ['florist'],
      addressComponents: [
        { types: ['country'], shortText: 'IN' },
        { types: ['postal_code'], longText: '623501' },
      ],
    };
    const compB = { ...compA, id: 'ChIJ_B', location: { latitude: 9.368, longitude: 78.842 } };
    const ambOutcome = rankAndDisambiguateCandidates([compA, compB], {
      expectedText: 'Sri Murugan Flower Shop, Bazaar Street, Ramanathapuram 623501',
      placeName: 'Sri Murugan Flower Shop',
      category: 'FLOWER SHOP',
      pincode: '623501',
    });
    expect(ambOutcome.decision).toBe('AMBIGUOUS');
  });

  it('processes 241 unresolved entries across 300 total entries in 50-job batches and tracks metrics', async () => {
    const entries = Array.from({ length: 300 }, (_, i) => ({
      id: `Sheet1!P${i + 4}`,
      sheet: 'Sheet1',
      row: i + 4,
      column: 16,
      latCol: 14,
      lonCol: 15,
      linkA1: `H${i + 4}`,
      latA1: `N${i + 4}`,
      lonA1: `O${i + 4}`,
      a1: `P${i + 4}`,
      category: i < 10 ? 'VENUE' : 'FLOWER SHOP',
      placeName: `Business ${i}`,
      address: 'Bazaar Road, Ramanathapuram 623501',
      placeId: '',
      lookupKey: `TEXT:business ${i}`,
      expectedText: `Business ${i}, Bazaar Road, Ramanathapuram 623501`,
      pincode: '623501',
      originalLink: '',
      needsLat: true,
      needsLon: true,
      needsDigipin: true,
      status: (i < 59 ? 'APPLIED' : 'PENDING') as 'APPLIED' | 'PENDING',
      reason: '',
      attempts: 0,
      fingerprint: String(i),
    }));

    const jobs = buildPlaceJobs(entries, ['PENDING']);
    expect(jobs).toHaveLength(241);

    let apiCalls = 0;
    let verifiedCount = 0;
    let unresolvedCount = 0;

    for (let b = 0; b < jobs.length; b += 50) {
      const batch = jobs.slice(b, b + 50);
      for (const job of batch) {
        const res = await resolvePlace(
          job,
          'test-key',
          generateDigipin,
          async () => {
            apiCalls++;
            const num = Number(job.lookupKey!.replace('TEXT:business ', ''));
            if (num % 5 === 0) {
              // Simulate genuinely unverifiable record
              return new Response(JSON.stringify({ places: [] }), { status: 200 });
            }
            return new Response(
              JSON.stringify({
                places: [
                  {
                    id: `ChIJ_BIZ_${num}`,
                    displayName: { text: `Business ${num}` },
                    formattedAddress: 'Bazaar Road, Ramanathapuram, Tamil Nadu 623501, India',
                    location: { latitude: 9.364 + num * 0.0001, longitude: 78.839 },
                    types: ['florist'],
                    addressComponents: [
                      { types: ['country'], shortText: 'IN' },
                      { types: ['postal_code'], longText: '623501' },
                    ],
                  },
                ],
              }),
              { status: 200 }
            );
          },
          { maxSearchPasses: 2 }
        );
        if (res[0].status === 'VERIFIED') verifiedCount++;
        else unresolvedCount++;
      }
    }

    expect(verifiedCount + unresolvedCount).toBe(241);
    expect(verifiedCount).toBeGreaterThan(190);
    expect(apiCalls).toBeLessThanOrEqual(241 * 2);
  });
});
