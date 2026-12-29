/** Strict spreadsheet lookup: exact Google Place ID only, never text search. */
export type Reference = { id: string; expectedText: string; pincode?: string; lat?: number; lon?: number };
export type PlaceJob = { placeId: string; refs: Reference[] };
export type Result = { id: string; placeId: string; status: 'VERIFIED' | 'REVIEW_REQUIRED' | 'NOT_FOUND' | 'RETRY_PENDING' | 'FAILED'; reason: string; digipin?: string };
type Encoder = (lat: number, lon: number) => { isValid: true; rawCode: string } | { isValid: false; error: string };
type Place = { id?: string; displayName?: { text?: string }; formattedAddress?: string; location?: { latitude?: number; longitude?: number }; addressComponents?: { types?: string[]; shortText?: string; longText?: string }[]; types?: string[]; businessStatus?: string; movedPlaceId?: string };

export const PLACE_ID = /^[A-Za-z0-9_-]{10,255}$/;
export const MAX_JOBS = 10;
export const MAX_REFS = 2000;
const broad = new Set(['geocode', 'political', 'country', 'locality', 'postal_code', 'administrative_area_level_1', 'administrative_area_level_2', 'administrative_area_level_3', 'administrative_area_level_4', 'administrative_area_level_5', 'sublocality', 'sublocality_level_1', 'sublocality_level_2', 'route', 'neighborhood', 'intersection', 'point_of_interest', 'establishment']);

const nonWords = new RegExp('[^\\p{L}\\p{M}\\p{N}]+', 'gu');
function normalize(s: string) { return s.normalize('NFKC').toLowerCase().replace(nonWords, ' ').trim(); }
function matchesName(returned: string, source: string) {
  const a = normalize(returned), b = normalize(source);
  // Require the complete returned name in the supplied location text, not a fuzzy score.
  return a.length >= 3 && (` ${b} `).includes(` ${a} `);
}
const genericAddress = new Set(['india','tamil','nadu','karnataka','kerala','road','street','main','near','opposite','district','area','city','no','number','rd','st','block']);
function matchesAddressWithoutPin(place: Place, source: string, name: string) {
  const nameTokens = new Set(normalize(name).split(' '));
  const tokens = (s: string) => new Set(normalize(s).split(' ').filter(t => t.length >= 3 && !genericAddress.has(t) && !nameTokens.has(t) && !/^\d+$/.test(t)));
  const a = tokens(source), b = tokens(typeof place.formattedAddress === 'string' ? place.formattedAddress : '');
  return [...a].filter(t => b.has(t)).length >= 2;
}
function component(place: Place, type: string) { return Array.isArray(place.addressComponents) ? place.addressComponents.find(c => c && Array.isArray(c.types) && c.types.includes(type)) : undefined; }

export function parseJobs(body: unknown): PlaceJob[] {
  if (!body || typeof body !== 'object' || !('jobs' in body)) throw Error('jobs array required');
  const jobs = (body as {jobs: unknown}).jobs;
  if (!Array.isArray(jobs) || jobs.length < 1 || jobs.length > MAX_JOBS) throw Error(`Provide 1-${MAX_JOBS} unique Place IDs`);
  const ids = new Set<string>(), refs = new Set<string>();
  let count = 0;
  for (const job of jobs) {
    if (!job || typeof job.placeId !== 'string' || !PLACE_ID.test(job.placeId) || ids.has(job.placeId)) throw Error('Invalid or duplicate Place ID');
    ids.add(job.placeId);
    if (!Array.isArray(job.refs) || !job.refs.length) throw Error('References required for every Place ID');
    for (const ref of job.refs) {
      if (!ref || typeof ref.id !== 'string' || !ref.id || ref.id.length > 300 || refs.has(ref.id) || typeof ref.expectedText !== 'string' || !ref.expectedText.trim() || ref.expectedText.length > 2000 || (ref.pincode !== undefined && (typeof ref.pincode !== 'string' || !/^\d{6}$/.test(ref.pincode)))) throw Error('Invalid or duplicate cell reference');
      if ((ref.lat !== undefined || ref.lon !== undefined) && (typeof ref.lat !== 'number' || typeof ref.lon !== 'number' || !Number.isFinite(ref.lat) || !Number.isFinite(ref.lon))) throw Error('Invalid source coordinates');
      refs.add(ref.id); if (++count > MAX_REFS) throw Error('Too many cell references');
    }
  }
  return jobs as PlaceJob[];
}

