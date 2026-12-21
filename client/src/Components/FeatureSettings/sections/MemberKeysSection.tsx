import { useState } from 'react';
import { featureDescriptor, type CommandOutput, type LiveTopic, type MinimalUser } from '@deveye/types';

import { errorNote, useResource } from '@/api/useResource';
import { ws } from '@/api/ws';
import Avatar from '@/Components/Avatar/Avatar';
import Button from '@/Components/Button';
import { ConfirmDialog, type ConfirmRequest } from '@/Components/ConfirmDialog';
import ErrorNote, { type ErrorNoteInput } from '@/Components/ErrorNote';
import { StatusBadge } from '@/Components/StatusBadge';
import Term from '@/Components/Term';
import { cryptoProvider } from '@/crypto/provider';
import { keyAgent } from '@/keys/agent';
import { clientCiphers } from '@/keys/ciphers';
import { enableMemberKeys } from '@/keys/memberKeys';
import { moduleManifest } from '@/sdk/registry';
import { useCurrentUser } from '@/stores/currentUser';
import { invalidate, invalidateTopic } from '@/stores/invalidation';
import { UnlockCancelledError, withSecrecy } from '@/stores/secrecy';
import { getActiveInstanceId, useActiveWorkspace } from '@/stores/workspace';
import type { SettingsScope } from '../scope';
import shell from '../FeatureSettings.module.css';
import styles from './MemberKeys.module.css';

type Status = CommandOutput<'memberKeys.status'>;
type Standing = Status['members'][number]['standing'];
type Departure = NonNullable<Status['sealed']>['departed'][number];

const listed = new Intl.ListFormat('fr', { style: 'long', type: 'conjunction' });

/** Ceux qui ont perdu l'accès, nommés une fois chacun. */
const goneNames = (departed: readonly Departure[]): string =>
    listed.format([...new Set(departed.map((d) => d.username ?? 'un ancien membre'))]);

const startsWithVowel = (text: string): boolean => /^[aeiouyhàâéèêëîïôöùûü]/i.test(text);

const day = (seconds: number): string =>
    new Date(seconds * 1000).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

const GROUPS: readonly { standing: Standing; title: string; hint: string }[] = [
    { standing: 'holder', title: 'Détiennent la clé', hint: '' },
    {
        standing: 'waiting',
        title: 'En attente de la clé',
        hint: 'Ils la reçoivent dès qu’un membre qui la détient déverrouille sa session.'
    },
    {
        standing: 'blocked',
        title: 'Ne peuvent pas la recevoir',
        hint: 'Leur compte n’est pas chiffré par mot de passe : ils l’activent dans Sécurité.'
    }
];

type Slot = { workspaceId: number; feature: string; kid: number };

/** Tire la clé de la fonctionnalité dans cet onglet et la pose, scellée pour ce compte. Demande le mot de passe au besoin. */
async function activateHere(slot: Slot): Promise<void> {
    const conn = ws.connectionFor(getActiveInstanceId());
    if (!conn) throw new Error('Cette instance est déconnectée.');
    const ring = await keyAgent.keyring();
    const provider = await cryptoProvider();
    await withSecrecy(() => enableMemberKeys(provider, conn, ring, slot));
}

interface Props {
    scope: SettingsScope;
    activate?: (slot: Slot) => Promise<void>;
    /** Ce que le module conseille après un renouvellement ; par défaut, ce que dit son manifest. */
    renewalAdvice?: string;
}

/**
 * L'onglet Chiffrement d'une fonctionnalité qui peut être chiffrée de bout en
 * bout dans un espace partagé (`manifest.clientTier.memberKeys`) : où elle en
 * est, qui en détient la clé, et le geste qui l'active. Rendu par la coquille.
 */
