import {
    cellCipher,
    CryptoFailure,
    type AesKey,
    type CellCipher,
    type CellKeys,
    type CryptoProvider
} from '@deveye/types/crypto';
import type { ClientCipher, ClientKeyProtection, ClientKeyStatus } from '@deveye/types/sdk/client';

import type { KeyAgent } from './keyAgent';
import {
    convertSealedFeature,
    distributeMemberKeys,
    openFeatureKeys,
    type MemberKeyConnection,
    type MemberKeyView
} from './memberKeys';
import type { Keyring } from './ring';
import { settleAccountTier, type SettleConnection } from './settle';

/** L'étage de l'espace actif, ou celui du compte quel que soit l'espace affiché. */
export type CipherScope = 'workspace' | 'account';

/** Où en est l'onglet avec la clé d'une fonctionnalité, et le chiffre qu'il tient déjà. */
export interface KeyLook {
    status: ClientKeyStatus;
    /** `null` tant que l'état n'est pas `ready`. */
    cipher: ClientCipher | null;
}

type Unavailable = Extract<ClientKeyStatus, { state: 'waiting' | 'blocked' }>;

/** Aucun geste de cet onglet n'ouvrira la clé : un membre doit la transmettre, ou le compte ne peut pas la recevoir. */
export class ClientKeyUnavailableError extends Error {
    readonly status: Unavailable;
    constructor(status: Unavailable) {
        super(
            status.state === 'waiting'
                ? 'La clé de ce contenu ne vous a pas encore été transmise.'
                : 'La clé de ce contenu ne peut pas être ouverte depuis ce compte.'
        );
        this.name = 'ClientKeyUnavailableError';
        this.status = status;
    }
}

export interface CipherSource {
    /** Lève {@link ClientKeyUnavailableError} quand la clé attend un autre membre, ou ne peut pas être confiée à ce compte. */
    cipher(feature: string, scope: CipherScope): Promise<ClientCipher>;
    /** Sans rien demander : `null` quand il faudrait le mot de passe, ou la clé d'un autre membre. */
    peek(feature: string, scope: CipherScope): Promise<ClientCipher | null>;
    /** Sans rien demander non plus, avec ce qui manque quand le chiffre n'est pas là. */
    look(feature: string, scope: CipherScope): Promise<KeyLook>;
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
    /**
     * Le mot de passe vient d'ouvrir la paire de clés du compte : l'onglet
     * transmet aux membres qui les attendent les clés qu'il détient.
     */
    adopted(instanceId: number | null, ring: Keyring): void;
    /**
     * Les membres, les rôles ou les clés de l'espace ont changé : ce que
     * l'onglet en savait ne vaut plus, et quelqu'un attend peut-être une clé.
     */
    workspaceChanged(): void;
    /** Prévenu chaque fois que ce que {@link CipherSource.look} répondrait a pu changer. */
    subscribe(fn: () => void): () => void;
}

export interface CipherDeps {
    provider: () => Promise<CryptoProvider>;
    agent: Pick<KeyAgent, 'keyring' | 'peek' | 'workspaceKeyring' | 'refresh' | 'held'>;
    activeInstance: () => number | null;
    /** L'espace actif : seul un espace partagé a des clés à lui. */
    activeWorkspace: () => { id: number; kind: 'personal' | 'shared' } | null;
    connectionFor: (instanceId: number | null) => (SettleConnection & MemberKeyConnection) | null;
    /**
     * Le compte a un code de récupération qui ne couvre pas encore ces clés :
     * ce qu'on scellerait dessous serait perdu avec un mot de passe oublié,
     * alors que l'étage d'où il vient s'en relève encore.
     */
    recoveryLags: (instanceId: number | null, ring: Keyring) => Promise<boolean>;
    /** La fonctionnalité peut être scellée de bout en bout dans un espace partagé : les autres n'ont rien à relire. */
    sealable: (feature: string) => boolean;
    /** Le compte de l'instance active est chiffré par mot de passe : son déverrouillage lui donne une paire de clés. */
    passwordEncryption: () => boolean;
    /**
     * Cet onglet vient de changer ce que le serveur tient des clés des
     * membres : une clé transmise (`null`), ou les cellules d'une
     * fonctionnalité rescellées. Les autres onglets l'apprennent du serveur.
     */
    changed?: (feature: string | null) => void;
}

interface Outcome {
    settled: boolean;
    /** Le serveur garde encore une clé en retrait. */
    draining: boolean;
}

const LOCKED: KeyLook = { status: { state: 'locked' }, cipher: null };
const blocked = (reason: Extract<ClientKeyStatus, { state: 'blocked' }>['reason']): KeyLook => ({
    status: { state: 'blocked', reason },
    cipher: null
});

