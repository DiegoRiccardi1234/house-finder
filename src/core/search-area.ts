import type { LatLng, Profile } from '../config/profile.js';
import { insidePolygon } from './geo.js';

/**
 * L'area da chiedere ai portali (1.17.0). Fino alla 1.16.0 ogni portale leggeva tutta la città e
 * l'area disegnata si applicava dopo, sul computer: l'11/12 la prima lettura dei tre portali nuovi
 * ha raccolto ~1.700 annunci per i ~100 che servono a Diego. Verificato dal vivo l'11/12 con la sua
 * area (7 km²): Immobiliare da 447 a 51 bilocali, Idealista da 268 a 28.
 *
 * Il margine: la regola dell'area tiene anche case appena fuori (entro 500 m, o vicine col tram);
 * l'11/12 la più lontana delle 77 case in lista stava a 1 km. Il portale cerca quindi nell'area
 * allargata di `SEARCH_MARGIN_KM`; il resto lo decidono le regole come prima. Scelto da Diego l'11/12.
 */
export const SEARCH_MARGIN_KM = 1;

const R_KM = 6371;
const rad = (d: number) => (d * Math.PI) / 180;
const round = (n: number) => Math.round(n * 1e5) / 1e5;

/** Il poligono disegnato per la città della ricerca, se c'è. */
export function drawnArea(p: Pick<Profile, 'zones'>, city: string): LatLng[] | null {
  const poly = p.zones.find((z) => z.city === city)?.area?.polygon;
  return poly && poly.length >= 3 ? poly : null;
}

/** Inviluppo convesso (monotone chain) di punti [lat, lng]. */
function hull(pts: LatLng[]): LatLng[] {
  const s = [...pts].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  if (s.length < 3) return s;
  const cross = (o: LatLng, a: LatLng, b: LatLng) => (a[1] - o[1]) * (b[0] - o[0]) - (a[0] - o[0]) * (b[1] - o[1]);
  const lower: LatLng[] = [];
  for (const p of s) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: LatLng[] = [];
  for (const p of [...s].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/**
 * L'area allargata di `km`: l'inviluppo dei cerchi attorno ai vertici. Contiene sempre tutta l'area
 * più il margine (un poligono sta nell'inviluppo dei suoi vertici); su un'area concava prende un po'
 * di più, mai di meno. 12 punti per cerchio: l'indirizzo resta corto (Immobiliare lo vuole nell'URL).
 */
export function enlargedArea(poly: LatLng[], km = SEARCH_MARGIN_KM): LatLng[] {
  const pts: LatLng[] = [];
  for (const [lat, lng] of poly) {
    const dLat = (km / R_KM) * (180 / Math.PI);
    const dLng = dLat / Math.cos(rad(lat));
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI) / 6;
      pts.push([round(lat + dLat * Math.sin(a)), round(lng + dLng * Math.cos(a))]);
    }
  }
  return hull(pts);
}

/** L'area da chiedere ai portali per questa città: quella disegnata più il margine, o null. */
export function portalSearchArea(p: Pick<Profile, 'zones'>, city: string): LatLng[] | null {
  const poly = drawnArea(p, city);
  return poly ? enlargedArea(poly) : null;
}

/** Il poligono come lo vuole Idealista in `shape=((…))`: «encoded polyline» di Google, chiuso. */
export function encodePolyline(poly: LatLng[]): string {
  const enc = (v: number) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (n >= 0x20) {
      s += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
      n >>= 5;
    }
    return s + String.fromCharCode(n + 63);
  };
  let out = '';
  let pLat = 0;
  let pLng = 0;
  for (const [lat, lng] of [...poly, poly[0]!]) {
    const a = Math.round(lat * 1e5);
    const b = Math.round(lng * 1e5);
    out += enc(a - pLat) + enc(b - pLng);
    pLat = a;
    pLng = b;
  }
  return out;
}

/**
 * Un quartiere del portale cade nell'area (già allargata del margine) se il suo centro ci sta, con
 * altri `km` di tolleranza: un quartiere grande ha il centro lontano dal bordo. Con l'area di Diego
 * (11/12) 0,5 km prende 10 dei 24 quartieri Wikicasa di Torino, tutti vicini; 1,5 km anche Aurora e
 * Mirafiori Sud.
 */
export function zonesInArea<Z extends { lat: number; lng: number }>(zones: Z[], area: LatLng[], km = 0.5): Z[] {
  const wide = enlargedArea(area, km);
  return zones.filter((z) => insidePolygon(z, wide));
}
