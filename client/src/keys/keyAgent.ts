import { toHex, type AesKey, type CryptoProvider } from '@deveye/types/crypto';

import {
    loadKeyring,
    loadWorkspaceKeyring,
    replaceIdentity,
    StaleKekError,
    type KeyConnection,
    type Keyring,
    type WorkspaceKeyring
} from './ring';

/** D'où l'onglet tient ses clés : du mot de passe saisi ici, d'un autre onglet, ou du serveur qui les garde. */
export type KeySource = 'password' | 'tab' | 'server';

/** Le canal entre onglets, réduit à ce que l'agent en fait. */
export interface HandOffChannel {
    postMessage(message: unknown): void;
    addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
}

export interface KeyAgentDeps {
    provider: () => Promise<CryptoProvider>;
    /** La socket d'une instance, `null` si elle est fermée. */
    connectionFor: (instanceId: number | null) => KeyConnection | null;
    activeInstance: () => number | null;
    /** Le compte de l'instance active redemande son mot de passe à chaque action : rien ne se garde. */
    singleUse: () => boolean;
    /** Ouvre l'invite du mot de passe. Elle remet les clés par `adopt` avant de se résoudre. */
    promptPassword: () => Promise<void>;
    channel: HandOffChannel | null;
    /** Le temps laissé à un autre onglet pour répondre. */
    handOffWaitMs?: number;
}

export interface KeyAgent {
    /** La clé tirée du mot de passe vient d'ouvrir cette instance : ouvre ses clés du navigateur et les garde. */
    adopt(instanceId: number | null, kek: AesKey, source?: Exclude<KeySource, 'server'>): Promise<Keyring>;
    /**
     * Les clés du navigateur du compte de l'instance active. Celles que le
     * serveur garde s'ouvrent sans rien demander ; sinon un autre onglet les
     * passe, ou l'invite redemande le mot de passe (et lève son annulation).
     */
    keyring(): Promise<Keyring>;
    /**
     * Les mêmes, sans jamais rien demander : `null` quand il faudrait le mot de
     * passe. Pour ce qui se relit sur le geste de quelqu'un d'autre. Avec
     * `instanceId`, celles du compte d'une autre instance que l'active.
     */
    peek(instanceId?: number | null): Promise<Keyring | null>;
    /** Les clés d'un espace partagé de l'instance active, que le serveur garde : rien à demander. */
    workspaceKeyring(workspaceId: number): Promise<WorkspaceKeyring>;
    /** Les clés des espaces partagés ont pu changer : la prochaine demande les relit. */
    rereadWorkspaces(): void;
    /**
     * Remplace la paire de clés du compte de l'instance active, que son mot de
     * passe n'ouvre plus, par une neuve. L'invite redemande le mot de passe à
     * l'onglet qui n'en tient pas la clé.
     */
    replaceIdentity(): Promise<Keyring>;
    /**
     * Redemande le mot de passe du compte de l'instance active, que l'onglet
     * tienne déjà ses clés ou non : pour ce qui exige sa preuve, qu'il ne garde
     * pas. Rend les clés que cette saisie a ouvertes.
     */
    reask(): Promise<Keyring>;
    /**
     * Relit les clés du compte avec ce que l'onglet tient déjà : après un geste
     * qui les a changées sur le serveur (un code de récupération posé, une clé
     * tirée ailleurs). Sans effet sur un onglet qui ne tient rien.
     */
    refresh(instanceId: number | null): Promise<void>;
    /** Lâche les clés d'une instance, ou de toutes. */
    forget(instanceId?: number | null): void;
    /** Ce que l'onglet tient pour cette instance, sans rien ouvrir. Le même objet tant que rien n'a changé. */
    held(instanceId: number | null): HeldKeys | null;
    subscribe(fn: () => void): () => void;
    /**
     * Prévenu chaque fois qu'un mot de passe, ou un autre onglet, vient
     * d'ouvrir les clés d'une instance, y compris quand l'onglet n'en garde
     * rien.
     */
    onAdopt(fn: (instanceId: number | null, ring: Keyring) => void): () => void;
}

export interface HeldKeys {
    ring: Keyring;
    source: KeySource;
}

interface Slot {
    held: HeldKeys;
    /** `null` quand le serveur garde les clés : il n'y a rien à passer à un autre onglet. */
    kek: AesKey | null;
}

