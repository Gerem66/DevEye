import { useEffect, useMemo, useState } from 'react';
import {
    Button,
    CopyButton,
    Dialog,
    errorNote,
    ErrorNote,
    httpFetch,
    httpGet,
    useActiveWorkspace,
    useCurrentUser,
    type ErrorNoteInput
} from 'deveye-sdk-client';
import {
    AGENT_TARGETS,
    agentTargetsResponseSchema,
    type AgentOs,
    type AgentTargetsResponse,
    type AgentTargetStatus
} from '@deveye/types';

import styles from './style.module.css';

/** OS families in picker order, with their display label + tagline. */
const OS_GROUPS: { os: AgentOs; label: string; hint: string }[] = [
    { os: 'macos', label: 'Apple', hint: 'macOS, Intel & Silicon' },
    { os: 'linux', label: 'Linux', hint: 'x64, ARM64, Raspberry Pi' },
    { os: 'windows', label: 'Windows', hint: 'x64, x86, ARM64' }
];

/** La commande qui calcule l'empreinte d'un fichier, sur le système de l'appareil. */
const HASH_COMMAND: Record<AgentOs, (filename: string) => string> = {
    linux: (f) => `sha256sum ${f}`,
    macos: (f) => `shasum -a 256 ${f}`,
    windows: (f) => `Get-FileHash ${f}`
};

/** Human-readable file size (binaries are a few MB). */
function formatSize(bytes: number | null): string {
    if (bytes === null) return '';
    const mb = bytes / (1024 * 1024);
    if (mb >= 1) return `${mb.toFixed(1)} Mo`;
    return `${Math.max(1, Math.round(bytes / 1024))} Ko`;
}

/** Le jeu d'agents que le serveur propose, et où en est sa synchronisation. */
type Served = Pick<AgentTargetsResponse, 'agentVersion' | 'serverVersion' | 'sync'>;

const CHECK_SYNC =
    'Vérifiez la synchronisation des agents : AGENT_REPO, le jeton de téléchargement et le build de la CI.';

/**
 * Ce qui cloche dans le jeu servi, une fois la synchronisation arrêtée sur
 * son verdict ; `null` quand il est bon ou qu'elle travaille encore.
 * L'administrateur lit où réparer, les autres ce qu'ils peuvent signaler.
 */
function servedTrouble({ agentVersion, serverVersion, sync }: Served, isAdmin: boolean): string | null {
    if (sync === 'error') {
        return isAdmin
            ? `Aucun binaire d’agent sur ce serveur. ${CHECK_SYNC}`
            : 'Aucun agent n’est disponible au téléchargement sur ce DevEye pour le moment.';
    }
    if (sync !== 'warning') return null;
    if (isAdmin) {
        const served = agentVersion === null ? 'Agents de version inconnue' : `Agents en v${agentVersion}`;
        return `${served}, alors que ce serveur est en v${serverVersion}. ${CHECK_SYNC}`;
    }
    const gap = agentVersion === null ? `v${serverVersion} attendue` : `v${agentVersion} au lieu de v${serverVersion}`;
    return `Les agents proposés ici ne sont pas à la bonne version (${gap}).`;
}

/**
 * Two-step "Télécharger l'agent" picker: an OS, then the architecture.
 * Availability comes from `/api/agent/targets`; targets without a shipped binary
 * are disabled. Both routes stay HTTP: they serve binaries, which the socket
 * does not carry.
 */
