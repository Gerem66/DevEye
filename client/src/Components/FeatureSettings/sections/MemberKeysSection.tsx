import { useState } from 'react';
import { featureDescriptor, type CommandOutput, type LiveTopic, type MinimalUser } from '@deveye/types';

import { errorNote, useResource } from '@/api/useResource';
import { ws } from '@/api/ws';
import Avatar from '@/Components/Avatar/Avatar';
import Button from '@/Components/Button';
import { ConfirmDialog, type ConfirmRequest } from '@/Components/ConfirmDialog';
import ErrorNote, { type ErrorNoteInput } from '@/Components/ErrorNote';
import MemberKeyTrust from '@/Components/MemberKeyTrust';
import { useMemberKeys } from '@/Components/MemberKeyTrust/memberKeys';
import { StatusBadge } from '@/Components/StatusBadge';
import Term from '@/Components/Term';
import { cryptoProvider } from '@/crypto/provider';
import { coveredKeyring, keyAgent } from '@/keys/agent';
import { clientCiphers } from '@/keys/ciphers';
import { disableMemberKeys, enableMemberKeys, forgetMemberKeys } from '@/keys/memberKeys';
import type { KeyBook } from '@/keys/pins';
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

type Place = { workspaceId: number; feature: string };
type Slot = Place & { kid: number };

function connection() {
    const conn = ws.connectionFor(getActiveInstanceId());
    if (!conn) throw new Error('Cette instance est déconnectée.');
    return conn;
}

/**
 * Tire la clé de la fonctionnalité dans cet onglet et la pose, scellée pour ce
 * compte. Demande le mot de passe au besoin, et le code de récupération qui
 * couvre sa paire de clés : sans lui, cette clé partirait avec un mot de passe
 * oublié.
 */
async function activateHere(slot: Slot): Promise<void> {
    const conn = connection();
    const ring = await coveredKeyring();
    const provider = await cryptoProvider();
    await withSecrecy(() => enableMemberKeys(provider, conn, ring, slot));
}

/** Demande le retour sous la clé de l'espace. Le mot de passe d'abord : c'est ce navigateur qui déplacera le contenu. */
async function disableHere(place: Place): Promise<void> {
    const conn = connection();
    await keyAgent.keyring();
    await withSecrecy(() => disableMemberKeys(conn, place));
}

const forgetHere = (place: Place): Promise<number> => forgetMemberKeys(connection(), place);

interface Props {
    scope: SettingsScope;
    activate?: (slot: Slot) => Promise<void>;
    disable?: (place: Place) => Promise<void>;
    forget?: (place: Place) => Promise<number>;
    /** Ce que le module conseille après un renouvellement ; par défaut, ce que dit son manifest. */
    renewalAdvice?: string;
    /** Ce que la clé protège quand ce n'est pas toute la fonctionnalité ; par défaut, ce que dit son manifest. */
    covers?: string;
    /** Ce que le compte retient des clés des autres membres ; par défaut, celui de l'onglet. */
    book?: Pick<KeyBook, 'pins' | 'confirm' | 'subscribe'>;
}

/**
 * L'onglet Chiffrement d'une fonctionnalité qui peut être chiffrée de bout en
 * bout dans un espace partagé (`manifest.clientTier.memberKeys`) : où elle en
 * est, qui en détient la clé, et les gestes qui l'activent, la retirent, ou
 * l'abandonnent quand plus personne ne la détient. Rendu par la coquille.
 */
