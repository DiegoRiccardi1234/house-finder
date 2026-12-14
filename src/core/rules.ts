import type { AutoDecision, StoredListing } from './store.js';
import type { CityZones, Profile, SearchRow } from '../config/profile.js';
import { DEFAULT_ASK_THRESHOLD } from '../config/profile.js';
import { citySlugOf, labelOf } from '../config/cities.js';
import { AREA_NEAR_KM, AREA_NEAR_PENALTY, insidePolygon, kmOutsidePolygon, preciseEnough, STREET_MARGIN_KM, ZONE_FAR_KM } from './geo.js';
import { speseFromDesc, budgetLimits, monthlyCost, speseMensili } from './budget.js';
import { nearbyOf, pricePerSqmVsZone, purchaseInfo, type Comparable } from './purchase.js';
import { haversineKm } from './geo.js';
import { MUTUO } from '../config/profile.js';
import { transitKey, savesOutsideArea } from './transit.js';
import { checkRequirements } from './requirements.js';
import { pairKey } from './walk.js';
import { contactOf, isPaidService, paidServiceNames, sameAgency, sameAgencyRepost, sameHouseAs, samePortalHouse } from './contact.js';
import { FB_MAX_POST_AGE_DAYS } from '../config/facebook.js';

const isFbSource = (s: string): boolean => s === 'fb-group' || s === 'fb-marketplace';

/**
 * Le regole del profilo, applicate IN CODICE.
 *
 * Prima tipologia, prezzo e zona vivevano solo nel prompt: l'AI abbassava il voto ma l'annuncio
 * restava in lista, e chi apriva l'app vedeva trilocali e case lontane come se fossero candidate.
 * Qui si decide in modo verificabile, con il motivo scritto sull'annuncio.
 *
 * Tre principi:
 * - **in dubbio NON scartare**: un dato mancante (prezzo, locali, posizione) non è una violazione;
 * - **mai sopra l'utente**: si toccano solo gli annunci `new` o scartati da una regola; uno stato
 *   scelto a mano (UI o agente) non viene mai cambiato;
 * - **reversibile**: se il profilo cambia e l'annuncio torna valido, rientra fra i nuovi.
 */

export interface Violation {
  rule: AutoDecision['rule'];
  reason: string;
}

export interface RulesResult {
  dismissed: number;
  restored: number;
  ask: number;
}

const NOT_RENTAL = /\b(vendita|in vendita|case? vacanz\w*|affitto breve|vacanz\w*|b&b|bed and breakfast)\b/i;
/** Per chi compra: la vendita va bene, le case vacanza no. */
const NOT_HOME = /\b(case? vacanz\w*|affitto breve|vacanz\w*|b&b|bed and breakfast)\b/i;

/** Affitto o vendita: la ricerca che l'ha trovato lo dice (`Listing.contratto`); assente = affitto. */
export const contrattoOf = (rec: StoredListing): 'affitto' | 'vendita' => rec.listing.contratto ?? 'affitto';
const contrattoOfSearch = (s: SearchRow): 'affitto' | 'vendita' => s.contratto ?? 'affitto';
/**
 * Il contratto dice che è un soggiorno breve, non una casa dove vivere. Visto il 04/12: «breve
 * periodo (13-30 dicembre)» e «per brevi periodi» restavano visibili perché la tipologia diceva
 * solo «monolocale». Il transitorio (6-18 mesi) resta: è un affitto vero.
 */
const SHORT_STAY = /affitt[oi]?\s*brev|brev[ei]\s*(?:period|termine|soggiorn)|soggiorn[oi]\s*brev|turistic|giornalier|a\s*notte|al\s*giorno|weekend/i;
const SHARED = /posto letto|condivis|coinquilin/i;
const ROOM_START = /^\s*(stanz[ae]|camer[ae])\b/i;
const NOT_A_ROOM = /indipendent|monolocal|bilocal|loft|mini ?appartament/i;
const ROOM_WORD = /\bstanz[ae]|posto letto|\bcamera (singola|doppia|in)\b/i;
const WHOLE_HOME_START =/^\s*(monolocal|bilocal|trilocal|quadrilocal|appartament|attico|loft|villa|casa indipendente|\d\s*locali)/i;

// Nel testo libero, solo frasi che parlano di una stanza da sola. «Camera doppia» da sola no: la
// descrizione di un appartamento intero la usa per dire com'è la camera da letto.
const ROOM = '(?:stanz[ae]|camer[ae])';
/**
 * Frasi che dicono da sole «si affitta una stanza», anche se il testo nomina la casa intera in cui
 * sta («stanza in un trilocale ristrutturato», «camere private in trilocale»).
 */
