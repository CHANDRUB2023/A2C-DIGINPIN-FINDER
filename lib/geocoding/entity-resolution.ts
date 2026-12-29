/**
 * Local, deterministic Location Entity Resolution & Disambiguation Engine.
 * Zero external AI/LLM APIs — uses Unicode Tamil/English normalization,
 * phonetic transliteration, Jaro-Winkler + token similarity, structured address
 * extraction, category alignment, and calibrated weighted evidence ranking.
 */

export interface EntityPlace {
  id?: string;
  osmKey?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  addressComponents?: { types?: string[]; shortText?: string; longText?: string }[];
  types?: string[];
  businessStatus?: string;
  movedPlaceId?: string;
}

export interface EntitySourceRef {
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
  originalPlaceId?: string;
  urlQueryText?: string;
}

export interface RankedCandidate {
  place: EntityPlace;
  score: number;
  nameScore: number;
  addressScore: number;
  pincodeConfirmed: boolean | null;
  categoryAligned: boolean;
  reasons: string[];
}

export interface DisambiguationOutcome {
  decision: 'SELECTED' | 'AMBIGUOUS' | 'REJECTED';
  selected?: RankedCandidate;
  ranked: RankedCandidate[];
  reason: string;
}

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
  kovil: 'temple',
  koil: 'temple',
  thirukoil: 'temple',
  thirukovil: 'temple',
};

const GENERIC_TOKENS = new Set([
  'india',
  'tamil',
  'nadu',
  'tamilnadu',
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
]);

const CATEGORY_TO_TYPES: Record<string, string[]> = {
  BUSSTAND: ['bus_station', 'transit_station'],
  TEMPLE: ['hindu_temple', 'place_of_worship'],
  CHURCH: ['church', 'place_of_worship'],
  MOSQUE: ['mosque', 'place_of_worship'],
  'JAIN TEMPLE': ['place_of_worship'],
  'SHIK SINGH SHABA': ['place_of_worship'],
  'BUDDIST TEMPLE': ['place_of_worship'],
  HOTEL: ['lodging', 'hotel'],
  LODGE: ['lodging', 'hotel'],
  'SERVICE APTMT': ['lodging'],
  RESORT: ['lodging', 'resort_hotel'],
  'VEG NAME WITH LOCATION': ['restaurant', 'vegetarian_restaurant', 'food'],
  'NON VEG NAME WITH LOCATION': ['restaurant', 'food'],
  'RESTO BARS': ['bar', 'restaurant'],
  CAFE: ['cafe', 'coffee_shop'],
  'COFFEE SHOP': ['cafe', 'coffee_shop'],
  'DEPARTMENT KIRANA STORE': ['grocery_store', 'supermarket', 'convenience_store', 'store'],
  'JEWELLERY SHOP': ['jewelry_store', 'store'],
  MALL: ['shopping_mall'],
  'CLOTH STORES': ['clothing_store', 'store'],
  'GIFT SHOP': ['gift_shop', 'store'],
  'FLOWER SHOP': ['florist', 'store'],
  'BOUQUET SHOP': ['florist', 'gift_shop', 'store'],
  SALON: ['beauty_salon', 'hair_care'],
  'PETROL BUNK': ['gas_station'],
  'EV STATION': ['electric_vehicle_charging_station'],
  'MEDICAL SHOP': ['pharmacy', 'drugstore'],
  HOSPITAL: ['hospital', 'doctor', 'medical_clinic', 'health'],
  'POLICE STATION': ['police'],
  'FIRE STATION': ['fire_station'],
};

const NON_WORDS = new RegExp('[^\\p{L}\\p{M}\\p{N}]+', 'gu');

export function normalizeUnicodeText(s: string): string {
  const base = s.normalize('NFKC').toLowerCase().replace(NON_WORDS, ' ').trim();
  if (!base) return '';
  return base
    .split(/\s+/)
    .map((t) => ABBREVIATIONS[t] || t)
    .join(' ');
}

const TAMIL_CONSONANTS: Record<string, string> = {
  க: 'k', ங: 'ng', ச: 's', ஞ: 'nj', ட: 't', ண: 'n', த: 't', ந: 'n', ப: 'p', ம: 'm',
  ய: 'y', ர: 'r', ல: 'l', வ: 'v', ழ: 'l', ள: 'l', ற: 'r', ன: 'n', ஜ: 'j', ஷ: 'sh', ஸ: 's', ஹ: 'h',
};

