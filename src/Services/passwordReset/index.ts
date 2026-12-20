import { randomBytes } from 'node:crypto';

import type { RecoveryMaterial, SecrecyKdf } from '@deveye/types';
import type { FeatureService, SdkAccountMailMessage } from '@deveye/types/sdk/server';

import { hashAuthKey } from '@/auth/authKey';
import type { Database } from '@/db';
import { assertAttemptAllowed, clearAttempts, recordFailedAttempt } from '@/Services/attempts';
import { recoveryCopies, restoreClientKeys } from '@/Services/clientKeys';
import { identityRecoveryCopy, restoreIdentity } from '@/Services/identityKeys';
import { forgetCopiesOf } from '@/Services/memberKeys';
import type Encryption from '@/Services/Encryption';
import type { Mailer } from '@/Services/mailer';
import { renderAccountMail } from '@/Services/mailLayout';
import { SecretKeyService, WrongSecretError } from '@/Services/SecretKeyService';
import { FeatureError } from '@/features/_define';
import { sha256hex } from '@/Utils/hash';
import { passwordResetImpossibleMail, passwordResetMail } from './mails';

/** Durée de vie du lien, écrite en clair dans le mail (« 1 h ») : les deux changent ensemble. */
export const RESET_TTL_SECONDS = 3600;
const SWEEP_MS = 10 * 60 * 1000;

interface ResetLogger {
    warn(obj: object, msg: string): void;
    error(obj: object, msg: string): void;
}

export interface PasswordResetDeps {
    db: Pick<
        Database,
        | 'users'
        | 'userSecretKeys'
        | 'userClientKeys'
        | 'userIdentityKeys'
        | 'memberKeys'
        | 'passwordResets'
        | 'transaction'
    >;
    crypt: Encryption;
    mailer: Mailer;
    logger: ResetLogger;
    /** Origine de l'application, sans barre finale. */
    origin: string;
    now?: () => number;
}

export type PasswordResetCompleteResult =
    | {
          ok: true;
          userId: number;
          username: string;
          byRecoveryCode: boolean;
          lostClientKeys: number;
          lostIdentity: boolean;
      }
    | { ok: false; reason: 'wrong_code'; userId: number; username: string }
    | { ok: false; reason: 'not_found' | 'recovery_required' | 'impossible' | 'stale_keys' };

/** Ce que la page du lien reçoit : de quoi étirer le code de récupération, et les clés qu'il peut sauver. */
export interface PasswordResetOpened {
    username: string;
    recoveryRequired: boolean;
    recovery: SecrecyKdf | null;
    userId: number;
    clientKeys: { kid: number; recoveryWrapped: string }[];
    identity: { recoveryWrapped: string } | null;
}

/** Ce que la page du lien envoie avec le nouveau mot de passe d'un compte chiffré. */
export interface PasswordResetCompleteInput {
    token: string;
    /** La clé de connexion du nouveau mot de passe, et sa clé de session pour un compte chiffré. */
    authKey: string;
    sessionKey?: string;
    recoverySessionKey?: string;
    recoveryCode?: string;
    kdfSalt?: string;
    newRecovery?: RecoveryMaterial;
    clientKeys?: { kid: number; wrapped: string; recoveryWrapped: string }[];
    identity?: { wrapped: string; recoveryWrapped: string };
}

export interface PasswordResetService extends FeatureService {
    /** Envoie le lien, s'il y a un compte à cette adresse. Ne dit jamais s'il y en a un. */
    request(email: string): Promise<void>;
    /** Le lien du mail vient d'être ouvert. `null` s'il ne mène plus à rien. */
    open(token: string): Promise<PasswordResetOpened | null>;
    /**
     * Pose le nouveau mot de passe. Un compte chiffré par son mot de passe exige
     * la preuve de son code de récupération (lève `LockedOutError` après trop
     * d'échecs), le remplace par celui que l'appareil vient de tirer, et reçoit
     * ses clés de navigateur ré-emballées. Les sessions restent à fermer par
     * l'appelant.
     */
    complete(input: PasswordResetCompleteInput): Promise<PasswordResetCompleteResult>;
    sweep(): Promise<number>;
}

