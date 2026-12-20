import type { MemberIdentity } from '@deveye/types';
import { identityFingerprint, identityKeyFromBase64Url, type CryptoProvider } from '@deveye/types/crypto';

import { useResource } from '@/api/useResource';
import { ws } from '@/api/ws';
import { cryptoProvider } from '@/crypto/provider';

/**
 * L'empreinte de la clé de chaque membre qui en annonce une, par compte. Elle
 * se calcule ici, sur la clé publique reçue : c'est ce navigateur qui dit ce
 * qu'il a vu, pas le serveur. Une clé mal formée ne donne rien.
 */
export async function memberFingerprints(
    provider: CryptoProvider,
    members: readonly MemberIdentity[]
): Promise<Map<number, string>> {
    const fingerprints = new Map<number, string>();
    for (const member of members) {
        const key = identityKeyFromBase64Url(member.publicKey);
        if (key) fingerprints.set(member.userId, await identityFingerprint(provider, key));
    }
    return fingerprints;
}

const NONE: ReadonlyMap<number, string> = new Map();

async function read(): Promise<Map<number, string>> {
    const { members } = await ws.send('identity.members', {});
    return memberFingerprints(await cryptoProvider(), members);
}

/**
 * Les empreintes des membres de l'espace `workspaceId`, `null` pour un espace
 * qui n'a pas de membres à montrer. Vide tant que rien n'est lu, et quand la
 * lecture échoue : la liste des membres s'affiche sans elles.
 */
export function useMemberFingerprints(workspaceId: number | null): ReadonlyMap<number, string> {
    const { data } = useResource(
        'identity.members',
        () => (workspaceId === null ? Promise.resolve(new Map<number, string>()) : read()),
        'Les clés des membres n’ont pas pu être lues.',
        [workspaceId]
    );
    return data ?? NONE;
}