const ROOM_STRONG = new RegExp(
  [
    'posto\\s*letto',
    'coinquilin',
    `\\b${ROOM}\\s+private\\b`,
    `\\bultim[ao]\\s+(?:\\S+\\s+)?(?:${ROOM}|singola)\\b`, // «ultima stanza», «ULTIMA CAMERA GRANDE»
    `\\b${ROOM}\\s+(?:\\S+\\s+)?in\\s+(?:un[ao]?\\s+|l'\\s*)?(?:\\S+\\s+)?(?:appartament\\w*|alloggio|casa|trilocal\\w*|quadrilocal\\w*)\\b`,
    `\\b${ROOM}\\s+(?:\\S+\\s+)?in\\s+condivisione`,
    `\\b${ROOM}\\s+(?:singola|doppia|matrimoniale)?\\s*ad\\s+uso\\b`, // «camera matrimoniale ad uso singola»
    `\\b${ROOM}\\s+(?:singola|doppia|matrimoniale)\\s+per\\s+(?:\\d|due|una)\\b`, // «camera doppia per 2 persone»
    `\\d+\\s*(?:€|euro)\\s*a\\s+(?:stanza|camera|posto)\\b`,
  ].join('|'),
  'i',
);
/** Frasi da stanza che valgono solo se il testo non parla di una casa intera. */
const ROOM_TEXT = new RegExp(
  [
    `\\bstanz[ae]\\s+(?:singol|doppi|matrimonial)`,
    // «affitto/ho/si libera/propongo (dal 15 dicembre) una camera», «AFFITTASI 1 CAMERA», «libera singola»
    // Le parole in mezzo non possono essere la casa: «affittasi appartamento con camera doppia» è una casa.
    `\\b(?:affitt\\w*|offro|ho|avrei|abbiamo|propong\\w*|propone|liber[ao]|disponibil\\w*)\\s+(?:(?!appartament|casa|alloggio|monolocal|bilocal|trilocal|quadrilocal|attico)\\S+\\s+){0,4}?(?:${ROOM}|singola)\\b`,
    '\\bsolo stanza\\b', // Marketplace: «1 camera da letto 1 bagno Solo stanza» (ma anche «Monolocale … Solo stanza»)
    `\\b${ROOM}\\s+(?:\\S+\\s+)?(?:liber[ae]|disponibil\\w*)\\b`, // «STANZA LIBERA», «2 stanze disponibili»
    `\\b${ROOM}\\s+con\\s+bagno\\s+privato`,
    `\\b${ROOM}\\s+per\\s+affitto`,
  ].join('|'),
  'i',
);
// Condivisione della CASA, non del giardino: «bilocale con giardino condiviso» resta una casa intera.
const SHARED_HOME = /posto\s*letto|coinquilin|(?:appartament\w*|casa|alloggio)[\s,]+(?:\w+[\s,]+)?condivis|cucina condivisa|bagno condiviso|spazi comuni condivis|in condivisione/i;
const WHOLE_HOME_TEXT = /monolocal|bilocal|trilocal|quadrilocal|appartamento intero|intero appartamento|mini ?appartament|\bloft\b|indipendent/i;

/**
 * Il testo libero (post FB, descrizione) offre una stanza in casa d'altri? Serve quando l'AI non
 * c'è ancora: così le stanze non costano una chiamata. Nel dubbio no: se il testo nomina una casa
 * intera e non dice chiaramente che è condivisa, è una casa. Tarato il 03/12 sulle 101 stanze e
 * sulle case intere dell'archivio di Diego: prende 90+ stanze, nessuna casa intera.
 */
export function textOffersRoom(text: string | null | undefined): boolean {
  const t = (text ?? '').toLowerCase();
  if (ROOM_STRONG.test(t)) return true;
  if (!ROOM_TEXT.test(t)) return false;
  return SHARED_HOME.test(t) || !WHOLE_HOME_TEXT.test(t);
}

/** La tipologia descrive una stanza in casa d'altri, non una casa intera? */
export function isRoomOffer(tipologia: string | null | undefined, title = '', text = ''): boolean {
  const t = (tipologia ?? '').toLowerCase();
  if (t) {
    // «bilocale con giardino condiviso», «trilocale ideale per condivisione»: è una casa intera.
    // «appartamento condiviso, stanza singola» no: lì si affitta la stanza.
    if (SHARED.test(t)) return ROOM_WORD.test(t) || !WHOLE_HOME_START.test(t);
    return ROOM_START.test(t) && !NOT_A_ROOM.test(t);
  }
  // Senza tipologia dall'AI: l'inizio del titolo, come `matches()` per gli scraper, poi il testo.
  if (/^\s*(?:(?:affittasi|affitto|offro)\s+)?(?:stanz[ae]|camer[ae]|posto letto)\b/i.test(title) && !/^\s*camer[ae] da letto/i.test(title) && !NOT_A_ROOM.test(title)) return true;
  // Via «[gruppo · città] Autore · post»: il nome dell'autore («Coinquilino - Stanze e case») non è l'offerta.
  const all = `${title}\n${text.replace(/^\[[^\]]*\]\s*(?:[^\n]{0,80}?·\s*post\s+)?/, '')}`;
  // «Appartamento con due camere…»: un titolo che inizia con una casa intera vince, salvo condivisione esplicita.
  // Una frase forte vince lo stesso: «APPARTAMENTO RISTRUTTURATO CON CAMERE PRIVATE».
  if (/^\s*(?:(?:affittasi|affitto|offro)\s+)?(?:monolocal|bilocal|trilocal|quadrilocal|appartament|attico|loft|villa|casa)/i.test(title) && !SHARED_HOME.test(all) && !ROOM_STRONG.test(all.toLowerCase())) return false;
  return textOffersRoom(all);
}

const wantsRooms = (s: SearchRow): boolean =>
  s.tipo === 'stanza' || (!s.tipo && /stanza|camera singola/i.test(s.label));

/** Chi cerca una stanza o una casa da condividere accetta offerte in condivisione. */
const acceptsShared = (s: SearchRow): boolean =>
  wantsRooms(s) || s.tipo === 'condivisa' || (!s.tipo && /condivis/i.test(s.label));

