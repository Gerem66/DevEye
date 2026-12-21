import { useEffect, useState } from 'react';

import { errorNote } from '@/api/useResource';
import Button from '@/Components/Button';
import { Dialog } from '@/Components/Dialog';
import ErrorNote, { type ErrorNoteInput } from '@/Components/ErrorNote';
import { copyText } from '@/copyText';
import {
    closeRecoveryCode,
    confirmRecoveryCode,
    useRecoveryCodeNotice,
    type RecoveryCodeNotice
} from '@/stores/recoveryCode';

import styles from './RecoveryCodeDialog.module.css';

function title({ reason, replaces }: RecoveryCodeNotice): string {
    if (reason === 'renewal') return 'Votre code de récupération change';
    return reason === 'asked' && replaces ? 'Nouveau code de récupération' : 'Code de récupération';
}

/** Ce qui attend un code que personne n'a demandé : rien ne se chiffre dans le navigateur avant lui. */
const UNTIL_NOTED =
    'Notez celui-ci à la place de l’ancien : il ne sera plus affiché. L’ancien reste valable tant que vous n’avez pas confirmé, et ce qui est chiffré dans votre navigateur reste fermé d’ici là.';

function describe({ reason, replaces, serverDrawn }: RecoveryCodeNotice): string {
    if (reason === 'enabled') {
        return 'Si vous oubliez votre mot de passe, ce code est le seul moyen de retrouver vos données. Notez-le en lieu sûr : il ne sera plus affiché.';
    }
    if (reason === 'asked') {
        return replaces
            ? 'Notez ce code en lieu sûr : il ne sera plus affiché. Il remplacera l’actuel dès que vous aurez confirmé.'
            : 'Si vous oubliez votre mot de passe, ce code est le seul moyen de retrouver vos données. Notez-le en lieu sûr : il ne sera plus affiché, et servira dès que vous aurez confirmé.';
    }
    return serverDrawn
        ? `Les codes de récupération sont maintenant créés par votre appareil, sans que le service les connaisse. ${UNTIL_NOTED}`
        : `Votre compte a une nouvelle clé de chiffrement, que votre code de récupération actuel ne connaît pas. ${UNTIL_NOTED}`;
}

/**
 * La fenêtre où un code de récupération se montre, une fois. Montée une fois
 * dans la coquille ; s'ouvre quand `stores/recoveryCode` en tient un. Elle ne se
 * ferme que par ses boutons : un code qu'on n'a pas noté ne se retrouve pas. Un
 * code pas encore posé l'est à « J'ai noté mon code », jamais avant.
 */
export default function RecoveryCodeDialog() {
    const notice = useRecoveryCodeNotice();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<ErrorNoteInput | null>(null);
    const [copied, setCopied] = useState<boolean | null>(null);

    const code = notice?.code;
    useEffect(() => {
        setSaving(false);
        setError(null);
        setCopied(null);
    }, [code]);

    const confirm = async (): Promise<void> => {
        if (!notice || saving) return;
        setError(null);
        if (notice.commit) {
            setSaving(true);
            try {
                await notice.commit();
            } catch (e) {
                setError(errorNote(e, 'Le code n’a pas pu être enregistré.'));
                return;
            } finally {
                setSaving(false);
            }
        }
        confirmRecoveryCode();
    };

    // Un code que personne n'a demandé ne s'écarte que si son enregistrement échoue : l'ancien vaut toujours.
    const canLeave = notice?.reason === 'asked' || (notice?.reason === 'renewal' && error !== null);

    return (
        <Dialog
            open={notice !== null}
            onClose={() => {}}
            dismissible={false}
            closeButton={false}
            autoFocus={false}
            title={notice ? title(notice) : undefined}
            description={notice ? describe(notice) : undefined}
            onSubmit={() => void confirm()}
            footer={
                <>
                    {canLeave && (
                        <Button variant='secondary' onClick={closeRecoveryCode} disabled={saving}>
                            {notice?.reason === 'asked' ? 'Annuler' : 'Plus tard'}
                        </Button>
                    )}
                    <Button variant='secondary' onClick={() => void copyText(code ?? '').then(setCopied)}>
                        {copied === null ? 'Copier' : copied ? 'Copié' : 'Copie impossible'}
                    </Button>
                    <Button onClick={() => void confirm()} disabled={saving}>
                        {saving ? 'Enregistrement…' : 'J’ai noté mon code'}
                    </Button>
                </>
            }
        >
            <code className={styles.code}>{code}</code>
            <ErrorNote note={error} />
        </Dialog>
    );
}
