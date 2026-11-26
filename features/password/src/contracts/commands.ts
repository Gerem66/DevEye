import { z } from 'zod';
import { sealedEntrySchema } from './domain';

/**
 * Commandes du coffre de mots de passe. Aucune ne porte une entrée en clair :
 * le navigateur scelle et ouvre, le serveur range.
 *
 * L'espace visé n'apparaît dans aucune entrée : il voyage sur l'enveloppe WS
 * (voir `protocol/envelope`) et le dispatcheur le résout avant le handler.
 */

const passwordId = z.number().int().positive();

/**
 * Les entrées de l'espace, scellées. `sealed: null` pour une entrée qui n'a
 * pas encore rejoint l'étage navigateur : l'hôte l'y amène au déverrouillage.
 */
export const passwordList = {
    command: 'password.list' as const,
    input: z.object({}),
    output: z.object({
        entries: z.array(z.object({ id: passwordId, sealed: sealedEntrySchema.nullable() }))
    })
};

/**
 * Compte les entrées de l'espace : un nombre de lignes, jamais gardé par le
 * verrou de la session, pour que la carte d'accueil affiche toujours un nombre.
 */
export const passwordCount = {
    command: 'password.count' as const,
    input: z.object({}),
    output: z.object({ count: z.number().int().nonnegative() })
};

export const passwordAdd = {
    command: 'password.add' as const,
    input: z.object({ sealed: sealedEntrySchema }),
    output: z.object({ passwordId })
};

export const passwordEdit = {
    command: 'password.edit' as const,
    input: z.object({ passwordId, sealed: sealedEntrySchema }),
    output: z.object({ passwordId })
};

export const passwordDelete = {
    command: 'password.delete' as const,
    input: z.object({ passwordId }),
    output: z.object({ passwordId })
};

export const passwordCommands = [passwordList, passwordCount, passwordAdd, passwordEdit, passwordDelete] as const;
