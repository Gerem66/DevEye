import type { CommandInput, CommandOutput } from '@deveye/types';
import {
    admitKeys,
    CryptoFailure,
    keyStanding,
    openPins,
    pinKey,
    pinsKey,
    sealPins,
    type AesKey,
    type CryptoProvider,
    type KeyPins
} from '@deveye/types/crypto';

import type { Keyring } from './ring';

/** Ce qu'il faut d'une socket pour lire et ranger ce qu'un compte retient des clés des autres. */
export interface PinsConnection {
    send<N extends 'identity.mine' | 'identity.pinsSet'>(command: N, input: CommandInput<N>): Promise<CommandOutput<N>>;
}

/** Un membre tel que le serveur l'annonce : sa clé publique en base64url. */
interface NamedKey {
    userId: number;
    publicKey: string;
}

/**
 * Ce qu'un compte retient des clés de compte des autres : la clé vue pour
 * chacun, et s'il l'a comparée avec lui. Le serveur range la liste, scellée
 * par la paire de clés du compte ; elle ne se lit qu'une fois le mot de passe
 * donné.
 */
export interface KeyBook {
    /**
     * Trie ceux pour qui l'onglet s'apprête à sceller, et rend ceux qu'il
     * sert : leur clé est celle que le compte retenait, ou la première qu'il
     * voit pour eux, retenue ici. Un membre dont la clé a changé n'y est pas
     * tant que {@link KeyBook.confirm} ne l'a pas dit.
     */
    admit<T extends NamedKey>(instanceId: number | null, ring: Keyring, members: readonly T[]): Promise<T[]>;
    /**
     * Ce que le compte de l'instance active retient, tel que l'onglet l'a lu
     * en dernier ; `null` tant qu'il ne l'a pas lu. Le même objet tant que
     * rien n'a changé.
     */
    pins(): KeyPins | null;
    /**
     * Le compte tient cette clé pour celle de ce membre, après l'avoir
     * comparée avec lui hors de DevEye. Demande le mot de passe au besoin.
     */
    confirm(userId: number, publicKey: string): Promise<void>;
    /** La session d'une instance s'est verrouillée : l'onglet oublie ce qu'il en avait lu. */
    forget(instanceId: number | null): void;
    subscribe(fn: () => void): () => void;
}

export interface KeyBookDeps {
    provider: () => Promise<CryptoProvider>;
    connectionFor: (instanceId: number | null) => PinsConnection | null;
    activeInstance: () => number | null;
    /** Les clés du compte de l'instance active, l'invite du mot de passe ouverte au besoin. */
    keyring: () => Promise<Keyring>;
    /** Une clé vient d'être confirmée : ce que l'onglet retenait pour ce membre peut partir. */
    confirmed?: (instanceId: number | null, ring: Keyring) => void;
}

interface Seen {
    pins: KeyPins;
    revision: number;
}

const refusedAs = (e: unknown, code: string): boolean => (e as { code?: unknown } | null)?.code === code;

/** Combien de fois refaire une écriture qu'un autre appareil du compte a devancée. */
const WRITE_TURNS = 3;

export function createKeyBook(deps: KeyBookDeps): KeyBook {
    const keys = new WeakMap<Keyring, Promise<AesKey>>();
    const seen = new Map<number | null, Seen>();
    const listeners = new Set<() => void>();
    const emit = (): void => {
        for (const fn of listeners) fn();
    };

    function keyOf(ring: Keyring): Promise<AesKey> | null {
        const identity = ring.identity;
        if (!identity) return null;
        let task = keys.get(ring);
        if (!task) {
            const drawing = (async (): Promise<AesKey> => {
                const pair = await identity.open();
                try {
                    return await pinsKey(await deps.provider(), pair.privateKey);
                } finally {
                    pair.privateKey.fill(0);
                }
            })();
            task = drawing;
            keys.set(ring, drawing);
            drawing.catch(() => keys.delete(ring));
        }
        return task;
    }

    function keep(instanceId: number | null, next: Seen): Seen {
        const before = seen.get(instanceId);
        const same =
            before !== undefined &&
            before.revision === next.revision &&
            before.pins.size === next.pins.size &&
            [...next.pins].every(([userId, pin]) => {
                const old = before.pins.get(userId);
                return old?.publicKey === pin.publicKey && old.verified === pin.verified;
            });
        if (same) return before;
        seen.set(instanceId, next);
        emit();
        return next;
    }

    async function load(instanceId: number | null, ring: Keyring): Promise<Seen | null> {
        const conn = deps.connectionFor(instanceId);
        const key = keyOf(ring);
        if (!conn || !key) return null;
        const { pins } = await conn.send('identity.mine', {});
        let open: KeyPins = new Map();
        if (pins.sealed !== null) {
            try {
                open = await openPins(await deps.provider(), ring.userId, await key, pins.sealed);
            } catch (e) {
                // Une liste qui ne s'ouvre pas repart de rien : chaque clé sera vue comme pour la première fois.
                if (!(e instanceof CryptoFailure) || e.reason === 'unsupported') throw e;
            }
        }
        return keep(instanceId, { pins: open, revision: pins.revision });
    }

    /**
     * Applique `change` à la liste relue, et la range quand il rend autre
     * chose que `null`. Un autre appareil du compte a pu l'écrire depuis la
     * lecture : on relit et on refait.
     */
    async function write(
        instanceId: number | null,
        ring: Keyring,
        change: (pins: KeyPins) => KeyPins | null
    ): Promise<Seen | null> {
        const conn = deps.connectionFor(instanceId);
        const key = keyOf(ring);
        if (!conn || !key) return null;
        for (let turn = 1; ; turn += 1) {
            const read = await load(instanceId, ring);
            if (!read) return null;
            const next = change(read.pins);
            if (!next) return read;
            try {
                const { revision } = await conn.send('identity.pinsSet', {
                    sealed: await sealPins(await deps.provider(), ring.userId, await key, next),
                    revision: read.revision
                });
                return keep(instanceId, { pins: next, revision });
            } catch (e) {
                if (turn >= WRITE_TURNS || !refusedAs(e, 'conflict')) throw e;
            }
        }
    }

    return {
        async admit(instanceId, ring, members) {
            let before: KeyPins = new Map();
            try {
                const stored = await write(instanceId, ring, (pins) => {
                    before = pins;
                    const sorted = admitKeys(pins, members);
                    return sorted.added > 0 ? sorted.pins : null;
                });
                return stored ? admitKeys(stored.pins, members).admitted : [];
            } catch {
                // La liste n'a pas pu être rangée : seuls ceux qu'elle retenait déjà sont servis.
                return members.filter((member) => {
                    const standing = keyStanding(before, member.userId, member.publicKey);
                    return standing === 'known' || standing === 'verified';
                });
            }
        },
        pins: () => seen.get(deps.activeInstance())?.pins ?? null,
        async confirm(userId, publicKey) {
            const instanceId = deps.activeInstance();
            const ring = await deps.keyring();
            const stored = await write(instanceId, ring, (pins) => pinKey(pins, userId, publicKey, true));
            if (!stored) throw new Error('La clé de votre compte n’a pas pu être lue.');
            deps.confirmed?.(instanceId, ring);
        },
        forget(instanceId) {
            if (seen.delete(instanceId)) emit();
        },
        subscribe(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        }
    };
}
