import type { CommandInput, CommandOutput } from '@deveye/types';
import {
    CryptoFailure,
    importHeldKey,
    newClientKey,
    openClientKey,
    type AesKey,
    type CryptoProvider
} from '@deveye/types/crypto';

/** Ce qu'il faut d'une socket pour tenir les clés du navigateur d'un compte, et celles d'un espace partagé. */
export interface KeyConnection {
    send<N extends 'clientKeys.mine' | 'clientKeys.create' | 'clientKeys.workspace'>(
        command: N,
        input: CommandInput<N>,
        opts?: { workspaceId?: number }
    ): Promise<CommandOutput<N>>;
}

/** Les clés d'un espace partagé, que le serveur garde pour ses membres. */
export interface WorkspaceKeyring {
    current: number;
    keys: ReadonlyMap<number, AesKey>;
}

/** Les clés de l'étage navigateur d'un espace partagé ; `null` pour un espace personnel, qui est sous celles de son compte. */
export async function loadWorkspaceKeyring(
    provider: CryptoProvider,
    conn: KeyConnection,
    workspaceId: number
): Promise<WorkspaceKeyring | null> {
    const { keys } = await conn.send('clientKeys.workspace', {}, { workspaceId });
    const current = keys.find((k) => k.state === 'current');
    if (!current) return null;
    const open = new Map<number, AesKey>();
    for (const key of keys) open.set(key.kid, await importHeldKey(provider, key.held));
    return { current: current.kid, keys: open };
}

/** Les clés du navigateur d'un compte, ouvertes dans cet onglet. */
export interface Keyring {
    userId: number;
    /** L'identifiant de la clé sous laquelle sceller. */
    current: number;
    /** Toute clé encore utile, par son identifiant : la courante, et celles en retrait. */
    keys: ReadonlyMap<number, AesKey>;
    /** Le serveur garde une copie de la clé courante : il saurait lire ce qu'elle scelle. */
    held: boolean;
    /** Une clé emballée n'a pas de copie sous le code de récupération : un mot de passe oublié la perdrait. */
    uncovered: boolean;
    /** Les clés en retrait : ce qu'elles scellent attend d'être rescellé sous la courante. */
    retiring: readonly number[];
    /** Le serveur garde une copie d'une clé en retrait : ce qu'elle scelle encore lui reste lisible. */
    draining: boolean;
}

/** La clé tirée du mot de passe n'ouvre pas les clés du compte : il a changé depuis, ou ce n'est pas le sien. */
export class StaleKekError extends Error {
    constructor() {
        super('La clé de ce navigateur n’ouvre plus les clés du compte.');
        this.name = 'StaleKekError';
    }
}

const refusedAs = (e: unknown, code: string): boolean => (e as { code?: unknown } | null)?.code === code;

async function opened(
    provider: CryptoProvider,
    ref: { userId: number; kid: number },
    kek: AesKey,
    wrapped: string
): Promise<AesKey> {
    try {
        return await openClientKey(provider, ref, kek, wrapped);
    } catch (e) {
        if (e instanceof CryptoFailure && e.reason === 'tampered') throw new StaleKekError();
        throw e;
    }
}

/**
 * Ouvre les clés du navigateur du compte derrière `conn`. `kek` est la clé
 * tirée de son mot de passe ; sans elle, seules les clés que le serveur garde
 * s'ouvrent, et le trousseau d'un compte chiffré par mot de passe revient
 * `null` : il faut le mot de passe.
 *
 * Un compte chiffré avant que ces clés existent n'en a aucune : l'appareil
 * tire la première ici. Un autre onglet a pu le faire au même instant (le
 * serveur répond `conflict`) : on relit, une fois.
 */
export async function loadKeyring(
    provider: CryptoProvider,
    conn: KeyConnection,
    kek: AesKey | null
): Promise<Keyring | null> {
    for (let attempt = 0; ; attempt += 1) {
        const { userId, keys } = await conn.send('clientKeys.mine', {});
        const wrapped = keys.filter((k) => k.wrapped !== null);
        if (wrapped.length > 0 && !kek) return null;

        const open = new Map<number, AesKey>();
        for (const key of keys) {
            if (key.held !== null) open.set(key.kid, await importHeldKey(provider, key.held));
            else if (key.wrapped !== null && kek) {
                open.set(key.kid, await opened(provider, { userId, kid: key.kid }, kek, key.wrapped));
            }
        }
        const current = keys.find((k) => k.state === 'current');
        if (current) {
            const retiring = keys.filter((k) => k.state === 'retiring');
            return {
                userId,
                current: current.kid,
                keys: open,
                held: current.held !== null,
                uncovered: wrapped.some((k) => !k.recoveryCopy),
                retiring: retiring.map((k) => k.kid),
                draining: retiring.some((k) => k.held !== null)
            };
        }
        if (!kek) return null;
        const kid = keys.reduce((max, k) => Math.max(max, k.kid), 0) + 1;
        const made = await newClientKey(provider, { userId, kid }, kek);
        try {
            await conn.send('clientKeys.create', { kid, wrapped: made.wrapped });
        } catch (e) {
            if (attempt > 0 || !refusedAs(e, 'conflict')) throw e;
        }
    }
}
