import { useEffect, useState } from 'react';
import type { CommandOutput, UserExportPart } from '@deveye/types';

import { errorNote } from '@/api/useResource';
import { ws, WsError } from '@/api/ws';
import { withPasswordProof } from '@/auth/proof';
import { deviceKeysFor } from '@/crypto/deviceKeys';
import { cryptoProvider } from '@/crypto/provider';
import { loadKeyring, StaleKekError } from '@/keys/ring';
import { clientModules } from '@/sdk/registry';
import { useCurrentUser } from '@/stores/currentUser';
import { TextInput } from '@/Components';
import Button from '@/Components/Button';
import ErrorNote, { type ErrorNoteInput } from '@/Components/ErrorNote';
import ChoiceCards from '@/Components/ChoiceCards';
import { Dialog } from '@/Components/Dialog';
import Switch from '@/Components/Switch';
import { formatBytesFr } from '@/format';

import { browserArchiveName, buildBrowserArchive } from './browserArchive';
import styles from './style.module.css';

interface ExportDataDialogProps {
    open: boolean;
    onClose: () => void;
}

type Scope = 'all' | 'lite';
type Preview = CommandOutput<'user.exportPreview'>;

/** Ce que seul ce navigateur sait ouvrir, tel que le dialogue le nomme. */
const BROWSER_ONLY =
    'votre coffre de mots de passe, vos notes privées, vos projets confidentiels, vos signatures gardées, vos tableaux blancs chiffrés de bout en bout';

function humanize(err: unknown): ErrorNoteInput {
    if (err instanceof WsError && err.code === 'auth_invalid')
        return { message: 'Mot de passe incorrect.', code: err.code };
    return errorNote(err, 'L’export n’a pas pu être préparé.');
}

function save(name: string, content: Blob): void {
    const url = URL.createObjectURL(content);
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
 * lui-même dans une seconde archive.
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
    const [workspaces, setWorkspaces] = useState<Preview['workspaces']>([]);
    /** La seconde archive, écrite par ce navigateur : `null` tant qu'il n'y en a pas eu besoin. */
    const [second, setSecond] = useState<'writing' | 'written' | 'partial' | 'failed' | null>(null);
    const [missing, setMissing] = useState<string[]>([]);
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
        setSecond(null);
        setMissing([]);
        local
            .send('user.exportPreview', {})
            .then((preview) => {
                setParts(preview.parts);
                setWorkspaces(preview.workspaces);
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
            const modules = clientModules().flatMap(({ manifest, client }) =>
                client.accountExport ? [{ id: manifest.id, label: manifest.label, run: client.accountExport }] : []
            );
            if (keys || modules.length > 0) {
                // L'archive est partie : une seconde qui échoue se dit, sans la retenir.
                setSecond('writing');
                try {
                    const provider = await cryptoProvider();
                    const archive = await buildBrowserArchive({
                        provider,
                        conn: local,
                        keysOf: async () => {
                            const ring = await loadKeyring(provider, local, keys?.kek ?? null);
                            if (!ring) throw new StaleKekError();
                            return ring;
                        },
                        cells: keys !== null,
                        workspaces,
                        modules,
                        leaveOut,
                        sessionKey: keys?.sessionKey ?? null
                    });
                    if (archive.blob) save(browserArchiveName(username), archive.blob);
                    setMissing(archive.failed);
                    setSecond(
                        archive.failed.length > 0
                            ? archive.blob
                                ? 'partial'
                                : 'failed'
                            : archive.blob
                              ? 'written'
                              : null
                    );
                } catch {
                    setSecond('failed');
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
                    <Button onClick={close} disabled={loading}>
                        Fermer
                    </Button>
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
                        {second === 'writing' && (
                            <p className={styles.hint}>
                                Votre navigateur écrit maintenant une seconde archive : ce que le serveur ne sait pas
                                lire. Gardez cette fenêtre ouverte jusqu’à ce qu’elle soit enregistrée.
                            </p>
                        )}
                        {(second === 'written' || second === 'partial') && (
                            <p className={styles.hint}>
                                Une seconde archive vient d’être enregistrée à côté de la première : ce que le serveur
                                ne sait pas lire, parce que votre navigateur le chiffre ({BROWSER_ONLY}). Votre
                                navigateur l’a ouvert et écrit lui-même, en clair. Gardez les deux ensemble :
                                décompressées au même endroit, elles n’en font qu’une.
                            </p>
                        )}
                        {second === 'partial' && (
                            <p className={styles.exportWarning}>
                                Cette seconde archive est incomplète ({missing.join(' ; ')}). Relancez l’export pour
                                l’obtenir en entier.
                            </p>
                        )}
                        {second === 'failed' && (
                            <p className={styles.exportWarning}>
                                La seconde archive n’a pas pu être écrite : la première ne contient pas ce que votre
                                navigateur chiffre ({BROWSER_ONLY}). Relancez l’export pour l’obtenir.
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
                            Ce que vous téléchargez contient en clair les mots de passe du coffre, vos notes privées,
                            vos projets confidentiels et vos tableaux blancs chiffrés. Gardez-le en lieu sûr, et
                            supprimez-le quand vous n’en avez plus besoin.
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
