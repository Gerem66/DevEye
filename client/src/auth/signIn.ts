import type { AuthParamsResponse, LoginRequest, LoginResponse } from '@deveye/types';

import { deviceAuthKey } from '@/crypto/deviceKeys';

/** Les deux routes d'une connexion, sur l'instance visée : celle d'ici ou une autre. */
export interface SignInTransport {
    params(): Promise<AuthParamsResponse>;
    login(body: LoginRequest): Promise<LoginResponse>;
}

export type DeriveAuthKey = (password: string, kdf: AuthParamsResponse['kdf']) => Promise<string>;

/**
 * Se connecter sans envoyer le mot de passe : le navigateur en tire la clé de
 * connexion, sous ce que l'instance annonce, et n'envoie qu'elle.
 *
 * Tant que l'instance garde un compte qui ne s'est jamais connecté ainsi
 * (`passwordFallback`), une clé refusée est suivie du mot de passe, une fois :
 * c'est ce qui ouvre un tel compte, et le serveur le fait alors passer à la clé.
 * Le refus ne disant pas de quel compte il s'agit, une faute de frappe part
 * elle aussi, jusqu'à ce que l'instance n'ait plus de compte d'avant.
 */
export async function signInWith(
    transport: SignInTransport,
    credentials: { username: string; password: string; trustToken?: string },
    derive: DeriveAuthKey = deviceAuthKey
): Promise<LoginResponse> {
    const { username, password, trustToken } = credentials;
    const trust = trustToken ? { trustToken } : {};
    const params = await transport.params();
    const authKey = await derive(password, params.kdf);
    try {
        return await transport.login({ username, authKey, ...trust });
    } catch (e) {
        if (!params.passwordFallback || (e as { code?: unknown } | null)?.code !== 'auth_invalid') throw e;
        return transport.login({ username, password, ...trust });
    }
}
