import { z } from 'zod';
import { isKnownCity } from '../config/cities.js';

/** Schemi di validazione per la config editabile dalla UI (PUT /api/config/*). */

/**
 * Una città dell'elenco. Prima era `z.enum(['torino','bari'])`: giusto sui valori, ma da
 * aggiornare a mano a ogni città aggiunta. Ora la verità sta in un posto solo.
 */
export const CitySchema = z
  .string()
  .min(1)
  .refine(isKnownCity, { error: 'città non riconosciuta: scegline una dall\'elenco' });

export const SearchProfileSchema = z.object({
  id: z.string().min(1),
  city: CitySchema,
  label: z.string().min(1),
  maxPrice: z.number().positive(),
  minRooms: z.number().int().positive().optional(),
  maxRooms: z.number().int().positive().optional(),
  tipo: z.enum(['monolocale', 'stanza', 'bilocale', 'trilocale', 'quattro', 'condivisa', 'qualsiasi']).optional(),
  contratto: z.enum(['affitto', 'vendita']).optional(),
});
export const SearchesSchema = z.array(SearchProfileSchema);

export const FbGroupSchema = z.object({
  name: z.string().min(1),
  url: z.string().url(),
  city: CitySchema,
});
export const FbMarketTargetSchema = z.object({
  name: z.string().min(1),
  url: z.string().url(),
});
export const FbConfigSchema = z.object({
  groups: z.array(FbGroupSchema),
  market: z.array(FbMarketTargetSchema),
});

export const NoteBodySchema = z.object({ text: z.string().max(2000) }).strict();
export const AddListingSchema = z.object({ url: z.string().min(8).max(2000) }).strict();
export const StatusSchema = z.enum(['new', 'favorite', 'dismissed', 'contacted']);
/** Motivo facoltativo di uno scarto a mano (1.12.0). */
export const ReasonSchema = z.string().max(300).optional().nullable();
export const RunBodySchema = z.object({
  channels: z.array(z.enum(['email', 'subito', 'immobiliare', 'idealista', 'bakeca', 'wikicasa', 'casa', 'facebook'])).min(1),
});
