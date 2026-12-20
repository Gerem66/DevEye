import type {
    ChangePasswordRequest,
    CommandInput,
    CommandOutput,
    PasswordProof,
    PasswordResetCompleteRequest,
    PasswordResetVerifyResponse,
    RecoveryMaterial,
    SecrecyStatus
} from '@deveye/types';
import {
    CryptoFailure,
    newClientKey,
    newIdentity,
    newKdf,
    newRecoveryCode,
    normalizeRecoveryCode,
    passwordCopyFromRecovery,
    recoveryCopyOf,
    rewrapClientKey,
    rewrapIdentity,
    rewrapRecoveryCopy,
    surrenderClientKey,
    type AesKey,
    type SecretKeys
} from '@deveye/types/crypto';

import { deviceKeysOf, unlockSession, type DeriveKeys } from '@/crypto/deviceKeys';
import { cryptoProvider } from '@/crypto/provider';

/**
 * Les gestes qui changent ce qui garde les données d'un compte : allumer ou
 * éteindre le chiffrement par mot de passe, changer ou perdre ce mot de passe,
 * refaire le code de récupération. Chacun ré-emballe ici les clés du
 * navigateur et la paire de clés du compte, que le serveur ne sait pas ouvrir,
 * et les envoie avec le geste : le serveur refuse (`conflict`) celui qui en
 * laisserait une derrière lui.
 */

type AccountCommand =
    | 'secrecy.status'
    | 'secrecy.unlock'
    | 'secrecy.enable'
    | 'secrecy.disable'
    | 'secrecy.regenerateRecovery'
    | 'clientKeys.mine'
    | 'identity.mine';

/** Ce qu'il faut de la socket du compte pour ces gestes. */
export interface AccountConnection {
    send<N extends AccountCommand>(command: N, input: CommandInput<N>): Promise<CommandOutput<N>>;
}

const refusedAs = (e: unknown, code: string): boolean => (e as { code?: unknown } | null)?.code === code;

/** Ce qui prouve et pose un mot de passe auprès du serveur : sa clé de connexion (`auth/proof.ts`). */
export interface AccountProofs {
    prove<T>(password: string, send: (proof: PasswordProof) => Promise<T>): Promise<T>;
    authKeyFor(password: string): Promise<string>;
}

const inPage: AccountProofs = {
    prove: async (password, send) => (await import('@/auth/proof')).withPasswordProof(password, send),
    authKeyFor: async (password) => (await import('@/auth/proof')).authKeyFor(password)
};

/** Les clés du compte ont pu changer entre leur lecture et l'envoi : au `conflict`, on relit et on refait, une fois. */
async function onFreshKeys<T>(run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (e) {
        if (!refusedAs(e, 'conflict')) throw e;
    }
    return run();
}

/** Un secret qu'on s'apprête à poser : le sel que cet appareil lui tire, et ses clés. */
async function fresh(secret: string, derive: DeriveKeys): Promise<{ salt: string; keys: SecretKeys }> {
    const kdf = newKdf(await cryptoProvider());
    return { salt: kdf.salt, keys: await derive(secret, kdf) };
}

/** Un code de récupération tiré ici : lui, sa clé d'emballage, et ce que le serveur en reçoit. */
async function freshRecoveryCode(
    derive: DeriveKeys
): Promise<{ code: string; kek: AesKey; material: RecoveryMaterial }> {
    const code = newRecoveryCode(await cryptoProvider());
    const { salt, keys } = await fresh(normalizeRecoveryCode(code), derive);
    return { code, kek: keys.kek, material: { salt, sessionKey: keys.sessionKey } };
}

/**
 * Allume le chiffrement par mot de passe. L'appareil tire une clé du navigateur
 * neuve et la paire de clés du compte, hors de portée du serveur ; la clé qu'il
 * gardait passe en retrait. `recoveryCode` ne s'affiche qu'une fois : rien
 * d'autre ne le retient.
 */
