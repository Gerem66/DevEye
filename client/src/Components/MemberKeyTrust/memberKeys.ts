import type { MemberIdentity } from '@deveye/types';
import { identityFingerprint, identityKeyFromBase64Url, type CryptoProvider } from '@deveye/types/crypto';

import { useResource } from '@/api/useResource';
import { ws } from '@/api/ws';
import { cryptoProvider } from '@/crypto/provider';

/** La clé de compte d'un membre, telle que le serveur l'annonce, et l'empreinte que ce navigateur en tire. */
export interface MemberKey {
    /** En base64url. */
    publicKey: string;
    fingerprint: string;
}

/**
 * La clé de chaque membre qui en annonce une, par compte. L'empreinte se
 * calcule ici, sur la clé publique reçue : c'est ce navigateur qui dit ce
 * qu'il a vu, pas le serveur. Une clé mal formée ne donne rien.
 */
export async function memberKeys(
    provider: CryptoProvider,
    members: readonly MemberIdentity[]
): Promise<Map<number, MemberKey>> {
    const keys = new Map<number, MemberKey>();
    for (const member of members) {
        const key = identityKeyFromBase64Url(member.publicKey);
        if (!key) continue;
        keys.set(member.userId, {
            publicKey: member.publicKey,
            fingerprint: await identityFingerprint(provider, key)
        });
    }
    return keys;
}

const NONE: ReadonlyMap<number, MemberKey> = new Map();

async function read(): Promise<Map<number, MemberKey>> {
    const { members } = await ws.send('identity.members', {});
    return memberKeys(await cryptoProvider(), members);
}

/**
 * Les clés des membres de l'espace `workspaceId`, `null` pour un espace qui
 * n'a pas de membres à montrer. Vide tant que rien n'est lu, et quand la
 * lecture échoue : les membres s'affichent sans elles.
 */
export function useMemberKeys(workspaceId: number | null): ReadonlyMap<number, MemberKey> {
    const { data } = useResource(
        'identity.members',
        () => (workspaceId === null ? Promise.resolve(new Map<number, MemberKey>()) : read()),
        'Les clés des membres n’ont pas pu être lues.',
        [workspaceId]
    );
    return data ?? NONE;
}
