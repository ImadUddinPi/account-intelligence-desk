// Which world region a free-text LinkedIn location ("Houston, Texas", "Dubai", "Sydney , NSW") is in.
// Used to keep LinkedIn work to the target regions in config/people-searches.json ("regions").
// Returns 'NA' | 'EU' | 'AU' | 'OTHER' (known, outside the targets: Asia incl. Middle East, Africa, Latin America, NZ) | null (can't tell).

const W = (s) => s.split('|');

const NA = W(
  'united states|usa|u.s.|us|america|alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming|district of columbia|dc|' +
  'al|ak|az|ar|ca|co|ct|de|fl|ga|hi|id|il|in|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|vt|va|wa|wv|wi|wy|' +
  'canada|ontario|quebec|québec|british columbia|alberta|manitoba|saskatchewan|nova scotia|new brunswick|newfoundland|bc|on|qc|ab|mb|sk|ns|' +
  'mexico|méxico|cdmx|ciudad de méxico|jalisco|nuevo león|' +
  'toronto|vancouver|montreal|calgary|ottawa|chicago|los angeles|san francisco|boston|miami|houston|dallas|atlanta|seattle|las vegas|orlando|nashville|denver|austin|philadelphia|san diego|brooklyn|manhattan');

const EU = W(
  'united kingdom|uk|great britain|england|scotland|wales|northern ireland|ireland|éire|germany|deutschland|france|spain|españa|italy|italia|portugal|netherlands|nederland|the netherlands|belgium|belgië|belgique|luxembourg|switzerland|schweiz|suisse|austria|österreich|denmark|danmark|sweden|sverige|norway|norge|finland|suomi|iceland|poland|polska|czechia|czech republic|slovakia|hungary|romania|bulgaria|greece|croatia|slovenia|serbia|bosnia|montenegro|albania|north macedonia|estonia|latvia|lithuania|moldova|ukraine|malta|cyprus|monaco|liechtenstein|andorra|' +
  'london|manchester|birmingham|leeds|glasgow|edinburgh|cardiff|belfast|dublin|bristol|liverpool|leicester|milton keynes|surrey|berkshire|kent|essex|sussex|east sussex|west sussex|somerset|derbyshire|yorkshire|hampshire|oxfordshire|cambridgeshire|hertfordshire|lancashire|greater london|' +
  'berlin|munich|münchen|hamburg|frankfurt|cologne|köln|düsseldorf|bavaria|bayern|paris|lyon|madrid|barcelona|catalonia|cataluña|valencia|lisbon|lisboa|porto|aveiro|rome|milan|milano|amsterdam|rotterdam|utrecht|eindhoven|haarlem|the hague|noord-holland|zuid-holland|noord-brabant|brussels|bruxelles|antwerp|geneva|genève|zurich|zürich|vienna|wien|copenhagen|stockholm|oslo|helsinki|warsaw|prague|budapest|bucharest|athens|riga|rigas|tallinn|vilnius|chișinău|chisinau|innlandet|' +
  'europe|emea');

const AU = W('australia|nsw|new south wales|victoria|vic|queensland|qld|western australia|wa|south australia|tasmania|australian capital territory|act|northern territory|sydney|melbourne|brisbane|perth|adelaide|canberra|gold coast|hobart|darwin');

const OTHER = W(
  // Asia, including the Middle East
  'asia|apac|india|chennai|mumbai|delhi|new delhi|bangalore|bengaluru|hyderabad|pune|kolkata|gurgaon|gurugram|noida|tamil nadu|maharashtra|karnataka|orissa|odisha|telangana|kerala|gujarat|bhubaneswar|bhubaneswra|' +
  'china|beijing|shanghai|shenzhen|guangzhou|hong kong|macau|taiwan|taipei|japan|tokyo|osaka|korea|seoul|singapore|malaysia|kuala lumpur|indonesia|jakarta|bali|thailand|bangkok|vietnam|ho chi minh|hanoi|philippines|manila|makati|pakistan|karachi|lahore|islamabad|bangladesh|dhaka|sri lanka|colombo|nepal|kathmandu|cambodia|myanmar|mongolia|kazakhstan|uzbekistan|' +
  'united arab emirates|uae|dubai|abu dhabi|sharjah|emirate of dubai|saudi arabia|ksa|riyadh|jeddah|dammam|qatar|doha|bahrain|manama|kuwait|oman|muscat|jordan|amman|lebanon|beirut|israel|tel aviv|turkey|türkiye|istanbul|ankara|iran|iraq|middle east|gcc|mena|' +
  // Africa
  'africa|egypt|cairo|heliopolis|south africa|johannesburg|cape town|durban|gauteng|nigeria|lagos|kenya|nairobi|morocco|casablanca|ghana|accra|tunisia|ethiopia|rwanda|kigali|' +
  // Latin America
  'brazil|brasil|são paulo|sao paulo|rio de janeiro|porto alegre|argentina|buenos aires|chile|santiago|colombia|bogotá|bogota|medellín|peru|lima|uruguay|montevideo|ecuador|venezuela|costa rica|panama|puerto rico|dominican republic|' +
  // Oceania outside Australia
  'new zealand|auckland|wellington|christchurch|fiji');

const MAP = new Map();
for (const [r, ws] of [['NA', NA], ['EU', EU], ['AU', AU], ['OTHER', OTHER]]) for (const w of ws) if (!MAP.has(w)) MAP.set(w, r);

// ambiguous short codes only trusted when they're a whole comma part after a city ("Sydney, NSW", "Plano, TX")
const AMBIG = new Set(['in', 'ca', 'de', 'me', 'or', 'la', 'co', 'id', 'al', 'ma', 'pa', 'wa', 'act', 'vic', 'on', 'georgia']);

// "a known place anywhere inside the text" expressions, built once; answers are remembered per text
const INSIDE = [...MAP]
  .filter(([w]) => w.length > 3)
  .map(([w, r]) => [new RegExp(`(^|[^a-zà-ÿ])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-zà-ÿ]|$)`), r]);
const known = new Map(); // location text -> region (or null)

export function regionOf(text) {
  if (!text) return null;
  const key = String(text);
  if (known.has(key)) return known.get(key);
  const r = regionOfUncached(key);
  if (known.size > 50000) known.clear();
  known.set(key, r);
  return r;
}

function regionOfUncached(text) {
  const parts = String(text).toLowerCase().split(/[,;/|·]+/).map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  // last part first: "Perth, Western Australia" / "Washington, DC"
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    if (AMBIG.has(p) && (parts.length < 2 || i === 0)) continue;
    if (p === 'georgia' && parts.length > 1 && i > 0) return 'NA';
    if (p === 'wa' && parts.length > 1) return /perth|fremantle/.test(parts[0]) ? 'AU' : 'NA';
    if (MAP.has(p)) return MAP.get(p);
  }
  // a known place anywhere inside the text
  const joined = parts.join(' ');
  for (const [re, r] of INSIDE) if (re.test(joined)) return r;
  return null;
}

/** region of a company row: its location, then its HQ text */
export function companyRegion(c) {
  return regionOf(c?.location) ?? regionOf(typeof c?.hq === 'string' ? c.hq : c?.hq ? JSON.stringify(c.hq) : null);
}

/** true when the company may be worked on: in a target region, or region unknown (kept, so nothing is lost silently) */
export function inTargetRegions(c, regions = ['NA', 'EU', 'AU']) {
  const r = companyRegion(c);
  return r === null || regions.includes(r);
}
