import { NextRequest, NextResponse } from 'next/server';
import { providerManager } from '@/lib/geocoding/provider-manager';
import { generateDigipin } from '@/lib/digipin/digipin';

export interface BulkQueryItem {
  id?: string;
  name?: string;
  address?: string;
  city?: string;
  district?: string;
  state?: string;
  pincode?: string;
  lat?: number;
  lon?: number;
}

export interface BulkResultItem {
  id: string;
  query: string;
  status: 'MATCHED' | 'AMBIGUOUS' | 'NOT_FOUND' | 'VALIDATION_FAILED' | 'RATE_LIMITED';
  matchedName?: string;
  matchedAddress?: string;
  lat?: number;
  lon?: number;
  pincode?: string;
  district?: string;
  state?: string;
  digipin?: string;
  confidenceScore?: number;
  source?: string;
  error?: string;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const items: BulkQueryItem[] = body.items || [];

    if (!Array.isArray(items) || items.length === 0) {
      return NextResponse.json(
        { error: 'Body must contain a non-empty array of items.' },
        { status: 400 }
      );
    }

    if (items.length > 50) {
      return NextResponse.json(
        { error: 'Maximum 50 items per bulk request to respect rate limits.' },
        { status: 400 }
      );
    }

    const results: BulkResultItem[] = [];

    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      const itemId = item.id || `item-${index + 1}`;

      // 1. If explicit lat/lon is provided
      if (typeof item.lat === 'number' && typeof item.lon === 'number') {
        const digipinRes = generateDigipin(item.lat, item.lon);
        if (digipinRes.isValid) {
          results.push({
            id: itemId,
            query: `${item.lat}, ${item.lon}`,
            status: 'MATCHED',
            matchedName: item.name || 'Custom Coordinate',
            matchedAddress: item.address || `${item.lat}, ${item.lon}`,
            lat: item.lat,
            lon: item.lon,
            pincode: item.pincode,
            district: item.district,
            state: item.state,
            digipin: digipinRes.digipin,
            confidenceScore: 100,
            source: 'Coordinate Input',
          });
        } else {
          results.push({
            id: itemId,
            query: `${item.lat}, ${item.lon}`,
            status: 'VALIDATION_FAILED',
            error: digipinRes.error,
          });
        }
        continue;
      }

      // 2. Perform geocoding search
      const queryString = [item.name, item.address, item.city, item.district, item.state, item.pincode]
        .filter(Boolean)
        .join(', ');

      if (!queryString.trim()) {
        results.push({
          id: itemId,
          query: '',
          status: 'VALIDATION_FAILED',
          error: 'Empty location query fields.',
        });
        continue;
      }

      const res = await providerManager.search(queryString);

      if (!res.candidates || res.candidates.length === 0) {
        results.push({
          id: itemId,
          query: queryString,
          status: 'NOT_FOUND',
          error: 'No verified location found.',
        });
        continue;
      }

      const topMatch = res.candidates[0];
      const status = res.isAmbiguous ? 'AMBIGUOUS' : 'MATCHED';

      results.push({
        id: itemId,
        query: queryString,
        status,
        matchedName: topMatch.name,
        matchedAddress: topMatch.displayName,
        lat: topMatch.lat,
        lon: topMatch.lon,
        pincode: topMatch.pincode || undefined,
        district: topMatch.district || undefined,
        state: topMatch.state || undefined,
        digipin: topMatch.digipin || undefined,
        confidenceScore: topMatch.confidenceScore,
        source: topMatch.source,
      });
    }

    return NextResponse.json({
      total: items.length,
      processed: results.length,
      results,
    });
  } catch (error) {
    console.error('Bulk API error:', error);
    return NextResponse.json({ error: 'Internal bulk processing error.' }, { status: 500 });
  }
}
