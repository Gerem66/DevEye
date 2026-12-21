import type { SecretKeys } from '@deveye/types/crypto';

import { ws } from '@/api/ws';
import { cryptoProvider } from '@/crypto/provider';
import { closeRecoveryCode, offerRecoveryRenewal, recoveryCodeOutcome, renewalShown } from '@/stores/recoveryCode';
import { getSecrecy, onSecrecyLocked, onSecrecyModeChange, promptPassword } from '@/stores/secrecy';
import { getActiveInstanceId } from '@/stores/workspace';
import { createKeyAgent } from './keyAgent';
import { createRecoveryCover } from './recoveryCover';
import type { Keyring } from './ring';

/** L'agent de clés de cet onglet. Le canal porte le même nom dans tous les onglets de l'origine. */
export const keyAgent = createKeyAgent({
    provider: cryptoProvider,
    connectionFor: (instanceId) => ws.connectionFor(instanceId),
    activeInstance: getActiveInstanceId,
    singleUse: () => getSecrecy().alwaysPrompt,
    promptPassword,
    channel: typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('deveye-client-keys')
});

// Le serveur vient d'oublier la clé de la session : l'onglet lâche les siennes avec.
onSecrecyLocked(() => keyAgent.forget(getActiveInstanceId()));
// Le compte a changé de mode : les clés lues sous l'autre se relisent, et celles qui ne s'ouvrent plus tombent.
onSecrecyModeChange(() => void keyAgent.refresh(getActiveInstanceId()).catch(() => {}));

/**
 * Le mot de passe vient d'ouvrir la session de cette instance : l'onglet garde
 * les clés du navigateur qu'il en a tirées. Sur l'instance active, un code de
 * récupération qui ne les couvre pas est proposé à refaire, tant que la preuve
 * du mot de passe est en main.
 */
export async function keepDeviceKeys(instanceId: number | null, keys: SecretKeys): Promise<void> {
    const ring = await keyAgent.adopt(instanceId, keys.kek);
    const conn = ws.connectionFor(instanceId);
    if (!conn || instanceId !== getActiveInstanceId()) return;
    // Le code posé, chaque clé a sa copie : l'onglet relit ce qu'il en sait.
    const covered = (): void => void keyAgent.refresh(instanceId).catch(() => {});
    // Sans attendre, et sans bruit : un code qui n'a pas pu être préparé le sera à la prochaine demande d'un chiffre.
    void offerRecoveryRenewal(conn, ring, keys, covered).catch(() => {});
}

/**
 * Le compte a un code de récupération qui ne couvre pas ces clés : ce qu'on
 * scellerait dessous serait perdu avec un mot de passe oublié.
 */
export async function recoveryLags(instanceId: number | null, ring: Keyring): Promise<boolean> {
    if (ring.held || !ring.uncovered) return false;
    const conn = ws.connectionFor(instanceId);
    if (!conn) return true;
    return (await conn.send('secrecy.status', {})).status.recovery !== null;
}

const heldRing = (instanceId: number | null): Keyring | null => keyAgent.held(instanceId)?.ring ?? null;

const recoveryCover = createRecoveryCover({
    held: heldRing,
    reread: async (instanceId) => {
        await keyAgent.refresh(instanceId);
        return heldRing(instanceId);
    },
    lags: recoveryLags,
    outcome: recoveryCodeOutcome,
    reask: () => keyAgent.reask(),
    renewalShown,
    closeRenewal: closeRecoveryCode
});

/** Fait noter au compte de l'instance active le code de récupération qui couvre ces clés, et les rend relues. */
export const coverRecovery = recoveryCover.cover;

/**
 * Les clés du compte de l'instance active, pour ce qui scelle sans passer par
 * un chiffre : jamais tant que son code de récupération ne les couvre pas.
 */
export async function coveredKeyring(): Promise<Keyring> {
    const instanceId = getActiveInstanceId();
    const ring = await keyAgent.keyring();
    return (await recoveryLags(instanceId, ring)) ? coverRecovery(instanceId, ring) : ring;
}

// Revenu sur l'onglet : un autre onglet, ou un autre appareil, a pu poser un code pendant ce temps.
if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        void recoveryCover.catchUp(getActiveInstanceId()).catch(() => {});
    });
}
