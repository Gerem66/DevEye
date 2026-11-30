import { DeviceKeyCheck, ErrorNote, Term, useCurrentUser } from 'deveye-sdk-client';
import type { AgentServiceScope, DeviceReport } from '@deveye/types';

import type { FleetDevice } from '../contracts/commands';
import { agentUpdatable } from './agentVersion';
import {
    ADMIN_ONLY,
    agentReach,
    ARCHIVED,
    firstReason,
    FOREIGN,
    LOCAL_POLICY,
    NO_WRITE,
    OLD_AGENT,
    PAUSED_UNREACHABLE,
    type Unavailable
} from './availability';
import { pauseEnd } from './utils';
import type { DeviceActions } from './manage/useDeviceActions';
import { POLICY_KEYS, POLICY_LABEL } from './policy';
import type { useAgentUpdate } from './useAgentUpdate';
import styles from './style.module.css';

const SCOPE_LABEL: Record<AgentServiceScope, string> = {
    none: 'aucun, lancé à la main',
    user: 'service de session',
    system: 'service système'
};

/**
 * Quand un service armé relance l'agent. Sous Linux le service de session part
 * lui aussi avec la machine (« linger ») ; ailleurs il attend l'ouverture de
 * session.
 */
export function restartsAt(system: boolean, platform: FleetDevice['platform']): string {
    return system || platform === 'linux' ? 'au démarrage de la machine' : 'à l’ouverture de session';
}

interface AgentAction {
    key: string;
    icon: string;
    label: string;
    desc: string;
    onClick: () => void;
    unavailable?: Unavailable;
    danger?: boolean;
    busy?: boolean;
}

function Row({ label, value }: { label: React.ReactNode; value: React.ReactNode }) {
    return (
        <div className={styles.hwRow}>
            <dt>{label}</dt>
            <dd>{value}</dd>
        </div>
    );
}

/**
 * Une entrée de la popup. Inerte plutôt que masquée quand quelque chose
 * l'empêche, et le motif se lit en toutes lettres sous elle : c'est lui qui dit
 * quoi faire (se faire accorder le droit, rallumer la machine).
 */
function ActionRow({ action }: { action: AgentAction }) {
    const inert = action.unavailable !== undefined || action.busy === true;
    return (
        <button
            type='button'
            className={`${styles.powerRow} ${action.danger ? styles.powerRowDanger : ''}`}
            aria-disabled={inert}
            title={action.unavailable?.reason}
            onClick={() => {
                if (!inert) action.onClick();
            }}
        >
            <span
                className={`icon ${action.busy ? `icon-spinner ${styles.spinning}` : action.icon} ${styles.powerIcon}`}
            />
            <span className={styles.powerText}>
                <span className={styles.powerLabel}>{action.label}</span>
                <span className={styles.powerDesc}>{action.desc}</span>
                {action.unavailable && (
                    <span className={styles.agentReason}>
                        <span className={`icon ${action.unavailable.icon}`} />
                        {action.unavailable.reason}
                    </span>
                )}
            </span>
        </button>
    );
}

export interface AgentPanelProps {
    device: FleetDevice;
    report: DeviceReport | null;
    actions: DeviceActions;
    canWrite: boolean;
    updater: ReturnType<typeof useAgentUpdate>;
    onShowPrivilegeInfo: () => void;
    /** Ouvre la popup des commandes qui relancent l'agent depuis la machine. */
    onReconnect: () => void;
}

/**
 * La popup « Agent » d'un appareil : ce que l'agent est (version, compte,
 * privilèges, démarrage, transport, politique locale), et tout ce qui se fait
 * sur lui : démarrage automatique, élévation, mise à jour, redémarrage,
 * reconnexion depuis la machine, mise en pause et reprise, approbation d'un
 * réappairage, révocation de son accès. Le
 * démarrage automatique, l'élévation et la mise à jour relèvent de
 * l'administrateur global (`access.admin` côté serveur).
 */
