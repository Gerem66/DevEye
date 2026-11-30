import { useEffect, useState } from 'react';
import type { UserExportPart } from '@deveye/types';

import { errorNote } from '@/api/useResource';
import { ws, WsError } from '@/api/ws';
import { withPasswordProof } from '@/auth/proof';
import { deviceKeysFor } from '@/crypto/deviceKeys';
import { cryptoProvider } from '@/crypto/provider';
import { loadKeyring, StaleKekError } from '@/keys/ring';
import { useCurrentUser } from '@/stores/currentUser';
import { TextInput } from '@/Components';
import Button from '@/Components/Button';
import ErrorNote, { type ErrorNoteInput } from '@/Components/ErrorNote';
import ChoiceCards from '@/Components/ChoiceCards';
import { Dialog } from '@/Components/Dialog';
import Switch from '@/Components/Switch';
import { formatBytesFr } from '@/format';

import { buildExportCompanion, companionFileName } from './exportCompanion';
import styles from './style.module.css';

interface ExportDataDialogProps {
    open: boolean;
    onClose: () => void;
}

type Scope = 'all' | 'lite';

function humanize(err: unknown): ErrorNoteInput {
    if (err instanceof WsError && err.code === 'auth_invalid')
        return { message: 'Mot de passe incorrect.', code: err.code };
    return errorNote(err, 'L’export n’a pas pu être préparé.');
}