export async function resolvePlace(job: PlaceJob, key: string, encode: Encoder, request: typeof fetch = fetch): Promise<Result[]> {
  const result = (status: Result['status'], reason: string, ref: Reference, digipin?: string): Result => ({ id: ref.id, placeId: job.placeId, status, reason, ...(digipin ? {digipin} : {}) });
  const all = (status: Result['status'], reason: string) => job.refs.map(ref => result(status, reason, ref));
  let place: Place;
  try {
    const response = await request(`https://places.googleapis.com/v1/places/${encodeURIComponent(job.placeId)}`, {
      method: 'GET', headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'id,displayName,formattedAddress,location,addressComponents,types,businessStatus,movedPlaceId' },
      cache: 'no-store', signal: AbortSignal.timeout(8000),
    });
    if (response.status === 429 || response.status === 408 || response.status >= 500) return all('RETRY_PENDING', `Google HTTP ${response.status}`);
    if (response.status === 404) return all('NOT_FOUND', 'Place ID not found; no fallback used');
    if (!response.ok) return all('FAILED', `Google HTTP ${response.status}; check key, API, billing and input`);
    place = await response.json() as Place;
    if (!place || typeof place !== 'object') return all('RETRY_PENDING', 'Malformed Google response');
  } catch { return all('RETRY_PENDING', 'Google request timed out or returned invalid data'); }

  if (place.id !== job.placeId || place.movedPlaceId) return all('REVIEW_REQUIRED', 'Returned or moved Place ID differs from source');
  if (place.businessStatus === 'CLOSED_PERMANENTLY' || place.businessStatus === 'CLOSED_TEMPORARILY') return all('REVIEW_REQUIRED', 'Place is reported closed');
  if (component(place, 'country')?.shortText !== 'IN') return all('REVIEW_REQUIRED', 'India country component not confirmed');
  const lat = place.location?.latitude, lon = place.location?.longitude;
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) return all('REVIEW_REQUIRED', 'Missing or invalid coordinates');
  if (!Array.isArray(place.types) || !place.types.some(t => typeof t === 'string' && !broad.has(t))) return all('REVIEW_REQUIRED', 'Broad or unknown place type; not a specific location');
  const code = encode(lat, lon);
  if (!code.isValid || !/^[23456789CJKLMPFT]{10}$/.test(code.rawCode)) return all('REVIEW_REQUIRED', 'Coordinates cannot be encoded safely');
  const name = typeof place.displayName?.text === 'string' ? place.displayName.text : '';
  const pin = component(place, 'postal_code')?.longText || component(place, 'postal_code')?.shortText;
  const digipin = `${code.rawCode.slice(0,4)}-${code.rawCode.slice(4,8)}-${code.rawCode.slice(8)}`;
  // Validate each reference separately: the same Place ID may have a wrong label in one row.
  return job.refs.map(ref => {
    if (!matchesName(name, ref.expectedText)) return result('REVIEW_REQUIRED', 'Source name does not match returned name', ref);
    if (ref.pincode && pin !== ref.pincode) return result('REVIEW_REQUIRED', 'Source pincode not confirmed', ref);
    if (!ref.pincode && !matchesAddressWithoutPin(place, ref.expectedText, name)) return result('REVIEW_REQUIRED', 'No source pincode and insufficient independent address match', ref);
    if (ref.lat !== undefined && ref.lon !== undefined) {
      const sourceCode = encode(ref.lat, ref.lon);
      if (!sourceCode.isValid || sourceCode.rawCode !== code.rawCode) return result('REVIEW_REQUIRED', 'Existing source coordinates encode to a different DIGIPIN cell', ref);
    }
    return result('VERIFIED', 'Exact Place ID, name, country, coordinates and supplied pincode checked', ref, digipin);
  });
}
