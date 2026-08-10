import { NextRequest, NextResponse } from 'next/server';
import { generateDigipin } from '@/lib/digipin/digipin';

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

  const result = generateDigipin(lat, lon);

  if (!result.isValid) {
    return NextResponse.json(
      { error: result.error, digipin: null, isValid: false },
      { status: 400 }
    );
  }

  return NextResponse.json(result);
}
