import type { SecretKeys } from '@deveye/types/crypto';

import { ws } from '@/api/ws';
import { cryptoProvider } from '@/crypto/provider';
import { offerRecoveryRenewal } from '@/stores/recoveryCode';
import { getSecrecy, onSecrecyLocked, promptPassword } from '@/stores/secrecy';
import { getActiveInstanceId } from '@/stores/workspace';
import { createKeyAgent } from './keyAgent';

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
    // Sans attendre, et sans bruit : un code qui n'a pas pu être préparé le sera au prochain déverrouillage.
    void offerRecoveryRenewal(conn, ring, keys, covered).catch(() => {});
}
