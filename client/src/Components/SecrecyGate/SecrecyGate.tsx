import { useState } from 'react';

import { errorNote } from '@/api/useResource';
import { ws, WsError } from '@/api/ws';
import { Dialog } from '@/Components/Dialog';
import ErrorNote, { type ErrorNoteInput } from '@/Components/ErrorNote';
import { TextInput } from '@/Components';
import Button from '@/Components/Button';
import { deviceKeysOf, unlockSession, type DeriveKeys } from '@/crypto/deviceKeys';
import { keepDeviceKeys } from '@/keys/agent';
import { cancelUnlock, resolveUnlock, useSecrecy, useUnlockTarget } from '@/stores/secrecy';
import { getActiveInstanceId } from '@/stores/workspace';

/**
 * App-level prompt for password-based encryption. Mounted once; opens whenever
 * a feature calls `ensureUnlocked()` (typically after a `locked` error). The
 * password is turned into the account's keys here and goes no further: the
 * server receives the session key, and holds the DEK it opens for the session;
 * the tab keeps the key that opens the browser's own keys.
 */
export default function SecrecyGate({
    derive = deviceKeysOf,
    keep = keepDeviceKeys
}: {
    derive?: DeriveKeys;
    keep?: typeof keepDeviceKeys;
}) {
    const { prompting } = useSecrecy();
    const promptFor = useUnlockTarget();
    const [password, setPassword] = useState('');
    const [error, setError] = useState<string | null>(null);
    /** L'échec qui ne tient pas au mot de passe saisi. */
    const [failure, setFailure] = useState<ErrorNoteInput | null>(null);
    const [loading, setLoading] = useState(false);

    const reset = () => {
        setPassword('');
        setError(null);
        setFailure(null);
        setLoading(false);
    };

    const onCancel = () => {
        reset();
        cancelUnlock();
    };

    const onSubmit = async () => {
        if (loading) return;
        if (!password) {
            setError('Mot de passe requis');
            return;
        }
        setLoading(true);
        setError(null);
        setFailure(null);
        try {
            // Le coffre d'une autre instance s'ouvre sur SA socket : le mot de
            // passe est celui du compte de là-bas, et ne passe que par elle.
            const conn = promptFor ? ws.connectionFor(promptFor.instanceId) : ws;
            if (!conn) throw new WsError('closed', 'Instance distante déconnectée');
            const keys = await unlockSession(conn, password, derive);
            // Les clés du navigateur de l'instance déverrouillée : celles d'une autre
            // que l'active servent à ce qui y arrive depuis ici (une copie). Un échec
            // ne retient pas la session, qui est ouverte : elles se redemanderont
            // au besoin.
            if (keys) await keep(promptFor ? promptFor.instanceId : getActiveInstanceId(), keys).catch(() => {});
            reset();
            resolveUnlock();
        } catch (e) {
            if (e instanceof WsError && e.code === 'auth_invalid') setError('Mot de passe incorrect');
            else setFailure(errorNote(e, 'Le déverrouillage a échoué.'));
            setPassword('');
        } finally {
            setLoading(false);
        }
    };

    return (
        <Dialog
            open={prompting}
            onClose={onCancel}
            title={promptFor ? `Déverrouiller ${promptFor.label}` : 'Déverrouiller vos données'}
            description={
                promptFor
                    ? `Le chiffrement par mot de passe est activé sur ${promptFor.label}. Saisissez le mot de passe de votre compte là-bas.`
                    : 'Le chiffrement par mot de passe est activé. Saisissez votre mot de passe pour accéder à vos données chiffrées.'
            }
            onSubmit={() => void onSubmit()}
            footer={
                <>
                    <Button variant='secondary' onClick={onCancel} disabled={loading}>
                        Annuler
                    </Button>
                    <Button onClick={() => void onSubmit()} disabled={loading}>
                        {loading ? 'Déverrouillage…' : 'Déverrouiller'}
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
                error={error ?? undefined}
                onChange={(e) => setPassword(e.target.value)}
            />
            <ErrorNote note={failure} />
        </Dialog>
    );
}