/** Le ricerche che valgono per l'annuncio: quelle della sua città, o tutte se non si sa. */
function searchesFor(city: string | null, p: Profile): SearchRow[] {
  const own = city ? p.searches.filter((s) => s.city === city) : [];
  return own.length ? own : p.searches;
}

/** La città dell'annuncio: salvata sul record, o ricavata dall'AI, o l'unica del profilo. */
export function cityOf(rec: StoredListing, p: Profile): string | null {
  if (rec.city) return rec.city;
  const fromAi = citySlugOf(rec.fields?.citta);
  if (fromAi) return fromAi;
  const cities = new Set(p.searches.map((s) => s.city));
  return cities.size === 1 ? [...cities][0]! : null;
}

function zonesFor(city: string | null, p: Profile): CityZones | undefined {
  return city ? p.zones.find((z) => z.city === city) : undefined;
}

export const PAID_SERVICE_REASON =
  "servizio a pagamento: l'annuncio stesso dice che chiede una quota per darti i contatti, di case che spesso trovi gratis altrove";
export const PAID_SERVICE_BY_NAME_REASON =
  "servizio a pagamento: chi lo pubblica, in altri annunci, chiede una quota per darti i contatti di case che spesso trovi gratis altrove";

/** Sotto questo voto l'AI mette solo ciò che non è una casa in affitto adatta: commenti, mobili, altre città. */
export const LOW_SCORE = 10;

const normCity = (s: string): string =>
  ` ${s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;

/**
 * La città scritta nell'annuncio, se è un'altra da quelle cercate. Visto il 02/12: il Marketplace
 * senza città nell'indirizzo portava 47 annunci su 66 fra Trieste, Udine e Genova, e la città del
 * record ricadeva sull'unica del profilo. «Torino centro» o «provincia di Torino» restano.
 */
export function otherCity(rec: StoredListing, searches: SearchRow[]): string | null {
  const said = rec.fields?.citta?.trim();
  if (!said) return null;
  const same = searches.some((s) => citySlugOf(said) === s.city || normCity(said).includes(normCity(labelOf(s.city))));
  return same ? null : said;
}

/** Sotto questa cifra un prezzo del Marketplace è un segnaposto (1 €, 35 €), non l'affitto. */
export const FAKE_PRICE_BELOW = 100;

/** Il prezzo del portale o del post, se è un affitto vero (il Marketplace mette 1 € per «chiedi»). */
export function listedPrice(l: { source: string; price: number | null; contratto?: string }): number | null {
  if (l.price == null) return null;
  if (l.contratto === 'vendita') return l.price < SALE_MIN_PRICE ? null : l.price;
  return l.source === 'fb-marketplace' && l.price < FAKE_PRICE_BELOW ? null : l.price;
}

/**
 * Sotto questa cifra un prezzo di vendita non è il prezzo di una casa: su Subito il 09/12 «390 €» e
 * «65 €» in vendita (un affitto nella categoria sbagliata, o le migliaia scritte senza zeri).
 */
export const SALE_MIN_PRICE = 10_000;

/**
 * Post o commento Facebook senza un prezzo: il 06/12 Diego li ha scartati tutti a mano («ho un
 * bilocale, scrivimi», Marketplace a 1-40 €). Prima che l'AI li legga vale solo se il testo non
 * ha nessun numero di tre cifre (anni esclusi): un «650 tutto compreso» che `parsePrice` perde lo
 * trova l'AI, e decide dopo col prezzo che ha letto.
 */
function missingFbPrice(rec: StoredListing): boolean {
  const l = rec.listing;
  if (l.source !== 'fb-group' && l.source !== 'fb-marketplace') return false;
  if (listedPrice(l) != null) return false;
  const ai = rec.fields?.prezzo;
  if (ai != null && ai >= FAKE_PRICE_BELOW) return false;
  if (rec.fields != null) return true;
  const text = `${l.title} ${l.desc ?? ''}`.replace(/\b(?:19|20)\d\d\b/g, ' ');
  return !/\d{3}/.test(text);
}

/**
 * Fuori dall'area ma vicina davvero: minuti a piedi o coi mezzi entro le soglie, calcolati per la
 * posizione e il riferimento di adesso. Con `fuoriArea: 'piedi-o-preferite'` contano solo i piedi
 * e le linee preferite dirette (`savesOutsideArea`).
 */
export function reachable(rec: StoredListing, p: Profile, city: string | null): boolean {
  const ref = zonesFor(city, p)?.riferimento;
  if (!p.commute || !ref || !rec.geo || !preciseEnough(rec.geo)) return false;
  const walk = rec.walk?.pair === pairKey(rec.geo, ref) ? rec.walk.min : null;
  const transit = rec.transit?.pair === transitKey(rec.geo, ref, p.commute) ? rec.transit : null;
  return savesOutsideArea(p.commute, walk, transit);
}

/**
 * La riga AREA per l'AI (`forAi`): l'AI non vede la mappa, e senza questa riga giudicava la zona
 * solo dalla lista TIENI. Il 10/12 le case di Cenisia, dentro l'area appena allargata da Diego,
 * prendevano 14-38 con «zona non in TIENI». Solo con la via precisa: un quartiere intero non dice
 * se la casa sta dentro. `null` = niente da dire (area non disegnata o posizione ignota).
 */
export function areaNote(rec: StoredListing, p: Profile): string | null {
  const city = cityOf(rec, p);
  const area = zonesFor(city, p)?.area?.polygon;
  if (!area || area.length < 3 || !preciseEnough(rec.geo)) return null;
  const km = insidePolygon(rec.geo, area) ? 0 : kmOutsidePolygon(rec.geo, area);
  if (km <= STREET_MARGIN_KM) return "AREA: dentro l'area disegnata dall'utente sulla mappa (zona voluta)";
  const dist = km.toFixed(1).replace('.', ',');
  if (reachable(rec, p, city)) return `AREA: fuori dall'area disegnata di ${dist} km, ma vicina a piedi o coi mezzi`;
  if (km <= AREA_NEAR_KM) return `AREA: fuori dall'area disegnata di ${dist} km: il calo di ${AREA_NEAR_PENALTY} lo applica già l'app, non abbassare tu il voto per l'area`;
  return `AREA: fuori dall'area disegnata di ${dist} km`;
}

