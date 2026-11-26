import type { ClientCipher } from '@deveye/types/sdk/client';

import {
    SIGNATURE_CELL,
    storedSignatureSchema,
    type KeptSignature,
    type SavedSignature,
    type StoredSignature
} from '../contracts/signatures';

/**
 * Les signatures du compte sont des cellules que ce navigateur scelle et
 * rouvre : le serveur les range sans les lire.
 */

type Opener = Pick<ClientCipher, 'tryOpen'>;

/** Une cellule rouverte en signature ; `null` quand ce navigateur ne l'ouvre pas, ou qu'elle porte autre chose. */
export async function openSignature(cipher: Opener, kept: KeptSignature): Promise<SavedSignature | null> {
    if (kept.sealed === null) return null;
    const plain = await cipher.tryOpen(kept.sealed, SIGNATURE_CELL);
    if (plain === null) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(plain);
    } catch {
        return null;
    }
    const data = storedSignatureSchema.safeParse(parsed);
    return data.success ? { id: kept.id, role: kept.role, data: data.data, createdAt: kept.createdAt } : null;
}

/** Le serveur ne juge plus ce qu'il range : la forme d'une signature se contrôle ici, avant de la sceller. */
export async function sealSignature(cipher: Pick<ClientCipher, 'seal'>, stored: StoredSignature): Promise<string> {
    return cipher.seal(JSON.stringify(storedSignatureSchema.parse(stored)), SIGNATURE_CELL);
}

export async function openAll(cipher: Opener, kept: readonly KeptSignature[]): Promise<SavedSignature[]> {
    const opened = await Promise.all(kept.map((k) => openSignature(cipher, k)));
    return opened.filter((s): s is SavedSignature => s !== null);
}