export default function MemberKeysSection({ scope, activate = activateHere, renewalAdvice }: Props) {
    const feature = scope.feature;
    const label = featureDescriptor(feature).label;
    const workspace = useActiveWorkspace();
    const me = useCurrentUser()?.id ?? null;
    const { data, error: loadError } = useResource(
        'memberKeys.status',
        () => ws.send('memberKeys.status', { feature }),
        'L’état du chiffrement n’a pas pu être lu.',
        [feature, workspace?.id]
    );
    const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<ErrorNoteInput | null>(null);

    const userOf = (id: number): MinimalUser | undefined => workspace?.users.find((u) => u.id === id);
    const nameOf = (id: number | null): string =>
        id === null ? 'un compte supprimé' : id === me ? 'vous' : (userOf(id)?.username ?? 'un ancien membre');

    /** Ce navigateur prend le bail : il tire la clé suivante, la scelle pour les membres et rescelle ce qui existe. */
    const renew = async (): Promise<void> => {
        setBusy(true);
        setError(null);
        try {
            await clientCiphers.reread();
            await clientCiphers.cipher(feature, 'workspace');
        } catch (e) {
            if (!(e instanceof UnlockCancelledError)) setError(errorNote(e, 'La clé n’a pas pu être renouvelée.'));
        } finally {
            invalidate('memberKeys.status');
            setBusy(false);
        }
    };

    const enable = async (status: Status): Promise<void> => {
        if (!workspace) return;
        setBusy(true);
        setError(null);
        try {
            await activate({ workspaceId: workspace.id, feature, kid: status.nextKid });
            invalidate('memberKeys.mine', 'memberKeys.status');
            invalidateTopic(feature as LiveTopic);
            // Ce qui existe déjà passe sous la nouvelle clé, dans ce navigateur.
            await clientCiphers.cipher(feature, 'workspace');
        } catch (e) {
            // L'invite du mot de passe refermée n'est pas une panne.
            if (!(e instanceof UnlockCancelledError)) {
                setError(errorNote(e, 'Le chiffrement de bout en bout n’a pas pu être activé.'));
            }
        } finally {
            invalidate('memberKeys.status');
            setBusy(false);
        }
    };

    const askEnable = (status: Status): void =>
        setConfirm({
            title: `Chiffrer ${label} de bout en bout ?`,
            description: (
                <>
                    <p>
                        Seuls les membres dont le compte est chiffré par mot de passe pourront encore ouvrir {label}{' '}
                        dans cet espace. Les autres en seront tenus à l’écart tant qu’ils n’activent pas ce chiffrement.
                    </p>
                    <p>
                        Vous serez d’abord le seul à en détenir la clé. Si vous perdez votre mot de passe et votre code
                        de récupération, son contenu sera perdu pour tout le monde.
                    </p>
                    <p>Ce chiffrement ne se retire pas une fois activé.</p>
                </>
            ),
            confirmLabel: 'Chiffrer de bout en bout',
            tone: 'primary',
            onConfirm: () => void enable(status)
        });

    if (!data) {
        return (
            <div className={shell.section}>
                <ErrorNote note={loadError} />
            </div>
        );
    }

    const { sealed, members } = data;
    const holders = members.filter((m) => m.standing === 'holder');
    const mine = members.find((m) => m.userId === me)?.standing;
    const due = sealed?.renewalDue != null;
    const atWork = !sealed?.renewing
        ? null
        : busy
          ? 'Ce navigateur s’en occupe.'
          : sealed.renewing.userId === me
            ? 'Un de vos navigateurs s’en occupe.'
            : `Le navigateur de ${userOf(sealed.renewing.userId)?.username ?? 'un membre'} s’en occupe.`;
    const advice = renewalAdvice ?? moduleManifest(feature)?.clientTier?.renewalAdvice;

    return (
        <div className={shell.section}>
            <p className={shell.sectionHint}>
                Dans un espace partagé, le serveur garde de quoi lire {label}, pour ses membres.{' '}
                <Term id='endToEnd'>Chiffré de bout en bout</Term>, son contenu n’est plus lisible que par les membres
                qui en détiennent la clé.
            </p>

            <div className={styles.state}>
                <div className={styles.stateText}>
                    <span className={styles.stateTitle}>
                        Chiffrement de bout en bout
                        <StatusBadge tone={sealed ? (due || sealed.stale > 0 ? 'warning' : 'success') : 'neutral'}>
                            {sealed ? (due ? 'À renouveler' : sealed.stale > 0 ? 'En cours' : 'Activé') : 'Désactivé'}
                        </StatusBadge>
                    </span>
                    <span className={shell.fieldHint}>
                        {sealed
                            ? `Activé le ${day(sealed.enabledAt)} par ${nameOf(sealed.enabledBy)}.`
                            : data.canEnable
                              ? 'Le serveur garde une copie de la clé : il pourrait lire ce contenu.'
                              : mine === 'blocked'
                                ? 'Pour l’activer, votre compte doit d’abord être chiffré par mot de passe (Sécurité).'
                                : `L’activer demande de gérer l’espace et de pouvoir écrire dans ${label}.`}
                    </span>
                </div>
                {!sealed && data.canEnable && (
                    <Button onClick={() => askEnable(data)} disabled={busy}>
                        Chiffrer de bout en bout
                    </Button>
                )}
            </div>
            <ErrorNote note={error} />

            {sealed && sealed.stale > 0 && (
                <p className={shell.sectionHint} role='status'>
                    {sealed.stale > 1 ? `${sealed.stale} éléments attendent` : 'Un élément attend'} encore de passer
                    sous {sealed.escrowed > 0 ? 'la clé des membres' : 'la nouvelle clé'}
                    {busy
                        ? ' : ce navigateur s’en occupe.'
                        : atWork && !due
                          ? ` : ${atWork.charAt(0).toLowerCase()}${atWork.slice(1)}`
                          : ' : cela se fait dans le navigateur d’un membre qui détient la clé et peut écrire.'}{' '}
                    {sealed.escrowed > 0
                        ? 'D’ici là, le serveur garde de quoi les lire.'
                        : 'D’ici là, l’ancienne clé les ouvre encore.'}
                </p>
            )}

            {sealed && sealed.renewalDue != null && (
                <div className={styles.state} role='status'>
                    <div className={styles.stateText}>
                        <span className={styles.stateTitle}>Clé à renouveler</span>
                        <span className={shell.warning}>
                            Depuis le {day(sealed.renewalDue)}, {goneNames(sealed.departed)}{' '}
                            {sealed.departed.length > 1 ? 'n’ont' : 'n’a'} plus accès à {label} et{' '}
                            {sealed.departed.length > 1 ? 'détenaient' : 'détenait'} cette clé. Ce qui a déjà été lu
                            reste connu, et la clé reste à renouveler pour que la suite{' '}
                            {sealed.departed.length > 1 ? 'leur' : 'lui'} échappe.
                        </span>
                        <span className={shell.fieldHint}>
                            {atWork ??
                                (data.canRenew
                                    ? 'Votre navigateur la renouvelle dès qu’il a votre mot de passe.'
                                    : `Cela se fait dans le navigateur d’un membre qui la détient et peut écrire dans ${label}.`)}
                        </span>
                    </div>
                    {data.canRenew && !sealed.renewing && (
                        <Button onClick={() => void renew()} disabled={busy}>
                            Renouveler la clé
                        </Button>
                    )}
                </div>
            )}

            {sealed?.renewed && (
                <p className={shell.sectionHint} role='status'>
                    Clé renouvelée le {day(sealed.renewed.at)}.{' '}
                    {startsWithVowel(goneNames(sealed.renewed.departed)) ? 'Ce qu’' : 'Ce que '}
                    {goneNames(sealed.renewed.departed)} {sealed.renewed.departed.length > 1 ? 'ont' : 'a'} déjà lu
                    reste connu de {sealed.renewed.departed.length > 1 ? 'ces personnes' : 'cette personne'}
                    {advice ? ` : ${advice}.` : '.'}
                </p>
            )}

            {sealed && holders.length === 1 && (
                <p className={shell.warning} role='status'>
                    {holders[0].userId === me
                        ? 'Vous êtes le seul membre à détenir la clé. Si vous perdez votre mot de passe et votre code de récupération, son contenu sera perdu pour tout le monde.'
                        : `${userOf(holders[0].userId)?.username ?? 'Un seul membre'} est le seul à détenir la clé. S’il perd son mot de passe et son code de récupération, le contenu sera perdu pour tout le monde.`}
                </p>
            )}

            {sealed &&
                GROUPS.map(({ standing, title, hint }) => {
                    const group = members.filter((m) => m.standing === standing);
                    if (group.length === 0) return null;
                    return (
                        <div key={standing} className={shell.field}>
                            <span className={shell.sectionLabel}>
                                {title} ({group.length})
                            </span>
                            {hint && <span className={shell.fieldHint}>{hint}</span>}
                            <ul className={styles.members}>
                                {group.map((m) => (
                                    <li key={m.userId} className={styles.member}>
                                        <Avatar user={userOf(m.userId)} size={24} />
                                        <span>{userOf(m.userId)?.username ?? 'Ancien membre'}</span>
                                        {m.userId === me && <span className={styles.you}>vous</span>}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    );
                })}

            <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} busy={busy} />
        </div>
    );
}
