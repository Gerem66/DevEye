import argon2 from 'argon2';

import type { ServerAuthSaltRepo } from '@/db/repos/serverAuthSalt';
import type { UsersRepo } from '@/db/repos/users';
import type { UserRow } from '@deveye/types';
import { ARGON2_STANDARD, authKey, webCryptoProvider, type Argon2id, type KdfSpec } from '@deveye/types/crypto';

import { hashPassword, verifyPassword } from './argon';

/**
 * La clé de connexion : ce qu'un appareil tire du mot de passe et envoie à sa
 * place (`authKey` de `@deveye/types/crypto`). Le serveur n'en garde que le
 * hachage, sous un sel par compte.
 *
 * Le sel de la dérivation est celui de l'instance, le même pour tous : rien
 * n'est lu d'un compte avant qu'il ait fait sa preuve, donc aucune réponse ne
 * dit si un identifiant existe.
 */

const SALT_BYTES = 16;
const provider = webCryptoProvider();
let salt: Buffer | null = null;

const nativeArgon2id: Argon2id = async (secret, saltBytes, params) =>
    new Uint8Array(
        await argon2.hash(secret, {
            type: argon2.argon2id,
            raw: true,
            salt: Buffer.from(saltBytes),
            hashLength: params.hashLength,
            memoryCost: params.memoryKiB,
            timeCost: params.iterations,
            parallelism: params.parallelism
        })
    );

/** À appeler au démarrage, après les migrations. Lève si le sel manque : aucun compte ne pourrait se connecter. */
export async function loadAuthSalt(repo: ServerAuthSaltRepo): Promise<void> {
    const found = await repo.get();
    if (found?.length !== SALT_BYTES) throw new Error('Le sel de connexion de l’instance manque (server_auth_salt)');
    salt = found;
}

export function setAuthSalt(next: Buffer | null): void {
    salt = next;
}

/** Comment un appareil de cette instance étire un mot de passe : ce que `GET /api/auth/params` rend. */
export function authKdf(): KdfSpec {
    if (salt === null) throw new Error('Le sel de connexion n’est pas chargé');
    return {
        salt: salt.toString('base64url'),
        memoryKiB: ARGON2_STANDARD.memoryKiB,
        iterations: ARGON2_STANDARD.iterations,
        parallelism: ARGON2_STANDARD.parallelism
    };
}

/**
 * La clé de connexion d'un mot de passe que le serveur a en main : celui d'un
 * compte qu'il crée lui-même, ou le dernier qu'un compte d'avant lui envoie.
 */
export function authKeyOfPassword(password: string): Promise<string> {
    return authKey(provider, nativeArgon2id, password, authKdf());
}

export const hashAuthKey = (key: string): Promise<string> => hashPassword(key);

export const verifyAuthKey = (hash: string, key: string): Promise<boolean> => verifyPassword(hash, key);

/**
 * Le mot de passe d'un compte, pour une commande qui le reçoit encore tel
 * quel. Celui d'un compte d'avant se vérifie comme toujours, et le compte
 * passe à la clé pendant que le serveur l'a en main ; sinon c'est sa clé de
 * connexion qui est tirée ici, puis vérifiée.
 */
export async function verifyAccountPassword(
    users: Pick<UsersRepo, 'setAuthKeyHash'>,
    row: Pick<UserRow, 'id' | 'password_hash' | 'auth_scheme'>,
    password: string
): Promise<boolean> {
    if (!row.password_hash) return false;
    const key = await authKeyOfPassword(password);
    if (row.auth_scheme === 'key') return verifyAuthKey(row.password_hash, key);
    if (!(await verifyPassword(row.password_hash, password))) return false;
    await users.setAuthKeyHash(row.id, await hashAuthKey(key));
    return true;
}
