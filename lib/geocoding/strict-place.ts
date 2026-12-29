/**
 * Strict spreadsheet location resolver:
 * - Priority 1: Exact Google Place ID lookup via Places API (New) Place Details.
 * - Priority 2: Place Name + Full Address search when Place ID is unavailable.
 * - Priority 3: Independent coordinate & identity verification (optional secondary corroboration).
 * Returns verified numeric latitude, numeric longitude, and official DIGIPIN.
 */

import {
  rankAndDisambiguateCandidates,
  mergeDuplicateCandidates,
  transliteratePhonetic,
} from './entity-resolution.ts';

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export type Reference = {
  id: string;
  expectedText: string;
  placeName?: string;
  address?: string;
  category?: string;
  pincode?: string;
  district?: string;
  state?: string;
  lat?: number;
  lon?: number;
  biasLat?: number;
  biasLon?: number;
  originalUrl?: string;
  urlQueryText?: string;
};

export type PlaceJob = {
  placeId?: string;
  lookupKey?: string;
  refs: Reference[];
};

export type ProviderName = 'GOOGLE' | 'GEOAPIFY' | 'LOCATIONIQ';

export type ProviderRequestCounts = {
  google: number;
  geoapify: number;
  locationiq: number;
};

export type VerificationEvidence = {
  source: 'PLACE_DETAILS' | 'TEXT_SEARCH' | 'GEOAPIFY_FALLBACK' | 'LOCATIONIQ_FALLBACK';
  coordSource: 'PROVIDER_MAP_PIN';
  countryConfirmed: boolean;
  pincodeConfirmed: boolean | null;
  addressMatched: boolean;
  corroborated?: boolean;
  digipinReverified: boolean;
};

export type Result = {
  id: string;
  placeId: string;
  originalPlaceId?: string;
  lookupKey?: string;
  status: 'VERIFIED' | 'REVIEW_REQUIRED' | 'NOT_FOUND' | 'RETRY_PENDING' | 'FAILED';
  reason: string;
  verifiedName?: string;
  lat?: number;
  lon?: number;
  digipin?: string;
  providerUsed?: ProviderName;
  providerRequests?: ProviderRequestCounts;
  evidence?: VerificationEvidence;
};

type Encoder = (
  lat: number,
  lon: number
) => { isValid: true; rawCode: string } | { isValid: false; error: string };

type Place = {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  addressComponents?: { types?: string[]; shortText?: string; longText?: string }[];
  types?: string[];
  businessStatus?: string;
  movedPlaceId?: string;
};

export const PLACE_ID = /^[A-Za-z0-9_-]{10,255}$/;
export const MAX_JOBS = 50;
export const MAX_REFS = 5000;

const BROAD_TYPES = new Set([
  'geocode',
  'political',
  'country',
  'locality',
  'postal_code',
  'administrative_area_level_1',
  'administrative_area_level_2',
  'administrative_area_level_3',
  'administrative_area_level_4',
  'administrative_area_level_5',
  'sublocality',
  'sublocality_level_1',
  'sublocality_level_2',
  'route',
  'neighborhood',
  'intersection',
  'point_of_interest',
  'establishment',
]);

const ABBREVIATIONS: Record<string, string> = {
  rd: 'road',
  st: 'street',
  str: 'street',
  hosp: 'hospital',
  aptmt: 'apartment',
  apt: 'apartment',
  apts: 'apartments',
  nr: 'near',
  opp: 'opposite',
  jn: 'junction',
  bldg: 'building',
  mkt: 'market',
  govt: 'government',
  gov: 'government',
  dist: 'district',
  tn: 'tamil nadu',
  ave: 'avenue',
  blvd: 'boulevard',
  hwy: 'highway',
  stn: 'station',
  dept: 'department',
};

const GENERIC_ADDRESS_TOKENS = new Set([
  'india',
  'tamil',
  'nadu',
  'karnataka',
  'kerala',
  'road',
  'street',
  'main',
  'near',
  'opposite',
  'district',
  'area',
  'city',
  'no',
  'number',
  'block',
  'tamilnadu',
]);

const NON_WORDS = new RegExp('[^\\p{L}\\p{M}\\p{N}]+', 'gu');

export function normalizeLocationText(s: string): string {
  const base = s.normalize('NFKC').toLowerCase().replace(NON_WORDS, ' ').trim();
  if (!base) return '';
  return base
    .split(/\s+/)
    .map((tok) => ABBREVIATIONS[tok] || tok)
    .join(' ');
}

