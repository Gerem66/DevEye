import { FeatureError, type SdkFeatureContext } from '@deveye/types/sdk/server';

import type { PasswordRepo } from './repo';

export type Ctx = SdkFeatureContext<PasswordRepo>;

export const WRITE = { level: 'write' } as const;

/**
 * Le serveur ne lit plus le coffre, mais il en garde la porte : une session
 * verrouillée ne le liste ni n'y écrit, et le client rouvre l'invite
 * (`locked`). Sans effet là où le mot de passe ne garde rien (un espace
 * partagé, un compte sans chiffrement par mot de passe).
 */
export async function assertUnlocked(ctx: Ctx): Promise<void> {
    if (!(await ctx.secrecy.isUnlocked())) {
        throw new FeatureError('locked', 'Password encryption is locked; unlock with your password');
    }
}
