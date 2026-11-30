import { fromHex, fromUtf8, sealedKid, toHex, utf8 } from '@deveye/types/crypto';
import type { ClientCipher } from '@deveye/types/sdk/client';

import type { CipherSource } from '@/keys/cipher';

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
    /** Ce que `cipher.zeroKnowledge` répond. */
    zeroKnowledge: boolean;
    /** `false` : l'onglet n'a pas les clés, un chiffre demandé sans invite revient `null`. */
    held: boolean;
    /** Combien de chiffres ont été demandés avec invite. */
    asked: number;
}

export function paperCipherSource(state: PaperCiphers): Pick<CipherSource, 'cipher' | 'peek' | 'accountOn'> {
    const cipher = (feature: string): ClientCipher => ({
        seal: async (plain, label) => paperCell(feature, label, plain),
        tryOpen: async (blob, label) => readPaperCell(feature, label, blob),
        async open(blob, label) {
            const plain = readPaperCell(feature, label, blob);
            if (plain === null) throw new Error('cellule de papier illisible');
            return plain;
        },
        zeroKnowledge: state.zeroKnowledge
    });
    return {
        async cipher(feature) {
            state.asked += 1;
            return cipher(feature);
        },
        peek: async (feature) => (state.held ? cipher(feature) : null),
        async accountOn(_instanceId, feature) {
            state.asked += 1;
            return cipher(feature);
        }
    };
}
