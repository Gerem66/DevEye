import { cellCipher, type CellKeys, type CryptoProvider } from '@deveye/types/crypto';
import type { ClientCipher } from '@deveye/types/sdk/client';

import type { KeyAgent } from './keyAgent';
import type { Keyring } from './ring';
import { settleAccountTier, type SettleConnection } from './settle';

/** L'étage de l'espace actif, ou celui du compte quel que soit l'espace affiché. */
export type CipherScope = 'workspace' | 'account';

export interface CipherSource {
    cipher(feature: string, scope: CipherScope): Promise<ClientCipher>;
    /** Sans rien demander : `null` quand il faudrait le mot de passe. */
    peek(feature: string, scope: CipherScope): Promise<ClientCipher | null>;
    /**
     * Le chiffre du compte d'une instance qui n'est pas l'active, pour sceller
     * ce qui arrive dans son espace personnel depuis ici. `unlock` ouvre
     * l'invite de cette instance quand l'onglet n'a pas ses clés.
     */
    accountOn(instanceId: number | null, feature: string, unlock: () => Promise<void>): Promise<ClientCipher>;
    /**
     * L'onglet vient de recevoir des clés : amène l'espace personnel sous la
     * clé courante sans attendre qu'un module le demande. Une clé en retrait
     * que le serveur garde ne lui reste ainsi que le temps de cette passe.
     */
    warm(): void;
}

export interface CipherDeps {
    provider: () => Promise<CryptoProvider>;
    agent: Pick<KeyAgent, 'keyring' | 'peek' | 'workspaceKeyring' | 'refresh' | 'held'>;
    activeInstance: () => number | null;
    /** L'espace actif : seul un espace partagé a des clés à lui. */
    activeWorkspace: () => { id: number; kind: 'personal' | 'shared' } | null;
    connectionFor: (instanceId: number | null) => SettleConnection | null;
    /**
     * Le compte a un code de récupération qui ne couvre pas encore ces clés :
     * ce qu'on scellerait dessous serait perdu avec un mot de passe oublié,
     * alors que l'étage d'où il vient s'en relève encore.
     */
    recoveryLags: (instanceId: number | null, ring: Keyring) => Promise<boolean>;
}

interface Outcome {
    settled: boolean;
    /** Le serveur garde encore une clé en retrait. */
    draining: boolean;
}

/**
 * Le chiffre de l'étage navigateur, tel qu'un module le reçoit : sous les clés
 * de l'espace partagé actif, que le serveur garde, ou sous celles du compte.
 * Avant de rendre celui du compte, ce navigateur finit d'amener son espace
 * personnel sous la clé courante : un module ne lit que des cellules qu'il
 * sait ouvrir. Il attend pour cela que le code de récupération du compte
 * couvre cette clé.
 */
export function createCipherSource(deps: CipherDeps): CipherSource {
    const running = new WeakMap<Keyring, Promise<Outcome>>();
    const known = new WeakMap<Keyring, Outcome>();

    function settle(instanceId: number | null, ring: Keyring): Promise<Outcome> {
        const done = known.get(ring);
        if (done) return Promise.resolve(done);
        let task = running.get(ring);
        if (!task) {
            task = (async (): Promise<Outcome> => {
                const conn = deps.connectionFor(instanceId);
                if (!conn) return { settled: false, draining: ring.draining };
                try {
                    if (await deps.recoveryLags(instanceId, ring)) return { settled: false, draining: ring.draining };
                    const { settled, dropped } = await settleAccountTier(await deps.provider(), conn, ring);
                    if (dropped > 0) void deps.agent.refresh(instanceId).catch(() => {});
                    return { settled, draining: ring.draining && dropped < ring.retiring.length };
                } catch {
                    // Une passe qui échoue ne ferme pas le coffre : elle reprendra à la demande suivante.
                    return { settled: false, draining: ring.draining };
                }
            })();
            running.set(ring, task);
            void task.then((outcome) => {
                running.delete(ring);
                if (outcome.settled) known.set(ring, outcome);
            });
        }
        return task;
    }

    function build(provider: CryptoProvider, feature: string, keys: CellKeys, zeroKnowledge: boolean): ClientCipher {
        const cells = cellCipher(provider, feature, keys);
        return { seal: cells.seal, open: cells.open, tryOpen: cells.tryOpen, zeroKnowledge };
    }

    async function sharedCipher(feature: string, scope: CipherScope): Promise<ClientCipher | null> {
        const workspace = deps.activeWorkspace();
        if (scope !== 'workspace' || workspace?.kind !== 'shared') return null;
        return build(await deps.provider(), feature, await deps.agent.workspaceKeyring(workspace.id), false);
    }

    return {
        async cipher(feature, scope) {
            const shared = await sharedCipher(feature, scope);
            if (shared) return shared;
            const instanceId = deps.activeInstance();
            const ring = await deps.agent.keyring();
            const outcome = await settle(instanceId, ring);
            return build(await deps.provider(), feature, ring, !ring.held && outcome.settled && !outcome.draining);
        },
        async peek(feature, scope) {
            const shared = await sharedCipher(feature, scope);
            if (shared) return shared;
            const ring = await deps.agent.peek();
            if (!ring) return null;
            const outcome = known.get(ring);
            return build(
                await deps.provider(),
                feature,
                ring,
                !ring.held && outcome?.settled === true && !outcome.draining
            );
        },
        async accountOn(instanceId, feature, unlock) {
            let ring = await deps.agent.peek(instanceId);
            if (!ring) {
                await unlock();
                ring = deps.agent.held(instanceId)?.ring ?? null;
            }
            if (!ring) throw new Error('Les clés de cette instance n’ont pas pu être ouvertes.');
            return build(await deps.provider(), feature, ring, false);
        },
        warm() {
            const instanceId = deps.activeInstance();
            const ring = deps.agent.held(instanceId)?.ring;
            if (ring) void settle(instanceId, ring);
        }
    };
}
