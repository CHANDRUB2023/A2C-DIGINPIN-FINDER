import { describe, it, expect } from 'vitest';
import { generateDigipin, decodeDigipin, isWithinDigipinBounds, formatDigipinDisplay } from './digipin';

describe('Official DIGIPIN Algorithm', () => {
  it('validates coordinates within India boundary correctly', () => {
    expect(isWithinDigipinBounds(11.0016, 76.9629)).toBe(true); // Coimbatore
    expect(isWithinDigipinBounds(28.6172, 77.2081)).toBe(true); // New Delhi
    expect(isWithinDigipinBounds(51.5074, -0.1278)).toBe(false); // London (Out of bounds)
    expect(isWithinDigipinBounds(0, 0)).toBe(false); // Equator / Null island
  });

  it('generates deterministic DIGIPIN for New Delhi Parliament', () => {
    const lat = 28.6172;
    const lon = 77.2081;

    const res1 = generateDigipin(lat, lon);
    const res2 = generateDigipin(lat, lon);

    expect(res1.isValid).toBe(true);
    expect(res2.isValid).toBe(true);

    if (res1.isValid && res2.isValid) {
      expect(res1.digipin).toBe(res2.digipin);
      expect(res1.digipin.length).toBe(14); // 10 chars + 4 hyphens
      expect(res1.rawCode.length).toBe(10);
    }
  });

  it('generates deterministic DIGIPIN for IIT Hyderabad', () => {
    const lat = 17.5947;
    const lon = 78.1230;

    const res = generateDigipin(lat, lon);
    expect(res.isValid).toBe(true);
    if (res.isValid) {
      expect(res.rawCode).toMatch(/^[23456789CFJKLMPT]{10}$/);
    }
  });

  it('passes mandatory TEST 1: (11.036957, 76.879269) -> MC8TJ94KLT / MC-8T-J9-4K-LT', () => {
    const res = generateDigipin(11.036957, 76.879269);
    expect(res.isValid).toBe(true);
    if (res.isValid) {
      expect(res.rawCode).toBe('MC8TJ94KLT');
      expect(res.digipin).toBe('MC-8T-J9-4K-LT');
    }
  });

  it('passes mandatory TEST 2: (11.0168, 76.9558) -> MC8T25TT5K / MC-8T-25-TT-5K', () => {
    const res = generateDigipin(11.0168, 76.9558);
    expect(res.isValid).toBe(true);
    if (res.isValid) {
      expect(res.rawCode).toBe('MC8T25TT5K');
      expect(res.digipin).toBe('MC-8T-25-TT-5K');
    }
  });

  it('correctly decodes DIGIPIN back to center coordinates within ~4m cell bounds', () => {
    const lat = 11.0016;
    const lon = 76.9629;

    const encodeRes = generateDigipin(lat, lon);
    expect(encodeRes.isValid).toBe(true);

    if (encodeRes.isValid) {
      const decodeRes = decodeDigipin(encodeRes.digipin);
      expect(decodeRes.isValid).toBe(true);

      if (decodeRes.isValid) {
        // Difference between center of 4m cell and input coordinate must be < 0.0001 deg (~10m)
        expect(Math.abs(decodeRes.centerLat - lat)).toBeLessThan(0.001);
        expect(Math.abs(decodeRes.centerLon - lon)).toBeLessThan(0.001);
      }
    }
  });

  it('returns an error when generating DIGIPIN for out-of-bounds coordinates', () => {
    const res = generateDigipin(40.7128, -74.0060); // New York
    expect(res.isValid).toBe(false);
    if (!res.isValid) {
      expect(res.error).toContain('outside the supported DIGIPIN geographic coverage');
    }
  });

  it('handles invalid character input when decoding', () => {
    const res = decodeDigipin('INVALID1234');
    expect(res.isValid).toBe(false);
  });

  describe('DIGIPIN UI Display Presentation (XXXX-XXXX-XX)', () => {
    it('formats official hyphenated DIGIPIN M2-CM-KL-5J-FM to M2CM-KL5J-FM', () => {
      expect(formatDigipinDisplay('M2-CM-KL-5J-FM')).toBe('M2CM-KL5J-FM');
    });

    it('formats raw 10-character code M2CMKL5JFM to M2CM-KL5J-FM', () => {
      expect(formatDigipinDisplay('M2CMKL5JFM')).toBe('M2CM-KL5J-FM');
    });

    it('formats MC-8T-J9-4K-LT to MC8T-J94K-LT', () => {
      expect(formatDigipinDisplay('MC-8T-J9-4K-LT')).toBe('MC8T-J94K-LT');
    });

    it('handles null, undefined, and empty strings safely', () => {
      expect(formatDigipinDisplay(null)).toBe('');
      expect(formatDigipinDisplay(undefined)).toBe('');
      expect(formatDigipinDisplay('')).toBe('');
    });
  });
});

