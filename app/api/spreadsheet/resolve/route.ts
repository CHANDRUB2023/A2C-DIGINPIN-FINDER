import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { parseJobs, resolvePlace, type ProviderRequestCounts, type Result } from '@/lib/geocoding/strict-place';
import { generateDigipin } from '@/lib/digipin/digipin';
import { locationIQRateLimiter } from '@/lib/geocoding/locationiq';

export const runtime = 'nodejs';
export const maxDuration = 60;

function authorized(request: NextRequest, token?: string) {
  const supplied = request.headers.get('authorization') || '';
  if (!token || token.length < 32) return false;
  const actual = Buffer.from(supplied), expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function POST(request: NextRequest) {
  const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  if (!authorized(request, process.env.DIGIPIN_AUTOMATION_TOKEN?.trim())) return reply({ error: 'Unauthorized' }, 401);
  // Google Maps-derived persistent spreadsheet exports require a suitable licence/terms review.
  if (process.env.DIGIPIN_AUTOMATION_EXPORT_ALLOWED?.trim() !== 'true') return reply({ error: 'Persistent export not enabled; confirm data-use permissions first.' }, 403);
  const key = process.env.GOOGLE_MAPS_API_KEY?.trim();
  if (!key) return reply({ error: 'Google Places API is not configured' }, 503);
  let jobs;
  try {
    const raw = await request.text();
    if (raw.length > 1_000_000) return reply({error:'Request too large'}, 413);
    jobs = parseJobs(JSON.parse(raw));
  } catch (error) { return reply({ error: error instanceof Error ? error.message : 'Invalid request' }, 400); }
  const geoapifyKey = process.env.GEOAPIFY_API_KEY?.trim() || undefined;
  const locationiqKey = process.env.LOCATIONIQ_API_KEY?.trim() || undefined;

  const results: Result[] = [];
  const providerRequests: ProviderRequestCounts = { google: 0, geoapify: 0, locationiq: 0 };
  // Small bounded concurrency; transient failures are retried by the client with backoff.
  for (let i = 0; i < jobs.length; i += 3) {
    const chunk = await Promise.all(
      jobs.slice(i, i + 3).map((job) =>
        resolvePlace(job, key, generateDigipin, fetch, {
          autoCorrectLinks: true,
          geoapifyKey,
          locationiqKey,
        })
      )
    );
    for (const jobRes of chunk) {
      const c = jobRes[0]?.providerRequests;
      if (c) {
        providerRequests.google += c.google;
        providerRequests.geoapify += c.geoapify;
        providerRequests.locationiq += c.locationiq;
      }
      results.push(...jobRes);
    }
  }
  return reply({
    uniquePlaceIds: jobs.length,
    references: jobs.reduce((n, j) => n + j.refs.length, 0),
    providerRequests,
    locationiqBudget: locationIQRateLimiter.getStatus(),
    results,
  });
}
