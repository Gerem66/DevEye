import { sealedCellSchema } from '@deveye/types';
import { z } from 'zod';

/**
 * Les signatures gardées sur le compte : ce que l'atelier PDF a dessiné,
 * écrit ou importé, pour le retrouver sur tous ses appareils. Le navigateur
 * scelle chacune dans une cellule de l'étage navigateur : le serveur la range,
 * sans voir ni le tracé ni l'image, et n'en sait que le rôle et la date.
 */

/** Combien un compte en garde au plus, signatures et paraphes confondus. */
export const SIGNATURES_MAX = 6;

/** Une image importée pèse 300 Ko au plus, une fois encodée en base64. */
export const SIGNATURE_IMAGE_MAX_CHARS = 400_000;
export const SIGNATURE_PATH_MAX_CHARS = 60_000;
export const SIGNATURE_TEXT_MAX = 80;

const dimension = z.number().positive().max(10_000);

export const storedSignatureSchema = z.discriminatedUnion('kind', [
    z.object({
        kind: z.literal('path'),
        path: z.string().min(1).max(SIGNATURE_PATH_MAX_CHARS),
        width: dimension,
        height: dimension,
        stroke: z.number().positive().max(20)
    }),
    z.object({ kind: z.literal('text'), text: z.string().trim().min(1).max(SIGNATURE_TEXT_MAX) }),
    z.object({
        kind: z.literal('image'),
        /** Un PNG, transparence comprise, en base64. */
        png: z.string().min(1).max(SIGNATURE_IMAGE_MAX_CHARS),
        width: z.number().int().positive().max(10_000),
        height: z.number().int().positive().max(10_000)
    })
]);
export type StoredSignature = z.infer<typeof storedSignatureSchema>;

export const signatureRoleSchema = z.enum(['signature', 'initials']);
export type SignatureRole = z.infer<typeof signatureRoleSchema>;

/** Le nom de la cellule d'une signature : ce que le client passe à `cipher.seal` et `cipher.open`. */
export const SIGNATURE_CELL = 'signature';

/** Une signature scellée : sa plus grande forme est une image de 400 000 caractères, plus l'enveloppe. */
export const sealedSignatureSchema = sealedCellSchema.max(600_000);

/**
 * Une signature telle que le serveur la rend. `sealed: null` : elle n'a pas
 * encore rejoint l'étage navigateur, l'hôte l'y amène au déverrouillage.
 */
export const keptSignatureSchema = z.object({
    id: z.number().int().positive(),
    role: signatureRoleSchema,
    sealed: sealedSignatureSchema.nullable(),
    createdAt: z.number().int().nonnegative()
});
export type KeptSignature = z.infer<typeof keptSignatureSchema>;

/** Une signature ouverte, telle que l'atelier la tient. */
export interface SavedSignature {
    id: number;
    role: SignatureRole;
    data: StoredSignature;
    createdAt: number;
}