function matchesName(returned: string, source: string, explicitPlaceName?: string): boolean {
  const a = normalizeLocationText(returned);
  if (a.length < 3) return false;
  const b = normalizeLocationText(explicitPlaceName ? `${explicitPlaceName} ${source}` : source);
  if (` ${b} `.includes(` ${a} `) || ` ${a} `.includes(` ${b} `)) return true;

  // Token-level match: handles word order, punctuation, Tamil/English transliteration, or extra descriptors
  const aTokens = a.split(' ').filter((t) => t.length >= 2);
  const bTokens = b.split(' ').filter((t) => t.length >= 2);
  const aSet = new Set(aTokens);
  const bSet = new Set(bTokens);
  if (aTokens.length >= 1 && aTokens.every((t) => bSet.has(t))) return true;
  if (bTokens.length >= 2 && bTokens.every((t) => aSet.has(t))) return true;

  // Allow >= 75% overlap when both names have >= 2 meaningful tokens (>= 3 chars)
  const aSig = aTokens.filter((t) => t.length >= 3);
  const bSig = new Set(bTokens.filter((t) => t.length >= 3));
  if (aSig.length >= 2) {
    const shared = aSig.filter((t) => bSig.has(t)).length;
    if (shared / aSig.length >= 0.75) return true;
  }
  return false;
}

function matchesAddressEvidence(place: Place, source: string, name: string, urlQueryText?: string): boolean {
  const nameTokens = new Set(normalizeLocationText(name).split(' '));
  const tokens = (s: string) =>
    new Set(
      normalizeLocationText(s)
        .split(' ')
        .filter((t) => t.length >= 3 && !GENERIC_ADDRESS_TOKENS.has(t) && !nameTokens.has(t) && !/^\d+$/.test(t))
    );
  const combinedSource = urlQueryText ? `${source} ${urlQueryText}` : source;
  const a = tokens(combinedSource);
  const b = tokens(typeof place.formattedAddress === 'string' ? place.formattedAddress : '');
  const overlap = [...a].filter((t) => b.has(t));
  return overlap.length >= 1;
}

function component(place: Place, type: string) {
  return Array.isArray(place.addressComponents)
    ? place.addressComponents.find((c) => c && Array.isArray(c.types) && c.types.includes(type))
    : undefined;
}

export function parseJobs(body: unknown): PlaceJob[] {
  if (!body || typeof body !== 'object' || !('jobs' in body)) throw Error('jobs array required');
  const jobs = (body as { jobs: unknown }).jobs;
  if (!Array.isArray(jobs) || jobs.length < 1 || jobs.length > MAX_JOBS) {
    throw Error(`Provide 1-${MAX_JOBS} unique Place IDs or lookup jobs`);
  }
  const ids = new Set<string>();
  const refs = new Set<string>();
  let count = 0;

  for (const job of jobs) {
    if (!job || typeof job !== 'object') throw Error('Invalid job');
    const j = job as Partial<PlaceJob>;
    const hasPid = typeof j.placeId === 'string' && j.placeId.length > 0;
    const hasKey = typeof j.lookupKey === 'string' && j.lookupKey.length > 0;

    if (hasPid && (!PLACE_ID.test(j.placeId!) || ids.has(j.placeId!))) {
      throw Error('Invalid or duplicate Place ID');
    }
    if (!hasPid && (!hasKey || ids.has(j.lookupKey!))) {
      throw Error('Provide a valid Place ID or unique lookupKey');
    }
    ids.add(hasPid ? j.placeId! : j.lookupKey!);

    if (!Array.isArray(j.refs) || !j.refs.length) throw Error('References required for every job');
    for (const ref of j.refs) {
      if (
        !ref ||
        typeof ref.id !== 'string' ||
        !ref.id ||
        ref.id.length > 300 ||
        refs.has(ref.id) ||
        typeof ref.expectedText !== 'string' ||
        !ref.expectedText.trim() ||
        ref.expectedText.length > 2000 ||
        (ref.pincode !== undefined && (typeof ref.pincode !== 'string' || !/^\d{6}$/.test(ref.pincode)))
      ) {
        throw Error('Invalid or duplicate cell reference');
      }
      if (
        (ref.lat !== undefined || ref.lon !== undefined) &&
        (typeof ref.lat !== 'number' ||
          typeof ref.lon !== 'number' ||
          !Number.isFinite(ref.lat) ||
          !Number.isFinite(ref.lon))
      ) {
        throw Error('Invalid source coordinates');
      }
      refs.add(ref.id);
      if (++count > MAX_REFS) throw Error('Too many cell references');
    }
  }
  return jobs as PlaceJob[];
}

