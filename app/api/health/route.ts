import { NextResponse } from 'next/server';
import { providerManager } from '@/lib/geocoding/provider-manager';
import { isWithinDigipinBounds } from '@/lib/digipin/digipin';

export async function GET() {
  const providerHealth = await providerManager.checkHealth();
  const digipinEngineOk = isWithinDigipinBounds(11.0016, 76.9629);

  return NextResponse.json({
    status: providerHealth.primary ? 'HEALTHY' : 'DEGRADED',
    timestamp: new Date().toISOString(),
    services: {
      digipinEngine: digipinEngineOk ? 'OPERATIONAL' : 'ERROR',
      primaryGeocoder: {
        name: providerHealth.name,
        status: providerHealth.primary ? 'OPERATIONAL' : 'UNAVAILABLE',
      },
    },
  });
}