/** L'affitto al mese: il prezzo del portale se è vero, altrimenti quello letto dall'AI. */
export const rentOf = (rec: StoredListing): number | null => {
  const own = listedPrice(rec.listing);
  if (own != null) return own;
  const ai = rec.fields?.prezzo ?? null;
  return ai != null && rec.listing.contratto === 'vendita' && ai < SALE_MIN_PRICE ? null : ai;
};

/** Le spese per il conto mensile: quelle del portale (riga COSTI), se no quelle lette dall'AI. */
export const speseOf = (rec: StoredListing): string | null | undefined => speseFromDesc(rec.listing.desc) ?? rec.fields?.spese;

const tipoLabel = (n: number): string => (n === 1 ? 'monolocale' : n === 2 ? 'bilocale' : n === 3 ? 'trilocale' : `${n} locali`);

/**
 * La prima regola violata, nell'ordine in cui la spiegheresti a voce. `paidNames`: gli inserzionisti
 * che l'archivio ha già visto dichiararsi servizio a pagamento (`paidServiceNames`).
 */
export function checkRules(rec: StoredListing, p: Profile, paidNames?: ReadonlySet<string>, nowMs: number = Date.now()): Violation | null {
  const city = cityOf(rec, p);
  const all = searchesFor(city, p);
  if (!all.length) return null;
  // Solo le ricerche dello stesso contratto: un affitto per chi compra (o il contrario) non serve.
  const contratto = contrattoOf(rec);
  const searches = all.filter((s) => contrattoOfSearch(s) === contratto);
  if (!searches.length) {
    return { rule: 'tipo', reason: contratto === 'vendita' ? 'in vendita: cerchi in affitto' : 'in affitto: cerchi casa da comprare' };
  }
  const sale = contratto === 'vendita';
  const notWanted = sale ? NOT_HOME : NOT_RENTAL;
  const f = rec.fields;
  const tipologia = f?.tipologia ?? null;

  if (rec.goneAt) {
    const d = new Date(rec.goneAt);
    const when = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
    return { rule: 'rimosso', reason: `tolto dal portale (controllato il ${when})` };
  }

  // Facebook non si può ricontrollare (solo lettura, serve la sessione): un post più vecchio della
  // finestra della raccolta è quasi sempre già affittato. Senza data resta. Deciso il 09/12.
  const posted = isFbSource(rec.listing.source) && rec.listing.postedAt ? Date.parse(rec.listing.postedAt) : NaN;
  if (Number.isFinite(posted) && nowMs - posted > FB_MAX_POST_AGE_DAYS * 86_400_000) {
    const d = new Date(posted);
    const when = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
    return { rule: 'rimosso', reason: `post Facebook del ${when}, più vecchio di ${FB_MAX_POST_AGE_DAYS} giorni: probabilmente non più disponibile` };
  }

  if (isPaidService(rec.listing, paidNames)) {
    // Senza l'elenco dei nomi risponde solo il testo: se non basta, è stato riconosciuto l'inserzionista.
    return { rule: 'servizio', reason: isPaidService(rec.listing) ? PAID_SERVICE_REASON : PAID_SERVICE_BY_NAME_REASON };
  }

  const altrove = otherCity(rec, searches);
  if (altrove) {
    const cercate = Array.from(new Set(searches.map((s) => labelOf(s.city)))).join(' o ');
    return { rule: 'citta', reason: `a ${altrove}, non a ${cercate}` };
  }

  if (tipologia && notWanted.test(tipologia)) {
    return { rule: 'tipo', reason: `${tipologia}: non è ${sale ? 'una casa da comprare per viverci' : 'un affitto per viverci'}` };
  }
  const tipoContratto = sale ? null : f?.tipo_contratto?.trim();
  if (tipoContratto && (NOT_RENTAL.test(tipoContratto) || SHORT_STAY.test(tipoContratto))) {
    return { rule: 'tipo', reason: `contratto «${tipoContratto}»: non è un affitto per viverci` };
  }

  if (!searches.some(acceptsShared) && isRoomOffer(tipologia, rec.listing.title, rec.listing.desc ?? '')) {
    return { rule: 'stanza', reason: 'stanza in casa condivisa: cerchi una casa intera' };
  }

  const locali = f?.locali ?? rec.listing.rooms ?? null;
  const houses = searches.filter((s) => !wantsRooms(s));
  if (locali != null && houses.length && !houses.some((s) => s.minRooms == null && s.maxRooms == null)) {
    const ok = houses.some((s) => locali >= (s.minRooms ?? 1) && locali <= (s.maxRooms ?? Infinity));
    if (!ok) {
      const cercati = Array.from(new Set(houses.map((s) => s.label.split('·').pop()!.trim()))).join(' o ');
      return { rule: 'locali', reason: `${tipoLabel(locali)}: cerchi ${cercati}` };
    }
  }

  const price = rentOf(rec);
  // Il budget è al mese, per l'affitto: chi compra ha il tetto della ricerca.
  if (p.budget && !sale) {
    // Col budget tutto compreso decide lui, sulle spese vere quando l'annuncio le dice.
    const limit = budgetLimits(p.budget).hard;
    const c = price != null ? monthlyCost(price, speseOf(rec), p.budget) : null;
    if (c && c.affitto + (c.spese ?? 0) > limit) {
      const conto = c.spese != null ? `${c.affitto} € + ${c.spese} € di spese` : `${c.affitto} € di affitto`;
      return { rule: 'prezzo', reason: `${conto}, ≈ ${c.totale} € al mese con le utenze: oltre il budget di ${p.budget.totale} € anche con la tolleranza` };
    }
  } else {
    const cap = Math.max(...searches.map((s) => s.maxPrice));
    if (price != null && Number.isFinite(cap) && price > cap) {
      return { rule: 'prezzo', reason: `${price} €: oltre il tetto di ${cap} €` };
    }
  }

  const req = checkRequirements(rec, p.requisiti);
  if (req.violation) return { rule: 'requisito', reason: req.violation };

  const area = zonesFor(city, p)?.area?.polygon;
  if (area && area.length >= 3 && rec.geo) {
    if (preciseEnough(rec.geo) && !insidePolygon(rec.geo, area)) {
      const km = kmOutsidePolygon(rec.geo, area);
      // Fuori dal disegno ma vicino davvero (a piedi o coi mezzi, 06/12): resta, con l'avviso sulla scheda.
      // Fuori di poco (entro AREA_NEAR_KM, 10/12): resta col voto abbassato, vedi `applyRules`.
      if (km > AREA_NEAR_KM && !reachable(rec, p, city)) {
        return { rule: 'area', reason: `fuori dall'area disegnata sulla mappa, a ${km.toFixed(1).replace('.', ',')} km dal bordo` };
      }
    }
    // Solo il quartiere: impreciso, quindi si scarta soltanto se è lontano anche col margine.
    if (rec.geo.precision === 'zone') {
      const km = kmOutsidePolygon(rec.geo, area);
      if (km > ZONE_FAR_KM) {
        return { rule: 'area', reason: `quartiere a ${km.toFixed(1).replace('.', ',')} km dall'area disegnata` };
      }
    }
  }

  // Ultima: le regole sopra spiegano meglio. Qui restano commenti, richieste e mobili in vendita.
  const score = rec.ai?.score;
  const minimo = p.votoMinimo ?? LOW_SCORE;
  if (score != null && score < minimo) {
    const why = rec.ai?.verdict?.trim().replace(/[.\s]+$/, '') || "per l'AI non è una casa in affitto adatta";
    // Sotto LOW_SCORE non è nemmeno una casa adatta; fra LOW_SCORE e il minimo scelto è il tuo filtro.
    const calo = rec.ai?.penalty ? ` (${rec.ai.rawScore} −${rec.ai.penalty.points}: ${rec.ai.penalty.reason})` : '';
    const soglia = `${calo}${score >= LOW_SCORE ? `, sotto il tuo minimo di ${minimo}` : ''}`;
    return { rule: 'voto', reason: `voto ${score}${soglia}: ${why.charAt(0).toLowerCase()}${why.slice(1)}` };
  }

  // Dopo tutte: un trilocale o un trasloco senza prezzo si spiega meglio con la sua regola.
  if (missingFbPrice(rec)) {
    return { rule: 'info', reason: 'post Facebook senza prezzo: se ti interessa, chiedilo tu a chi ha scritto' };
  }

  return null;
}