const newToken = (): string => randomBytes(32).toString('base64url');

export function createPasswordResetService(deps: PasswordResetDeps): PasswordResetService {
    const { db, crypt, mailer, logger, origin } = deps;
    const now = deps.now ?? ((): number => Math.floor(Date.now() / 1000));
    const secretKeys = new SecretKeyService(db as Database, crypt);
    let timer: ReturnType<typeof setInterval> | null = null;

    // Pas attendu : une adresse sans compte répond sans rien envoyer, et le
    // temps d'un envoi trahirait qu'il y en a un.
    const deliver = (to: string, message: SdkAccountMailMessage): void => {
        void mailer
            .send({ to, ...renderAccountMail(message) })
            .catch((e: Error) => logger.error({ err: e.message }, 'Envoi du mail de réinitialisation impossible'));
    };

    const sweep = async (): Promise<number> => {
        try {
            return await db.passwordResets.purgeExpired(now());
        } catch (e) {
            logger.error({ err: (e as Error).message }, 'Purge des réinitialisations expirées impossible');
            return 0;
        }
    };

    return {
        sweep,

        async request(email) {
            const address = email.trim().toLowerCase();
            const user = await db.users.findByEmail(address);
            if (!user) return;

            const keyRow = await db.userSecretKeys.get(user.id);
            const encrypted = keyRow !== null && secretKeys.isPasswordWrapped(keyRow);
            if (encrypted && !keyRow.recovery_wrapped) {
                if (mailer.configured) deliver(address, passwordResetImpossibleMail(user.username, origin));
                else
                    logger.warn(
                        { email: address },
                        'SMTP non configuré : réinitialisation impossible, compte chiffré sans code'
                    );
                return;
            }

            const token = newToken();
            await db.passwordResets.replace(user.id, sha256hex(token), now() + RESET_TTL_SECONDS);
            // En fragment : il n'atteint ni le serveur ni les journaux d'un proxy.
            const url = `${origin}/reset-password#${token}`;
            if (mailer.configured) deliver(address, passwordResetMail(user.username, url, encrypted));
            else logger.warn({ email: address, url }, 'SMTP non configuré : lien de réinitialisation');
        },

        async open(token) {
            const row = await db.passwordResets.findLive(sha256hex(token), now());
            const user = row ? await db.users.findById(row.user_id) : null;
            if (!user) return null;
            const keyRow = await db.userSecretKeys.get(user.id);
            const recoveryRequired = keyRow !== null && secretKeys.isPasswordWrapped(keyRow);
            const recovery = recoveryRequired ? secretKeys.recoveryKdfOf(keyRow) : null;
            return {
                username: user.username,
                recoveryRequired,
                recovery,
                userId: user.id,
                // Sous un code que seul le serveur sait étirer, aucune clé n'a de copie.
                clientKeys: recovery?.scheme === 'session' ? await recoveryCopies(db as Database, user.id) : [],
                identity: recovery?.scheme === 'session' ? await identityRecoveryCopy(db, user.id) : null
            };
        },

        async complete({
            token,
            authKey,
            sessionKey,
            recoveryCode,
            recoverySessionKey,
            kdfSalt,
            newRecovery,
            clientKeys,
            identity
        }) {
            const row = await db.passwordResets.findLive(sha256hex(token), now());
            const user = row ? await db.users.findById(row.user_id) : null;
            if (!row || !user) return { ok: false, reason: 'not_found' };
            const keyRow = await db.userSecretKeys.get(user.id);

            if (keyRow === null || !secretKeys.isPasswordWrapped(keyRow)) {
                const authKeyHash = await hashAuthKey(authKey);
                const done = await db.transaction(async (tx) => {
                    if (!(await tx.passwordResets.consume(row.id, now()))) return false;
                    await tx.users.setAuthKeyHash(user.id, authKeyHash);
                    return true;
                });
                return done
                    ? {
                          ok: true,
                          userId: user.id,
                          username: user.username,
                          byRecoveryCode: false,
                          lostClientKeys: 0,
                          lostIdentity: false
                      }
                    : { ok: false, reason: 'not_found' };
            }

            // Le code a pu être retiré depuis l'envoi du lien.
            const scheme = secretKeys.recoveryKdfOf(keyRow)?.scheme;
            if (!scheme) return { ok: false, reason: 'impossible' };
            // La preuve du code, dans la forme que sa dérivation demande ; et de quoi
            // refaire les emballages : le sel du nouveau mot de passe, et le code neuf.
            const proof = scheme === 'session' ? recoverySessionKey : recoveryCode;
            if (!proof || !kdfSalt || !sessionKey || !newRecovery) return { ok: false, reason: 'recovery_required' };
            const attemptKey = String(user.id);
            assertAttemptAllowed('recover', attemptKey);
            let dek: Buffer;
            try {
                dek =
                    scheme === 'session'
                        ? secretKeys.unwrapWithRecoverySessionKey(keyRow, Buffer.from(proof, 'base64url'))
                        : await secretKeys.unwrapWithRecovery(keyRow, proof);
            } catch (e) {
                if (!(e instanceof WrongSecretError)) throw e;
                recordFailedAttempt('recover', attemptKey);
                return { ok: false, reason: 'wrong_code', userId: user.id, username: user.username };
            }
            clearAttempts('recover', attemptKey);

            // Le code qui vient de servir est remplacé : un code tapé quelque part
            // a pu être vu.
            let state: ReturnType<SecretKeyService['prepareWrapWithSessionKey']>;
            try {
                state = secretKeys.prepareWrapWithSessionKey(
                    dek,
                    Buffer.from(sessionKey, 'base64url'),
                    {
                        salt: Buffer.from(newRecovery.salt, 'base64url'),
                        sessionKey: Buffer.from(newRecovery.sessionKey, 'base64url')
                    },
                    keyRow,
                    Buffer.from(kdfSalt, 'base64url')
                );
            } finally {
                dek.fill(0);
            }
            const authKeyHash = await hashAuthKey(authKey);
            let lost = 0;
            let lostIdentity = false;
            try {
                const done = await db.transaction(async (tx) => {
                    if (!(await tx.passwordResets.consume(row.id, now()))) return false;
                    await tx.userSecretKeys.setWrap(user.id, state);
                    await tx.users.setAuthKeyHash(user.id, authKeyHash);
                    lost = (await restoreClientKeys(tx, user.id, clientKeys ?? [])).lost;
                    lostIdentity = (await restoreIdentity(tx, user.id, identity)).lost;
                    // Scellés pour la paire qui vient de se perdre, ses exemplaires ne s'ouvrent plus.
                    if (lostIdentity) await forgetCopiesOf(tx, user.id);
                    return true;
                });
                if (!done) return { ok: false, reason: 'not_found' };
            } catch (e) {
                // Les clés du compte ne sont plus celles que la page a lues : rien n'a été écrit.
                if (e instanceof FeatureError && e.code === 'conflict') return { ok: false, reason: 'stale_keys' };
                throw e;
            }
            return {
                ok: true,
                userId: user.id,
                username: user.username,
                byRecoveryCode: true,
                lostClientKeys: lost,
                lostIdentity
            };
        },

        async start() {
            if (timer) return;
            await sweep();
            timer = setInterval(() => void sweep(), SWEEP_MS);
            timer.unref();
        },
        stop() {
            if (timer) clearInterval(timer);
            timer = null;
        }
    };
}
