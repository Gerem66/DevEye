import { useCallback, useEffect, useState } from 'react';
import {
    Button,
    Dialog,
    ErrorNote,
    errorNote,
    invalidate,
    moduleClientProvider,
    useResourceVersion,
    useWorkspacePermissions,
    WsError,
    type ErrorNoteInput
} from 'deveye-sdk-client';
import { api } from '../api';
import type { Project, ProjectLinkLabel } from '../../contracts/domain';
import { DEPLOY_CLIENT_PROVIDER } from '@deveye/types/sdk';
import type { DeployClientProvider, DeployLinkedCandidate } from '@deveye/types/sdk/client';
import { LinkTargetDialog } from './LinkTargetDialog';
import { ForeignLinks } from '../ForeignLinks';
import styles from '../style.module.css';

interface DeployProps {
    project: Project;
    canWrite: boolean;
}

/**
 * L'onglet Déploiements d'un projet : les cibles qu'il met en production. La
 * cible n'appartient pas au projet, qui n'en tient qu'un pointeur, et deux
 * projets déployant la même pile compose sont le cas normal ; tout l'affichage
 * vient du bloc du module (`DEPLOY_CLIENT_PROVIDER`), sans que cet écran
 * importe le module.
 *
 * Déclencher relève du droit `deploy`, pas de `projects` : sans lui, ou sans le
 * module, les cibles se listent en identifiants nus.
 */
