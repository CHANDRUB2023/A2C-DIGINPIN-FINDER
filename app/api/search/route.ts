import { NextRequest, NextResponse } from 'next/server';
import { providerManager } from '@/lib/geocoding/provider-manager';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const q = searchParams.get('q');

  if (!q || !q.trim()) {
    return NextResponse.json(
      { error: 'Search query parameter "q" is required.' },
      { status: 400 }
    );
  }

  try {
    const result = await providerManager.search(q.trim());
    return NextResponse.json(result, {
      headers: {
        'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
      },
    });
  } catch (error) {
    console.error('Search API error:', error);
    return NextResponse.json(
      { error: 'Internal search service error.' },
      { status: 500 }
    );
  }
}
