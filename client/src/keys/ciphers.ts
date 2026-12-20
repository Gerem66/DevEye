import type { LiveTopic } from '@deveye/types';

import { ws } from '@/api/ws';
import { cryptoProvider } from '@/crypto/provider';
import { moduleManifest } from '@/sdk/registry';
import { invalidate, invalidateTopic, onResourceChange } from '@/stores/invalidation';
import { getSecrecy } from '@/stores/secrecy';
import {
    getActiveInstanceId,
    getActiveWorkspaceKey,
    getWorkspaceState,
    getWorkspacesHere,
    onWorkspaceChange
} from '@/stores/workspace';
import { keyAgent } from './agent';
import { createCipherSource, type CipherSource } from './cipher';

const real = createCipherSource({
    provider: cryptoProvider,
    agent: keyAgent,
    activeInstance: getActiveInstanceId,
    activeWorkspace: () => {
        const id = getWorkspaceState().activeId;
        return getWorkspacesHere().find((w) => w.id === id) ?? null;
    },
    connectionFor: (instanceId) => ws.connectionFor(instanceId),
    recoveryLags: async (instanceId, ring) => {
        if (ring.held || !ring.uncovered) return false;
        const conn = ws.connectionFor(instanceId);
        if (!conn) return true;
        return (await conn.send('secrecy.status', {})).status.recovery !== null;
    },
    sealable: (feature) => moduleManifest(feature)?.clientTier?.memberKeys === true,
    passwordEncryption: () => getSecrecy().enabled,
    // L'auteur d'une écriture ne reçoit pas sa propre diffusion : ses vues ouvertes se relisent d'ici.
    changed: (feature) => {
        invalidate('memberKeys.status');
        if (feature !== null) invalidateTopic(feature as LiveTopic);
    }
});

// Chaque fois que l'onglet reçoit des clés, la passe de conversion part sans attendre un module.
keyAgent.subscribe(() => real.warm());
// Et les membres qui attendent une clé que ce compte détient la reçoivent.
keyAgent.onAdopt((instanceId, ring) => real.adopted(instanceId, ring));
onResourceChange('memberKeys.mine', () => real.workspaceChanged());

// Une diffusion a pu se perdre pendant la coupure.
ws.onStateChange((state) => {
    if (state === 'open') real.workspaceChanged();
});

let shown = getActiveWorkspaceKey();
onWorkspaceChange(() => {
    const key = getActiveWorkspaceKey();
    if (key === shown) return;
    shown = key;
    real.workspaceChanged();
});

type Ciphers = Pick<CipherSource, 'cipher' | 'peek' | 'look' | 'accountOn'>;

let source: Ciphers = real;

/** Les chiffres de l'étage navigateur de cet onglet : ce que `featureApi(...).clientCipher()` rend. */
export const clientCiphers: Ciphers & Pick<CipherSource, 'subscribe'> = {
    cipher: (feature, scope) => source.cipher(feature, scope),
    peek: (feature, scope) => source.peek(feature, scope),
    look: (feature, scope) => source.look(feature, scope),
    accountOn: (instanceId, feature, unlock) => source.accountOn(instanceId, feature, unlock),
    subscribe: (fn) => real.subscribe(fn)
};

/** Le harnais des tests de composants n'a pas de vraie cryptographie : il pose la sienne, et la retire. */
export function replaceCipherSource(next: Ciphers): () => void {
    source = next;
    return () => {
        source = real;
    };
}
