import type { CommandInput, CommandOutput } from '@deveye/types';
import {
    CryptoFailure,
    identityFingerprint,
    importHeldKey,
    newClientKey,
    newIdentity,
    openClientKey,
    openIdentity,
    type AesKey,
    type CryptoProvider,
    type X25519KeyPair
} from '@deveye/types/crypto';

/** Ce qu'il faut d'une socket pour tenir les clés du navigateur d'un compte, sa paire de clés, et celles d'un espace partagé. */
export interface KeyConnection {
    send<
        N extends
            | 'clientKeys.mine'
            | 'clientKeys.create'
            | 'clientKeys.workspace'
            | 'identity.mine'
            | 'identity.create'
            | 'identity.replace'
    >(
        command: N,
        input: CommandInput<N>,
        opts?: { workspaceId?: number }
    ): Promise<CommandOutput<N>>;
}

/** Les clés d'un espace partagé, que le serveur garde pour ses membres. */
export interface WorkspaceKeyring {
    current: number;
    keys: ReadonlyMap<number, AesKey>;
    /** Les rangs des clés de fonctionnalité que l'espace a abandonnées : ce qu'elles scellaient ne s'ouvrira plus. */
    lost: ReadonlySet<number>;
}

/** Les clés de l'étage navigateur d'un espace partagé ; `null` pour un espace personnel, qui est sous celles de son compte. */
export async function loadWorkspaceKeyring(
    provider: CryptoProvider,
    conn: KeyConnection,
    workspaceId: number
): Promise<WorkspaceKeyring | null> {
    const { keys, lost } = await conn.send('clientKeys.workspace', {}, { workspaceId });
    const current = keys.find((k) => k.state === 'current');
    if (!current) return null;
    const open = new Map<number, AesKey>();
    for (const key of keys) open.set(key.kid, await importHeldKey(provider, key.held));
    return { current: current.kid, keys: open, lost: new Set(lost) };
}

/**
 * La paire de clés du compte, telle que cet onglet l'a relue sur la moitié
 * privée qu'il vient d'ouvrir : l'empreinte ne doit rien à la clé publique que
 * le serveur annonce.
 */
export interface KeyringIdentity {
    /** La clé publique, en base64url. */
    publicKey: string;
    fingerprint: string;
    /** Rouvre la paire le temps d'un geste. À l'appelant d'effacer la moitié privée dès qu'il a fini. */
    open(): Promise<X25519KeyPair>;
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
    /** Une clé emballée, ou la paire de clés, n'a pas de copie sous le code de récupération : un mot de passe oublié la perdrait. */
    uncovered: boolean;
    /**
     * La paire de clés du compte. `null` sans chiffrement par mot de passe, et
     * quand celle que le serveur rend ne s'ouvre pas ou n'est pas celle qu'il
     * annonce.
     */
    identity: KeyringIdentity | null;
    /** Le compte a une paire que son mot de passe n'ouvre pas : seule une paire neuve la remplace ({@link replaceIdentity}). */
    identityUnreadable: boolean;
    /** Les rangs des clés perdues avec un mot de passe oublié : ce qu'elles scellaient ne s'ouvrira plus. */
    lost: ReadonlySet<number>;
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
 * La paire de clés d'un compte chiffré par mot de passe, relue par la clé tirée
 * de ce mot de passe. Un compte chiffré avant que ces paires existent n'en a
 * pas : l'appareil la tire ici, sans copie sous un code de récupération qu'il
 * ne connaît pas. Une session que le serveur tient pour verrouillée ne peut
 * pas la poser : ce sera pour le prochain déverrouillage.
 */
async function ownIdentity(
    provider: CryptoProvider,
    conn: KeyConnection,
    userId: number,
    kek: AesKey
): Promise<(KeyringIdentity & { recoveryCopy: boolean }) | 'unreadable' | null> {
    for (let attempt = 0; ; attempt += 1) {
        const { identity } = await conn.send('identity.mine', {});
        if (identity) {
            try {
                const open = (): Promise<X25519KeyPair> =>
                    openIdentity(provider, userId, { kek, copy: 'password' }, identity);
                const pair = await open();
                pair.privateKey.fill(0);
                return {
                    publicKey: identity.publicKey,
                    fingerprint: await identityFingerprint(provider, pair.publicKey),
                    recoveryCopy: identity.recoveryCopy,
                    open
                };
            } catch (e) {
                if (e instanceof CryptoFailure && e.reason !== 'unsupported') return 'unreadable';
                throw e;
            }
        }
        try {
            await conn.send('identity.create', await newIdentity(provider, userId, kek));
        } catch (e) {
            if (refusedAs(e, 'locked')) return null;
            if (!refusedAs(e, 'conflict')) throw e;
            // Un autre onglet l'a tirée au même instant : on relit, une fois.
            if (attempt > 0) return null;
        }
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
 * serveur répond `conflict`) : on relit, une fois. Sa paire de clés suit le
 * même chemin ({@link ownIdentity}).
 */
export async function loadKeyring(
    provider: CryptoProvider,
    conn: KeyConnection,
    kek: AesKey | null
): Promise<Keyring | null> {
    for (let attempt = 0; ; attempt += 1) {
        const { userId, keys, lost } = await conn.send('clientKeys.mine', {});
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
            const own = kek && current.held === null ? await ownIdentity(provider, conn, userId, kek) : null;
            const identity = own === 'unreadable' ? null : own;
            return {
                userId,
                current: current.kid,
                keys: open,
                held: current.held !== null,
                uncovered: wrapped.some((k) => !k.recoveryCopy) || identity?.recoveryCopy === false,
                identity: identity && {
                    publicKey: identity.publicKey,
                    fingerprint: identity.fingerprint,
                    open: identity.open
                },
                identityUnreadable: own === 'unreadable',
                lost: new Set(lost),
                retiring: retiring.map((k) => k.kid),
                draining: retiring.some((k) => k.held !== null)
            };
        }
        if (!kek) return null;
        // Le rang d'une clé perdue ne se redonne pas.
        const kid = Math.max(0, ...keys.map((k) => k.kid), ...lost) + 1;
        const made = await newClientKey(provider, { userId, kid }, kek);
        try {
            await conn.send('clientKeys.create', { kid, wrapped: made.wrapped });
        } catch (e) {
            if (attempt > 0 || !refusedAs(e, 'conflict')) throw e;
        }
    }
}

/**
 * Tire une paire neuve à la place de celle que le mot de passe n'ouvre plus.
 * Ce qui était scellé pour l'ancienne ne s'ouvrira pas : les membres qui
 * détiennent les clés de ses espaces lui en refont un exemplaire, une fois sa
 * nouvelle clé confirmée.
 */
export async function replaceIdentity(
    provider: CryptoProvider,
    conn: KeyConnection,
    userId: number,
    kek: AesKey
): Promise<void> {
    await conn.send('identity.replace', await newIdentity(provider, userId, kek));
}
