import { useState } from 'react';

import { ApiError, changePassword } from '@/api/http';
import { ws, WsError } from '@/api/ws';
import { Dialog } from '@/Components/Dialog';
import { TextInput } from '@/Components';
import Button from '@/Components/Button';
import ErrorNote, { type ErrorNoteInput } from '@/Components/ErrorNote';
import { changeAccountPassword } from '@/keys/account';
import { keepDeviceKeys, keyAgent } from '@/keys/agent';
import { getActiveInstanceId } from '@/stores/workspace';

import styles from './style.module.css';

interface PasswordDialogProps {
    open: boolean;
    onClose: () => void;
    /** Le changement lui-même, remplaçable dans un test. */
    change?: (current: string, next: string) => Promise<void>;
}

const MIN_LENGTH = 8;

/**
 * Change le mot de passe du compte où l'on se trouve. Quand il en chiffre les
 * données, les clés du navigateur partent ré-emballées sous le nouveau, dans la
 * même requête, et l'onglet garde celles qu'il vient d'en tirer.
 */
async function changeHere(current: string, next: string): Promise<void> {
    const { keys } = await changeAccountPassword(ws, { current, next }, (material) =>
        changePassword({ currentPassword: current, newPassword: next, ...material })
    );
    if (!keys) return;
    const instanceId = getActiveInstanceId();
    keyAgent.forget(instanceId);
    await keepDeviceKeys(instanceId, keys).catch(() => {});
}

/** Le refus vient de la requête ou, pour un compte chiffré, du déverrouillage qui la précède. */
function humanizeError(err: unknown): string {
    if (!(err instanceof ApiError) && !(err instanceof WsError)) return 'Une erreur est survenue.';
    switch (err.code) {
        case 'auth_invalid':
            return 'Mot de passe actuel incorrect.';
        case 'validation':
            return "Le nouveau mot de passe est invalide ou identique à l'actuel.";
        case 'auth_required':
        case 'auth_expired':
            return 'Session expirée, reconnectez-vous.';
        case 'rate_limited':
            return 'Trop de tentatives, réessayez plus tard.';
        case 'network':
        case 'closed':
        case 'timeout':
            return 'Serveur injoignable.';
        default:
            return err.message || 'Une erreur est survenue.';
    }
}

export function PasswordDialog({ open, onClose, change = changeHere }: PasswordDialogProps) {
    const [current, setCurrent] = useState('');
    const [next, setNext] = useState('');
    const [confirm, setConfirm] = useState('');
    const [error, setError] = useState<ErrorNoteInput | null>(null);
    const [loading, setLoading] = useState(false);
    const [done, setDone] = useState(false);

    const reset = () => {
        setCurrent('');
        setNext('');
        setConfirm('');
        setError(null);
        setLoading(false);
        setDone(false);
    };

    const close = () => {
        reset();
        onClose();
    };

    const onSubmit = async () => {
        if (loading) return;
        if (!current || !next || !confirm) {
            setError({ message: 'Tous les champs sont requis.', code: 'validation' });
            return;
        }
        if (next.length < MIN_LENGTH) {
            setError({
                message: `Le nouveau mot de passe doit contenir au moins ${MIN_LENGTH} caractères.`,
                code: 'validation'
            });
            return;
        }
        if (next !== confirm) {
            setError({ message: 'La confirmation ne correspond pas.', code: 'validation' });
            return;
        }
        if (next === current) {
            setError({ message: "Le nouveau mot de passe doit être différent de l'actuel.", code: 'validation' });
            return;
        }

        setError(null);
        setLoading(true);
        try {
            await change(current, next);
            setDone(true);
        } catch (err) {
            const refused = err instanceof ApiError || err instanceof WsError;
            setError({ message: humanizeError(err), code: refused ? err.code : null });
        } finally {
            setLoading(false);
        }
    };

    return (
        <Dialog
            open={open}
            onClose={close}
            title='Modifier le mot de passe'
            onSubmit={() => (done ? close() : void onSubmit())}
            footer={
                done ? (
                    <Button onClick={close}>Fermer</Button>
                ) : (
                    <>
                        <Button variant='secondary' onClick={close} disabled={loading}>
                            Annuler
                        </Button>
                        <Button onClick={() => void onSubmit()} disabled={loading}>
                            {loading ? 'Enregistrement…' : 'Enregistrer'}
                        </Button>
                    </>
                )
            }
        >
            {done ? (
                <p className={styles.formSuccess}>Votre mot de passe a été modifié.</p>
            ) : (
                <div className={styles.form}>
                    <label className={styles.field}>
                        <span className={styles.fieldLabel}>Mot de passe actuel</span>
                        <TextInput
                            type='password'
                            enableShowHideButton
                            autoComplete='current-password'
                            value={current}
                            onChange={(e) => setCurrent(e.target.value)}
                        />
                    </label>
                    <label className={styles.field}>
                        <span className={styles.fieldLabel}>Nouveau mot de passe</span>
                        <TextInput
                            type='password'
                            enableShowHideButton
                            autoComplete='new-password'
                            value={next}
                            onChange={(e) => setNext(e.target.value)}
                        />
                    </label>
                    <label className={styles.field}>
                        <span className={styles.fieldLabel}>Confirmer le nouveau mot de passe</span>
                        <TextInput
                            type='password'
                            enableShowHideButton
                            autoComplete='new-password'
                            value={confirm}
                            onChange={(e) => setConfirm(e.target.value)}
                        />
                    </label>
                    <ErrorNote note={error} />
                </div>
            )}
        </Dialog>
    );
}