const TAMIL_VOWELS: Record<string, string> = {
  அ: 'a', ஆ: 'a', இ: 'i', ஈ: 'i', உ: 'u', ஊ: 'u', எ: 'e', ஏ: 'e', ஐ: 'ai', ஒ: 'o', ஓ: 'o', ஔ: 'au',
};

const TAMIL_SIGNS: Record<string, string> = {
  'ா': 'a', 'ி': 'i', 'ீ': 'i', 'ு': 'u', 'ூ': 'u', 'ெ': 'e', 'ே': 'e', 'ை': 'ai', 'ொ': 'o', 'ோ': 'o', 'ௌ': 'au', '்': '',
};

export function transliteratePhonetic(s: string): string {
  const chars = [...normalizeUnicodeText(s)];
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (TAMIL_CONSONANTS[ch]) {
      out += TAMIL_CONSONANTS[ch];
      const next = chars[i + 1];
      if (!next || TAMIL_SIGNS[next] === undefined) {
        out += 'a';
      }
    } else if (TAMIL_VOWELS[ch] !== undefined) {
      out += TAMIL_VOWELS[ch];
    } else if (TAMIL_SIGNS[ch] !== undefined) {
      out += TAMIL_SIGNS[ch];
    } else {
      out += ch;
    }
  }
  return out
    .replace(/\bshri\b/g, 'sri')
    .replace(/\bthiru\b/g, 'tiru')
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/zh/g, 'l')
    .replace(/ph/g, 'f')
    .replace(/aa/g, 'a')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/\s+/g, ' ')
    .trim();
}

export function jaroWinkler(s1: string, s2: string): number {
  if (s1 === s2) return 1;
  if (!s1.length || !s2.length) return 0;

  const matchDist = Math.max(0, Math.floor(Math.max(s1.length, s2.length) / 2) - 1);
  const s1Matches = new Array<boolean>(s1.length).fill(false);
  const s2Matches = new Array<boolean>(s2.length).fill(false);
  let matches = 0;

  for (let i = 0; i < s1.length; i++) {
    const start = Math.max(0, i - matchDist);
    const end = Math.min(i + matchDist + 1, s2.length);
    for (let j = start; j < end; j++) {
      if (s2Matches[j] || s1[i] !== s2[j]) continue;
      s1Matches[i] = true;
      s2Matches[j] = true;
      matches++;
      break;
    }
  }
  if (matches === 0) return 0;

  let k = 0;
  let transpositions = 0;
  for (let i = 0; i < s1.length; i++) {
    if (!s1Matches[i]) continue;
    while (!s2Matches[k]) k++;
    if (s1[i] !== s2[k]) transpositions++;
    k++;
  }

  const jaro =
    (matches / s1.length + matches / s2.length + (matches - transpositions / 2) / matches) / 3;
  let prefix = 0;
  for (let i = 0; i < Math.min(4, s1.length, s2.length); i++) {
    if (s1[i] === s2[i]) prefix++;
    else break;
  }
  return jaro + prefix * 0.1 * (1 - jaro);
}

export function tokenOverlapScore(a: string, b: string): number {
  const ta = new Set(a.split(' ').filter((t) => t.length >= 2 && !GENERIC_TOKENS.has(t)));
  const tb = new Set(b.split(' ').filter((t) => t.length >= 2 && !GENERIC_TOKENS.has(t)));
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / Math.min(ta.size, tb.size);
}

export function mergeDuplicateCandidates(candidates: EntityPlace[]): EntityPlace[] {
  const byId = new Map<string, EntityPlace>();
  const seenOsm = new Set<string>();
  for (const c of candidates) {
    if (!c || typeof c.id !== 'string' || !c.id) continue;
    if (c.osmKey) {
      if (seenOsm.has(c.osmKey)) continue;
      seenOsm.add(c.osmKey);
    }
    if (!byId.has(c.id)) byId.set(c.id, c);
  }
  return [...byId.values()];
}

function getComponent(place: EntityPlace, type: string) {
  return Array.isArray(place.addressComponents)
    ? place.addressComponents.find((c) => c && Array.isArray(c.types) && c.types.includes(type))
    : undefined;
}

const BUSINESS_NOISE_TOKENS = new Set([
  'shop', 'store', 'stores', 'center', 'centre', 'station', 'bunk', 'petrol', 'ev', 'charging',
  'flower', 'flowers', 'bouquet', 'florist', 'hotel', 'lodge', 'resort', 'apartment', 'apartments',
  'restaurant', 'veg', 'non', 'bar', 'resto', 'cafe', 'coffee', 'hospital', 'medical', 'pharmacy',
  'clinic', 'salon', 'beauty', 'parlour', 'parlor', 'jewellery', 'jewelry', 'mall', 'cloth', 'gift',
  'temple', 'church', 'mosque', 'police', 'fire', 'bus', 'stand', 'busstand', 'mahal', 'hall',
  'sri', 'shri', 'new', 'the', 'and', 'of', 'in', 'at', 'for', 'a', 'an',
]);