export function Deploy({ project, canWrite }: DeployProps) {
    const permissions = useWorkspacePermissions();
    const provider = moduleClientProvider<DeployClientProvider>(DEPLOY_CLIENT_PROVIDER);
    const canReadDeploy = permissions.canFeature('deploy');
    const canWriteDeploy = permissions.canFeature('deploy', 'write');

    const [targetIds, setTargetIds] = useState<number[]>([]);
    /** Les cibles nommées par le serveur : ce qu'un projet projeté en montre. */
    const [labels, setLabels] = useState<readonly ProjectLinkLabel[]>([]);
    /** Les cibles de l'espace, pour nommer celle qu'on délie. */
    const [candidates, setCandidates] = useState<readonly DeployLinkedCandidate[]>([]);
    const [loaded, setLoaded] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<ErrorNoteInput | null>(null);
    const [linkOpen, setLinkOpen] = useState(false);
    /** La cible qu'on s'apprête à délier ; `null` = aucune confirmation ouverte. */
    const [unlinking, setUnlinking] = useState<number | null>(null);
    /** L'échec du déliement, dit dans la confirmation qui reste ouverte. */
    const [unlinkError, setUnlinkError] = useState<ErrorNoteInput | null>(null);

    const boardVersion = useResourceVersion('projects.board');
    const listVersion = useResourceVersion('deploy.list');
    const guarded = project.securityTier === 'guarded';
    const foreign = project.foreign;

    const load = useCallback(async () => {
        if (guarded) {
            setLoaded(true);
            return;
        }
        try {
            const res = await api.send('projects.deployList', { projectId: project.id });
            setTargetIds(res.targetIds);
            setLabels(res.labels);
            setError(null);
        } catch (e) {
            setError(errorNote(e, 'Impossible de charger les cibles reliées.'));
        } finally {
            setLoaded(true);
        }
    }, [project.id, guarded]);

    useEffect(() => {
        void load();
    }, [load, boardVersion]);

    // Le catalogue, pour nommer la cible qu'on délie. Le détail relève de la
    // feature Déploiement : sans le droit (ou sans le module), on s'arrête aux
    // pointeurs plutôt que d'encaisser un refus, qui n'est pas une erreur à
    // afficher.
    useEffect(() => {
        if (guarded || foreign || !canReadDeploy || !provider) {
            setCandidates([]);
            return;
        }
        let alive = true;
        void (async () => {
            try {
                const listed = await provider.listTargets();
                if (alive) setCandidates(listed);
            } catch (e) {
                if (alive) setCandidates([]);
                if (!(e instanceof WsError && e.code === 'forbidden')) {
                    setError(errorNote(e, 'Impossible de charger les cibles de l’espace.'));
                }
            }
        })();
        return () => {
            alive = false;
        };
    }, [guarded, foreign, canReadDeploy, provider, listVersion]);

    const unlink = async (targetId: number) => {
        setBusy(true);
        setUnlinkError(null);
        try {
            await api.send('projects.deployUnlink', { projectId: project.id, targetId });
            setUnlinking(null);
            invalidate('projects.board', 'deploy.list');
        } catch (e) {
            setUnlinkError(errorNote(e, 'Le déliement a échoué.'));
        } finally {
            setBusy(false);
        }
    };

    const closeUnlink = () => {
        setUnlinking(null);
        setUnlinkError(null);
    };

    if (!loaded) return <p className={styles.empty}>Chargement…</p>;

    // Projeté depuis un autre espace : les cibles se nomment, sans le bloc du
    // module ni ses gestes (voir `ForeignLinks`).
    if (foreign) {
        return (
            <div className={styles.linkedTargets}>
                <ErrorNote note={error} />
                {!provider && <p className={styles.hint}>Le module Déploiements n’est pas installé.</p>}
                <ForeignLinks labels={labels} empty='Aucune cible reliée à ce projet.' />
            </div>
        );
    }

    const unlinkingName = unlinking === null ? null : (candidates.find((c) => c.id === unlinking)?.name ?? null);

    return (
        <div className={styles.linkedTargets}>
            <ErrorNote note={error} />

            <section className={styles.deployLinks}>
                {!provider && <p className={styles.hint}>Le module Déploiements n’est pas installé.</p>}

                {guarded && (
                    <p className={styles.empty}>
                        Ce projet est confidentiel : il ne peut pas être relié à un déploiement, car le suivi tourne sur
                        le serveur, qui ne peut pas le lire.
                    </p>
                )}

                {!guarded && targetIds.length === 0 && <p className={styles.empty}>Aucune cible reliée à ce projet.</p>}

                {targetIds.length > 0 && !canReadDeploy && (
                    <p className={styles.empty}>
                        Ce projet déploie {targetIds.length} cible{targetIds.length > 1 ? 's' : ''}, mais votre rôle
                        n’ouvre pas la feature « Déploiement ».
                    </p>
                )}

                {canReadDeploy &&
                    targetIds.map((id) =>
                        provider ? (
                            <provider.LinkedTarget
                                key={id}
                                targetId={id}
                                // C'est bien de **ce** projet que part le geste : le
                                // déclenchement s'inscrira dans sa frise.
                                projectId={project.id}
                                canWrite={canWrite && canWriteDeploy}
                                onUnlink={() => setUnlinking(id)}
                            />
                        ) : (
                            // Sans le module, le serveur ne rend qu'un identifiant
                            // nu : la ligne reste là, avec son « Délier », plutôt
                            // que de disparaître.
                            <div key={id} className={styles.linkedBare}>
                                <span className={styles.hint}>Cible #{id}</span>
                                {canWrite && canWriteDeploy && (
                                    <Button variant='ghost' icon='x' onClick={() => setUnlinking(id)} disabled={busy}>
                                        Délier
                                    </Button>
                                )}
                            </div>
                        )
                    )}

                {/* Toujours en bas, même quand une cible est déjà reliée : un
                    projet en déploie parfois deux (une application et sa
                    base). */}
                {!guarded && canWrite && canWriteDeploy && provider && (
                    <div className={styles.addRow}>
                        <Button icon='add' onClick={() => setLinkOpen(true)}>
                            Ajouter une cible
                        </Button>
                    </div>
                )}

                {!guarded && canWrite && !canWriteDeploy && (
                    <span className={styles.hint}>
                        Votre rôle ne permet pas de modifier les déploiements de cet espace.
                    </span>
                )}
            </section>

            <LinkTargetDialog
                open={linkOpen}
                projectId={project.id}
                linkedIds={targetIds}
                onClose={() => setLinkOpen(false)}
                onSaved={() => {
                    setLinkOpen(false);
                    invalidate('projects.board', 'deploy.list', 'deploy.count');
                }}
            />

            <Dialog
                open={unlinking !== null}
                onClose={closeUnlink}
                title='Délier cette cible ?'
                width={460}
                onSubmit={() => unlinking !== null && void unlink(unlinking)}
                footer={
                    <>
                        <Button variant='secondary' onClick={closeUnlink} disabled={busy}>
                            Annuler
                        </Button>
                        <Button
                            variant='danger'
                            disabled={busy}
                            onClick={() => unlinking !== null && void unlink(unlinking)}
                        >
                            Délier
                        </Button>
                    </>
                }
            >
                <p className={styles.hint}>
                    <strong>{unlinkingName ?? 'Cette cible'}</strong> quitte ce projet : plus rien ne sera déclenché
                    d’ici. La cible, son historique et les autres projets qui la déploient ne sont pas touchés.
                </p>
                <ErrorNote note={unlinkError} />
            </Dialog>
        </div>
    );
}

export default Deploy;
