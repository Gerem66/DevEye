import { useCallback, useEffect, useRef, useState } from 'react';
import { DEVICE_FILES_OP_EVENT, type DeviceFilesOpPush, type FileListing } from '@deveye/types';

import { deviceFiles } from '@/agentChannel/deviceFiles';
import { errorNote } from '@/api/useResource';
import { ws } from '@/api/ws';
import { joinPath } from '@/devicePath';
import { randomUuid } from '@/randomUuid';
import { acquireMetrics } from '@/stores/metricsSubscription';
import Button from '../Button';
import { Dialog } from '../Dialog';
import ErrorNote, { type ErrorNoteInput } from '../ErrorNote';
import TextInput from '../TextInput';
import styles from './DeviceFolderPicker.module.css';

interface DeviceFolderPickerProps {
    open: boolean;
    deviceId: string;
    deviceName: string;
    onClose: () => void;
    /** Appelé avec le chemin absolu du dossier choisi sur l'appareil. */
    onPick: (path: string) => void;
    /** À quoi le dossier va servir, dit par l'appelant : le composant sert la
     *  synchronisation d'un partage comme la destination d'une sauvegarde. */
    description?: string;
    /** Proposer de créer un dossier ; faux pour choisir ce qui existe déjà (ce qu'on sauvegarde). */
    allowCreate?: boolean;
}

/**
 * Mini-explorateur de dossiers d'un appareil, sur les gestes de l'explorateur
 * de fichiers : la liste d'un dossier arrive par un canal chiffré vers l'agent
 * (`deviceFiles.list`). Partagé : choisir un dossier sur une machine distante
 * n'appartient ni à CloudSync ni aux Sauvegardes.
 */
