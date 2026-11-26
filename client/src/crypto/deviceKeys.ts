import type { CommandInput, CommandOutput } from '@deveye/types';
import { authKey, secretKeys, type Argon2id, type KdfSpec, type SecretKeys } from '@deveye/types/crypto';

import { cryptoProvider } from './provider';

/** Le worker d'Argon2id, chargé au premier calcul : la page ne le porte pas avant. */
const inWorker: Argon2id = async (secret, salt, params) => (await import('./argon2')).argon2id(secret, salt, params);

/**
 * Les deux clés qu'un secret du compte (son mot de passe, son code de
 * récupération) donne à ce navigateur : la clé de session, qui part au serveur,
 * et celle qui emballe les clés du navigateur, qui reste ici. Le secret
 * lui-même ne va pas plus loin.
 */
export async function deviceKeysOf(secret: string, kdf: KdfSpec, argon: Argon2id = inWorker): Promise<SecretKeys> {
    return secretKeys(await cryptoProvider(), argon, secret, kdf);
}

export type DeriveKeys = (secret: string, kdf: KdfSpec) => Promise<SecretKeys>;

/**
 * La clé de connexion que ce navigateur tire d'un mot de passe, sous ce que
 * l'instance annonce (`GET /api/auth/params`). C'est elle qui prouve le mot de
 * passe au serveur : lui ne part pas.
 */
export async function deviceAuthKey(password: string, kdf: KdfSpec, argon: Argon2id = inWorker): Promise<string> {
    return authKey(await cryptoProvider(), argon, password, kdf);
}

/** Ce qu'il faut d'une socket pour déverrouiller : celle de l'instance active, ou d'une autre. */
export interface UnlockConnection {
    send<N extends 'secrecy.status' | 'secrecy.unlock'>(command: N, input: CommandInput<N>): Promise<CommandOutput<N>>;
}

const refusedAs = (e: unknown, code: string): boolean => (e as { code?: unknown } | null)?.code === code;

/**
 * Déverrouille la session derrière `conn` avec ce mot de passe, et rend les
 * clés que le navigateur en a tirées ; `null` pour un compte sans chiffrement
 * par mot de passe. Un compte d'avant la clé de session envoie son mot de passe
 * une dernière fois : le serveur le fait monter, et le tour suivant tire les
 * clés. Un `conflict` dit que la forme a changé entre la lecture et l'envoi (une
 * autre session vient de faire monter le compte) : on relit, une fois.
 */
export async function unlockSession(
    conn: UnlockConnection,
    password: string,
    derive: DeriveKeys = deviceKeysOf
): Promise<SecretKeys | null> {
    let reread = false;
    let upgraded = false;
    for (;;) {
        const { status } = await conn.send('secrecy.status', {});
        if (!status.enabled || !status.kdf) return null;
        try {
            if (status.kdf.scheme === 'session') {
                const keys = await derive(password, status.kdf);
                await conn.send('secrecy.unlock', { sessionKey: keys.sessionKey });
                return keys;
            }
            if (upgraded) throw new Error('Ce compte n’a pas pu passer au déverrouillage par clé de session.');
            await conn.send('secrecy.unlock', { password });
            upgraded = true;
        } catch (e) {
            if (reread || !refusedAs(e, 'conflict')) throw e;
            reread = true;
        }
    }
}

/**
 * Les clés que ce mot de passe donne pour le compte derrière `conn`, sans
 * toucher au verrou de sa session ; `null` pour un compte sans chiffrement par
 * mot de passe. Un compte d'avant la clé de session ne les a qu'une fois
 * monté, ce que seul son déverrouillage fait.
 */
export async function deviceKeysFor(
    conn: UnlockConnection,
    password: string,
    derive: DeriveKeys = deviceKeysOf
): Promise<SecretKeys | null> {
    const { status } = await conn.send('secrecy.status', {});
    if (!status.enabled || !status.kdf) return null;
    return status.kdf.scheme === 'session' ? derive(password, status.kdf) : unlockSession(conn, password, derive);
}

/**
 * Juste après une connexion : la session s'ouvre verrouillée, et le navigateur
 * la déverrouille avec le mot de passe qu'il vient de recevoir, sans seconde
 * saisie. Une session qu'un autre onglet tient déjà ouverte est rouverte quand
 * même : cet onglet-ci n'a pas encore ses clés. Rien à faire, et `null`, pour
 * un compte sans chiffrement par mot de passe ou qui redemande son mot de passe
 * à chaque action.
 */
export async function unlockAtLogin(
    conn: UnlockConnection,
    password: string,
    derive: DeriveKeys = deviceKeysOf
): Promise<SecretKeys | null> {
    const { status } = await conn.send('secrecy.status', {});
    if (!status.enabled || status.reAuthInterval === 0) return null;
    return unlockSession(conn, password, derive);
}
