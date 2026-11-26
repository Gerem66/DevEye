import { useCallback, useState } from 'react';
import { useResource } from 'deveye-sdk-client';

import type { SavedSignature, StoredSignature } from '../contracts/signatures';
import { api } from './api';
import { addAsset, assetBytes } from './documents';
import type { SignatureData } from './elements';
import { openAll } from './signatureCells';

/**
 * Les signatures gardées sur le compte : la forme stockée porte l'image
 * elle-même (en base64), là où l'atelier ne tient qu'une référence à des
 * octets en mémoire.
 */

const CHUNK = 0x8000;

function toBase64(bytes: Uint8Array): string {
    let binary = '';
    for (let i = 0; i < bytes.length; i += CHUNK) {
        binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

/** Ce qu'on envoie garder ; `null` quand l'image n'est plus en mémoire. */
export function toStored(data: SignatureData): StoredSignature | null {
    if (data.kind !== 'image') return data;
    const bytes = assetBytes(data.assetId);
    if (!bytes) return null;
    return { kind: 'image', png: toBase64(bytes), width: data.width, height: data.height };
}

/** Une signature gardée, prête à être posée : son image rejoint les octets de l'atelier. */
export function fromStored(stored: StoredSignature): SignatureData {
    if (stored.kind !== 'image') return stored;
    return {
        kind: 'image',
        assetId: addAsset(fromBase64(stored.png), 'image/png'),
        width: stored.width,
        height: stored.height
    };
}

/** L'image d'une signature gardée, pour la montrer dans la liste. */
export const storedImageUrl = (stored: Extract<StoredSignature, { kind: 'image' }>): string =>
    `data:image/png;base64,${stored.png}`;

/** Ce que le compte garde, tel que cet onglet le tient. */
interface Loaded {
    /** `null` : le compte en garde, mais l'onglet n'a pas la clé qui les ouvre. */
    opened: SavedSignature[] | null;
    /** Combien le compte en garde, ouvertes ou non. */
    kept: number;
}

export interface SavedSignatures {
    /** Celles que l'onglet a ouvertes, `null` tant qu'il ne les a pas. */
    signatures: readonly SavedSignature[] | null;
    /** Combien le compte en garde : ce qui borne une nouvelle. */
    count: number;
    /** Le compte en garde, que seul son mot de passe ouvre ici. */
    locked: boolean;
    /** Demande le mot de passe et les ouvre. Lève si l'invite est refermée. */
    unlock(): Promise<void>;
    /** Une signature que l'atelier vient de sceller et de garder. */
    added(signature: SavedSignature): void;
    removed(id: number): void;
    error: ReturnType<typeof useResource>['error'];
}

/**
 * Les signatures gardées, sans jamais rien demander à l'ouverture de l'atelier :
 * l'onglet les ouvre s'il tient déjà ses clés, sinon elles attendent `unlock`.
 */
export function useSavedSignatures(): SavedSignatures {
    const { data, error } = useResource(
        'pdf.signatures',
        async (): Promise<Loaded> => {
            const { signatures } = await api.send('pdf.signatures', {});
            if (signatures.length === 0) return { opened: [], kept: 0 };
            const cipher = await api.peekClientCipher({ scope: 'account' });
            return { opened: cipher ? await openAll(cipher, signatures) : null, kept: signatures.length };
        },
        'Impossible de charger vos signatures gardées.'
    );
    // Ce qu'une saisie du mot de passe a ouvert, pour un onglet qui ne garde pas ses clés.
    const [byHand, setByHand] = useState<readonly SavedSignature[] | null>(null);
    const unlock = useCallback(async (): Promise<void> => {
        const cipher = await api.clientCipher({ scope: 'account' });
        const { signatures } = await api.send('pdf.signatures', {});
        setByHand(await openAll(cipher, signatures));
    }, []);
    const added = useCallback((signature: SavedSignature): void => {
        setByHand((cur) => (cur ? [signature, ...cur] : cur));
    }, []);
    const removed = useCallback((id: number): void => {
        setByHand((cur) => (cur ? cur.filter((s) => s.id !== id) : cur));
    }, []);

    const signatures = data ? (data.opened ?? byHand) : null;
    return {
        signatures,
        count: data?.kept ?? 0,
        locked: data !== null && data !== undefined && data.opened === null && byHand === null,
        unlock,
        added,
        removed,
        error
    };
}