export function DeviceFolderPicker({
    open,
    deviceId,
    deviceName,
    onClose,
    onPick,
    description,
    allowCreate = true
}: DeviceFolderPickerProps) {
    const [listing, setListing] = useState<FileListing | null>(null);
    const [loading, setLoading] = useState(false);
    /** Ce que l'agent répond d'un dossier (droits, chemin absent) tient à la machine : `conflict`. */
    const [error, setError] = useState<ErrorNoteInput | null>(null);
    const [mkdirOpen, setMkdirOpen] = useState(false);
    const [mkdirName, setMkdirName] = useState('');
    /** Le dernier dossier demandé fait foi : une liste plus ancienne qui arrive après lui s'ignore. */
    const listTurn = useRef(0);
    const mutateOp = useRef('');
    /** Chemin du dossier qu'un mkdir en cours vient de créer, ouvert au succès. */
    const mkdirTarget = useRef<string | null>(null);
    /**
     * Le dossier affiché, en référence : le gestionnaire de push vit dans un
     * abonnement monté une fois, lire l'état `listing` y capturerait `null`,
     * et l'ajouter aux dépendances réabonnerait à chaque navigation.
     */
    const pathRef = useRef('/');

    const navigate = useCallback(
        (target: string) => {
            const turn = ++listTurn.current;
            setLoading(true);
            setError(null);
            deviceFiles.list(deviceId, target).then(
                (found) => {
                    if (turn !== listTurn.current) return;
                    setLoading(false);
                    setListing(found);
                    pathRef.current = found.path;
                },
                (e: unknown) => {
                    if (turn !== listTurn.current) return;
                    setLoading(false);
                    setError(errorNote(e, 'Le dossier n’a pas pu être lu.'));
                }
            );
        },
        [deviceId]
    );

    // Le verdict d'une création de dossier (`device.filesOp`) n'arrive qu'à une
    // connexion abonnée à l'appareil. Le compte de références n'interrompt pas
    // l'abonnement d'un autre écran ouvert sur la même machine.
    useEffect(() => {
        if (!open) return;
        return acquireMetrics(deviceId);
    }, [open, deviceId]);

    useEffect(() => {
        if (!open) return;
        const off = ws.onMessage((msg) => {
            if (msg.command === DEVICE_FILES_OP_EVENT && msg.payload.ok) {
                const d = msg.payload.data as DeviceFilesOpPush;
                if (d.deviceId !== deviceId || d.opId !== mutateOp.current) return;
                const created = mkdirTarget.current;
                mkdirTarget.current = null;
                // Un dossier créé s'ouvre directement ; le dossier courant a
                // changé de toute façon.
                if (d.ok) navigate(created ?? pathRef.current);
                else setError({ message: d.error ?? 'Création impossible', code: 'conflict' });
            }
        });
        // On repart de la racine : rouvrir sur une autre machine ne doit pas
        // montrer les dossiers de la précédente.
        setListing(null);
        pathRef.current = '/';
        navigate('/');
        return () => {
            off();
            // Une liste encore en route ne s'affichera plus.
            listTurn.current++;
        };
    }, [open, deviceId, navigate]);

    /** Re-liste le dossier courant (le contenu distant a pu bouger sous nous). */
    const refresh = () => navigate(listing?.path ?? '/');

    const createFolder = () => {
        const name = mkdirName.trim();
        if (name === '' || !listing) return;
        const opId = randomUuid();
        mutateOp.current = opId;
        mkdirTarget.current = joinPath(listing.path, name);
        setMkdirOpen(false);
        setError(null);
        void ws.send('agent.filesMutate', { deviceId, opId, op: 'mkdir', path: mkdirTarget.current }).catch((e) => {
            mkdirTarget.current = null;
            setError(errorNote(e, 'Création impossible.'));
        });
    };

    const dirs = (listing?.entries ?? []).filter((e) => e.kind === 'dir');

    return (
        <>
            <Dialog
                open={open}
                onClose={onClose}
                title={`Dossier sur « ${deviceName} »`}
                description={description}
                width={520}
                footer={
                    <>
                        <Button variant='secondary' onClick={onClose}>
                            Annuler
                        </Button>
                        <Button disabled={!listing} onClick={() => listing && onPick(listing.path)}>
                            Choisir ce dossier
                        </Button>
                    </>
                }
            >
                <div className={styles.pickerBar}>
                    <span className={styles.pickerPath}>{loading ? 'Chargement…' : (listing?.path ?? '—')}</span>
                    <button
                        type='button'
                        className={styles.pickerIconBtn}
                        title='Actualiser'
                        aria-label='Actualiser'
                        onClick={refresh}
                    >
                        <span className='icon icon-refresh' />
                    </button>
                    {allowCreate && (
                        <button
                            type='button'
                            className={styles.pickerIconBtn}
                            title='Nouveau dossier'
                            aria-label='Nouveau dossier'
                            disabled={!listing}
                            onClick={() => {
                                setMkdirName('');
                                setMkdirOpen(true);
                            }}
                        >
                            <span className='icon icon-folder-plus' />
                        </button>
                    )}
                </div>
                <ErrorNote note={error} />
                <div className={styles.pickerList}>
                    {listing?.parent && (
                        <button
                            type='button'
                            className={styles.pickerEntry}
                            onClick={() => navigate(listing.parent ?? '/')}
                        >
                            <span className='icon icon-arrow-left' />
                            Dossier parent
                        </button>
                    )}
                    {dirs.map((entry) => (
                        <button
                            key={entry.name}
                            type='button'
                            className={styles.pickerEntry}
                            onClick={() => navigate(joinPath(listing?.path ?? '/', entry.name))}
                        >
                            <span className='icon icon-folder' />
                            {entry.name}
                        </button>
                    ))}
                    {!loading && dirs.length === 0 && <div className={styles.mutedNote}>Aucun sous-dossier.</div>}
                </div>
            </Dialog>

            {/* Empilé au-dessus du sélecteur : il possède alors la couche de
                fermeture, donc Échap annule la saisie du nom sans refermer le
                sélecteur derrière. */}
            <Dialog
                open={allowCreate && mkdirOpen}
                onClose={() => setMkdirOpen(false)}
                title='Nouveau dossier'
                description={listing ? `Il sera créé dans ${listing.path}.` : undefined}
                width={420}
                onSubmit={createFolder}
                footer={
                    <>
                        <Button variant='secondary' onClick={() => setMkdirOpen(false)}>
                            Annuler
                        </Button>
                        <Button disabled={mkdirName.trim() === ''} onClick={createFolder}>
                            Créer
                        </Button>
                    </>
                }
            >
                <TextInput value={mkdirName} onChange={(e) => setMkdirName(e.target.value)} placeholder='Nom' />
            </Dialog>
        </>
    );
}

export default DeviceFolderPicker;
