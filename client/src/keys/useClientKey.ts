import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { ClientCipher, ClientKeyStatus } from '@deveye/types/sdk/client';

import { useSecrecy } from '@/stores/secrecy';
import { getActiveInstanceId, getActiveWorkspaceKey, useWorkspaceState } from '@/stores/workspace';
import { keyAgent } from './agent';
import type { CipherScope, KeyLook } from './cipher';
import { clientCiphers } from './ciphers';

interface Seen {
    /** L'espace pour lequel cette réponse vaut : celle d'un autre ne se montre pas. */
    key: string | null;
    look: KeyLook | null;
    failed: boolean;
}

/**
 * Où en est l'onglet avec la clé d'une fonctionnalité, relu chaque fois que
 * la réponse a pu changer : des clés reçues ou lâchées, une session
 * verrouillée, un autre espace, une clé transmise par un membre. `failed` :
 * la lecture a échoué, l'écran qui suit le dira mieux que nous.
 */
export function useKeyLook(feature: string, scope: CipherScope): { look: KeyLook | null; failed: boolean } {
    const held = useSyncExternalStore(keyAgent.subscribe, () => keyAgent.held(getActiveInstanceId()));
    const { enabled, unlocked } = useSecrecy();
    useWorkspaceState();
    const key = getActiveWorkspaceKey();
    const [tick, setTick] = useState(0);
    const [seen, setSeen] = useState<Seen>({ key, look: null, failed: false });

    useEffect(() => clientCiphers.subscribe(() => setTick((n) => n + 1)), []);
    useEffect(() => {
        let live = true;
        clientCiphers.look(feature, scope).then(
            (look) => live && setSeen({ key, look, failed: false }),
            () => live && setSeen({ key, look: null, failed: true })
        );
        return () => {
            live = false;
        };
    }, [feature, scope, key, held, enabled, unlocked, tick]);

    return seen.key === key ? { look: seen.look, failed: seen.failed } : { look: null, failed: false };
}

/** Ce que `useClientKey` du SDK rend à un module. */
export function useClientKey(
    feature: string,
    scope: CipherScope = 'workspace'
): { status: ClientKeyStatus | null; cipher: ClientCipher | null; ensure: () => Promise<ClientCipher> } {
    const { look } = useKeyLook(feature, scope);
    const ensure = useCallback(() => clientCiphers.cipher(feature, scope), [feature, scope]);
    return { status: look?.status ?? null, cipher: look?.cipher ?? null, ensure };
}
