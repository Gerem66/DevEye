import { sealedCellSchema } from '@deveye/types';
import { z } from 'zod';

export const passwordStatusSchema = z.enum(['active', 'inactive', 'none']);
export type PasswordStatus = z.infer<typeof passwordStatusSchema>;

/**
 * Ce qu'une entrée contient. Le navigateur la scelle en entier dans une seule
 * cellule de l'étage navigateur : le serveur range cette cellule sans l'ouvrir,
 * et ne sait d'une entrée que son rang, son espace et sa date.
 */
export const passwordPayloadSchema = z.object({
    category: z.string(),
    service: z.string(),
    email: z.string(),
    password: z.string(),
    status: passwordStatusSchema
});
export type PasswordPayload = z.infer<typeof passwordPayloadSchema>;

/** Une entrée ouverte, telle que l'écran la tient. */
export type PasswordEntry = PasswordPayload & { id: number };

/** Le nom de la cellule d'une entrée : ce que le client passe à `cipher.seal` et `cipher.open`. */
export const ENTRY_CELL = 'entry';

/** Une entrée scellée. La colonne qui la range est un `TEXT`. */
export const sealedEntrySchema = sealedCellSchema.max(60_000);

export interface PasswordRow {
    id: number;
    user_id: number;
    workspace_id: number;
    content: string;
    date: number;
}