export function DownloadAgent({ open, onClose }: { open: boolean; onClose: () => void }) {
    // Les deux routes exigent le droit d'appairer dans l'espace visé : elles
    // n'ont pas de session de socket pour le déduire.
    const workspaceId = useActiveWorkspace()?.id;
    const isAdmin = useCurrentUser()?.role === 'admin';
    const [os, setOs] = useState<AgentOs | null>(null);
    const [statuses, setStatuses] = useState<AgentTargetStatus[]>([]);
    const [served, setServed] = useState<Served | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<ErrorNoteInput | null>(null);
    /** Cible en cours de téléchargement (un seul à la fois). */
    const [downloading, setDownloading] = useState<string | null>(null);
    /** Le dernier binaire enregistré, dont l'empreinte se compare avant de le lancer. */
    const [saved, setSaved] = useState<{ os: AgentOs; filename: string; sha256: string } | null>(null);

    // Back to the OS step and reload availability each time the dialog opens.
    useEffect(() => {
        if (!open) return;
        setOs(null);
        setSaved(null);
        setError(null);
        setLoading(true);
        httpGet(`/api/agent/targets?workspace=${workspaceId ?? ''}`, agentTargetsResponseSchema)
            .then((res) => {
                setStatuses(res.targets);
                setServed({ agentVersion: res.agentVersion, serverVersion: res.serverVersion, sync: res.sync });
            })
            .catch((e: unknown) => setError(errorNote(e, 'Impossible de récupérer les versions disponibles.')))
            .finally(() => setLoading(false));
    }, [open, workspaceId]);

    // id -> availability, merged onto the static AGENT_TARGETS metadata.
    const statusById = useMemo(() => new Map(statuses.map((s) => [s.id, s])), [statuses]);

    /**
     * Télécharge un binaire par `httpFetch`, authentifié comme la session : une
     * navigation `<a href download>` échappe au rejeu sur 401, et le navigateur
     * enregistrerait l'enveloppe JSON du 401 sous le nom du binaire. L'ancre ne
     * sert qu'à déclencher l'enregistrement du blob.
     */
    const download = async (id: AgentTargetStatus['id'], os: AgentOs, filename: string) => {
        setError(null);
        setSaved(null);
        setDownloading(id);
        try {
            const res = await httpFetch(`/api/agent/download/${id}?workspace=${workspaceId ?? ''}`);
            if (!res.ok) {
                // Un binaire absent manque à l'instance ; une session échue ou un droit refusé se suffisent.
                setError(
                    res.status === 404
                        ? { message: 'Binaire indisponible pour cette plateforme sur ce serveur.', code: null }
                        : {
                              message: `Téléchargement refusé par le serveur (${res.status}).`,
                              code: res.status === 401 ? 'auth_expired' : res.status === 403 ? 'forbidden' : null
                          }
                );
                return;
            }
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            a.click();
            // Révoqué au tour suivant : révoquer tout de suite couperait
            // l'enregistrement que le clic vient à peine de lancer.
            setTimeout(() => URL.revokeObjectURL(url), 0);
            const sha256 = statusById.get(id)?.sha256;
            if (sha256) setSaved({ os, filename, sha256 });
        } catch (e) {
            setError(errorNote(e, 'Téléchargement impossible.'));
        } finally {
            setDownloading(null);
        }
    };

    const trouble = served === null ? null : servedTrouble(served, isAdmin);
    const syncing = served?.sync === 'pending' || served?.sync === 'running';

    const title = os ? `Agent pour ${OS_GROUPS.find((g) => g.os === os)?.label}` : "Télécharger l'agent";

    return (
        <Dialog
            open={open}
            onClose={onClose}
            title={title}
            description={
                os
                    ? 'Choisissez la version correspondant à votre processeur.'
                    : "Choisissez le système de l'appareil à monitorer."
            }
            width={440}
            headerAction={
                os ? (
                    <button className={styles.iconBtn} onClick={() => setOs(null)} title='Retour' aria-label='Retour'>
                        <span className='icon icon-arrow-left' />
                    </button>
                ) : undefined
            }
            footer={
                <Button variant='secondary' onClick={onClose}>
                    Fermer
                </Button>
            }
        >
            <ErrorNote note={error} />

            {/* Sans code, le bandeau offre le signalement : l'écart ne se répare pas d'ici. */}
            {trouble !== null && !isAdmin && <ErrorNote note={{ message: trouble, code: null }} />}

            {trouble !== null && isAdmin ? (
                <p className={`${styles.agentVersion} ${styles.agentVersionWarn}`}>
                    <span className='icon icon-info' />
                    {trouble}
                </p>
            ) : syncing ? (
                <p className={styles.agentVersion}>
                    Les agents de ce DevEye se mettent à jour. Réessayez dans quelques minutes pour avoir la dernière
                    version.
                </p>
            ) : (
                trouble === null &&
                served !== null &&
                served.agentVersion !== null && (
                    <p className={styles.agentVersion}>Version de l’agent : v{served.agentVersion}</p>
                )
            )}

            {os === null ? (
                <div className={styles.osGrid}>
                    {OS_GROUPS.map((g) => (
                        <button key={g.os} className={styles.osTile} onClick={() => setOs(g.os)}>
                            <span className={styles.osName}>{g.label}</span>
                            <span className={styles.osHint}>{g.hint}</span>
                            <span className={`icon icon-chevron ${styles.osChevron}`} />
                        </button>
                    ))}
                </div>
            ) : (
                <div className={styles.archList}>
                    {AGENT_TARGETS.filter((t) => t.os === os).map((t) => {
                        const status = statusById.get(t.id);
                        const available = status?.available ?? false;
                        return (
                            <button
                                key={t.id}
                                type='button'
                                className={`${styles.archRow} ${available ? '' : styles.archRowDisabled}`}
                                disabled={!available || downloading !== null}
                                onClick={() => void download(t.id, t.os, t.filename)}
                            >
                                <span className={styles.archLabel}>{t.label}</span>
                                {downloading === t.id ? (
                                    <span className={styles.archMeta}>Téléchargement…</span>
                                ) : loading && !status ? (
                                    <span className={styles.archMeta}>…</span>
                                ) : available ? (
                                    <span className={styles.archMeta}>{formatSize(status?.sizeBytes ?? null)}</span>
                                ) : (
                                    <span className={styles.archMeta}>Indisponible</span>
                                )}
                            </button>
                        );
                    })}
                </div>
            )}

            {saved && saved.os === os && (
                <div className={styles.checksum}>
                    <span className={styles.checksumTitle}>Empreinte SHA-256 de {saved.filename}</span>
                    <div className={styles.checksumRow}>
                        <code className={styles.checksumValue}>{saved.sha256}</code>
                        <CopyButton value={saved.sha256} label='Copier l’empreinte' />
                    </div>
                    <span className={styles.checksumHint}>
                        À comparer, avant de lancer le binaire, à ce que donne{' '}
                        <code>{HASH_COMMAND[saved.os](saved.filename)}</code>
                    </span>
                </div>
            )}
        </Dialog>
    );
}
