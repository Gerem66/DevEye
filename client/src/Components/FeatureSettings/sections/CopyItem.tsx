import { useMemo, useState } from 'react';
import { itemNounForms, type FeatureId } from '@deveye/types';

import { WsError } from '@/api/ws';
import { errorNote } from '@/api/useResource';
import Button from '@/Components/Button';
import { ConfirmDialog, type ConfirmRequest } from '@/Components/ConfirmDialog';
import ErrorNote, { type ErrorNoteInput } from '@/Components/ErrorNote';
import SearchSelect from '@/Components/SearchSelect';
import { TaskProgress } from '@/Components/TaskDialog';
import { moduleManifest } from '@/sdk/registry';
import { useRemoteTargets } from '@/sdk/remoteTargets';
import { runTask } from '@/sdk/tasks';
import { invalidate, type ResourceKey } from '@/stores/invalidation';
import { UnlockCancelledError } from '@/stores/secrecy';
import { TaskError, useTaskRecords, type TaskContext } from '@/stores/tasks';
import { useWorkspacesHere, useWorkspaceState, workspaceKey } from '@/stores/workspace';

import { carryItem, copyItem, previewCopy, type CopyDestination, type CopyStep } from '../copyItem';
import styles from '../FeatureSettings.module.css';

interface Props {
    feature: FeatureId;
    itemId: string;
    /** Le nom de l'élément, pour la ligne de sa copie dans la zone des opérations. */
    itemLabel?: string;
    /**
     * L'élément change d'espace au lieu d'y laisser un double : pour celui que
     * le client de son module porte lui-même, qui le retire d'ici une fois
     * écrit là-bas.
     */
    leave?: boolean;
    /** L'élément est parti : la fiche n'a plus rien à montrer. */
    onGone?: () => void;
}

/** Le serveur ne tient qu'un transfert par compte : le suivant chasserait celui qui court. */
const COPY_KEY = 'share.copy';

interface Target extends CopyDestination {
    key: string;
    name: string;
    /** Pourquoi on ne peut pas y copier maintenant ; `null` quand on le peut. */
    unavailable: string | null;
}

const STEP_LABEL: Record<CopyStep, string> = {
    read: 'Lecture de l’élément…',
    transfer: 'Transfert…',
    write: 'Écriture dans l’espace d’arrivée…'
};

/**
 * « Copier vers » : l'élément reste ici, un double naît ailleurs, dans un espace
 * d'ici ou d'une instance distante. Rien ne relie ensuite les deux. Avec
 * `leave`, « Changer d'espace » : le même chemin, puis l'élément quitte celui-ci.
 */