export async function enablePasswordEncryption(
    conn: AccountConnection,
    password: string,
    withRecovery: boolean,
    derive: DeriveKeys = deviceKeysOf,
    proofs: AccountProofs = inPage
): Promise<{ status: SecrecyStatus; keys: SecretKeys; recoveryCode: string | null }> {
    const provider = await cryptoProvider();
    const own = await fresh(password, derive);
    const recovery = withRecovery ? await freshRecoveryCode(derive) : null;
    const { status } = await onFreshKeys(async () => {
        const { userId, keys } = await conn.send('clientKeys.mine', {});
        const kid = keys.reduce((max, k) => Math.max(max, k.kid), 0) + 1;
        const made = await newClientKey(provider, { userId, kid }, own.keys.kek, recovery?.kek);
        const identity = await newIdentity(provider, userId, own.keys.kek, recovery?.kek);
        return proofs.prove(password, (proof) =>
            conn.send('secrecy.enable', {
                proof,
                kdfSalt: own.salt,
                sessionKey: own.keys.sessionKey,
                clientKey: { kid, wrapped: made.wrapped, recoveryWrapped: made.recoveryWrapped },
                identity,
                recovery: recovery?.material
            })
        );
    });
    return { status, keys: own.keys, recoveryCode: recovery?.code ?? null };
}

/**
 * Éteint le chiffrement par mot de passe : l'appareil rend ses clés au serveur,
 * qui les garde désormais. La paire de clés du compte n'est pas rendue : le
 * serveur la retire.
 */
export async function disablePasswordEncryption(
    conn: AccountConnection,
    password: string,
    derive: DeriveKeys = deviceKeysOf
): Promise<SecrecyStatus> {
    const provider = await cryptoProvider();
    const own = await unlockSession(conn, password, derive);
    if (!own) return (await conn.send('secrecy.status', {})).status;
    const { status } = await onFreshKeys(async () => {
        const { userId, keys } = await conn.send('clientKeys.mine', {});
        const clientKeys: { kid: number; key: string }[] = [];
        for (const { kid, wrapped } of keys) {
            if (wrapped === null) continue;
            clientKeys.push({ kid, key: await surrenderClientKey(provider, { userId, kid }, own.kek, wrapped) });
        }
        return conn.send('secrecy.disable', { sessionKey: own.sessionKey, clientKeys });
    });
    return status;
}

/** Un code de récupération tiré, pas encore posé. */
export interface RecoveryRenewal {
    code: string;
    /** Pose ce code à la place de l'actuel. Jusque-là, l'actuel vaut toujours. */
    commit(): Promise<SecrecyStatus>;
}

/**
 * Tire un code de récupération neuf. `own` : les clés que le mot de passe vient
 * de donner, d'un déverrouillage. Rien n'est écrit avant `commit` : qui ferme la
 * page sans avoir noté le code garde l'ancien.
 */
export async function prepareRecoveryCode(
    conn: AccountConnection,
    own: SecretKeys,
    derive: DeriveKeys = deviceKeysOf
): Promise<RecoveryRenewal> {
    const provider = await cryptoProvider();
    const recovery = await freshRecoveryCode(derive);
    return {
        code: recovery.code,
        commit: async () => {
            const { status } = await onFreshKeys(async () => {
                const { userId, keys } = await conn.send('clientKeys.mine', {});
                const clientKeys: { kid: number; recoveryWrapped: string }[] = [];
                for (const { kid, wrapped } of keys) {
                    if (wrapped === null) continue;
                    clientKeys.push({
                        kid,
                        recoveryWrapped: await recoveryCopyOf(provider, { userId, kid }, own.kek, recovery.kek, wrapped)
                    });
                }
                const { identity } = await conn.send('identity.mine', {});
                return conn.send('secrecy.regenerateRecovery', {
                    sessionKey: own.sessionKey,
                    recovery: recovery.material,
                    clientKeys,
                    ...(identity && {
                        identity: {
                            recoveryWrapped: await rewrapIdentity(
                                provider,
                                userId,
                                { kek: own.kek, copy: 'password' },
                                { kek: recovery.kek, copy: 'recovery' },
                                identity.wrapped
                            )
                        }
                    })
                });
            });
            return status;
        }
    };
}

/**
 * Change le mot de passe d'un compte sans envoyer ni l'ancien ni le nouveau :
 * la preuve de l'un, la clé de connexion de l'autre, et pour un compte dont il
 * chiffre les données, la clé de session de chacun, les clés du navigateur et
 * la paire de clés ré-emballées sous le nouveau. `send` porte la requête ; `keys` rend les clés
 * du nouveau mot de passe, `null` pour un compte sans chiffrement par mot de
 * passe. Un mot de passe actuel faux est refusé (`auth_invalid`) avant tout
 * envoi pour un compte chiffré.
 */