/** Il motivo del conflitto da mostrare, corto: "solo studenti" più che una frase. */
function conflictReason(rec: StoredListing): string {
  const f = rec.fields;
  const m = f?.motivo_conflitto?.trim();
  if (m) return m;
  const v = f?.vincoli_inquilino?.filter(Boolean) ?? [];
  return v.length ? v.slice(0, 2).join(', ') : 'vincolo sull\'inquilino';
}

/**
 * Autore di un post di gruppo FB: il testo fra il prefisso `[gruppo · città]` e il «· 2 g» del
 * tempo (che a volte è attaccato al testo: «· 1 gAffitto»). Marketplace non lo scrive.
 */
export function fbAuthorOf(l: { source: string; desc?: string | null }): string | null {
  if (l.source !== 'fb-group') return null;
  const m = (l.desc ?? '').match(/^\[[^\]]*\]\s*([^·\n\]]{3,60}?)\s+·\s+(?:\d|post\b)/);
  return m ? m[1]!.trim().toLowerCase().replace(/\s+/g, ' ') : null;
}

const normWord = (s: string | null | undefined): string | null =>
  s?.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ')
    .replace(/^(la|il|lo|l|zona|quartiere|borgo) /, '').trim() || null;

/**
 * Lo stesso autore che ripubblica la stessa casa con parole diverse (succede nei gruppi: quattro
 * post in tre giorni, testi tutti diversi). La firma testuale di `mergeRepostedFb` non li vede,
 * quindi si riconoscono dopo l'AI: stesso autore + stessa tipologia + stessa zona.
 */
