import { accountLifecycle } from './account';
import { clientTier, clientTierPages } from './clientTier';
import { legacyAccount } from './legacyAccount';
import { loginEmail } from './loginEmail';
import { passwordReset } from './passwordReset';
import { sharedWorkspace } from './sharing';
import { twoFactor } from './twoFactor';

/** Les scénarios du socle, dans l'ordre où ils tournent : le cycle de compte d'abord. */
export const CORE_SCENARIOS = [
    accountLifecycle,
    legacyAccount,
    sharedWorkspace,
    twoFactor,
    loginEmail,
    passwordReset,
    clientTier,
    clientTierPages
] as const;
