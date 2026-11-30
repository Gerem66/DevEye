import { ws } from '@/api/ws';
import { cryptoProvider } from '@/crypto/provider';
import { getActiveInstanceId, getWorkspaceState, getWorkspacesHere } from '@/stores/workspace';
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
    }
});

// Chaque fois que l'onglet reçoit des clés, la passe de conversion part sans attendre un module.
keyAgent.subscribe(() => real.warm());

type Ciphers = Pick<CipherSource, 'cipher' | 'peek' | 'accountOn'>;

let source: Ciphers = real;

/** Les chiffres de l'étage navigateur de cet onglet : ce que `featureApi(...).clientCipher()` rend. */
export const clientCiphers: Ciphers = {
    cipher: (feature, scope) => source.cipher(feature, scope),
    peek: (feature, scope) => source.peek(feature, scope),
    accountOn: (instanceId, feature, unlock) => source.accountOn(instanceId, feature, unlock)
};

/** Le harnais des tests de composants n'a pas de vraie cryptographie : il pose la sienne, et la retire. */
export function replaceCipherSource(next: Ciphers): () => void {
    source = next;
    return () => {
        source = real;
    };
}
