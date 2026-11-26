import type { CommandInput, CommandOutput, SecrecyKdf } from '@deveye/types';
import { deriveSessionKey, fromBase64Url, toBase64Url, type Argon2id } from '@deveye/types/crypto';

import { cryptoProvider } from './provider';

type SessionKdf = Extract<SecrecyKdf, { scheme: 'session' }>;

/** Le worker d'Argon2id, chargé au premier déverrouillage : la page ne le porte pas avant. */
const inWorker: Argon2id = async (password, salt, params) =>
    (await import('./argon2')).argon2id(password, salt, params);

/**
 * La clé de session d'un compte, tirée de son mot de passe dans ce navigateur.
 * C'est elle qui part au déverrouillage : le mot de passe reste ici.
 */
export async function sessionKeyOf(password: string, kdf: SessionKdf, argon: Argon2id = inWorker): Promise<string> {
    const salt = fromBase64Url(kdf.salt);
    if (!salt) throw new Error('Le sel de ce compte est illisible.');
    const master = await argon(password, salt, {
        memoryKiB: kdf.memoryKiB,
        iterations: kdf.iterations,
        parallelism: kdf.parallelism,
        hashLength: 32
    });
    try {
        return toBase64Url(await deriveSessionKey(await cryptoProvider(), master));
    } finally {
        master.fill(0);
    }
}

/** Ce qu'il faut d'une socket pour déverrouiller : celle de l'instance active, ou d'une autre. */
export interface UnlockConnection {
    send<N extends 'secrecy.status' | 'secrecy.unlock'>(command: N, input: CommandInput<N>): Promise<CommandOutput<N>>;
}

/**
 * Déverrouille la session derrière `conn` avec ce mot de passe. Le statut du
 * compte dit comment : par la clé de session tirée ici, ou, pour un compte
 * d'avant elle, en envoyant le mot de passe une dernière fois. Un `conflict`
 * dit que la forme a changé entre la lecture et l'envoi (une autre session
 * vient de faire monter le compte) : on relit et on recommence, une fois.
 */
export async function unlockSession(
    conn: UnlockConnection,
    password: string,
    derive: typeof sessionKeyOf = sessionKeyOf
): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
        const { status } = await conn.send('secrecy.status', {});
        const input =
            status.kdf?.scheme === 'session' ? { sessionKey: await derive(password, status.kdf) } : { password };
        try {
            await conn.send('secrecy.unlock', input);
            return;
        } catch (e) {
            if (attempt > 0 || (e as { code?: unknown } | null)?.code !== 'conflict') throw e;
        }
    }
}

/**
 * Juste après une connexion : la session s'ouvre verrouillée, et le navigateur
 * la déverrouille avec le mot de passe qu'il vient de recevoir, sans seconde
 * saisie. Rien à faire pour un compte sans chiffrement par mot de passe, ni
 * pour celui qui redemande son mot de passe à chaque action. Rend vrai quand
 * la session est ouverte.
 */
export async function unlockAtLogin(
    conn: UnlockConnection,
    password: string,
    derive: typeof sessionKeyOf = sessionKeyOf
): Promise<boolean> {
    const { status } = await conn.send('secrecy.status', {});
    if (!status.enabled || status.reAuthInterval === 0) return false;
    if (!status.unlocked) await unlockSession(conn, password, derive);
    return true;
}