export async function changeAccountPassword<T>(
    conn: AccountConnection,
    passwords: { current: string; next: string },
    send: (request: ChangePasswordRequest) => Promise<T>,
    derive: DeriveKeys = deviceKeysOf,
    proofs: AccountProofs = inPage
): Promise<{ result: T; keys: SecretKeys | null }> {
    const provider = await cryptoProvider();
    const own = await unlockSession(conn, passwords.current, derive);
    const newAuthKey = await proofs.authKeyFor(passwords.next);
    if (!own) {
        return {
            result: await proofs.prove(passwords.current, (current) => send({ current, newAuthKey })),
            keys: null
        };
    }
    const next = await fresh(passwords.next, derive);
    const result = await onFreshKeys(async () => {
        const { userId, keys } = await conn.send('clientKeys.mine', {});
        const clientKeys: { kid: number; wrapped: string }[] = [];
        for (const { kid, wrapped } of keys) {
            if (wrapped === null) continue;
            clientKeys.push({
                kid,
                wrapped: await rewrapClientKey(provider, { userId, kid }, own.kek, next.keys.kek, wrapped)
            });
        }
        const { identity } = await conn.send('identity.mine', {});
        const rewrapped = identity && {
            wrapped: await rewrapIdentity(
                provider,
                userId,
                { kek: own.kek, copy: 'password' },
                { kek: next.keys.kek, copy: 'password' },
                identity.wrapped
            )
        };
        return proofs.prove(passwords.current, (current) =>
            send({
                current,
                newAuthKey,
                sessionKey: own.sessionKey,
                kdfSalt: next.salt,
                newSessionKey: next.keys.sessionKey,
                clientKeys,
                ...(rewrapped && { identity: rewrapped })
            })
        );
    });
    return { result, keys: next.keys };
}

/** Ce que la page du lien « mot de passe oublié » ajoute au nouveau mot de passe. */
export interface PasswordResetMaterial {
    request: Omit<PasswordResetCompleteRequest, 'token' | 'authKey'>;
    /** Le code qui remplace celui qui vient de servir, à afficher une fois le serveur d'accord. */
    recoveryCode: string | null;
}

/**
 * Un mot de passe oublié sur un compte chiffré : le code de récupération donne
 * la preuve que le serveur attend, et rouvre les clés du navigateur et la paire
 * de clés qui avaient leur copie sous lui, pour les remettre sous le nouveau
 * mot de passe et sous un code neuf. Un code faux n'ouvre aucune copie : la
 * requête part sans elles, le serveur le refuse et le compte.
 */
export async function passwordResetMaterial(
    opened: PasswordResetVerifyResponse,
    code: string,
    password: string,
    derive: DeriveKeys = deviceKeysOf
): Promise<PasswordResetMaterial> {
    if (!opened.recoveryRequired || !opened.recovery) return { request: {}, recoveryCode: null };
    const provider = await cryptoProvider();
    const next = await fresh(password, derive);
    const renewed = await freshRecoveryCode(derive);
    const posed = { kdfSalt: next.salt, sessionKey: next.keys.sessionKey, newRecovery: renewed.material };
    // Un code que le serveur avait tiré ne s'étire que chez lui, et aucune clé n'a de copie sous lui.
    if (opened.recovery.scheme === 'legacy') {
        return { request: { ...posed, recoveryCode: code, clientKeys: [] }, recoveryCode: renewed.code };
    }

    const proof = await derive(normalizeRecoveryCode(code), opened.recovery);
    let clientKeys: { kid: number; wrapped: string; recoveryWrapped: string }[] = [];
    let identity: { wrapped: string; recoveryWrapped: string } | undefined;
    try {
        for (const { kid, recoveryWrapped } of opened.clientKeys) {
            const ref = { userId: opened.userId, kid };
            clientKeys.push({
                kid,
                wrapped: await passwordCopyFromRecovery(provider, ref, proof.kek, next.keys.kek, recoveryWrapped),
                recoveryWrapped: await rewrapRecoveryCopy(provider, ref, proof.kek, renewed.kek, recoveryWrapped)
            });
        }
        if (opened.identity) {
            const from = { kek: proof.kek, copy: 'recovery' } as const;
            const copy = opened.identity.recoveryWrapped;
            identity = {
                wrapped: await rewrapIdentity(
                    provider,
                    opened.userId,
                    from,
                    { kek: next.keys.kek, copy: 'password' },
                    copy
                ),
                recoveryWrapped: await rewrapIdentity(
                    provider,
                    opened.userId,
                    from,
                    { kek: renewed.kek, copy: 'recovery' },
                    copy
                )
            };
        }
    } catch (e) {
        if (!(e instanceof CryptoFailure) || e.reason !== 'tampered') throw e;
        clientKeys = [];
        identity = undefined;
    }
    return {
        request: { ...posed, recoverySessionKey: proof.sessionKey, clientKeys, ...(identity && { identity }) },
        recoveryCode: renewed.code
    };
}
