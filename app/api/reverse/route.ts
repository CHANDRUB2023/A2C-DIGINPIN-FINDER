import { NextRequest, NextResponse } from 'next/server';
import { providerManager } from '@/lib/geocoding/provider-manager';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const latStr = searchParams.get('lat');
  const lonStr = searchParams.get('lon');

  if (!latStr || !lonStr) {
    return NextResponse.json(
      { error: 'Parameters "lat" and "lon" are required.' },
      { status: 400 }
    );
  }

  const lat = parseFloat(latStr);
  const lon = parseFloat(lonStr);

  if (isNaN(lat) || isNaN(lon)) {
    return NextResponse.json(
      { error: 'Parameters "lat" and "lon" must be valid numbers.' },
      { status: 400 }
    );
  }

  try {
    const candidate = await providerManager.reverse(lat, lon);
    if (!candidate) {
      return NextResponse.json(
        { error: 'Unable to reverse geocode these coordinates.' },
        { status: 404 }
      );
    }
    return NextResponse.json(candidate, {
      headers: {
        'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
      },
    });
  } catch (error) {
    console.error('Reverse API error:', error);
    return NextResponse.json(
      { error: 'Internal reverse geocoding error.' },
      { status: 500 }
    );
  }
}