export default function CopyItem({ feature, itemId, itemLabel, leave = false, onGone }: Props) {
    const { activeId, activeInstanceId } = useWorkspaceState();
    // Les espaces de l'instance de l'élément, puis ceux des autres instances.
    const workspaces = useWorkspacesHere();
    const { workspaces: remote } = useRemoteTargets();
    const [choice, setChoice] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<ErrorNoteInput | null>(null);
    const [done, setDone] = useState<string | null>(null);
    const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
    const title = leave ? 'Déplacement vers un autre espace' : 'Copie vers un autre espace';
    // Quel que soit l'élément ou l'espace d'où il est parti.
    const transfers = useTaskRecords().filter((task) => task.state === 'running' && task.key === COPY_KEY);
    const copying = transfers.length > 0;
    const { dem, Dem, Def } = itemNounForms(feature);

    const targets = useMemo<Target[]>(() => {
        // On ne déplace pas un élément là où il est déjà.
        const here = workspaces
            .filter((w) => !leave || w.id !== activeId)
            .map((w) => ({
                key: workspaceKey({ instanceId: activeInstanceId, id: w.id }),
                instanceId: activeInstanceId,
                workspaceId: w.id,
                instanceLabel: 'cette instance',
                name: w.id === activeId ? `${w.name} (cet espace)` : w.name,
                unavailable: null
            }));
        const elsewhere = remote.map((t) => ({
            key: t.key,
            instanceId: t.instanceId,
            workspaceId: t.workspaceId,
            instanceLabel: t.instanceLabel,
            name: `${t.workspaceName} · ${t.instanceLabel}`,
            unavailable: t.unavailable
        }));
        return [...here, ...elsewhere];
    }, [workspaces, remote, activeId, activeInstanceId, leave]);

    const explain = (e: unknown, fallback: string): ErrorNoteInput => {
        if (e instanceof UnlockCancelledError) {
            return {
                message: `${leave ? 'Déplacement annulé' : 'Copie annulée'} : le mot de passe n’a pas été saisi.`,
                code: 'locked'
            };
        }
        if (e instanceof WsError && e.code === 'closed')
            return { message: 'Cette instance ne répond plus.', code: 'closed' };
        return errorNote(e, fallback);
    };

    const ask = (): void => {
        const to = targets.find((t) => t.key === choice);
        if (!to) return;
        setBusy(true);
        setError(null);
        setDone(null);
        void previewCopy(feature, itemId, to)
            .then(({ plan, target }) => {
                const blocker =
                    plan.blockers[0] ??
                    target.blockers[0] ??
                    (leave && !plan.byClient ? `${Dem} ne change pas d’espace par ce chemin.` : undefined);
                if (blocker) {
                    setError({ message: blocker, code: 'conflict' });
                    return;
                }
                setConfirm({
                    title: `${leave ? 'Déplacer' : 'Copier'} vers « ${target.workspaceName} » ?`,
                    confirmLabel: leave ? 'Déplacer' : 'Copier',
                    ...(leave ? {} : { tone: 'primary' as const }),
                    description: (
                        <>
                            {leave ? (
                                <p>
                                    {Dem} quittera cet espace : votre navigateur l’ouvre ici, l’écrit dans «{' '}
                                    {target.workspaceName} », puis l’efface d’ici.
                                </p>
                            ) : (
                                <p>
                                    {Dem} reste ici. Un double est créé dans « {target.workspaceName} », chiffré sous la
                                    clé de cet espace. Les deux vivent ensuite chacun leur vie.
                                </p>
                            )}
                            {plan.tier === 'session' && target.tier === 'open' && (
                                <p>
                                    Ici, votre mot de passe protège {dem}. « {target.workspaceName} » est un espace
                                    partagé, qui n’a pas ce niveau de protection : ses membres pourront lire la copie.
                                </p>
                            )}
                            {plan.tier === 'client' && target.tier === 'open' && (
                                <p>
                                    Ici, votre navigateur chiffre {dem} lui-même. « {target.workspaceName} » est un
                                    espace partagé, qui n’a pas ce niveau de protection : ses membres pourront lire{' '}
                                    {leave ? dem : 'la copie'}, et le serveur aussi.
                                </p>
                            )}
                            {plan.carries.length > 0 && (
                                <>
                                    <p>{leave ? 'Le déplacement' : 'La copie'} emporte aussi :</p>
                                    <ul className={styles.usageList}>
                                        {plan.carries.map((line) => (
                                            <li key={line}>{line}</li>
                                        ))}
                                    </ul>
                                </>
                            )}
                            {plan.drops.length > 0 && (
                                <>
                                    <p>{leave ? 'Le déplacement' : 'La copie'} n’emporte pas :</p>
                                    <ul className={styles.usageList}>
                                        {plan.drops.map((line) => (
                                            <li key={line}>{line}</li>
                                        ))}
                                    </ul>
                                </>
                            )}
                        </>
                    ),
                    onConfirm: () =>
                        run(
                            to,
                            target.workspaceName,
                            plan.byClient ? { sealedThere: target.tier === 'client', leave } : null
                        )
                });
            })
            .catch((e: unknown) => setError(explain(e, `${leave ? 'Déplacement' : 'Copie'} impossible à préparer.`)))
            .finally(() => setBusy(false));
    };

    /** `carried` : le client du module porte l'élément lui-même, la source ne le lit pas. */
    const run = (to: Target, workspaceName: string, carried: { sealedThere: boolean; leave: boolean } | null): void => {
        setConfirm(null);
        setBusy(true);
        const copied = leave
            ? `${Dem} est maintenant dans « ${workspaceName} ».`
            : `Une copie de ${dem} est maintenant dans « ${workspaceName} ».`;
        const refused = `${leave ? 'Déplacement' : 'Copie'} vers « ${workspaceName} » impossible.`;
        const abort = new AbortController();
        const report =
            (task: Pick<TaskContext, 'report'>) =>
            (step: CopyStep, value: number): void =>
                task.report({ value, step: STEP_LABEL[step] });
        // Le transfert passe par ce navigateur : réduit, il continue, mais
        // fermer l'onglet le laisserait à moitié fait, que la destination jette.
        void runTask(
            {
                feature,
                itemId,
                key: COPY_KEY,
                title,
                subject: itemLabel ? `« ${itemLabel} » vers « ${workspaceName} »` : `Vers « ${workspaceName} »`,
                description: leave
                    ? 'Lecture ici, écriture dans l’espace d’arrivée par ce navigateur, puis suppression ici.'
                    : 'Lecture ici, transfert par ce navigateur, puis écriture dans l’espace d’arrivée.',
                local: true,
                done: copied,
                failed: (e) => explain(e, refused),
                cancel: () => abort.abort()
            },
            (task) => {
                const hooks = { signal: abort.signal, beforePrompt: task.raise };
                return carried
                    ? carryItem(feature, itemId, to, carried, report(task), hooks)
                    : copyItem(feature, itemId, to, report(task), hooks);
            }
        )
            .then(() => {
                // La fiche d'un élément parti s'en va avant que ses ressources ne soient ravivées.
                if (leave) onGone?.();
                else setDone(copied);
                // Copié dans l'espace où l'on se trouve, sa liste vient de changer.
                for (const key of moduleManifest(feature)?.resources ?? []) invalidate(key as ResourceKey);
            })
            .catch((e: unknown) => {
                if (e instanceof TaskError && e.code === 'cancelled') return;
                setError(explain(e, refused));
            })
            .finally(() => setBusy(false));
    };

    return (
        <div className={styles.field}>
            <span className={styles.fieldLabel}>{leave ? 'Changer d’espace' : 'Copier vers'}</span>
            <div className={styles.fieldWithAction}>
                <SearchSelect
                    value={choice}
                    disabled={busy}
                    aria-label={`${leave ? 'Déplacer' : 'Copier'} ${dem} vers`}
                    placeholder='Choisir un espace…'
                    options={targets.map((t) => ({
                        value: t.key,
                        label: t.name,
                        detail: t.unavailable ?? undefined,
                        disabled: t.unavailable !== null
                    }))}
                    onChange={setChoice}
                />
                <Button variant='secondary' disabled={busy || copying || choice === ''} onClick={ask}>
                    {leave ? 'Déplacer…' : 'Copier…'}
                </Button>
            </div>
            <span className={styles.fieldHint}>
                {copying
                    ? 'Un transfert est déjà en cours : attendez sa fin pour en lancer un autre.'
                    : leave
                      ? `${Def} quitte cet espace pour de bon : votre navigateur l’ouvre ici, l’écrit dans l’espace choisi, puis l’efface d’ici. Sa fiche se referme ensuite.`
                      : 'Un double indépendant, dans un autre de vos espaces ou sur une instance distante où vous êtes connecté. Ce qu’il n’emporte pas est nommé avant confirmation.'}
            </span>
            {/* La barre du haut est sous le voile des réglages : le transfert réduit se suit ici,
                sous le champ de son geste quand la fiche montre copie et déplacement. */}
            {transfers
                .filter((task) => task.title === title)
                .map((task) => (
                    <TaskProgress key={task.id} task={task} />
                ))}
            <ErrorNote note={error} />
            {done && <p className={styles.sectionHint}>{done}</p>}

            <ConfirmDialog request={confirm} busy={busy} onClose={() => setConfirm(null)} />
        </div>
    );
}