function repostKey(rec: StoredListing): string | null {
  const author = fbAuthorOf(rec.listing);
  const tipo = normWord(rec.fields?.tipologia);
  const zona = normWord(rec.fields?.zona);
  return author && tipo && zona ? `${author}|${tipo}|${zona}` : null;
}

const priceOf = (rec: StoredListing): number | null => rec.fields?.prezzo ?? rec.listing.price ?? null;
/** Prezzi diversi oltre il 10% = case diverse dello stesso autore (un'agenzia, un proprietario con due alloggi). */
const samePrice = (a: number | null, b: number | null) => a == null || b == null || Math.abs(a - b) <= 0.1 * Math.max(a, b);

const SOURCE_LABEL: Record<string, string> = {
  subito: 'Subito', immobiliare: 'Immobiliare', idealista: 'Idealista', bakeca: 'Bakeca', wikicasa: 'Wikicasa', casa: 'Casa.it', 'fb-group': 'Facebook', 'fb-marketplace': 'Marketplace', email: 'email',
};
const sourceLabel = (s: string): string => SOURCE_LABEL[s] ?? s;

/** Regole che dipendono da com'è la casa, non da dove o da chi la pubblica: valgono per tutte le sue copie. */
const HOUSE_RULES: ReadonlySet<string> = new Set(['requisito', 'voto', 'inquilino', 'tipo', 'stanza', 'locali']);

const REPOST_REASON ='doppione: lo stesso autore ha ripubblicato questa casa, resta il post con più dettagli';

/**
 * Applica le regole a tutto l'archivio. Pura sul profilo, muta i record: va chiamata dentro
 * `store.mutateAndSave` (o prima di un save della pipeline).
 */
