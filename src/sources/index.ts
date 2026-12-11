import type { Source } from '../core/types.js';
import { subito } from './subito.js';
import { immobiliare } from './immobiliare.js';
import { idealista } from './idealista.js';
import { bakeca } from './bakeca.js';
import { wikicasa } from './wikicasa.js';
import { casa } from './casa.js';

// Portali attivi. Subito e Immobiliare via __NEXT_DATA__; Idealista via DOM (article.item);
// Bakeca e Wikicasa via ld+json; Casa.it via __INITIAL_STATE__ (1.16.0, scelti da Diego l'11/12
// dopo l'analisi di Flatsearch: Bakeca ha privati che altrove non ci sono).
export const sources: Source[] = [subito, immobiliare, idealista, bakeca, wikicasa, casa];