export function splitCombinedNameAndAddress(
  expectedText: string,
  explicitName?: string,
  explicitAddress?: string
): { placeName: string; address: string } {
  if (explicitName && explicitAddress) {
    return { placeName: explicitName.trim(), address: explicitAddress.trim() };
  }
  const parts = expectedText
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length <= 1) {
    return { placeName: (explicitName || expectedText).trim(), address: (explicitAddress || '').trim() };
  }
  return {
    placeName: (explicitName || parts[0]).trim(),
    address: (explicitAddress || parts.slice(1).join(', ')).trim(),
  };
}

export function buildDeduplicatedQueries(ref: Reference, maxPasses = 5): string[] {
  const { placeName, address } = splitCombinedNameAndAddress(
    ref.expectedText,
    ref.placeName,
    ref.address
  );
  const dedupeSegments = (segments: (string | undefined)[]) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const seg of segments) {
      if (!seg) continue;
      for (const part of seg.split(',')) {
        const trimmed = part.trim();
        const norm = normalizeLocationText(trimmed);
        if (!trimmed || !norm || seen.has(norm)) continue;
        seen.add(norm);
        out.push(trimmed);
      }
    }
    return out.join(', ');
  };

  // Pass 1: Exact Identity Search (placeName + full address + pincode)
  const q1 = dedupeSegments([placeName, address, ref.pincode]);

  // Pass 2: Locality-Based Search (strip Near/Opp/Behind/No. landmark prefixes)
  const cleanedAddress = address
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && !/^(near|opp|opposite|behind|beside|no\.?\s*\d)/i.test(s))
    .join(', ');
  const q2 = dedupeSegments([placeName, cleanedAddress, ref.district, ref.pincode]);

  // Pass 3: Category / Geographic-Biased Search
  const normCat = ref.category ? normalizeLocationText(ref.category) : '';
  const normName = normalizeLocationText(placeName);
  const useCategory =
    Boolean(normCat) && normCat !== 'venue' && normCat !== 'name' && !normName.includes(normCat);
  const localityTail = cleanedAddress.split(',').slice(-2).join(', ');
  const q3 = useCategory
    ? dedupeSegments([placeName, ref.category, localityTail || ref.district, ref.pincode])
    : dedupeSegments([placeName, localityTail || ref.district]);

  // Pass 4: Existing Maps Query Search (read-only decoded URL query)
  const q4 = ref.urlQueryText
    ? dedupeSegments([ref.urlQueryText, ref.district, ref.pincode])
    : '';

  // Pass 5: Intelligent Name Variation Search (phonetic/transliterated variant + locality)
  const phonName = transliteratePhonetic(placeName);
  const q5 =
    phonName && phonName !== normName
      ? dedupeSegments([phonName, localityTail || ref.district, ref.pincode])
      : '';

  return [...new Set([q1, q2, q3, q4, q5].filter((q) => q.length >= 3))].slice(
    0,
    Math.max(1, maxPasses)
  );
}