export function applyRules(records: Iterable<StoredListing>, p: Profile, nowIso: string): RulesResult {
  const out: RulesResult = { dismissed: 0, restored: 0, ask: 0 };
  const threshold = p.askThreshold ?? DEFAULT_ASK_THRESHOLD;
  const list = [...records];
  const paid = paidServiceNames(list.map((r) => r.listing));

  // 0. Chi pubblica: il dato del portale e il testo dell'annuncio valgono più del parere dell'AI.
  //    Vale anche per le scelte manuali: è un'informazione, non uno stato.
  for (const rec of list) {
    if (rec.fields) rec.fields.contatto = contactOf(rec.listing, rec.fields.contatto, paid);
  }
  // Per chi compra: i confronti di zona vengono dalle case dell'archivio con posizione precisa e m².
  const comparables: Comparable[] = [];
  for (const rec of list) {
    const m2 = rec.fields?.m2 ?? rec.listing.sizeSqm ?? null;
    const prezzo = rentOf(rec);
    if (m2 && prezzo && rec.geo && preciseEnough(rec.geo)) comparables.push({ prezzo, m2, lat: rec.geo.lat, lng: rec.geo.lng, vendita: contrattoOf(rec) === 'vendita' });
  }
  // Il conto al mese col budget e la distanza dal disegno: informazioni per la scheda, rifatte a ogni giro.
  for (const rec of list) {
    const area = zonesFor(cityOf(rec, p), p)?.area?.polygon;
    const km = area && area.length >= 3 && rec.geo && preciseEnough(rec.geo) && !insidePolygon(rec.geo, area) ? kmOutsidePolygon(rec.geo, area) : 0;
    if (km > STREET_MARGIN_KM) rec.outsideKm = Math.round(km * 10) / 10;
    else delete rec.outsideKm;
    // Fuori di poco e non vicina coi mezzi o a piedi: in lista col voto abbassato (Diego, 10/12).
    // Il voto dell'AI resta in `rawScore`, così il calo non si somma a ogni giro e si toglie se
    // ridisegni l'area. Prima della regola del voto minimo: sotto il minimo va scartata.
    const near = km > STREET_MARGIN_KM && km <= AREA_NEAR_KM && !reachable(rec, p, cityOf(rec, p));
    if (rec.ai) {
      const raw = rec.ai.rawScore ?? rec.ai.score;
      if (near) {
        rec.ai.rawScore = raw;
        rec.ai.score = Math.max(0, raw - AREA_NEAR_PENALTY);
        rec.ai.penalty = { points: AREA_NEAR_PENALTY, reason: `fuori dall'area disegnata di ${km.toFixed(1).replace('.', ',')} km` };
      } else if (rec.ai.rawScore != null || rec.ai.penalty) {
        rec.ai.score = raw;
        delete rec.ai.rawScore;
        delete rec.ai.penalty;
      }
    }
    const sale = contrattoOf(rec) === 'vendita';
    const rent = p.budget && !sale ? rentOf(rec) : null;
    if (rent != null) rec.cost = monthlyCost(rent, speseOf(rec), p.budget!);
    else delete rec.cost;
    // Affitti: €/m² contro gli affitti vicini (1.16.0). Solo per la scheda, il voto non lo legge.
    const canone = sale ? null : rentOf(rec);
    const m2 = rec.fields?.m2 ?? rec.listing.sizeSqm ?? null;
    const here = rec.geo && preciseEnough(rec.geo) ? rec.geo : null;
    const perM2 = canone && m2 && here
      ? pricePerSqmVsZone({ prezzo: canone, m2 }, nearbyOf(here, comparables, false, haversineKm).filter((c) => !(c.lat === here.lat && c.lng === here.lng && c.prezzo === canone)), 1)
      : null;
    if (perM2) rec.perM2 = perM2;
    else delete rec.perM2;
    const prezzo = sale ? rentOf(rec) : null;
    if (prezzo) {
      const at = rec.geo && preciseEnough(rec.geo) ? rec.geo : null;
      rec.purchase = purchaseInfo(
        {
          prezzo,
          m2: rec.fields?.m2 ?? rec.listing.sizeSqm ?? null,
          rendita: rec.fields?.rendita_catastale,
          // Chi pubblica da privato vende da privato; un'agenzia può vendere per l'uno o per l'altro.
          venditore: rec.fields?.vendita_flags?.includes('da costruttore') ? 'impresa' : rec.listing.advertiser?.company === false || rec.fields?.contatto === 'privato' ? 'privato' : null,
          agenzia: rec.listing.advertiser?.company ?? rec.fields?.contatto === 'agenzia',
          condominio: speseMensili(speseOf(rec)),
        },
        p.mutuo ?? MUTUO,
        at ? { vendite: nearbyOf(at, comparables, true, haversineKm).filter((c) => !(c.lat === at.lat && c.lng === at.lng && c.prezzo === prezzo)), affitti: nearbyOf(at, comparables, false, haversineKm) } : null,
      );
    } else delete rec.purchase;
    const ask = checkRequirements(rec, p.requisiti).daChiedere;
    if (ask.length) rec.daChiedere = ask;
    else delete rec.daChiedere;
  }
  // Per i servizi a pagamento: la stessa casa, se qualcun altro l'ha pubblicata ed è in archivio.
  for (const rec of list) {
    const same = rec.fields?.contatto === 'servizio' ? sameHouseAs(rec, list, paid) : [];
    if (same.length) rec.sameHouse = same;
    else delete rec.sameHouse;
  }

  // 1. Le regole del profilo, record per record.
  const decided = new Map<StoredListing, { v: Violation | null; ask: { reason: string } | null }>();
  for (const rec of list) {
    // Aggiunto da te: mai nascosto, ma la regola che violerebbe resta scritta come avviso.
    if (rec.addedByUser) {
      const w = checkRules(rec, p, paid);
      if (w && w.rule !== 'voto') rec.warning = w.reason;
      else delete rec.warning;
    }
    // Uno stato scelto a mano (anche «nuovo», cioè riattivato) non si tocca mai.
    const managed = !rec.manualAt && (rec.status === 'new' || (rec.status === 'dismissed' && rec.auto != null));
    if (!managed) continue;

    let v = checkRules(rec, p, paid, Date.parse(nowIso));
    let ask: { reason: string } | null = null;
    // Annunci valutati prima della 1.9.1: motivo scritto ma esito perso dallo schema → conflitto.
    const conflict = rec.fields?.conflitto_inquilino ?? (rec.fields?.motivo_conflitto?.trim() ? 'si' : null);
    // Esclusione esplicita («solo studenti» e chi cerca lavora): scartato, con qualunque voto. Non ha
    // senso chiamare per chiedere (Diego, 09/12: prima con voto ≥ soglia restava «Da chiedere»).
    // Vincolo ambiguo («preferibilmente studenti») con un voto buono: «Da chiedere».
    if (!v && p.tenant && conflict === 'si') v = { rule: 'inquilino', reason: conflictReason(rec) };
    else if (!v && p.tenant && conflict === 'forse' && (rec.ai?.score ?? 0) >= threshold) ask = { reason: conflictReason(rec) };
    decided.set(rec, { v, ask });
  }

  // 2. Doppioni fra gli annunci che restano visibili: uno solo per autore + tipologia + zona.
  const groups = new Map<string, StoredListing[]>();
  for (const rec of list) {
    const d = decided.get(rec);
    // Anche chi è senza prezzo: se è la ripubblicazione di un post visibile, «doppione» col link dice di più.
    const visible = d ? !d.v || d.v.rule === 'info' : rec.status !== 'dismissed';
    const key = visible ? repostKey(rec) : null;
    if (key) groups.set(key, [...(groups.get(key) ?? []), rec]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // Tiene: una scelta dell'utente, poi chi ha il prezzo, poi il voto più alto, poi il più vecchio.
    group.sort((a, b) =>
      Number(decided.has(a)) - Number(decided.has(b)) // scelta manuale (non gestita) prima
      || Number(priceOf(b) != null) - Number(priceOf(a) != null)
      || (b.ai?.score ?? 0) - (a.ai?.score ?? 0)
      || a.firstSeen.localeCompare(b.firstSeen)
      || a.key.localeCompare(b.key));
    const [owner, ...rest] = group;
    const od = decided.get(owner!);
    if (od?.v) continue; // il tenuto stesso è nascosto (senza prezzo): ognuno resta col suo motivo
    for (const rec of rest) {
      const d = decided.get(rec);
      if (!d || !samePrice(priceOf(owner!), priceOf(rec))) continue;
      d.v = { rule: 'doppione', reason: REPOST_REASON };
      d.ask = null;
      if (rec.listing.url !== owner!.listing.url) {
        owner!.alsoIn = Array.from(new Set([...(owner!.alsoIn ?? []), rec.listing.url])).slice(0, 10);
      }
    }
  }

  // 2b. La stessa casa su portali diversi (di solito la stessa agenzia): resta un annuncio solo.
  const isVisible = (rec: StoredListing): boolean => {
    const d = decided.get(rec);
    return d ? !d.v : rec.status !== 'dismissed';
  };
  // Contano anche le copie già gestite a mano (scartata, preferita, contattata): se hai scartato la
  // casa su Subito, la stessa su Idealista non deve ricomparire fra i nuovi. E quelle scartate per
  // com'è la casa (seminterrato, voto, inquilino): la copia mai votata non torna in lista al posto
  // suo (09/12, Pagliani 19: seminterrato su Idealista, la copia Immobiliare ricompariva senza voto).
  const houseRule = (r: StoredListing): boolean => HOUSE_RULES.has(decided.get(r)?.v?.rule ?? '');
  const pool = list.filter((r) => isVisible(r) || !decided.has(r) || houseRule(r));
  // Gruppi per catena di coppie (portali diversi, o la stessa agenzia che ripubblica sullo stesso
  // portale), ma due annunci dello stesso portale stanno insieme solo se sono una ripubblicazione:
  // via De Canal 31 (09/12) su Immobiliare con due agenzie resta due schede. Le coppie della stessa
  // agenzia si legano per prime. Il 14/12 via Osasco 32 (due annunci su Idealista e due su Casa.it)
  // restava in lista due volte: il gruppo partiva dalla prima copia e lasciava fuori la quarta.
  const edges: [StoredListing, StoredListing, number][] = [];
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      const a = pool[i]!, b = pool[j]!;
      if (samePortalHouse(a, b) || sameAgencyRepost(a, b)) edges.push([a, b, sameAgency(a, b) ? 0 : 1]);
    }
  }
  edges.sort((x, y) => x[2] - y[2]);
  const groupOf = new Map<StoredListing, StoredListing[]>(pool.map((r) => [r, [r]]));
  for (const [a, b] of edges) {
    const ga = groupOf.get(a)!, gb = groupOf.get(b)!;
    if (ga === gb) continue;
    if (ga.some((x) => gb.some((y) => x.listing.source === y.listing.source && !sameAgencyRepost(x, y)))) continue;
    const merged = [...ga, ...gb];
    for (const r of merged) groupOf.set(r, merged);
  }
  for (const same of new Set(groupOf.values())) {
    if (same.length < 2) continue;
    // Tiene: una scelta dell'utente, poi il privato (niente provvigione), poi il voto più alto, poi il più vecchio.
    same.sort((a, b) =>
      Number(decided.has(a)) - Number(decided.has(b))
      || Number(a.fields?.contatto !== 'privato') - Number(b.fields?.contatto !== 'privato')
      || (b.ai?.score ?? 0) - (a.ai?.score ?? 0)
      || a.firstSeen.localeCompare(b.firstSeen)
      || a.key.localeCompare(b.key));
    const [owner, ...rest] = same;
    for (const r of rest) {
      const d = decided.get(r);
      if (!d) continue; // scelto a mano: resta com'è
      const dove = sourceLabel(owner!.listing.source);
      // Lo stato che avrà a fine giro, non quello di prima: l'owner scartato da una regola può
      // tornare visibile proprio ora (06/12: «l'hai già scartata su Immobiliare» con la copia in lista).
      const ownerVisible = isVisible(owner!);
      const ownerRule = decided.get(owner!)?.v;
      const gia = ownerVisible
        ? `è già in lista su ${dove}`
        : ownerRule && HOUSE_RULES.has(ownerRule.rule) ? `è già scartata su ${dove} (${ownerRule.reason})` : `l'hai già scartata su ${dove}`;
      // Stesso portale: è la stessa agenzia che ha ripubblicato l'annuncio (`sameAgencyRepost`).
      const what = r.listing.source === owner!.listing.source ? 'l\'agenzia ha ripubblicato la stessa casa:' : 'la stessa casa';
      d.v = { rule: 'doppione', reason: `doppione: ${what} ${gia} (stessi prezzo, locali e m², stesso indirizzo)` };
      d.ask = null;
      if (ownerVisible && !owner!.alsoIn?.includes(r.listing.url)) {
        owner!.alsoIn = Array.from(new Set([...(owner!.alsoIn ?? []), r.listing.url])).slice(0, 10);
        // Il testo della copia entra nel voto della casa tenuta (`forAi`): se è già letto per intero,
        // il voto si rifà ora; altrimenti lo segna la lettura della pagina, in una scansione.
        if (owner!.ai && (r.listing.detailRead || r.listing.source === 'subito')) owner!.textChanged = true;
      }
    }
  }

  // 3. Applica.
  for (const [rec, { v, ask }] of decided) {
    if (v) {
      if (rec.status === 'new') out.dismissed++;
      rec.status = 'dismissed';
      rec.auto = { rule: v.rule, reason: v.reason, at: rec.auto?.rule === v.rule ? rec.auto.at : nowIso };
      delete rec.askOwner;
    } else {
      if (rec.status === 'dismissed') {
        rec.status = 'new';
        out.restored++;
      }
      delete rec.auto;
      if (ask) {
        rec.askOwner = ask;
        out.ask++;
      } else delete rec.askOwner;
    }
  }
  return out;
}
