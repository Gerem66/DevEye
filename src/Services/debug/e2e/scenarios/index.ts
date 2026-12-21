import { accountLifecycle } from './account';
import { clientTier, clientTierMixed, clientTierPages } from './clientTier';
import { deviceKey } from './deviceKey';
import { filesChannel } from './filesChannel';
import { identityKey } from './identityKey';
import { legacyAccount } from './legacyAccount';
import { loginEmail } from './loginEmail';
import { logsChannel } from './logsChannel';
import { memberKeys, memberKeysRenewal, memberKeysTrust } from './memberKeys';
import { passwordReset } from './passwordReset';
import { sharedWorkspace } from './sharing';
import { terminalChannel } from './terminalChannel';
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
    clientTierMixed,
    clientTierPages,
    identityKey,
    memberKeys,
    memberKeysRenewal,
    memberKeysTrust,
    deviceKey,
    terminalChannel,
    filesChannel,
    logsChannel
] as const;
