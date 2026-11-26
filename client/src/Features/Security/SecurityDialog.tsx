import { useState } from 'react';

import { errorNote } from '@/api/useResource';
import { ws, WsError } from '@/api/ws';
import { Dialog } from '@/Components/Dialog';
import { Checkbox, TextInput } from '@/Components';
import Button from '@/Components/Button';
import ErrorNote, { type ErrorNoteInput } from '@/Components/ErrorNote';
import { unlockSession } from '@/crypto/deviceKeys';
import { disablePasswordEncryption, enablePasswordEncryption, prepareRecoveryCode } from '@/keys/account';
import { keepDeviceKeys, keyAgent } from '@/keys/agent';
import { showRecoveryCode } from '@/stores/recoveryCode';
import { setUnlocked } from '@/stores/secrecy';
import { getActiveInstanceId } from '@/stores/workspace';

import styles from './Security.module.css';

/** Les gestes sur le chiffrement du compte, remplaçables dans un test. */
export interface SecurityGestures {
    enable: typeof enablePasswordEncryption;
    disable: typeof disablePasswordEncryption;
    unlock: typeof unlockSession;
    prepareCode: typeof prepareRecoveryCode;
    keep: typeof keepDeviceKeys;
}

const GESTURES: SecurityGestures = {
    enable: enablePasswordEncryption,
    disable: disablePasswordEncryption,
    unlock: unlockSession,
    prepareCode: prepareRecoveryCode,
    keep: keepDeviceKeys
};

interface SecurityDialogProps {
    open: boolean;
    /** Whether password-based encryption is currently enabled. */
    enabled: boolean;
    /** `recovery` : faire un code de récupération plutôt qu'allumer ou éteindre le chiffrement. */
    intent: 'toggle' | 'recovery';
    /** Un code de récupération existe déjà : le nouveau le remplacera. */
    hasRecovery: boolean;
    onClose: () => void;
    /** Called after a successful enable/disable so the parent can refresh. */
    onChanged: () => void;
    gestures?: SecurityGestures;
}

type Mode = 'enable' | 'disable' | 'recovery';

function humanize(e: unknown, fallback: string): ErrorNoteInput {
    if (e instanceof WsError && e.code === 'auth_invalid') return { message: 'Mot de passe incorrect.', code: e.code };
    return errorNote(e, fallback);
}

/** Un mot de passe refusé rougit aussi son champ. */
const aboutPassword = (error: ErrorNoteInput | null): boolean =>
    error?.code === 'auth_invalid' || error?.code === 'validation';

/**
 * Manage password-based encryption from the profile: turn it on (optionally
 * with a recovery code, shown once) or off, or make a new recovery code. The
 * device does the key work: it draws the code and the browser's key, and the
 * server receives only what it cannot open. Toggling re-wraps keys; the
 * encrypted content itself is never rewritten.
 */
