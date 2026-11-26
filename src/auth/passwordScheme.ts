import type { PasswordProof, UserRow } from '@deveye/types';

import { randomBytes } from 'node:crypto';

import type { Database } from '@/db';
import { SecretKeyService, WrongSecretError } from '@/Services/SecretKeyService';
import { hashPassword, verifyPassword } from './argon';
import { authKeyOfPassword, hashAuthKey, verifyAuthKey } from './authKey';

/**
 * Un hachage Argon2id de même profil que les vrais, vérifié quand il n'y a rien
 * à vérifier : sans lui, un compte connu coûte une vérification Argon2 et un
 * inconnu rien, et le temps de réponse dit qui existe.
 */
let dummyHash: Promise<string> | null = null;

/**
 * Ce que vaut une preuve de connexion. Une clé ne vérifie qu'un compte passé à
 * la clé, un mot de passe qu'un compte d'avant : `tried` dit si la preuve a
 * réellement été confrontée à ce compte. Dans tous les autres cas (l'autre
 * schéma, un identifiant inconnu) elle est refusée au même prix.
 */
export async function verifyLoginProof(
    row: Pick<UserRow, 'password_hash' | 'auth_scheme'> | null,
    form: 'key' | 'password',
    proof: string
): Promise<{ valid: boolean; tried: boolean }> {
    if (row?.password_hash && row.auth_scheme === form) {
        const verify = form === 'key' ? verifyAuthKey : verifyPassword;
        return { valid: await verify(row.password_hash, proof), tried: true };
    }
    dummyHash ??= hashPassword(randomBytes(32).toString('hex'));
    await verifyPassword(await dummyHash, proof);
    return { valid: false, tried: false };
}

/**
 * Le dernier mot de passe d'un compte d'avant, que le serveur vient de
 * vérifier : pendant qu'il l'a en main, il en tire la clé de connexion, et
 * l'emballage de la DEK monte à la clé de session. L'appareil n'aura plus à
 * l'envoyer, ni pour se connecter ni pour déverrouiller.
 */
export async function leavePasswordScheme(
    db: Pick<Database, 'users' | 'userSecretKeys'>,
    secretKeys: SecretKeyService,
    userId: number,
    password: string
): Promise<void> {
    await db.users.setAuthKeyHash(userId, await hashAuthKey(await authKeyOfPassword(password)));
    const keyRow = await db.userSecretKeys.get(userId);
    if (!keyRow || !secretKeys.needsKdfUpgrade(keyRow)) return;
    let dek: Buffer;
    try {
        dek = await secretKeys.unwrapWithPassword(keyRow, password);
    } catch (e) {
        // Une DEK sous un autre secret garde son emballage : le déverrouillage en décidera.
        if (e instanceof WrongSecretError) return;
        throw e;
    }
    try {
        await secretKeys.upgradeWrap(userId, dek, password, keyRow);
    } finally {
        dek.fill(0);
    }
}

/**
 * Ce que vaut la preuve du mot de passe d'un compte, dans sa session. Comme à
 * la connexion, une clé ne vaut que pour un compte passé à la clé et un mot de
 * passe que pour un compte d'avant ; mais ici le compte est connu, et `form`
 * dit sans rien vérifier que la preuve n'est pas dans la forme qu'il prend. Le
 * mot de passe juste d'un compte d'avant le fait passer à la clé.
 */
export async function checkPasswordProof(
    db: Pick<Database, 'users' | 'userSecretKeys'>,
    secretKeys: SecretKeyService,
    row: Pick<UserRow, 'id' | 'password_hash' | 'auth_scheme'>,
    proof: PasswordProof
): Promise<'ok' | 'wrong' | 'form'> {
    if (row.auth_scheme !== ('authKey' in proof ? 'key' : 'password')) return 'form';
    if (!row.password_hash) return 'wrong';
    if ('authKey' in proof) return (await verifyAuthKey(row.password_hash, proof.authKey)) ? 'ok' : 'wrong';
    if (!(await verifyPassword(row.password_hash, proof.password))) return 'wrong';
    await leavePasswordScheme(db, secretKeys, row.id, proof.password);
    return 'ok';
}