function save(name: string, content: string): void {
    const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * L'export de toutes les données du compte. Le mot de passe est redemandé :
 * l'archive porte en clair ce qu'il protège. Elle s'écrit pendant son
 * téléchargement et n'existe nulle part ailleurs ; le lien ne sert qu'une fois.
 * Ce que le serveur ne sait pas lire, ce navigateur l'ouvre et l'enregistre
 * lui-même dans un second fichier.
 */
export function ExportDataDialog({ open, onClose }: ExportDataDialogProps) {
    const [parts, setParts] = useState<UserExportPart[] | null>(null);
    const [foreign, setForeign] = useState(0);
    const [scope, setScope] = useState<Scope>('all');
    const [kept, setKept] = useState<Record<string, boolean>>({});
    const [password, setPassword] = useState('');
    const [error, setError] = useState<ErrorNoteInput | null>(null);
    const [loading, setLoading] = useState(false);
    const [started, setStarted] = useState(false);
    /** Le second fichier, écrit par ce navigateur : `null` tant qu'il n'y en a pas eu besoin. */
    const [companion, setCompanion] = useState<'written' | 'failed' | null>(null);
    const username = useCurrentUser()?.username ?? 'compte';
    // Le compte de cette instance, même quand un espace distant est affiché : le lien s'ouvre avec son cookie.
    const local = ws.connectionFor(null);

    useEffect(() => {
        if (!open || !local) return;
        setParts(null);
        setScope('all');
        setKept({});
        setPassword('');
        setError(null);
        setStarted(false);
        setCompanion(null);
        local
            .send('user.exportPreview', {})
            .then((preview) => {
                setParts(preview.parts);
                setForeign(preview.foreignWorkspaces);
            })
            .catch((e: unknown) => setError(errorNote(e, 'Les données du compte sont illisibles.')));
    }, [open, local]);

    const optional = (parts ?? []).filter((part) => part.optional && part.bytes > 0);
    const single = optional.length === 1 ? optional[0] : null;
    const leaveOut = single
        ? scope === 'lite'
            ? [single.key]
            : []
        : optional.filter((part) => kept[part.key] === false).map((part) => part.key);
    const bytes = (parts ?? [])
        .filter((part) => !leaveOut.includes(part.key))
        .reduce((sum, part) => sum + part.bytes, 0);

    const close = (): void => {
        if (loading) return;
        onClose();
    };

    const onSubmit = async (): Promise<void> => {
        if (loading || !local) return;
        if (!password) {
            setError({ message: 'Le mot de passe est requis.', code: 'validation' });
            return;
        }
        setError(null);
        setLoading(true);
        try {
            // Un compte chiffré prête la clé qui déverrouille ses données, le temps de cet export.
            const keys = await deviceKeysFor(local, password);
            const { url } = await withPasswordProof(
                password,
                (proof) => local.send('user.exportPrepare', { proof, sessionKey: keys?.sessionKey, leaveOut }),
                { on: 'here' }
            );
            const link = document.createElement('a');
            link.href = url;
            // Un refus du serveur reste un téléchargement raté, jamais une page qui remplace l'app.
            link.download = '';
            document.body.appendChild(link);
            link.click();
            link.remove();
            setPassword('');
            setStarted(true);
            if (keys) {
                // L'archive est partie : un second fichier qui échoue se dit, sans la retenir.
                try {
                    const provider = await cryptoProvider();
                    const written = await buildExportCompanion(provider, local, async () => {
                        const ring = await loadKeyring(provider, local, keys.kek);
                        if (!ring) throw new StaleKekError();
                        return ring;
                    });
                    if (written) {
                        save(companionFileName(username), `${JSON.stringify(written, null, 2)}\n`);
                        setCompanion('written');
                    }
                } catch {
                    setCompanion('failed');
                }
            }
        } catch (err) {
            setError(humanize(err));
        } finally {
            setLoading(false);
        }
    };

    return (
        <Dialog
            open={open}
            onClose={close}
            title='Exporter mes données'
            onSubmit={started ? close : () => void onSubmit()}
            footer={
                started ? (
                    <Button onClick={close}>Fermer</Button>
                ) : (
                    <>
                        <Button variant='secondary' onClick={close} disabled={loading}>
                            Annuler
                        </Button>
                        <Button icon='download' onClick={() => void onSubmit()} disabled={loading || parts === null}>
                            {loading ? 'Préparation…' : 'Télécharger l’archive'}
                        </Button>
                    </>
                )
            }
        >
            <div className={styles.form}>
                {started ? (
                    <>
                        <p className={styles.formSuccess}>
                            Le téléchargement a commencé. Le lien ne sert qu’une fois et expire au bout de cinq minutes
                            : si rien ne vient, recommencez.
                        </p>
                        {companion === 'written' && (
                            <p className={styles.hint}>
                                Un second fichier vient d’être enregistré à côté de l’archive : ce que le serveur ne
                                sait pas lire, parce que votre navigateur le chiffre (votre coffre de mots de passe, vos
                                notes privées, vos projets confidentiels, vos signatures gardées). Votre navigateur l’a
                                ouvert et écrit lui-même, en clair. Gardez les deux ensemble.
                            </p>
                        )}
                        {companion === 'failed' && (
                            <p className={styles.exportWarning}>
                                Le second fichier n’a pas pu être écrit : l’archive ne contient pas ce que votre
                                navigateur chiffre (votre coffre de mots de passe, vos notes privées, vos projets
                                confidentiels, vos signatures gardées). Relancez l’export pour l’obtenir.
                            </p>
                        )}
                    </>
                ) : (
                    <>
                        <p className={styles.hint}>
                            Une archive .zip de tout ce que contient votre compte : votre profil, chaque espace que vous
                            possédez et, dans chacun, les données de chaque fonctionnalité. Elle se fabrique pendant le
                            téléchargement et n’est gardée nulle part.
                            {foreign > 0 &&
                                ` Les ${foreign} espace(s) dont vous n’êtes que membre y sont listés, sans leurs données, qui appartiennent à leur propriétaire.`}
                        </p>
                        {single && (
                            <ChoiceCards<Scope>
                                value={scope}
                                onChange={setScope}
                                aria-label='Contenu de l’archive'
                                options={[
                                    {
                                        value: 'all',
                                        label: 'Tout',
                                        description: `Toutes vos données, ${single.label} compris (${formatBytesFr(single.bytes)}).`
                                    },
                                    {
                                        value: 'lite',
                                        label: `Tout sauf ${single.label}`,
                                        description: `Une archive plus légère, sans ${single.label}.`
                                    }
                                ]}
                            />
                        )}
                        {optional.length > 1 &&
                            optional.map((part) => (
                                <Switch
                                    key={part.key}
                                    checked={kept[part.key] !== false}
                                    onChange={(checked) => setKept({ ...kept, [part.key]: checked })}
                                    label={`Inclure ${part.label}`}
                                    hint={formatBytesFr(part.bytes)}
                                />
                            ))}
                        {bytes > 0 && (
                            <p className={styles.hint}>
                                Les fichiers de l’archive pèsent environ {formatBytesFr(bytes)}.
                            </p>
                        )}
                        <p className={styles.exportWarning}>
                            Ce que vous téléchargez contient en clair les mots de passe du coffre, vos notes privées et
                            vos projets confidentiels. Gardez-le en lieu sûr, et supprimez-le quand vous n’en avez plus
                            besoin.
                        </p>
                        <label className={styles.field}>
                            <span className={styles.fieldLabel}>Votre mot de passe, pour confirmer</span>
                            <TextInput
                                type='password'
                                enableShowHideButton
                                autoComplete='current-password'
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                            />
                        </label>
                    </>
                )}
                <ErrorNote note={error} />
            </div>
        </Dialog>
    );
}