/**
 * Le chiffre de l'étage navigateur, tel qu'un module le reçoit : sous les clés
 * de l'espace partagé actif, ou sous celles du compte.
 *
 * Avant de rendre celui du compte, ce navigateur finit d'amener son espace
 * personnel sous la clé courante : un module ne lit que des cellules qu'il
 * sait ouvrir. Il attend pour cela que le code de récupération du compte
 * couvre cette clé.
 *
 * Dans un espace partagé, le serveur garde la clé, sauf pour une
 * fonctionnalité scellée de bout en bout : sa clé est alors celle que ses
 * membres se transmettent, ouverte par la paire de clés du compte. Celles de
 * l'espace n'y servent plus qu'à relire ce qui attend d'être rescellé.
 */
export function createCipherSource(deps: CipherDeps): CipherSource {
    const running = new WeakMap<Keyring, Promise<Outcome>>();
    const known = new WeakMap<Keyring, Outcome>();
    const listeners = new Set<() => void>();
    const emit = (): void => {
        for (const fn of listeners) fn();
    };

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
                if (outcome.settled) {
                    known.set(ring, outcome);
                    emit();
                }
            });
        }
        return task;
    }

    function build(cells: CellCipher, protection: ClientKeyProtection): ClientCipher {
        return { seal: cells.seal, open: cells.open, tryOpen: cells.tryOpen, protection };
    }

    const ready = (cells: CellCipher, protection: ClientKeyProtection, rotating: boolean): KeyLook => ({
        status: { state: 'ready', protection, kid: cells.kid, rotating },
        cipher: build(cells, protection)
    });

    function accountLook(provider: CryptoProvider, feature: string, ring: Keyring, outcome?: Outcome): KeyLook {
        const quiet = outcome?.settled === true && !outcome.draining;
        const cells = cellCipher(provider, feature, ring);
        return ring.held ? ready(cells, 'escrowed', false) : ready(cells, quiet ? 'zeroKnowledge' : 'escrowed', !quiet);
    }

    // ── Les fonctionnalités scellées de bout en bout d'un espace partagé ──

    const views = new Map<string, Promise<MemberKeyView>>();
    const opened = new WeakMap<Keyring, Map<string, Promise<ReadonlyMap<number, AesKey>>>>();
    const converting = new Map<string, Promise<boolean>>();
    /** Ce qu'il restait à resceller à la dernière passe : la même quantité ne se retente pas. */
    const attempted = new Map<string, number>();
    let handing: Promise<void> = Promise.resolve();

    function viewOf(instanceId: number | null, workspaceId: number): Promise<MemberKeyView> {
        const id = `${instanceId}:${workspaceId}`;
        let task = views.get(id);
        if (!task) {
            const conn = deps.connectionFor(instanceId);
            if (!conn) return Promise.reject(new Error('Cette instance est déconnectée.'));
            const reading = conn.send('memberKeys.mine', {}, { workspaceId });
            task = reading;
            views.set(id, reading);
            reading.catch(() => {
                if (views.get(id) === reading) views.delete(id);
            });
        }
        return task;
    }

    function openedKeys(
        ring: Keyring,
        userId: number,
        workspaceId: number,
        entry: MemberKeyView['features'][number]
    ): Promise<ReadonlyMap<number, AesKey>> {
        let mine = opened.get(ring);
        if (!mine) opened.set(ring, (mine = new Map()));
        const id = `${workspaceId}:${entry.feature}:${entry.copies.map((c) => `${c.kid}=${c.sealed}`).join(',')}`;
        let task = mine.get(id);
        if (!task) {
            const opening = deps
                .provider()
                .then((provider) => openFeatureKeys(provider, ring, userId, workspaceId, entry));
            task = opening;
            mine.set(id, opening);
            const kept = mine;
            opening.catch(() => kept.delete(id));
        }
        return task;
    }

    /** Rescelle sous la clé des membres ce qui ne l'est pas encore. Vrai quand la passe est allée au bout. */
    function convert(
        instanceId: number | null,
        workspaceId: number,
        feature: string,
        stale: number,
        cells: CellCipher
    ): Promise<boolean> {
        const id = `${instanceId}:${workspaceId}:${feature}`;
        const pass = converting.get(id);
        if (pass) return pass;
        const conn = deps.connectionFor(instanceId);
        if (!conn || attempted.get(id) === stale) return Promise.resolve(false);
        attempted.set(id, stale);
        const task = convertSealedFeature(conn, workspaceId, feature, cells)
            .catch(() => false)
            .then((done) => {
                converting.delete(id);
                if (done) {
                    views.delete(`${instanceId}:${workspaceId}`);
                    emit();
                    deps.changed?.(feature);
                }
                return done;
            });
        converting.set(id, task);
        return task;
    }

    /**
     * Le chiffre d'une fonctionnalité scellée de bout en bout dans cet espace ;
     * `null` quand elle ne l'est pas. `ask` : l'invite du mot de passe peut
     * s'ouvrir, et ce qui attend d'être rescellé l'est avant de répondre.
     */
    async function sealedLook(
        feature: string,
        workspaceId: number,
        ask: boolean,
        again = true
    ): Promise<KeyLook | null> {
        if (!deps.sealable(feature)) return null;
        const instanceId = deps.activeInstance();
        const view = await viewOf(instanceId, workspaceId);
        const entry = view.features.find((f) => f.feature === feature);
        if (!entry) return null;

        if (!entry.copies.some((copy) => copy.kid === entry.current)) {
            if (entry.holders.length === 0) return blocked('lost');
            if (view.identity) {
                return { status: { state: 'waiting', since: entry.since, holders: entry.holders }, cipher: null };
            }
            if (!deps.passwordEncryption()) return blocked('passwordEncryption');
            // Le déverrouillage tire la paire de clés qui manque : après lui, le compte attend comme les autres.
            if (ask && again && !deps.agent.held(instanceId)) {
                await deps.agent.keyring();
                views.delete(`${instanceId}:${workspaceId}`);
                return sealedLook(feature, workspaceId, false, false);
            }
            return LOCKED;
        }

        const ring = ask ? await deps.agent.keyring() : (deps.agent.held(instanceId)?.ring ?? null);
        if (!ring) return LOCKED;
        if (!ring.identity) return blocked('lost');
        let keys: ReadonlyMap<number, AesKey>;
        try {
            keys = await openedKeys(ring, view.userId, workspaceId, entry);
        } catch (e) {
            if (e instanceof CryptoFailure && e.reason === 'unsupported') return blocked('unsupported');
            throw e;
        }
        if (!keys.has(entry.current)) return blocked('lost');

        const escrow = await deps.agent.workspaceKeyring(workspaceId);
        const cellKeys: CellKeys = { current: entry.current, keys: new Map([...escrow.keys, ...keys]) };
        const cells = cellCipher(await deps.provider(), feature, cellKeys);
        if (entry.stale > 0) {
            const pass = convert(instanceId, workspaceId, feature, entry.stale, cells);
            // Un module ne lit que des cellules qu'il sait ouvrir : celles restées sous un étage du serveur passent d'abord.
            if (ask && again && (await pass)) return sealedLook(feature, workspaceId, ask, false);
        }
        return ready(cells, entry.stale > 0 ? 'escrowed' : 'endToEnd', entry.stale > 0);
    }

    const sharedWorkspace = (scope: CipherScope): number | null => {
        const workspace = deps.activeWorkspace();
        return scope === 'workspace' && workspace?.kind === 'shared' ? workspace.id : null;
    };

    async function escrowed(feature: string, workspaceId: number): Promise<KeyLook> {
        const cells = cellCipher(await deps.provider(), feature, await deps.agent.workspaceKeyring(workspaceId));
        return ready(cells, 'escrowed', false);
    }

    async function look(feature: string, scope: CipherScope): Promise<KeyLook> {
        const shared = sharedWorkspace(scope);
        if (shared !== null) return (await sealedLook(feature, shared, false)) ?? escrowed(feature, shared);
        const ring = await deps.agent.peek();
        if (!ring) return LOCKED;
        return accountLook(await deps.provider(), feature, ring, known.get(ring));
    }

    function hand(instanceId: number | null, ring: Keyring): void {
        if (!ring.identity) return;
        handing = handing
            .then(async () => {
                const conn = deps.connectionFor(instanceId);
                if (!conn) return;
                if ((await distributeMemberKeys(await deps.provider(), conn, ring)) === 0) return;
                views.clear();
                emit();
                deps.changed?.(null);
            })
            // Une transmission qui échoue attend la prochaine occasion : un détenteur qui déverrouille, un espace qui change.
            .catch(() => {});
    }

    return {
        async cipher(feature, scope) {
            const shared = sharedWorkspace(scope);
            if (shared !== null) {
                const found = (await sealedLook(feature, shared, true)) ?? (await escrowed(feature, shared));
                if (found.cipher) return found.cipher;
                const { status } = found;
                if (status.state === 'waiting' || status.state === 'blocked') {
                    throw new ClientKeyUnavailableError(status);
                }
                throw new Error('Les clés de ce navigateur n’ont pas pu être ouvertes.');
            }
            const instanceId = deps.activeInstance();
            const ring = await deps.agent.keyring();
            const outcome = await settle(instanceId, ring);
            const { cipher } = accountLook(await deps.provider(), feature, ring, outcome);
            if (!cipher) throw new Error('Les clés de ce navigateur n’ont pas pu être ouvertes.');
            return cipher;
        },
        peek: async (feature, scope) => (await look(feature, scope)).cipher,
        look,
        async accountOn(instanceId, feature, unlock) {
            let ring = await deps.agent.peek(instanceId);
            if (!ring) {
                await unlock();
                ring = deps.agent.held(instanceId)?.ring ?? null;
            }
            if (!ring) throw new Error('Les clés de cette instance n’ont pas pu être ouvertes.');
            return build(cellCipher(await deps.provider(), feature, ring), 'escrowed');
        },
        warm() {
            const instanceId = deps.activeInstance();
            const ring = deps.agent.held(instanceId)?.ring;
            if (ring) void settle(instanceId, ring);
        },
        adopted: hand,
        workspaceChanged() {
            views.clear();
            emit();
            const instanceId = deps.activeInstance();
            const ring = deps.agent.held(instanceId)?.ring;
            if (ring) hand(instanceId, ring);
        },
        subscribe(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        }
    };
}