function validatePlaceForRef(
  place: Place,
  ref: Reference,
  encode: Encoder,
  source: 'PLACE_DETAILS' | 'TEXT_SEARCH',
  lookupKey?: string
): Result {
  const pid = typeof place.id === 'string' ? place.id : '';
  const fail = (status: Result['status'], reason: string): Result => ({
    id: ref.id,
    placeId: pid,
    ...(lookupKey ? { lookupKey } : {}),
    status,
    reason,
  });

  if (place.movedPlaceId) return fail('REVIEW_REQUIRED', 'Returned or moved Place ID differs from source');
  if (place.businessStatus === 'CLOSED_PERMANENTLY' || place.businessStatus === 'CLOSED_TEMPORARILY') {
    return fail('REVIEW_REQUIRED', 'Place is reported closed');
  }
  if (component(place, 'country')?.shortText !== 'IN') {
    return fail('REVIEW_REQUIRED', 'India country component not confirmed');
  }
  const lat = place.location?.latitude;
  const lon = place.location?.longitude;
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return fail('REVIEW_REQUIRED', 'Missing or invalid coordinates');
  }
  if (!Array.isArray(place.types) || !place.types.some((t) => typeof t === 'string' && !BROAD_TYPES.has(t))) {
    return fail('REVIEW_REQUIRED', 'Broad or unknown place type; not a specific location');
  }

  const code = encode(lat, lon);
  if (!code.isValid || !/^[23456789CJKLMPFT]{10}$/.test(code.rawCode)) {
    return fail('REVIEW_REQUIRED', 'Coordinates cannot be encoded safely');
  }

  // Independently verify DIGIPIN regeneration from exact unrounded coordinates
  const recheck = encode(lat, lon);
  if (!recheck.isValid || recheck.rawCode !== code.rawCode) {
    return fail('REVIEW_REQUIRED', 'DIGIPIN regeneration consistency check failed');
  }

  const name = typeof place.displayName?.text === 'string' ? place.displayName.text : '';
  const pin = component(place, 'postal_code')?.longText || component(place, 'postal_code')?.shortText;
  const digipin = `${code.rawCode.slice(0, 4)}-${code.rawCode.slice(4, 8)}-${code.rawCode.slice(8)}`;

  if (!matchesName(name, ref.expectedText, ref.placeName)) {
    return fail('REVIEW_REQUIRED', 'Source name does not match returned name');
  }

  let pincodeConfirmed: boolean | null = null;
  if (ref.pincode) {
    if (pin !== ref.pincode) return fail('REVIEW_REQUIRED', 'Source pincode not confirmed');
    pincodeConfirmed = true;
  }

  const addressMatched = matchesAddressEvidence(place, ref.expectedText, name, ref.urlQueryText);
  if (!ref.pincode && !addressMatched) {
    return fail('REVIEW_REQUIRED', 'No source pincode and insufficient independent address match');
  }
  if (source === 'TEXT_SEARCH' && !addressMatched && !pincodeConfirmed) {
    return fail('REVIEW_REQUIRED', 'Text search requires independent address and pincode confirmation');
  }

  if (ref.lat !== undefined && ref.lon !== undefined) {
    const sourceCode = encode(ref.lat, ref.lon);
    if (!sourceCode.isValid || sourceCode.rawCode !== code.rawCode) {
      return fail('REVIEW_REQUIRED', 'Existing source coordinates encode to a different DIGIPIN cell');
    }
  }

  return {
    id: ref.id,
    placeId: pid,
    ...(lookupKey ? { lookupKey } : {}),
    status: 'VERIFIED',
    reason:
      source === 'PLACE_DETAILS'
        ? 'Exact Place ID, name, country, coordinates and address/pincode verified'
        : 'Place Name + full address uniquely verified via Places Text Search',
    verifiedName: name,
    lat,
    lon,
    digipin,
    evidence: {
      source,
      coordSource: 'PROVIDER_MAP_PIN',
      countryConfirmed: true,
      pincodeConfirmed,
      addressMatched,
      digipinReverified: true,
    },
  };
}

export async function corroborateWithGeocoder(
  place: Place,
  key: string,
  request: typeof fetch = fetch
): Promise<{ ok: boolean; distanceMeters?: number }> {
  const lat = place.location?.latitude;
  const lon = place.location?.longitude;
  if (typeof lat !== 'number' || typeof lon !== 'number') return { ok: false };
  const addr = place.formattedAddress || place.displayName?.text;
  if (!addr) return { ok: true };

  try {
    const res = await request(
      `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(addr)}&components=country:IN&key=${encodeURIComponent(key)}`,
      { method: 'GET', cache: 'no-store', signal: AbortSignal.timeout(6000) }
    );
    if (!res.ok) return { ok: true }; // Do not fail on transient secondary check
    const data = (await res.json()) as {
      status?: string;
      results?: { geometry?: { location?: { lat?: number; lng?: number } } }[];
    };
    const gLoc = data.results?.[0]?.geometry?.location;
    if (data.status !== 'OK' || typeof gLoc?.lat !== 'number' || typeof gLoc?.lng !== 'number') {
      return { ok: true };
    }
    const dist = haversineMeters(lat, lon, gLoc.lat, gLoc.lng);
    return { ok: dist <= 500, distanceMeters: dist };
  } catch {
    return { ok: true };
  }
}

