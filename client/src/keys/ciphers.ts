import { isStaleKeyRefusal, type LiveTopic } from '@deveye/types';
import type { ClientCipher } from '@deveye/types/sdk/client';

import { ws } from '@/api/ws';
import { cryptoProvider } from '@/crypto/provider';
import { moduleManifest } from '@/sdk/registry';
import { invalidate, invalidateTopic, onResourceChange } from '@/stores/invalidation';
import { getSecrecy, onSecrecyLocked } from '@/stores/secrecy';
import {
    getActiveInstanceId,
    getActiveWorkspaceKey,
    getWorkspaceState,
    getWorkspacesHere,
    onWorkspaceChange
} from '@/stores/workspace';
import { coverRecovery, keyAgent, recoveryLags } from './agent';
import { createCipherSource, type CipherScope, type CipherSource } from './cipher';
import { createKeyBook } from './pins';

/** Ce que le compte retient des clés de compte des autres membres de ses espaces. */
export const keyBook = createKeyBook({
    provider: cryptoProvider,
    connectionFor: (instanceId) => ws.connectionFor(instanceId),
    activeInstance: getActiveInstanceId,
    keyring: () => keyAgent.keyring(),
    // La clé confirmée, le membre qui l'attendait reçoit ce que ce compte détient.
    confirmed: (instanceId, ring) => real.adopted(instanceId, ring)
});
onSecrecyLocked(() => keyBook.forget(getActiveInstanceId()));

const real = createCipherSource({
    provider: cryptoProvider,
    agent: keyAgent,
    activeInstance: getActiveInstanceId,
    activeWorkspace: () => {
        const id = getWorkspaceState().activeId;
        return getWorkspacesHere().find((w) => w.id === id) ?? null;
    },
    connectionFor: (instanceId) => ws.connectionFor(instanceId),
    recoveryLags,
    coverRecovery,
    sealable: (feature) => moduleManifest(feature)?.clientTier?.memberKeys === true,
    passwordEncryption: () => getSecrecy().enabled,
    admit: keyBook.admit,
    // L'auteur d'une écriture ne reçoit pas sa propre diffusion : ses vues ouvertes se relisent d'ici.
    changed: (feature) => {
        invalidate('memberKeys.status');
        if (feature !== null) invalidateTopic(feature as LiveTopic);
    },
    // Sans Web Locks (page servie en http), chaque onglet tente : le serveur n'accepte qu'une clé par rang.
    exclusive: async (name, run) => {
        if (typeof navigator === 'undefined' || !navigator.locks) return run();
        return await navigator.locks.request(`deveye:${name}`, { ifAvailable: true }, (lock) => (lock ? run() : null));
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

type Ciphers = Pick<CipherSource, 'cipher' | 'peek' | 'look' | 'accountOn'> & Partial<Pick<CipherSource, 'reread'>>;

let source: Ciphers = real;
let rereading: Promise<void> | null = null;

/** Les chiffres de l'étage navigateur de cet onglet : ce que `featureApi(...).clientCipher()` rend. */
export const clientCiphers: Required<Ciphers> & Pick<CipherSource, 'subscribe'> = {
    cipher: (feature, scope) => source.cipher(feature, scope),
    peek: (feature, scope) => source.peek(feature, scope),
    look: (feature, scope) => source.look(feature, scope),
    accountOn: (instanceId, feature, unlock) => source.accountOn(instanceId, feature, unlock),
    reread: () => {
        rereading ??= (source.reread?.() ?? Promise.resolve()).finally(() => {
            rereading = null;
        });
        return rereading;
    },
    subscribe: (fn) => real.subscribe(fn)
};

/**
 * Ce que `withClientKey` du SDK fait : `run` reçoit le chiffre d'une
 * fonctionnalité, et le reçoit une seconde fois, relu, quand le serveur a
 * refusé une cellule scellée sous une clé renouvelée entre-temps.
 */
export async function withClientKey<T>(
    feature: string,
    scope: CipherScope,
    run: (cipher: ClientCipher) => Promise<T>
): Promise<T> {
    try {
        return await run(await clientCiphers.cipher(feature, scope));
    } catch (e) {
        if (!isStaleKeyRefusal(e)) throw e;
        await clientCiphers.reread();
        return run(await clientCiphers.cipher(feature, scope));
    }
}

/**
 * Le serveur a refusé une cellule pour sa clé : l'onglet relit les siennes,
 * que le geste soit rejoué ou non. Refait, il trouve le chiffre du moment.
 */
export function rereadOnStaleKey(error: unknown): never {
    if (isStaleKeyRefusal(error)) void clientCiphers.reread();
    throw error;
}

/** Le harnais des tests de composants n'a pas de vraie cryptographie : il pose la sienne, et la retire. */
export function replaceCipherSource(next: Ciphers): () => void {
    source = next;
    return () => {
        source = real;
    };
}