export function SecurityDialog({
    open,
    enabled,
    intent,
    hasRecovery,
    onClose,
    onChanged,
    gestures = GESTURES
}: SecurityDialogProps) {
    const [password, setPassword] = useState('');
    const [wantRecovery, setWantRecovery] = useState(true);
    const [error, setError] = useState<ErrorNoteInput | null>(null);
    const [loading, setLoading] = useState(false);

    const mode: Mode = intent === 'recovery' ? 'recovery' : enabled ? 'disable' : 'enable';

    const reset = () => {
        setPassword('');
        setWantRecovery(true);
        setError(null);
        setLoading(false);
    };

    const close = () => {
        reset();
        onClose();
    };

    /** Un geste sous le mot de passe saisi : un seul à la fois, et son refus sous le champ. */
    const withPassword = async (fallback: string, run: () => Promise<void>): Promise<void> => {
        if (loading) return;
        if (!password) return setError({ message: 'Mot de passe requis.', code: 'validation' });
        setLoading(true);
        setError(null);
        try {
            await run();
            close();
        } catch (e) {
            setError(humanize(e, fallback));
        } finally {
            setLoading(false);
        }
    };

    const onEnable = () =>
        withPassword("Échec de l'activation.", async () => {
            const { keys, recoveryCode } = await gestures.enable(ws, password, wantRecovery);
            // La clé du navigateur vient de changer : l'onglet lâche l'ancienne et prend la neuve.
            keyAgent.forget(getActiveInstanceId());
            await gestures.keep(getActiveInstanceId(), keys).catch(() => {});
            setUnlocked(true);
            onChanged();
            if (recoveryCode) showRecoveryCode({ reason: 'enabled', code: recoveryCode, replaces: false });
        });

    const onDisable = () =>
        withPassword('Échec de la désactivation.', async () => {
            await gestures.disable(ws, password);
            keyAgent.forget(getActiveInstanceId());
            setUnlocked(true);
            onChanged();
        });

    const onRegenerate = () =>
        withPassword('Échec de la création du code.', async () => {
            const keys = await gestures.unlock(ws, password);
            if (!keys) throw new WsError('conflict', "Le chiffrement par mot de passe n'est pas activé");
            const renewal = await gestures.prepareCode(ws, keys);
            setUnlocked(true);
            const posed = (): void => {
                onChanged();
                void keyAgent.refresh(getActiveInstanceId()).catch(() => {});
            };
            showRecoveryCode({ reason: 'asked', replaces: hasRecovery, onDone: posed, ...renewal });
        });

    if (mode === 'recovery') {
        return (
            <Dialog
                open={open}
                onClose={close}
                title={hasRecovery ? 'Nouveau code de récupération' : 'Créer un code de récupération'}
                description={
                    hasRecovery
                        ? 'Le nouveau code remplacera l’actuel une fois que vous l’aurez noté. Saisissez votre mot de passe pour le créer.'
                        : 'Si vous oubliez votre mot de passe, ce code permettra d’en choisir un nouveau sans perdre vos données. Saisissez votre mot de passe pour le créer.'
                }
                onSubmit={() => void onRegenerate()}
                footer={
                    <>
                        <Button variant='secondary' onClick={close} disabled={loading}>
                            Annuler
                        </Button>
                        <Button onClick={() => void onRegenerate()} disabled={loading}>
                            {loading ? 'Création…' : 'Créer le code'}
                        </Button>
                    </>
                }
            >
                <TextInput
                    type='password'
                    enableShowHideButton
                    autoComplete='current-password'
                    placeholder='Mot de passe'
                    value={password}
                    invalid={aboutPassword(error)}
                    onChange={(e) => setPassword(e.target.value)}
                />
                <ErrorNote note={error} />
            </Dialog>
        );
    }

    if (mode === 'disable') {
        return (
            <Dialog
                open={open}
                onClose={close}
                title='Désactiver le chiffrement par mot de passe'
                description='Vos données seront de nouveau protégées par la clé du serveur uniquement. Saisissez votre mot de passe pour confirmer.'
                onSubmit={() => void onDisable()}
                footer={
                    <>
                        <Button variant='secondary' onClick={close} disabled={loading}>
                            Annuler
                        </Button>
                        <Button variant='danger' onClick={() => void onDisable()} disabled={loading}>
                            {loading ? 'Désactivation…' : 'Désactiver'}
                        </Button>
                    </>
                }
            >
                <TextInput
                    type='password'
                    enableShowHideButton
                    autoComplete='current-password'
                    placeholder='Mot de passe'
                    value={password}
                    invalid={aboutPassword(error)}
                    onChange={(e) => setPassword(e.target.value)}
                />
                <ErrorNote note={error} />
            </Dialog>
        );
    }

    return (
        <Dialog
            open={open}
            onClose={close}
            title='Activer le chiffrement par mot de passe'
            description='Vos notes privées, votre coffre, vos projets confidentiels et vos boîtes mail protégées seront verrouillés par votre mot de passe. Même en cas de vol de la base, ils resteront illisibles sans celui-ci.'
            onSubmit={() => void onEnable()}
            footer={
                <>
                    <Button variant='secondary' onClick={close} disabled={loading}>
                        Annuler
                    </Button>
                    <Button onClick={() => void onEnable()} disabled={loading}>
                        {loading ? 'Activation…' : 'Activer'}
                    </Button>
                </>
            }
        >
            <div className={styles.form}>
                <label className={styles.field}>
                    <span className={styles.fieldLabel}>Mot de passe</span>
                    <TextInput
                        type='password'
                        enableShowHideButton
                        autoComplete='current-password'
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                    />
                </label>
                <Checkbox checked={wantRecovery} onChange={setWantRecovery}>
                    Générer un code de récupération (si vous oubliez votre mot de passe, vos données seront
                    irrécupérables sans ce code)
                </Checkbox>
                <ErrorNote note={error} />
            </div>
        </Dialog>
    );
}
