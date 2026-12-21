import { fromHex, fromUtf8, sealedKid, toHex, utf8 } from '@deveye/types/crypto';
import type { ClientCipher, ClientKeyProtection, ClientKeyStatus } from '@deveye/types/sdk/client';

import { ClientKeyUnavailableError, type CipherSource } from '@/keys/cipher';

/**
 * L'étage navigateur des tests de composants, qui n'ont pas de vraie
 * cryptographie : des cellules à la forme des vraies, où le texte se relit.
 * Une cellule reste liée à sa fonctionnalité et à son nom, comme une vraie.
 */

/** Ce qui tient la place du nonce et du sceau, pour que la cellule ait la longueur d'une vraie. */
const FILLER = 'A'.repeat(38);

/**
 * Une cellule de papier, telle qu'un module la recevrait du serveur. Le texte y
 * est en hexadécimal : le `btoa` de jsdom refuse une suite d'octets.
 */
export function paperCell(feature: string, label: string, plain: string, kid = 1): string {
    return `S1.${kid}.${FILLER}${toHex(utf8(`${feature}/${label}\n${plain}`))}`;
}

/** Ce qu'une cellule de papier porte sous ce nom ; `null` pour tout le reste. */
export function readPaperCell(feature: string, label: string, blob: string): string | null {
    if (sealedKid(blob) === null) return null;
    const body = blob.slice(blob.lastIndexOf('.') + 1);
    const raw = body.startsWith(FILLER) ? fromHex(body.slice(FILLER.length)) : null;
    if (!raw) return null;
    const text = fromUtf8(raw);
    const head = `${feature}/${label}\n`;
    return text.startsWith(head) ? text.slice(head.length) : null;
}

export interface PaperCiphers {
    /** Ce que `cipher.protection` répond. */
    protection: ClientKeyProtection;
    /** `false` : l'onglet n'a pas les clés, un chiffre demandé sans invite revient `null`. */
    held: boolean;
    /** La clé attend un autre membre, ou ne peut pas être confiée à ce compte : aucun chiffre ne sort. */
    unavailable: Extract<ClientKeyStatus, { state: 'waiting' | 'blocked' }> | null;
    /** Combien de chiffres ont été demandés avec invite. */
    asked: number;
    /** Le rang de la clé sous laquelle l'onglet scelle. */
    kid: number;
    /** La clé a été renouvelée à ce rang sans que l'onglet le sache : il y passe en relisant ses clés. */
    renewedTo: number | null;
    /** Les rangs des clés perdues : ce que `cipher.isLost` reconnaît. */
    lost: number[];
}

export function paperCipherSource(
    state: PaperCiphers
): Pick<CipherSource, 'cipher' | 'peek' | 'look' | 'accountOn' | 'reread'> {
    const cipher = (feature: string): ClientCipher => {
        const kid = state.kid;
        const isLost = (blob: string): boolean => {
            const sealedUnder = sealedKid(blob);
            return sealedUnder !== null && state.lost.includes(sealedUnder);
        };
        const read = (blob: string, label: string): string | null =>
            isLost(blob) ? null : readPaperCell(feature, label, blob);
        return {
            seal: async (plain, label) => paperCell(feature, label, plain, kid),
            tryOpen: async (blob, label) => read(blob, label),
            async open(blob, label) {
                const plain = read(blob, label);
                if (plain === null) throw new Error('cellule de papier illisible');
                return plain;
            },
            isLost,
            protection: state.protection
        };
    };
    return {
        async cipher(feature) {
            state.asked += 1;
            if (state.unavailable) throw new ClientKeyUnavailableError(state.unavailable);
            return cipher(feature);
        },
        peek: async (feature) => (state.held && !state.unavailable ? cipher(feature) : null),
        async look(feature) {
            if (state.unavailable) return { status: state.unavailable, cipher: null };
            if (!state.held) return { status: { state: 'locked' }, cipher: null };
            return {
                status: { state: 'ready', protection: state.protection, kid: state.kid, rotating: false },
                cipher: cipher(feature)
            };
        },
        async accountOn(_instanceId, feature) {
            state.asked += 1;
            return cipher(feature);
        },
        async reread() {
            if (state.renewedTo === null) return;
            state.kid = state.renewedTo;
            state.renewedTo = null;
        }
    };
}
