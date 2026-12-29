import { NextResponse } from 'next/server';
import { providerManager } from '@/lib/geocoding/provider-manager';
import { isWithinDigipinBounds } from '@/lib/digipin/digipin';
import { locationIQRateLimiter } from '@/lib/geocoding/locationiq';

export async function GET() {
  const providerHealth = await providerManager.checkHealth();
  const digipinEngineOk = isWithinDigipinBounds(11.0016, 76.9629);
  const geoapifyConfigured = Boolean(process.env.GEOAPIFY_API_KEY?.trim());
  const locationiqConfigured = Boolean(process.env.LOCATIONIQ_API_KEY?.trim());

  return NextResponse.json({
    status: providerHealth.primary ? 'HEALTHY' : 'DEGRADED',
    timestamp: new Date().toISOString(),
    services: {
      digipinEngine: digipinEngineOk ? 'OPERATIONAL' : 'ERROR',
      primaryGeocoder: {
        name: providerHealth.name,
        status: providerHealth.primary ? 'OPERATIONAL' : 'UNAVAILABLE',
      },
      geoapify: {
        configured: geoapifyConfigured,
        status: geoapifyConfigured ? 'OPERATIONAL' : 'UNCONFIGURED',
      },
      locationIQ: {
        configured: locationiqConfigured,
        status: locationiqConfigured ? 'OPERATIONAL' : 'UNCONFIGURED',
        budget: locationIQRateLimiter.getStatus(),
      },
    },
  });
}
