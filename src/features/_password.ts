import type { PasswordProof } from '@deveye/types';

import { checkPasswordProof } from '@/auth/passwordScheme';
import { clearAttempts, guardAttempt, recordFailedAttempt, type AttemptScope } from '@/Services/attempts';
import { FeatureError, type FeatureContext } from './_define';

/**
 * La preuve du mot de passe du compte, pour un geste qu'une session volée ne
 * doit pas pouvoir faire seule (baisser une protection, en poser une qu'elle
 * contrôlerait, sortir ou détruire les données). C'est la clé de connexion que
 * l'appareil en tire ; le mot de passe lui-même n'est pris que d'un compte
 * d'avant, qui passe alors à la clé.
 *
 * Une preuve dans la forme que le compte ne prend pas est refusée `conflict`
 * avant tout décompte : l'appareil recommence dans l'autre. Un échec est
 * audité sous `failed`.
 */
export async function assertAccountPassword(
    ctx: FeatureContext,
    proof: PasswordProof,
    failed: string | { action: string; category?: string; description: string },
    scope: AttemptScope = 'password'
): Promise<void> {
    const key = String(ctx.userId);
    guardAttempt(scope, key);
    const user = await ctx.db.users.findById(ctx.userId);
    const verdict = user ? await checkPasswordProof(ctx.db, ctx.secretKeys, user, proof) : 'wrong';
    if (verdict === 'form') {
        throw new FeatureError('conflict', 'La façon de prouver le mot de passe de ce compte a changé : réessayez', {
            authScheme: user?.auth_scheme
        });
    }
    if (verdict === 'wrong') {
        recordFailedAttempt(scope, key);
        const audit = typeof failed === 'string' ? { action: failed, description: 'Mot de passe incorrect' } : failed;
        ctx.audit({ level: 'warning', ...audit });
        throw new FeatureError('auth_invalid', 'Mot de passe incorrect');
    }
    clearAttempts(scope, key);
}