export function AgentPanel({
    device,
    report,
    actions,
    canWrite,
    updater,
    onShowPrivilegeInfo,
    onReconnect
}: AgentPanelProps) {
    const isAdmin = useCurrentUser()?.role === 'admin';
    const agent = report?.agent ?? null;
    const target = { id: device.id, name: device.name };
    const scope = agent?.serviceScope ?? 'none';
    const busy = actions.serviceBusy?.id === device.id ? actions.serviceBusy.kind : null;
    const lifecycleBusy = actions.lifecycleBusy?.id === device.id ? actions.lifecycleBusy.action : null;
    const note = actions.deviceNote?.id === device.id ? actions.deviceNote : null;

    const reach = agentReach(device);
    const fleet = firstReason(!canWrite && NO_WRITE, device.foreign && FOREIGN);
    const adminOnly = firstReason(!isAdmin && ADMIN_ONLY, fleet, reach);
    const allowed = agent ? POLICY_KEYS.filter((k) => agent.policy[k]) : [];

    const autostart = agent?.autostart;
    // Sans service, l'activation en crée un à la mesure des privilèges de l'agent.
    const bootSystem = scope === 'system' || (scope === 'none' && agent?.privileged === true);
    const boot: AgentAction = {
        key: autostart ? 'autostart-off' : 'autostart-on',
        icon: autostart ? 'icon-pause' : 'icon-play',
        label: autostart ? 'Désactiver le démarrage automatique' : 'Activer le démarrage automatique',
        desc: autostart
            ? 'L’agent continue de tourner, mais ne repart pas après un redémarrage : l’appareil reste hors ligne jusqu’à un relancement à la main.'
            : `L’agent repart ${restartsAt(bootSystem, device.platform)}${
                  scope === 'none' ? `, sous un ${SCOPE_LABEL[bootSystem ? 'system' : 'user']}` : ''
              }.`,
        onClick: () => void actions.setAutostart(device.id, !autostart),
        unavailable: firstReason(adminOnly, agent !== null && autostart === undefined && OLD_AGENT),
        busy: busy === 'autostart'
    };

    const elevated = agent?.privileged === true && scope === 'system';
    const privilege: AgentAction = {
        key: elevated ? 'drop' : 'elevate',
        icon: elevated ? 'icon-lock' : 'icon-shield',
        label: elevated ? 'Rétrograder en service utilisateur' : 'Élever en service système (root)',
        desc: elevated
            ? 'L’agent redevient un service de session, sans privilèges : certaines sondes, les mises à jour système et Docker peuvent ne plus répondre.'
            : 'Sondes complètes, mises à jour système et Docker. Le démarrage automatique reste tel quel. Une fenêtre d’autorisation s’ouvre sur l’appareil, sinon la commande à y lancer s’affiche.',
        onClick: () => void (elevated ? actions.dropPrivilegesDevice(device.id) : actions.elevateDevice(device.id)),
        unavailable: firstReason(adminOnly, agent?.policy.serviceElevate === false && LOCAL_POLICY),
        busy: busy === 'privilege'
    };

    const lifecycle: AgentAction[] = [
        ...(device.status === 'pending'
            ? [
                  {
                      key: 'approve',
                      icon: 'icon-check-circle',
                      label: 'Approuver l’appareil',
                      desc: 'La machine a été reliée à nouveau : l’approuver la remet en service.',
                      onClick: () => actions.askApprove(target),
                      unavailable: fleet
                  }
              ]
            : []),
        ...(agentUpdatable(device)
            ? [
                  {
                      key: 'update',
                      icon: 'icon-cloud',
                      label: device.latestAgentVersion
                          ? `Mettre à jour vers la v${device.latestAgentVersion}`
                          : 'Mettre à jour l’agent',
                      desc: 'L’agent télécharge la version signée, la vérifie, puis se relance.',
                      onClick: () => void updater.update(device.id),
                      unavailable: firstReason(!isAdmin && ADMIN_ONLY, reach),
                      busy: updater.isBusy(device.id)
                  }
              ]
            : []),
        {
            key: 'restart',
            icon: 'icon-restart',
            label: 'Redémarrer l’agent',
            desc: 'Il se relance proprement : l’appareil est hors ligne quelques secondes.',
            onClick: () => void actions.lifecycle(device.id, 'restart'),
            unavailable: firstReason(fleet, reach),
            busy: lifecycleBusy === 'restart'
        },
        // Le geste qui reste quand l'agent ne répond plus : il se fait sur la machine.
        {
            key: 'reconnect',
            icon: 'icon-terminal',
            label: 'Reconnecter l’agent',
            desc: 'Les commandes à lancer sur la machine pour relancer l’agent, avec ou sans root, avec ou sans démarrage automatique.',
            onClick: onReconnect
        },
        // Pas de confirmation : le geste se défait d'un clic, ici ou sur la machine.
        device.pause
            ? {
                  key: 'resume',
                  icon: 'icon-play',
                  label: 'Reprendre l’agent',
                  desc: `En pause ${pauseEnd(device.pause.until)}. Il reprend la surveillance et les ordres tout de suite.`,
                  onClick: () => void actions.lifecycle(device.id, 'resume'),
                  unavailable: firstReason(fleet, !device.pause.reachable && PAUSED_UNREACHABLE),
                  busy: lifecycleBusy === 'resume'
              }
            : {
                  key: 'pause',
                  icon: 'icon-pause',
                  label: 'Mettre l’agent en pause',
                  desc: 'Il reste joignable mais ne mesure plus rien et ne prend plus d’ordre, jusqu’à ce que vous le repreniez ici ou depuis l’icône DevEye de la machine. La pause survit à un redémarrage.',
                  onClick: () => void actions.lifecycle(device.id, 'pause'),
                  unavailable: firstReason(
                      fleet,
                      reach,
                      agent !== null && !(agent.probes?.includes('pause') ?? false) && OLD_AGENT
                  ),
                  busy: lifecycleBusy === 'pause'
              },
        {
            key: 'revoke',
            icon: 'icon-x-circle',
            label: 'Révoquer l’accès',
            desc: 'L’agent est coupé et son jeton détruit : l’appareil passe dans les archivés.',
            onClick: () => actions.askRevoke(target),
            unavailable: firstReason(fleet, device.status === 'archived' && ARCHIVED),
            danger: true
        }
    ];

    return (
        <div className={styles.hwContent}>
            <section className={styles.hwGroup}>
                <h4 className={styles.hwGroupTitle}>État</h4>
                {report && agent ? (
                    <dl className={styles.hwRows}>
                        <Row
                            label='Version'
                            value={
                                !device.agentVersion ? (
                                    'inconnue'
                                ) : agentUpdatable(device) ? (
                                    <span className={styles.agentVersionWarn}>
                                        <span className='icon icon-cloud' />v{device.agentVersion} · mise à jour
                                        disponible
                                    </span>
                                ) : (
                                    `v${device.agentVersion}`
                                )
                            }
                        />
                        <Row label='Compte' value={agent.user || 'inconnu'} />
                        <Row
                            label='Privilèges'
                            value={
                                agent.privileged
                                    ? device.platform === 'windows'
                                        ? 'élevé (administrateur)'
                                        : 'root'
                                    : 'limité'
                            }
                        />
                        <Row label='Service' value={SCOPE_LABEL[scope]} />
                        <Row
                            label='Démarrage auto'
                            value={
                                agent.autostart === undefined
                                    ? 'inconnu (agent à mettre à jour)'
                                    : agent.autostart
                                      ? `oui, ${restartsAt(scope === 'system', device.platform)}`
                                      : 'non'
                            }
                        />
                        <Row label='Transport' value={agent.insecureTransport ? 'en clair (http)' : 'chiffré (TLS)'} />
                        <Row
                            label={<Term id='deviceKey'>Clé de la machine</Term>}
                            value={
                                <DeviceKeyCheck
                                    deviceId={device.id}
                                    title={false}
                                    className={styles.agentKey}
                                    fallback='aucune (agent à mettre à jour)'
                                />
                            }
                        />
                        <Row
                            label='Politique locale'
                            value={
                                allowed.length === 0
                                    ? 'surveillance seule'
                                    : allowed.length === POLICY_KEYS.length
                                      ? 'tout est permis'
                                      : `permet : ${allowed.map((k) => POLICY_LABEL[k]).join(', ')}`
                            }
                        />
                        <Row label='Relevé le' value={new Date(report.collectedAt).toLocaleString('fr-FR')} />
                    </dl>
                ) : (
                    <p className={styles.powerHint}>
                        Aucun bilan reçu pour le moment : l’état de l’agent s’affichera dès son premier rapport.
                    </p>
                )}
            </section>

            <section className={styles.hwGroup}>
                <h4 className={styles.hwGroupTitle}>Démarrage automatique</h4>
                <div className={styles.powerList}>
                    <ActionRow action={boot} />
                </div>
            </section>

            <section className={styles.hwGroup}>
                <div className={styles.agentGroupHead}>
                    <h4 className={styles.hwGroupTitle}>Privilèges</h4>
                    <button type='button' className={styles.agentInfoLink} onClick={onShowPrivilegeInfo}>
                        <span className='icon icon-info' />
                        Ce que ça change
                    </button>
                </div>
                <div className={styles.powerList}>
                    <ActionRow action={privilege} />
                </div>
            </section>

            <section className={styles.hwGroup}>
                <h4 className={styles.hwGroupTitle}>Cycle de vie</h4>
                <div className={styles.powerList}>
                    {lifecycle.map((a) => (
                        <ActionRow key={a.key} action={a} />
                    ))}
                </div>
            </section>

            {note && <p className={note.tone === 'ok' ? styles.powerOk : styles.powerErr}>{note.message}</p>}
            <ErrorNote note={actions.actionError} />
        </div>
    );
}