export function extractDistinctiveTokens(name: string): string[] {
  return transliteratePhonetic(name)
    .split(' ')
    .filter((t) => t.length >= 3 && !BUSINESS_NOISE_TOKENS.has(t) && !GENERIC_TOKENS.has(t));
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export const CALIBRATED_MIN_SCORE = 62;
export const CALIBRATED_MIN_SEPARATION = 12;

export function rankAndDisambiguateCandidates(
  rawCandidates: EntityPlace[],
  ref: EntitySourceRef,
  coordValidator?: (lat: number, lon: number) => boolean
): DisambiguationOutcome {
  const candidates = mergeDuplicateCandidates(rawCandidates);
  if (candidates.length === 0) {
    return { decision: 'REJECTED', ranked: [], reason: 'No candidates provided' };
  }

  const ranked: RankedCandidate[] = [];
  const rejectionReasons: string[] = [];

  const sourceNameRaw = ref.placeName || ref.expectedText.split(',')[0] || ref.expectedText;
  const normSourceName = normalizeUnicodeText(sourceNameRaw);
  const phonSourceName = transliteratePhonetic(sourceNameRaw);
  const normFullSource = normalizeUnicodeText(`${sourceNameRaw} ${ref.expectedText}`);

  for (const place of candidates) {
    if (place.movedPlaceId) {
      rejectionReasons.push('Moved Place ID');
      continue;
    }
    if (place.businessStatus === 'CLOSED_PERMANENTLY' || place.businessStatus === 'CLOSED_TEMPORARILY') {
      rejectionReasons.push('Business reported closed');
      continue;
    }
    if (getComponent(place, 'country')?.shortText !== 'IN') {
      rejectionReasons.push('Country is not India');
      continue;
    }
    const lat = place.location?.latitude;
    const lon = place.location?.longitude;
    if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      rejectionReasons.push('Missing/invalid coordinates');
      continue;
    }
    if (!Array.isArray(place.types) || !place.types.some((t) => typeof t === 'string' && !BROAD_TYPES.has(t))) {
      rejectionReasons.push('Locality-only or broad place type');
      continue;
    }
    if (coordValidator && !coordValidator(lat, lon)) {
      rejectionReasons.push('Existing coordinates conflict with candidate');
      continue;
    }

    const dispName = typeof place.displayName?.text === 'string' ? place.displayName.text : '';
    const normDisp = normalizeUnicodeText(dispName);
    const phonDisp = transliteratePhonetic(dispName);

    // Mandatory distinctive business identity check: prevent brand substitutions (e.g. Tata Power vs Zeon, Lakshmi vs Murugan)
    const srcDistinct = extractDistinctiveTokens(sourceNameRaw);
    const candDistinct = new Set(extractDistinctiveTokens(dispName));
    if (srcDistinct.length > 0 && candDistinct.size > 0) {
      const hasDistinctiveMatch = srcDistinct.some(
        (st) => candDistinct.has(st) || [...candDistinct].some((ct) => jaroWinkler(st, ct) >= 0.88)
      );
      if (!hasDistinctiveMatch) {
        rejectionReasons.push(`Distinctive business identity mismatch (${sourceNameRaw} vs ${dispName})`);
        continue;
      }
    }

    const jw = Math.max(jaroWinkler(normDisp, normSourceName), jaroWinkler(phonDisp, phonSourceName));
    const tok = Math.max(tokenOverlapScore(normDisp, normFullSource), tokenOverlapScore(phonDisp, transliteratePhonetic(normFullSource)));
    const exactSub =
      normDisp.length >= 3 &&
      (` ${normFullSource} `.includes(` ${normDisp} `) ||
        ` ${normDisp} `.includes(` ${normSourceName} `) ||
        phonDisp === phonSourceName);

    const nameRatio = exactSub ? 1 : tok >= 0.6 ? Math.max(jw * 0.75 + tok * 0.25, tok) : jw >= 0.85 ? jw : tok;
    if (nameRatio < 0.62) {
      rejectionReasons.push(`Name mismatch (${dispName})`);
      continue;
    }
    const nameScore = Math.round(nameRatio * 40);

    // Address & locality evidence (up to 25 pts)
    const nameTokens = new Set(normDisp.split(' '));
    const addrTokens = (s: string) =>
      new Set(
        normalizeUnicodeText(s)
          .split(' ')
          .filter((t) => t.length >= 3 && !GENERIC_TOKENS.has(t) && !nameTokens.has(t) && !/^\d+$/.test(t))
      );
    const srcAddrTokens = addrTokens(`${ref.expectedText} ${ref.urlQueryText || ''}`);
    const candAddrTokens = addrTokens(typeof place.formattedAddress === 'string' ? place.formattedAddress : '');
    let addrOverlap = 0;
    for (const t of srcAddrTokens) if (candAddrTokens.has(t)) addrOverlap++;

    // Intelligent Pincode Conflict Resolution:
    // Allow adjacent-pincode variance in the same 3-digit postal region ONLY when strong independent evidence confirms the same business.
    const pin = getComponent(place, 'postal_code')?.longText || getComponent(place, 'postal_code')?.shortText;
    let pincodeConfirmed: boolean | null = null;
    let pincodeVarianceResolved = false;
    if (ref.pincode && pin) {
      if (pin === ref.pincode) {
        pincodeConfirmed = true;
      } else {
        const samePostalRegion = pin.slice(0, 3) === ref.pincode.slice(0, 3);
        const strongIndependentEvidence = nameRatio >= 0.88 && addrOverlap >= 2;
        if (samePostalRegion && strongIndependentEvidence) {
          pincodeVarianceResolved = true;
        } else {
          rejectionReasons.push(`Pincode conflict (${pin} != ${ref.pincode})`);
          continue;
        }
      }
    }

    if (!pincodeConfirmed && !pincodeVarianceResolved && addrOverlap === 0) {
      rejectionReasons.push('Insufficient independent address/pincode evidence');
      continue;
    }
    const addressScore = Math.min(25, addrOverlap * 10);

    // Geographic proximity check when bias center is available
    let proximityScore = 0;
    if (ref.biasLat !== undefined && ref.biasLon !== undefined) {
      const distKm = haversineKm(ref.biasLat, ref.biasLon, lat, lon);
      if (distKm > 60) {
        rejectionReasons.push(`Geographic distance too far (${Math.round(distKm)} km)`);
        continue;
      }
      if (distKm <= 10) proximityScore = 8;
      else if (distKm <= 25) proximityScore = 4;
    }

    // Pincode confirmation (20 pts)
    const pincodeScore = pincodeConfirmed ? 20 : 0;

    // Category alignment (10 pts)
    const expectedTypes = ref.category ? CATEGORY_TO_TYPES[ref.category.toUpperCase()] : undefined;
    const categoryAligned = expectedTypes
      ? expectedTypes.some((et) => place.types!.includes(et))
      : true;
    const categoryScore = expectedTypes ? (categoryAligned ? 10 : 0) : 5;

    // Read-only Place ID / URL evidence (5 pts)
    const urlScore = ref.originalPlaceId && place.id === ref.originalPlaceId ? 5 : 0;

    const score = nameScore + addressScore + pincodeScore + categoryScore + urlScore + proximityScore;
    ranked.push({
      place,
      score,
      nameScore,
      addressScore,
      pincodeConfirmed,
      categoryAligned,
      reasons: [
        `name=${nameScore}/40`,
        `addr=${addressScore}/25`,
        `pin=${pincodeScore}/20${pincodeVarianceResolved ? '(variance-resolved)' : ''}`,
        `cat=${categoryScore}/10`,
        ...(proximityScore ? [`prox=${proximityScore}/8`] : []),
      ],
    });
  }

  if (ranked.length === 0) {
    return {
      decision: 'REJECTED',
      ranked: [],
      reason: rejectionReasons[0] || 'All candidates rejected by mandatory rules',
    };
  }

  ranked.sort((a, b) => b.score - a.score);
  const top = ranked[0];
  if (top.score < CALIBRATED_MIN_SCORE) {
    return {
      decision: 'AMBIGUOUS',
      ranked,
      reason: `Top candidate score (${top.score}) below calibrated threshold (${CALIBRATED_MIN_SCORE})`,
    };
  }

  if (ranked.length > 1) {
    const separation = top.score - ranked[1].score;
    if (separation < CALIBRATED_MIN_SEPARATION) {
      return {
        decision: 'AMBIGUOUS',
        ranked,
        reason: `Competing candidates too close (${top.score} vs ${ranked[1].score}; separation ${separation} < ${CALIBRATED_MIN_SEPARATION})`,
      };
    }
  }

  return {
    decision: 'SELECTED',
    selected: top,
    ranked,
    reason: `Selected with calibrated score ${top.score} (${top.reasons.join(', ')})`,
  };
}