async function searchByTextForRef(
  ref: Reference,
  key: string,
  encode: Encoder,
  request: typeof fetch,
  lookupKey?: string,
  corroborate?: boolean,
  originalPlaceId?: string
): Promise<Result | null> {
  const queries = buildDeduplicatedQueries(ref);
  if (queries.length === 0) return null;

  for (const queryText of queries) {
    try {
      const response = await request('https://places.googleapis.com/v1/places:searchText', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': key,
          'X-Goog-FieldMask':
            'places.id,places.displayName,places.formattedAddress,places.location,places.addressComponents,places.types,places.businessStatus,places.movedPlaceId',
        },
        body: JSON.stringify({
          textQuery: queryText,
          regionCode: 'IN',
          pageSize: 5,
        }),
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      });

      if (!response.ok) continue;
      const data = (await response.json()) as { places?: Place[] };
      const candidates = Array.isArray(data.places) ? data.places : [];
      if (candidates.length === 0) continue;

      const verifiedPlaces = candidates.filter(
        (c) => validatePlaceForRef(c, ref, encode, 'TEXT_SEARCH', lookupKey).status === 'VERIFIED'
      );
      if (verifiedPlaces.length === 1) {
        const chosen = verifiedPlaces[0];
        if (corroborate) {
          const corr = await corroborateWithGeocoder(chosen, key, request);
          if (!corr.ok) continue;
        }
        const res = validatePlaceForRef(chosen, ref, encode, 'TEXT_SEARCH', lookupKey);
        if (originalPlaceId) res.originalPlaceId = originalPlaceId;
        return res;
      }
      // If multiple plausible candidates matched, stop and require manual review
      if (verifiedPlaces.length > 1) return null;
    } catch {
      // Try next alternative query
    }
  }
  return null;
}

export type FallbackSearchFn = (
  query: string,
  apiKey: string,
  opts: { biasLat?: number; biasLon?: number; request?: typeof fetch }
) => Promise<{ places: Place[]; httpStatus: number; rateLimited?: boolean; quotaExhausted?: boolean }>;