export default function MemberKeysSection({
    scope,
    activate = activateHere,
    disable = disableHere,
    forget = forgetHere,
    renewalAdvice,
    covers,
    book
}: Props) {
    const feature = scope.feature;
    const label = featureDescriptor(feature).label;
    // Une couverture partielle se nomme, avec son article : les phrases l'accordent au pluriel, jamais en genre.
    const part = covers ?? moduleManifest(feature)?.clientTier?.covers ?? null;
    const Part = part === null ? null : `${part.charAt(0).toUpperCase()}${part.slice(1)}`;
    const workspace = useActiveWorkspace();
    const me = useCurrentUser()?.id ?? null;
    const { data, error: loadError } = useResource(
        'memberKeys.status',
        () => ws.send('memberKeys.status', { feature }),
        'L’état du chiffrement n’a pas pu être lu.',
        [feature, workspace?.id]
    );
    const memberKeys = useMemberKeys(workspace?.id ?? null);
    const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<ErrorNoteInput | null>(null);

    const userOf = (id: number): MinimalUser | undefined => workspace?.users.find((u) => u.id === id);
    const nameOf = (id: number | null): string =>
        id === null ? 'un compte supprimé' : id === me ? 'vous' : (userOf(id)?.username ?? 'un ancien membre');

    /**
     * Ce navigateur prend le bail : il tire la clé suivante, la scelle pour les
     * membres et rescelle ce qui existe. En retrait, il ramène ce qui reste
     * sous la clé de l'espace.
     */
    const renew = async (failure = 'La clé n’a pas pu être renouvelée.'): Promise<void> => {
        setBusy(true);
        setError(null);
        try {
            await clientCiphers.reread();
            await clientCiphers.cipher(feature, 'workspace');
        } catch (e) {
            if (!(e instanceof UnlockCancelledError)) setError(errorNote(e, failure));
        } finally {
            invalidate('memberKeys.status');
            setBusy(false);
        }
    };

    /** Les vues ouvertes de la fonctionnalité, et ce que l'onglet tenait de ses clés, ne valent plus. */
    const keysChanged = (): void => {
        invalidate('memberKeys.mine', 'memberKeys.status');
        invalidateTopic(feature as LiveTopic);
    };

    const remove = async (): Promise<void> => {
        if (!workspace) return;
        setBusy(true);
        setError(null);
        try {
            await disable({ workspaceId: workspace.id, feature });
            keysChanged();
            // Ce qui est sous la clé des membres repasse sous celle de l'espace, dans ce navigateur.
            await clientCiphers.reread();
            await clientCiphers.cipher(feature, 'workspace');
        } catch (e) {
            if (!(e instanceof UnlockCancelledError)) {
                setError(errorNote(e, 'Le chiffrement de bout en bout n’a pas pu être retiré.'));
            }
        } finally {
            invalidate('memberKeys.status');
            setBusy(false);
        }
    };

    const abandon = async (): Promise<void> => {
        if (!workspace) return;
        setBusy(true);
        setError(null);
        try {
            await forget({ workspaceId: workspace.id, feature });
            keysChanged();
            await clientCiphers.reread();
        } catch (e) {
            setError(errorNote(e, 'La clé n’a pas pu être abandonnée.'));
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
            title:
                part === null
                    ? `Chiffrer ${label} de bout en bout ?`
                    : `Activer le chiffrement de bout en bout de ${label} ?`,
            description:
                part === null ? (
                    <>
                        <p>
                            Seuls les membres dont le compte est chiffré par mot de passe pourront encore ouvrir {label}{' '}
                            dans cet espace. Les autres en seront tenus à l’écart tant qu’ils n’activent pas ce
                            chiffrement.
                        </p>
                        <p>
                            Vous serez d’abord le seul à en détenir la clé. Si vous perdez votre mot de passe et votre
                            code de récupération, son contenu sera perdu pour tout le monde.
                        </p>
                        <p>
                            Vous pourrez le retirer plus tard : son contenu repassera alors sous la clé que le serveur
                            garde.
                        </p>
                    </>
                ) : (
                    <>
                        <p>
                            Seuls les membres dont le compte est chiffré par mot de passe pourront ouvrir {part} dans
                            cet espace. Le reste de {label} ne change pas : tous les membres y ont accès, et le serveur
                            peut le lire.
                        </p>
                        <p>
                            Vous serez d’abord le seul à en détenir la clé. Si vous perdez votre mot de passe et votre
                            code de récupération, plus personne ne pourra ouvrir {part}.
                        </p>
                        <p>Vous pourrez le retirer plus tard : le serveur pourra alors lire {part}, comme le reste.</p>
                    </>
                ),
            confirmLabel: part === null ? 'Chiffrer de bout en bout' : 'Activer le chiffrement',
            tone: 'primary',
            onConfirm: () => void enable(status)
        });

    const askRemove = (): void =>
        setConfirm({
            title: `Retirer le chiffrement de bout en bout de ${label} ?`,
            description: (
                <>
                    <p>
                        {Part === null
                            ? `Le contenu de ${label} repassera sous la clé que le serveur garde pour cet espace : le serveur pourra de nouveau le lire, et tous les membres qui y ont accès pourront l’ouvrir, y compris ceux dont le compte n’est pas chiffré par mot de passe.`
                            : `${Part} repasseront sous la clé que le serveur garde pour cet espace : le serveur pourra les lire, et tous les membres qui y ont accès pourront les ouvrir, y compris ceux dont le compte n’est pas chiffré par mot de passe.`}
                    </p>
                    <p>
                        Le déplacement se fait dans votre navigateur. S’il s’interrompt, celui d’un autre membre qui
                        détient la clé et peut écrire le reprend.
                    </p>
                </>
            ),
            confirmLabel: 'Retirer le chiffrement',
            onConfirm: () => void remove()
        });

    const askAbandon = (stranded: readonly string[]): void =>
        setConfirm({
            title: `Abandonner la clé de ${label} ?`,
            description: (
                <>
                    <p>
                        {Part === null
                            ? `Ce que ${label} contient aujourd’hui dans cet espace ne pourra plus jamais être ouvert`
                            : `${Part} que cet espace contient aujourd’hui ne pourront plus jamais s’ouvrir`}
                        {stranded.length > 0 ? `, même si l’accès est rendu à ${listed.format(stranded)}` : ''}.
                    </p>
                    <p>
                        {label} reviendra sous la clé que le serveur garde pour l’espace, et les éléments devenus
                        illisibles pourront être retirés. Ce geste ne se défait pas.
                    </p>
                </>
            ),
            confirmLabel: 'Abandonner la clé',
            onConfirm: () => void abandon()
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
    const unsealing = sealed?.unsealing != null;
    const orphaned = sealed != null && holders.length === 0;
    const stranded = (sealed?.stranded ?? []).map((s) => s.username ?? 'un ancien membre');
    const due = sealed?.renewalDue != null && !unsealing && !orphaned;
    const atWork = !sealed?.renewing
        ? null
        : busy
          ? 'Ce navigateur s’en occupe.'
          : sealed.renewing.userId === me
            ? 'Un de vos navigateurs s’en occupe.'
            : `Le navigateur de ${userOf(sealed.renewing.userId)?.username ?? 'un membre'} s’en occupe.`;
    const advice = renewalAdvice ?? moduleManifest(feature)?.clientTier?.renewalAdvice;
    const lostWith = (whose: 'son' | 'le'): string =>
        part === null ? `${whose} contenu sera perdu pour tout le monde` : `plus personne ne pourra ouvrir ${part}`;

    return (
        <div className={shell.section}>
            {part === null ? (
                <p className={shell.sectionHint}>
                    Dans un espace partagé, le serveur garde de quoi lire {label}, pour ses membres.{' '}
                    <Term id='endToEnd'>Chiffré de bout en bout</Term>, son contenu n’est plus lisible que par les
                    membres qui en détiennent la clé.
                </p>
            ) : (
                <p className={shell.sectionHint}>
                    Dans un espace partagé, le serveur garde de quoi lire {label}, pour ses membres. Le{' '}
                    <Term id='endToEnd'>chiffrement de bout en bout</Term> ne protège ici que {part} : seuls les membres
                    qui en détiennent la clé les lisent, pas le serveur.
                    {!sealed && ' Tant qu’il est désactivé, on ne peut pas en créer dans cet espace.'}
                </p>
            )}

            <div className={styles.state}>
                <div className={styles.stateText}>
                    <span className={styles.stateTitle}>
                        Chiffrement de bout en bout
                        <StatusBadge
                            tone={
                                !sealed
                                    ? 'neutral'
                                    : orphaned
                                      ? 'danger'
                                      : unsealing || due || sealed.stale > 0
                                        ? 'warning'
                                        : 'success'
                            }
                        >
                            {!sealed
                                ? 'Désactivé'
                                : orphaned
                                  ? 'Clé perdue'
                                  : unsealing
                                    ? 'Retrait en cours'
                                    : due
                                      ? 'À renouveler'
                                      : sealed.stale > 0
                                        ? 'En cours'
                                        : 'Activé'}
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
                        {part === null ? 'Chiffrer de bout en bout' : 'Activer le chiffrement'}
                    </Button>
                )}
            </div>
            <ErrorNote note={error} />

            {sealed && orphaned && (
                <div className={styles.state} role='alert'>
                    <div className={styles.stateText}>
                        <span className={styles.stateTitle}>Plus aucun membre ne détient la clé</span>
                        <span className={shell.warning}>
                            {stranded.length > 0
                                ? `${listed.format(stranded)} ${stranded.length > 1 ? 'la détiennent' : 'la détient'} encore, sans plus avoir accès à ${label}. Rendez-${stranded.length > 1 ? 'leur' : 'lui'} cet accès pour rouvrir ${part ?? 'son contenu'}.`
                                : `Ceux qui la détenaient ont changé de clé de compte, ou n’ont plus de compte. ${Part === null ? `Ce que ${label} contient dans cet espace ne peut plus être ouvert` : `${Part} de cet espace ne peuvent plus s’ouvrir`}.`}
                        </span>
                        <span className={shell.fieldHint}>
                            {!data.canForget
                                ? `Abandonner la clé demande de gérer l’espace et de pouvoir écrire dans ${label}.`
                                : Part === null
                                  ? `Abandonner la clé rend ${label} utilisable de nouveau, sous la clé que le serveur garde. Son contenu actuel est perdu.`
                                  : `Abandonner la clé ramène ${label} sous la clé que le serveur garde. ${Part} que cet espace contient aujourd’hui ne s’ouvriront plus.`}
                        </span>
                    </div>
                    {data.canForget && (
                        <Button variant='danger' onClick={() => askAbandon(stranded)} disabled={busy}>
                            Abandonner la clé
                        </Button>
                    )}
                </div>
            )}

            {sealed && unsealing && !orphaned && (
                <div className={styles.state} role='status'>
                    <div className={styles.stateText}>
                        <span className={styles.stateTitle}>Retrait du chiffrement de bout en bout</span>
                        <span className={shell.warning}>
                            Depuis le {day(sealed.unsealing ?? 0)}, {label} repasse sous la clé que le serveur garde.{' '}
                            {sealed.stale > 1
                                ? `${sealed.stale} éléments attendent encore.`
                                : sealed.stale === 1
                                  ? 'Un élément attend encore.'
                                  : 'Il ne reste qu’à retirer la clé des membres.'}{' '}
                            D’ici là, seuls les membres qui détiennent la clé ouvrent {part ?? label}.
                        </span>
                        <span className={shell.fieldHint}>
                            {atWork ??
                                (data.canRenew
                                    ? 'Votre navigateur termine dès qu’il a votre mot de passe.'
                                    : `Cela se fait dans le navigateur d’un membre qui détient la clé et peut écrire dans ${label}.`)}
                        </span>
                    </div>
                    {data.canRenew && !sealed.renewing && (
                        <Button
                            onClick={() => void renew('Le chiffrement de bout en bout n’a pas pu être retiré.')}
                            disabled={busy}
                        >
                            Terminer le retrait
                        </Button>
                    )}
                </div>
            )}

            {sealed && sealed.stale > 0 && !unsealing && !orphaned && (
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

            {sealed && sealed.renewalDue != null && due && (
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

            {sealed?.renewed && !unsealing && !orphaned && (
                <p className={shell.sectionHint} role='status'>
                    Clé renouvelée le {day(sealed.renewed.at)}.{' '}
                    {startsWithVowel(goneNames(sealed.renewed.departed)) ? 'Ce qu’' : 'Ce que '}
                    {goneNames(sealed.renewed.departed)} {sealed.renewed.departed.length > 1 ? 'ont' : 'a'} déjà lu
                    reste connu de {sealed.renewed.departed.length > 1 ? 'ces personnes' : 'cette personne'}
                    {advice ? ` : ${advice}.` : '.'}
                </p>
            )}

            {sealed && holders.length === 1 && !unsealing && (
                <p className={shell.warning} role='status'>
                    {holders[0].userId === me
                        ? `Vous êtes le seul membre à détenir la clé. Si vous perdez votre mot de passe et votre code de récupération, ${lostWith('son')}.`
                        : `${userOf(holders[0].userId)?.username ?? 'Un seul membre'} est le seul à détenir la clé. S’il perd son mot de passe et son code de récupération, ${lostWith('le')}.`}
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
                            {hint && !orphaned && <span className={shell.fieldHint}>{hint}</span>}
                            <ul className={styles.members}>
                                {group.map((m) => {
                                    const username = userOf(m.userId)?.username ?? 'Ancien membre';
                                    const memberKey = memberKeys.get(m.userId);
                                    return (
                                        <li key={m.userId} className={styles.member}>
                                            <Avatar user={userOf(m.userId)} size={24} />
                                            <div className={styles.memberText}>
                                                <span className={styles.memberName}>
                                                    {username}
                                                    {m.userId === me && <span className={styles.you}>vous</span>}
                                                </span>
                                                {/* Une clé changée ne reçoit rien de ce compte avant qu'il l'ait confirmée. */}
                                                {memberKey && m.userId !== me && standing === 'waiting' && (
                                                    <MemberKeyTrust
                                                        quiet
                                                        userId={m.userId}
                                                        username={username}
                                                        memberKey={memberKey}
                                                        book={book}
                                                    />
                                                )}
                                            </div>
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                    );
                })}

            {sealed && data.canDisable && !orphaned && (
                <div className={styles.state}>
                    <div className={styles.stateText}>
                        <span className={styles.stateTitle}>Retirer ce chiffrement</span>
                        <span className={shell.fieldHint}>
                            {Part === null
                                ? `${label} repasse sous la clé que le serveur garde pour l’espace : tous les membres qui y ont accès l’ouvrent de nouveau, et le serveur peut le lire.`
                                : `${Part} repassent sous la clé que le serveur garde pour l’espace : tous les membres qui y ont accès les ouvrent, et le serveur peut les lire.`}
                        </span>
                    </div>
                    <Button variant='secondary' onClick={askRemove} disabled={busy}>
                        Retirer le chiffrement
                    </Button>
                </div>
            )}

            <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} busy={busy} />
        </div>
    );
}
