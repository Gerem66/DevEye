import type { AuthParamsResponse, PasswordProof } from '@deveye/types';

import { deviceAuthKey } from '@/crypto/deviceKeys';
import type { DeriveAuthKey } from './signIn';

export interface ProofDeps {
    /** L'instance que le geste vise : celle de l'espace actif, ou celle d'ici quel que soit l'espace. */
    on?: 'active' | 'here';
    params?: () => Promise<AuthParamsResponse>;
    derive?: DeriveAuthKey;
}

export type Prove = <T>(password: string, send: (proof: PasswordProof) => Promise<T>, deps?: ProofDeps) => Promise<T>;

/** La clé de connexion de ce mot de passe sur l'instance visée : ce qui le prouve, ou ce qui le pose. */
export async function authKeyFor(password: string, deps: ProofDeps = {}): Promise<string> {
    // Chargé à l'usage : ce module se lit aussi là où il n'y a pas de réseau.
    const params = deps.params ?? (async () => (await import('@/api/http')).authParams(deps.on ?? 'active'));
    const { kdf } = await params();
    return (deps.derive ?? deviceAuthKey)(password, kdf);
}

/** Le serveur dit que ce compte prouve encore son mot de passe tel quel. */
function wantsPassword(e: unknown): boolean {
    const refusal = e as { code?: unknown; details?: { authScheme?: unknown } } | null;
    return refusal?.code === 'conflict' && refusal.details?.authScheme === 'password';
}

/**
 * Prouve le mot de passe du compte pour un geste sensible, sans l'envoyer :
 * `send` reçoit la clé de connexion que ce navigateur en tire.
 *
 * Un compte qui ne s'est pas reconnecté depuis que les navigateurs tirent
 * cette clé n'a rien pour la vérifier : le serveur le dit, et `send` est
 * rappelé avec le mot de passe, une fois. Le serveur fait alors passer le
 * compte à la clé.
 */
export const withPasswordProof: Prove = async (password, send, deps = {}) => {
    const authKey = await authKeyFor(password, deps);
    try {
        return await send({ authKey });
    } catch (e) {
        if (!wantsPassword(e)) throw e;
        return send({ password });
    }
};