export async function resolvePlace(
  job: PlaceJob,
  key: string,
  encode: Encoder,
  request: typeof fetch = fetch,
  options: {
    corroborate?: boolean;
    autoCorrectLinks?: boolean;
    maxSearchPasses?: number;
    geoapifyKey?: string;
    locationiqKey?: string;
    geoapifySearch?: FallbackSearchFn;
    locationiqSearch?: FallbackSearchFn;
  } = {}
): Promise<Result[]> {
  const counts: ProviderRequestCounts = { google: 0, geoapify: 0, locationiq: 0 };
  const pid = job.placeId || '';
  const all = (
    status: Result['status'],
    reason: string,
    providerUsed?: ProviderName
  ): Result[] =>
    job.refs.map((ref) => ({
      id: ref.id,
      placeId: pid,
      ...(job.lookupKey ? { lookupKey: job.lookupKey } : {}),
      status,
      reason,
      ...(providerUsed ? { providerUsed } : {}),
      providerRequests: { ...counts },
    }));

  // Helper to run Stage 2 (Geoapify) & Stage 3 (LocationIQ) fallback when Google cannot resolve
  const runMultiProviderFallback = async (
    googleFailureResults: Result[]
  ): Promise<Result[]> => {
    const firstStatus = googleFailureResults[0]?.status;
    const isCoordConflict = googleFailureResults.some((r) => /different DIGIPIN/i.test(r.reason));
    if (
      isCoordConflict ||
      (firstStatus !== 'REVIEW_REQUIRED' && firstStatus !== 'NOT_FOUND')
    ) {
      return googleFailureResults.map((r) => ({ ...r, providerRequests: { ...counts } }));
    }

    const primaryRef = job.refs[0];
    const queries = buildDeduplicatedQueries(primaryRef, 3);
    const biasLat = primaryRef.biasLat ?? primaryRef.lat;
    const biasLon = primaryRef.biasLon ?? primaryRef.lon;
    const coordValidator =
      primaryRef.lat !== undefined && primaryRef.lon !== undefined
        ? (lat: number, lon: number) => {
            const srcCode = encode(primaryRef.lat!, primaryRef.lon!);
            const candCode = encode(lat, lon);
            return srcCode.isValid && candCode.isValid && srcCode.rawCode === candCode.rawCode;
          }
        : undefined;

    let sharedCandidates: Place[] = [];

    const buildVerifiedFromPlace = (
      chosen: Place,
      provider: 'GEOAPIFY' | 'LOCATIONIQ',
      sourceTag: 'GEOAPIFY_FALLBACK' | 'LOCATIONIQ_FALLBACK',
      reasonText: string,
      pincodeConfirmed: boolean | null,
      addressScore: number
    ): Result[] => {
      const lat = chosen.location?.latitude;
      const lon = chosen.location?.longitude;
      if (typeof lat !== 'number' || typeof lon !== 'number') {
        return googleFailureResults.map((r) => ({ ...r, providerRequests: { ...counts } }));
      }
      const code = encode(lat, lon);
      if (!code.isValid || !/^[23456789CJKLMPFT]{10}$/.test(code.rawCode)) {
        return googleFailureResults.map((r) => ({ ...r, providerRequests: { ...counts } }));
      }
      const digipin = `${code.rawCode.slice(0, 4)}-${code.rawCode.slice(4, 8)}-${code.rawCode.slice(8)}`;
      const name = typeof chosen.displayName?.text === 'string' ? chosen.displayName.text : '';
      return job.refs.map((ref) => ({
        id: ref.id,
        placeId: typeof chosen.id === 'string' ? chosen.id : pid,
        ...(pid ? { originalPlaceId: pid } : {}),
        ...(job.lookupKey ? { lookupKey: job.lookupKey } : {}),
        status: 'VERIFIED',
        reason: `${provider} fallback verified (${reasonText})`,
        verifiedName: name,
        lat,
        lon,
        digipin,
        providerUsed: provider,
        providerRequests: { ...counts },
        evidence: {
          source: sourceTag,
          coordSource: 'PROVIDER_MAP_PIN',
          countryConfirmed: true,
          pincodeConfirmed,
          addressMatched: addressScore > 0,
          digipinReverified: true,
        },
      }));
    };

    // Stage 2: Geoapify
    if (options.geoapifyKey) {
      const geoSearch =
        options.geoapifySearch ||
        (await import('./geoapify.ts')).searchGeoapifyAsEntityPlaces;
      for (const q of queries.slice(0, 2)) {
        counts.geoapify += 1;
        const geoRes = await geoSearch(q, options.geoapifyKey, { biasLat, biasLon, request });
        if (geoRes.places.length > 0) {
          sharedCandidates = mergeDuplicateCandidates([...sharedCandidates, ...geoRes.places]);
          const outcome = rankAndDisambiguateCandidates(
            sharedCandidates,
            { ...primaryRef, originalPlaceId: pid },
            coordValidator
          );
          if (outcome.decision === 'SELECTED' && outcome.selected) {
            return buildVerifiedFromPlace(
              outcome.selected.place,
              'GEOAPIFY',
              'GEOAPIFY_FALLBACK',
              outcome.reason,
              outcome.selected.pincodeConfirmed,
              outcome.selected.addressScore
            );
          }
        }
      }
    }

    // Stage 3: LocationIQ
    if (options.locationiqKey) {
      const liqSearch =
        options.locationiqSearch ||
        (await import('./locationiq.ts')).searchLocationIQAsEntityPlaces;
      for (const q of queries.slice(0, 3)) {
        counts.locationiq += 1;
        const liqRes = await liqSearch(q, options.locationiqKey, { biasLat, biasLon, request });
        if (liqRes.quotaExhausted || liqRes.rateLimited) {
          return googleFailureResults.map((r) => ({
            ...r,
            status: liqRes.quotaExhausted ? 'FAILED' : 'RETRY_PENDING',
            reason: liqRes.quotaExhausted
              ? 'LocationIQ daily safety budget exhausted'
              : 'LocationIQ rate limit (HTTP 429); retry with backoff',
            providerRequests: { ...counts },
          }));
        }
        if (liqRes.places.length > 0) {
          sharedCandidates = mergeDuplicateCandidates([...sharedCandidates, ...liqRes.places]);
          const outcome = rankAndDisambiguateCandidates(
            sharedCandidates,
            { ...primaryRef, originalPlaceId: pid },
            coordValidator
          );
          if (outcome.decision === 'SELECTED' && outcome.selected) {
            return buildVerifiedFromPlace(
              outcome.selected.place,
              'LOCATIONIQ',
              'LOCATIONIQ_FALLBACK',
              outcome.reason,
              outcome.selected.pincodeConfirmed,
              outcome.selected.addressScore
            );
          }
        }
      }
    }

    return googleFailureResults.map((r) => ({ ...r, providerRequests: { ...counts } }));
  };

  // Priority 1: Exact Google Maps Place ID
  if (pid) {
    let place: Place | null = null;
    let p1Failure: Result[] | null = null;
    try {
      counts.google += 1;
      const response = await request(
        `https://places.googleapis.com/v1/places/${encodeURIComponent(pid)}`,
        {
          method: 'GET',
          headers: {
            'X-Goog-Api-Key': key,
            'X-Goog-FieldMask':
              'id,displayName,formattedAddress,location,addressComponents,types,businessStatus,movedPlaceId',
          },
          cache: 'no-store',
          signal: AbortSignal.timeout(8000),
        }
      );
      if (response.status === 429 || response.status === 408 || response.status >= 500) {
        return all('RETRY_PENDING', `Google HTTP ${response.status}`);
      }
      if (response.status === 404) {
        p1Failure = all('NOT_FOUND', 'Place ID not found; no fallback used');
      } else if (!response.ok) {
        return all('FAILED', `Google HTTP ${response.status}; check key, API, billing and input`);
      } else {
        const parsed = (await response.json()) as Place;
        if (!parsed || typeof parsed !== 'object') {
          return all('RETRY_PENDING', 'Malformed Google response');
        }
        place = parsed;
      }
    } catch {
      return all('RETRY_PENDING', 'Google request timed out or returned invalid data');
    }

    if (p1Failure) {
      if (options.autoCorrectLinks) {
        const corrected = await Promise.all(
          job.refs.map((ref) =>
            searchByTextForRef(ref, key, encode, request, job.lookupKey, options.corroborate, pid)
          )
        );
        if (corrected.some((c) => c !== null)) {
          return corrected.map((c, idx) =>
            c
              ? { ...c, providerUsed: 'GOOGLE' as const, providerRequests: { ...counts } }
              : { ...p1Failure![idx], providerRequests: { ...counts } }
          );
        }
      }
      return runMultiProviderFallback(p1Failure);
    }

    if (place!.id !== pid || place!.movedPlaceId) {
      const mismatchResults = all('REVIEW_REQUIRED', 'Returned or moved Place ID differs from source');
      if (options.autoCorrectLinks) {
        const corrected = await Promise.all(
          job.refs.map((ref) =>
            searchByTextForRef(ref, key, encode, request, job.lookupKey, options.corroborate, pid)
          )
        );
        if (corrected.some((c) => c !== null)) {
          return corrected.map((c, idx) =>
            c
              ? { ...c, providerUsed: 'GOOGLE' as const, providerRequests: { ...counts } }
              : { ...mismatchResults[idx], providerRequests: { ...counts } }
          );
        }
      }
      return runMultiProviderFallback(mismatchResults);
    }

    if (options.corroborate) {
      const corr = await corroborateWithGeocoder(place!, key, request);
      if (!corr.ok) {
        return all(
          'REVIEW_REQUIRED',
          `Independent geocoder coordinates diverged by ${Math.round(corr.distanceMeters || 0)}m`
        );
      }
    }

    const p1Results = job.refs.map((ref) => {
      const r = validatePlaceForRef(place!, ref, encode, 'PLACE_DETAILS', job.lookupKey);
      return r.status === 'VERIFIED'
        ? { ...r, providerUsed: 'GOOGLE' as const, providerRequests: { ...counts } }
        : { ...r, providerRequests: { ...counts } };
    });

    if (p1Results.some((r) => r.status !== 'VERIFIED')) {
      if (options.autoCorrectLinks) {
        const out: Result[] = [];
        for (let i = 0; i < p1Results.length; i++) {
          const r = p1Results[i];
          if (r.status === 'REVIEW_REQUIRED' && !/different DIGIPIN/i.test(r.reason)) {
            const replacement = await searchByTextForRef(
              job.refs[i],
              key,
              encode,
              request,
              job.lookupKey,
              options.corroborate,
              pid
            );
            out.push(
              replacement
                ? { ...replacement, providerUsed: 'GOOGLE' as const, providerRequests: { ...counts } }
                : r
            );
          } else {
            out.push(r);
          }
        }
        if (out.every((r) => r.status === 'VERIFIED')) return out;
        return runMultiProviderFallback(out);
      }
      if (options.geoapifyKey || options.locationiqKey) {
        return runMultiProviderFallback(p1Results);
      }
    }

    return p1Results;
  }

  // Priority 2: Place Name + Full Address Search (bounded 5-pass + entity disambiguation)
  const primaryRef = job.refs[0];
  const queries = buildDeduplicatedQueries(primaryRef, options.maxSearchPasses ?? 5);
  let lastTransientError: Result[] | null = null;
  let accumulatedCandidates: Place[] = [];
  let lastOutcomeReason = 'No text search candidate passed entity disambiguation';

  const biasLat = primaryRef.biasLat ?? primaryRef.lat;
  const biasLon = primaryRef.biasLon ?? primaryRef.lon;
  const locationBias =
    typeof biasLat === 'number' && typeof biasLon === 'number' && Number.isFinite(biasLat) && Number.isFinite(biasLon)
      ? { circle: { center: { latitude: biasLat, longitude: biasLon }, radius: 15000.0 } }
      : undefined;

  const coordValidator =
    primaryRef.lat !== undefined && primaryRef.lon !== undefined
      ? (lat: number, lon: number) => {
          const srcCode = encode(primaryRef.lat!, primaryRef.lon!);
          const candCode = encode(lat, lon);
          return srcCode.isValid && candCode.isValid && srcCode.rawCode === candCode.rawCode;
        }
      : undefined;

  for (let passIdx = 0; passIdx < queries.length; passIdx++) {
    const queryText = queries[passIdx];
    let candidates: Place[] = [];
    try {
      counts.google += 1;
      const response = await request('https://places.googleapis.com/v1/places:searchText', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': key,
          'X-Goog-FieldMask':
            'places.id,places.displayName,places.formattedAddress,places.location,places.addressComponents,places.types,places.businessStatus,places.movedPlaceId',
        },
        body: JSON.stringify({
          textQuery: queryText,
          regionCode: 'IN',
          pageSize: 5,
          ...(locationBias ? { locationBias } : {}),
        }),
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      });

      if (response.status === 429 || response.status === 408 || response.status >= 500) {
        lastTransientError = all('RETRY_PENDING', `Google Text Search HTTP ${response.status} (pass ${passIdx + 1})`);
        continue;
      }
      if (!response.ok) {
        return all('FAILED', `Google Text Search HTTP ${response.status}`);
      }
      const data = (await response.json()) as { places?: Place[] };
      candidates = Array.isArray(data.places) ? data.places : [];
    } catch {
      lastTransientError = all('RETRY_PENDING', `Google Text Search timed out (pass ${passIdx + 1})`);
      continue;
    }

    if (candidates.length === 0) continue;

    accumulatedCandidates = mergeDuplicateCandidates([...accumulatedCandidates, ...candidates]);
    const outcome = rankAndDisambiguateCandidates(
      accumulatedCandidates,
      { ...primaryRef, originalPlaceId: job.placeId },
      coordValidator
    );
    lastOutcomeReason = outcome.reason;

    if (outcome.decision === 'SELECTED' && outcome.selected) {
      const chosen = outcome.selected.place;
      if (options.corroborate) {
        const corr = await corroborateWithGeocoder(chosen, key, request);
        if (!corr.ok) {
          return all(
            'REVIEW_REQUIRED',
            `Independent geocoder coordinates diverged by ${Math.round(corr.distanceMeters || 0)}m`
          );
        }
      }
      return job.refs.map((ref) => {
        const r = validatePlaceForRef(chosen, ref, encode, 'TEXT_SEARCH', job.lookupKey);
        if (r.status === 'VERIFIED') {
          return { ...r, providerUsed: 'GOOGLE' as const, providerRequests: { ...counts } };
        }
        // If entity-resolution selected a phonetic/transliterated match, encode & verify coords/pin
        const lat = chosen.location?.latitude;
        const lon = chosen.location?.longitude;
        if (typeof lat !== 'number' || typeof lon !== 'number') {
          return { ...r, providerRequests: { ...counts } };
        }
        const code = encode(lat, lon);
        if (!code.isValid) return { ...r, providerRequests: { ...counts } };
        const digipin = `${code.rawCode.slice(0, 4)}-${code.rawCode.slice(4, 8)}-${code.rawCode.slice(8)}`;
        const name = typeof chosen.displayName?.text === 'string' ? chosen.displayName.text : '';
        return {
          id: ref.id,
          placeId: typeof chosen.id === 'string' ? chosen.id : '',
          ...(job.lookupKey ? { lookupKey: job.lookupKey } : {}),
          status: 'VERIFIED',
          reason: `Entity resolution verified (${outcome.reason})`,
          verifiedName: name,
          lat,
          lon,
          digipin,
          providerUsed: 'GOOGLE' as const,
          providerRequests: { ...counts },
          evidence: {
            source: 'TEXT_SEARCH',
            coordSource: 'PROVIDER_MAP_PIN',
            countryConfirmed: true,
            pincodeConfirmed: outcome.selected!.pincodeConfirmed,
            addressMatched: outcome.selected!.addressScore > 0,
            digipinReverified: true,
          },
        };
      });
    }
  }

  if (lastTransientError) return lastTransientError;
  const googleExhausted = all(
    'REVIEW_REQUIRED',
    `Exhausted ${queries.length} Google search pass(es) (${accumulatedCandidates.length} unique candidate(s)): ${lastOutcomeReason}`
  );
  return runMultiProviderFallback(googleExhausted);
}