interface Ask {
    ask: string;
    instanceId: number | null;
}
interface Give {
    give: string;
    kek: AesKey;
}

const isAsk = (m: unknown): m is Ask => typeof m === 'object' && m !== null && typeof (m as Ask).ask === 'string';
const isGive = (m: unknown): m is Give =>
    typeof m === 'object' && m !== null && typeof (m as Give).give === 'string' && typeof (m as Give).kek === 'object';

const HAND_OFF_WAIT_MS = 250;

/**
 * Les clés du navigateur, tenues en mémoire de l'onglet et nulle part ailleurs.
 * Recharger la page les perd : un autre onglet de la même session les repasse
 * par le canal du navigateur, sinon le mot de passe est redemandé. Une clé
 * reçue d'un autre onglet n'est gardée que si elle ouvre les clés du compte.
 */
export function createKeyAgent(deps: KeyAgentDeps): KeyAgent {
    const slots = new Map<number | null, Slot>();
    const shared = new Map<string, Promise<WorkspaceKeyring>>();
    const listeners = new Set<() => void>();
    const adopters = new Set<(instanceId: number | null, ring: Keyring) => void>();
    const asking = new Map<string, (kek: AesKey) => void>();
    /** « À chaque action » : les clés qu'une saisie vient d'ouvrir, pour la seule demande qui l'attendait. */
    let passing: { instanceId: number | null; ring: Keyring; kek: AesKey } | null = null;
    let opening: { instanceId: number | null; task: Promise<Keyring> } | null = null;

    const emit = (): void => {
        for (const fn of listeners) fn();
    };
    const connection = (instanceId: number | null): KeyConnection => {
        const conn = deps.connectionFor(instanceId);
        if (!conn) throw new Error('Cette instance est déconnectée.');
        return conn;
    };

    deps.channel?.addEventListener('message', ({ data }) => {
        if (isGive(data)) return asking.get(data.give)?.(data.kek);
        if (!isAsk(data)) return;
        const kek = slots.get(data.instanceId)?.kek;
        if (!kek) return;
        try {
            const give: Give = { give: data.ask, kek };
            deps.channel?.postMessage(give);
        } catch {
            // Ce navigateur ne passe pas une clé d'un onglet à l'autre : celui qui demande saisira son mot de passe.
        }
    });

    async function askSiblings(instanceId: number | null): Promise<AesKey | null> {
        const channel = deps.channel;
        if (!channel) return null;
        const id = toHex((await deps.provider()).randomBytes(8));
        return new Promise((resolve) => {
            const settle = (kek: AesKey | null): void => {
                clearTimeout(timer);
                asking.delete(id);
                resolve(kek);
            };
            const timer = setTimeout(() => settle(null), deps.handOffWaitMs ?? HAND_OFF_WAIT_MS);
            asking.set(id, settle);
            try {
                const ask: Ask = { ask: id, instanceId };
                channel.postMessage(ask);
            } catch {
                settle(null);
            }
        });
    }

    async function adopt(
        instanceId: number | null,
        kek: AesKey,
        source: Exclude<KeySource, 'server'> = 'password'
    ): Promise<Keyring> {
        const ring = await loadKeyring(await deps.provider(), connection(instanceId), kek);
        if (!ring) throw new StaleKekError();
        if (instanceId === deps.activeInstance() && deps.singleUse()) passing = { instanceId, ring, kek };
        else {
            slots.set(instanceId, { held: { ring, source }, kek });
            emit();
        }
        for (const fn of adopters) fn(instanceId, ring);
        return ring;
    }

    async function open(instanceId: number | null): Promise<Keyring> {
        const held = await loadKeyring(await deps.provider(), connection(instanceId), null);
        if (held) {
            slots.set(instanceId, { held: { ring: held, source: 'server' }, kek: null });
            emit();
            return held;
        }
        const handed = await askSiblings(instanceId);
        if (handed) {
            try {
                return await adopt(instanceId, handed, 'tab');
            } catch (e) {
                if (!(e instanceof StaleKekError)) throw e;
            } finally {
                passing = null;
            }
        }
        // Deux tours : le premier peut n'avoir attendu que le déverrouillage d'une connexion, qui a échoué.
        for (let turn = 0; turn < 2; turn += 1) {
            await deps.promptPassword();
            const ring = slots.get(instanceId)?.held.ring ?? (passing?.instanceId === instanceId ? passing.ring : null);
            passing = null;
            if (ring) return ring;
        }
        throw new Error('Les clés de ce navigateur n’ont pas pu être ouvertes.');
    }

    return {
        adopt,
        keyring() {
            const instanceId = deps.activeInstance();
            const slot = slots.get(instanceId);
            if (slot) return Promise.resolve(slot.held.ring);
            if (opening?.instanceId === instanceId) return opening.task;
            const task = open(instanceId).finally(() => {
                if (opening?.task === task) opening = null;
            });
            opening = { instanceId, task };
            return task;
        },
        async peek(wanted) {
            const instanceId = wanted === undefined ? deps.activeInstance() : wanted;
            const slot = slots.get(instanceId);
            if (slot) return slot.held.ring;
            const held = await loadKeyring(await deps.provider(), connection(instanceId), null);
            if (!held) return null;
            slots.set(instanceId, { held: { ring: held, source: 'server' }, kek: null });
            emit();
            return held;
        },
        workspaceKeyring(workspaceId) {
            const instanceId = deps.activeInstance();
            const id = `${instanceId}:${workspaceId}`;
            let task = shared.get(id);
            if (!task) {
                task = (async () => {
                    const ring = await loadWorkspaceKeyring(await deps.provider(), connection(instanceId), workspaceId);
                    if (!ring) throw new Error('Cet espace n’a pas de clés à lui.');
                    return ring;
                })();
                shared.set(id, task);
                task.catch(() => shared.delete(id));
            }
            return task;
        },
        rereadWorkspaces() {
            shared.clear();
        },
        async replaceIdentity() {
            const instanceId = deps.activeInstance();
            let slot = slots.get(instanceId);
            if (slot && slot.kek === null) throw new Error('Ce compte n’a pas de paire de clés à remplacer.');
            let own = slot?.kek ? { kek: slot.kek, userId: slot.held.ring.userId } : null;
            if (!own) {
                await deps.promptPassword();
                slot = slots.get(instanceId);
                if (slot?.kek) own = { kek: slot.kek, userId: slot.held.ring.userId };
                else if (passing?.instanceId === instanceId) own = { kek: passing.kek, userId: passing.ring.userId };
                passing = null;
            }
            if (!own) throw new Error('Les clés de ce navigateur n’ont pas pu être ouvertes.');
            const provider = await deps.provider();
            await replaceIdentity(provider, connection(instanceId), own.userId, own.kek);
            const ring = await loadKeyring(provider, connection(instanceId), own.kek);
            if (!ring) throw new StaleKekError();
            if (slot && slots.get(instanceId) === slot) {
                slots.set(instanceId, { held: { ring, source: slot.held.source }, kek: own.kek });
                emit();
            }
            for (const fn of adopters) fn(instanceId, ring);
            return ring;
        },
        async reask() {
            const instanceId = deps.activeInstance();
            await deps.promptPassword();
            const ring = slots.get(instanceId)?.held.ring ?? (passing?.instanceId === instanceId ? passing.ring : null);
            passing = null;
            if (!ring) throw new Error('Les clés de ce navigateur n’ont pas pu être ouvertes.');
            return ring;
        },
        async refresh(instanceId) {
            const slot = slots.get(instanceId);
            if (!slot) return;
            let ring: Keyring | null = null;
            try {
                ring = await loadKeyring(await deps.provider(), connection(instanceId), slot.kek);
            } catch (e) {
                if (!(e instanceof StaleKekError)) throw e;
            }
            // Lâché ou remplacé pendant la lecture : ce qui a été lu ne vaut plus.
            if (slots.get(instanceId) !== slot) return;
            if (ring) slots.set(instanceId, { held: { ring, source: slot.held.source }, kek: slot.kek });
            else slots.delete(instanceId);
            emit();
        },
        forget(instanceId) {
            if (instanceId === undefined) {
                slots.clear();
                shared.clear();
            } else slots.delete(instanceId);
            passing = null;
            emit();
        },
        held: (instanceId) => slots.get(instanceId)?.held ?? null,
        subscribe(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        onAdopt(fn) {
            adopters.add(fn);
            return () => adopters.delete(fn);
        }
    };
}
