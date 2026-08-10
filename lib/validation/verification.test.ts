import { describe, it, expect } from 'vitest';
import { calculateHaversineDistance, calculateVerificationAndConfidence } from './verification';

describe('Verification & Distance Engine', () => {
  it('calculates Haversine distance correctly between two known coordinates', () => {
    // New Delhi Parliament (28.6172, 77.2081) vs India Gate (28.6129, 77.2295)
    // Distance should be approx 2.1 km (2100 m)
    const dist = calculateHaversineDistance(28.6172, 77.2081, 28.6129, 77.2295);
    expect(dist).toBeGreaterThan(1800);
    expect(dist).toBeLessThan(2500);
  });

  it('classifies confidence level as HIGH when pincode, state, and bounds match', () => {
    const res = calculateVerificationAndConfidence(
      'MSV Mahal',
      11.0016,
      76.9629,
      {
        pincode: '641018',
        state: 'Tamil Nadu',
        district: 'Coimbatore',
        city: 'Coimbatore',
        country: 'India',
      },
      'MSV Mahal'
    );

    expect(res.confidenceLevel).toBe('HIGH');
    expect(res.verificationStatus).toBe('VERIFIED');
    expect(res.digipin).toBeDefined();
    expect(res.digipin).not.toBeNull();
  });

  it('classifies out-of-bounds coordinates as UNVERIFIED and suppresses DIGIPIN', () => {
    const res = calculateVerificationAndConfidence(
      'Statue of Liberty',
      40.6892,
      -74.0445,
      { country: 'USA' },
      'Statue of Liberty'
    );

    expect(res.confidenceLevel).toBe('UNVERIFIED');
    expect(res.verificationStatus).toBe('UNVERIFIED');
    expect(res.digipin).toBeNull();
  });
});
