import argon2 from 'argon2';
import crypto from 'crypto';

import type { Database } from '@/db';
import type { WrapState } from '@/db/repos/userSecretKeys';
import type { SecrecyKdf, SecrecyWrapMode, UserSecretKeyRow } from '@deveye/types';
import { ARGON2_STANDARD, deriveSessionKey, webCryptoProvider, type Argon2Params } from '@deveye/types/crypto';
import Encryption from './Encryption';
import { userDekContext, userOpenDekContext, workspaceDekContext } from './sealContexts';

/**
 * Les profils de la clé d'emballage (KEK), par version. La version d'une ligne
 * dit comment son emballage a été dérivé : en changer n'exige aucune migration,
 * une ligne se ré-emballe la prochaine fois que son secret est en main
 * (`needsKdfUpgrade`).
 *
 * 1 et 2 : la KEK est Argon2id(secret, sel), que seul le serveur sait employer.
 * 3 : la KEK est la clé de session, HKDF(Argon2id(secret, sel)). Un navigateur
 * la tire seul du mot de passe, et le déverrouillage ne reçoit plus qu'elle.
 */
interface KdfProfile {
    argon2: Argon2Params;
    /** La KEK est la clé de session, pas la sortie d'Argon2id. */
    session: boolean;
}

const KDF_VERSIONS: Record<number, KdfProfile> = {
    1: { argon2: { memoryKiB: 19_456, iterations: 2, parallelism: 1, hashLength: 32 }, session: false },
    2: { argon2: ARGON2_STANDARD, session: false },
    3: { argon2: ARGON2_STANDARD, session: true }
};

export const CURRENT_KDF_VERSION = 3;

/** La dérivation HKDF est celle que le navigateur exécute : même code, même étiquette. */
const hkdf = webCryptoProvider();

const DEK_BYTES = 32;
const SALT_BYTES = 16;

/** Ce que le serveur reçoit d'un code de récupération : le sel sous lequel l'appareil l'a étiré, et la clé de session qui en sort. */
export interface RecoveryInput {
    salt: Buffer;
    sessionKey: Buffer;
}

type RecoveryState = Pick<WrapState, 'recoveryWrapped' | 'recoverySalt' | 'recoveryVersion'>;

const NO_RECOVERY: RecoveryState = {
    recoveryWrapped: null,
    recoverySalt: null,
    recoveryVersion: CURRENT_KDF_VERSION
};

/** Raw error thrown when a password/recovery code fails to unwrap the DEK. */
export class WrongSecretError extends Error {
    constructor() {
        super('Wrong password or recovery code');
        this.name = 'WrongSecretError';
    }
}

/**
 * Envelope-encryption authority. Owns the per-user DEK lifecycle: lazy
 * creation, wrapping/unwrapping with the server key or a password-derived key,
 * and the optional recovery copy. Holds no per-session state — callers cache
 * the unwrapped DEK themselves (see {@link SecureStore}).
 */
export class SecretKeyService {
    constructor(
        private readonly db: Database,
        private readonly crypt: Encryption
    ) {}

    /** La KEK qu'un secret (mot de passe, code de récupération) donne sous cette version. */
    private async deriveKey(secret: string, salt: Buffer, version: number): Promise<Buffer> {
        const profile = KDF_VERSIONS[version];
        if (!profile) throw new Error(`Unknown KDF version ${version}`);
        const out = await argon2.hash(secret, {
            type: argon2.argon2id,
            raw: true,
            salt,
            hashLength: profile.argon2.hashLength,
            memoryCost: profile.argon2.memoryKiB,
            timeCost: profile.argon2.iterations,
            parallelism: profile.argon2.parallelism
        });
        try {
            return profile.session ? Buffer.from(await deriveSessionKey(hkdf, new Uint8Array(out))) : Buffer.from(out);
        } finally {
            out.fill(0);
        }
    }

    /**
     * Fetch the user's secret-key row, creating a fresh server-wrapped DEK on
     * first use so encrypted writes work before the feature is ever touched.
     */
    async ensureRow(userId: number): Promise<UserSecretKeyRow> {
        const existing = await this.db.userSecretKeys.get(userId);
        if (existing) return existing;
        await this.db.userSecretKeys.create(
            userId,
            this.crypt.sealFor('user-dek', crypto.randomBytes(DEK_BYTES), userDekContext(userId))
        );
        const row = await this.db.userSecretKeys.get(userId);
        if (!row) throw new Error('Failed to create user secret key');
        return row;
    }

    /**
     * Pose la clé de données d'un espace partagé (WDK), à sa naissance. Toujours
     * emballée par la clé serveur, jamais par un mot de passe : tout membre lit
     * l'espace, les tâches de fond aussi. Sans effet si l'espace a déjà la sienne.
     */
    async createWorkspaceDek(workspaceId: number): Promise<void> {
        await this.db.workspaceSecretKeys.create(
            workspaceId,
            this.crypt.sealFor('workspace-dek', crypto.randomBytes(DEK_BYTES), workspaceDekContext(workspaceId))
        );
    }

    /**
     * La clé de données d'un espace partagé. Tout espace partagé la reçoit à sa
     * création (`workspace.add`) : son absence est un invariant rompu, pas un
     * état à réparer.
     */
    async resolveWorkspaceDek(workspaceId: number): Promise<Buffer> {
        const row = await this.db.workspaceSecretKeys.get(workspaceId);
        if (!row) throw new Error(`Workspace ${workspaceId} has no data key`);
        const dek = this.crypt.openFor('workspace-dek', row.dek_wrapped, workspaceDekContext(workspaceId));
        if (!dek) throw new Error('Workspace DEK failed to decrypt (server key changed?)');
        return dek;
    }

    /**
     * Fetch the user's **open DEK**, creating it on first use. Unlike the main
     * DEK this one is always server-wrapped, whatever the user's `wrap_mode`:
     * it backs the data a feature must be able to read without any password
     * prompt (see {@link SecureStore.open}). Never re-wrapped by the secrecy
     * handlers — enabling password encryption must not lock this tier.
     */
    async resolveOpenDek(userId: number): Promise<Buffer> {
        const row = await this.ensureRow(userId);
        if (!row.open_dek_wrapped) {
            await this.db.userSecretKeys.setOpenDek(
                userId,
                this.crypt.sealFor('user-open-dek', crypto.randomBytes(DEK_BYTES), userOpenDekContext(userId))
            );
            // Re-read rather than trust `wrapped`: a concurrent first write may
            // have landed first, and its key is the one the content will use.
            const stored = (await this.db.userSecretKeys.get(userId))?.open_dek_wrapped;
            if (!stored) throw new Error('Failed to create user open DEK');
            row.open_dek_wrapped = stored;
        }
        const dek = this.crypt.openFor('user-open-dek', row.open_dek_wrapped, userOpenDekContext(userId));
        if (!dek) throw new Error('Open DEK failed to decrypt (server key changed?)');
        return dek;
    }

    /** True when the user's DEK is currently wrapped by their password. */
    isPasswordWrapped(row: UserSecretKeyRow): boolean {
        return row.wrap_mode === 'password';
    }

    /** True when a password-wrapped row was derived under an older KDF profile. */
    needsKdfUpgrade(row: UserSecretKeyRow): boolean {
        return row.wrap_mode === 'password' && row.version !== CURRENT_KDF_VERSION;
    }

    /**
     * Ce que l'appareil du compte doit savoir pour tirer sa clé de session, ou
     * `legacy` tant que l'emballage date d'avant elle. `null` : rien n'attend de
     * mot de passe.
     */
    kdfOf(row: UserSecretKeyRow): SecrecyKdf | null {
        if (row.wrap_mode !== 'password' || !row.kdf_salt) return null;
        const profile = KDF_VERSIONS[row.version];
        if (!profile?.session) return { scheme: 'legacy' };
        return {
            scheme: 'session',
            salt: Buffer.from(row.kdf_salt).toString('base64url'),
            memoryKiB: profile.argon2.memoryKiB,
            iterations: profile.argon2.iterations,
            parallelism: profile.argon2.parallelism
        };
    }

    /**
     * Unwrap the DEK using the server key. Only valid while the feature is OFF;
     * throws otherwise so callers don't silently rely on the server key when the
     * user expects password protection.
     */
    unwrapWithServer(row: UserSecretKeyRow): Buffer {
        if (row.wrap_mode !== 'server') {
            throw new Error('DEK is password-wrapped; server key cannot unwrap it');
        }
        const dek = this.crypt.openFor('user-dek', row.dek_wrapped, userDekContext(row.user_id));
        if (!dek) throw new Error('Server-wrapped DEK failed to decrypt (server key changed?)');
        return dek;
    }

    /** Unwrap the DEK with the user's password. Throws {@link WrongSecretError}. */
    async unwrapWithPassword(row: UserSecretKeyRow, password: string): Promise<Buffer> {
        if (row.wrap_mode !== 'password' || !row.kdf_salt) {
            throw new Error('DEK is not password-wrapped');
        }
        const key = await this.deriveKey(password, Buffer.from(row.kdf_salt), row.version);
        try {
            const dek = Encryption.decryptWithKeyRaw(key, row.dek_wrapped);
            if (!dek) throw new WrongSecretError();
            return dek;
        } finally {
            key.fill(0);
        }
    }

    /**
     * Unwrap the DEK with the session key a device derived from the password.
     * Only a row under the session scheme has one. Throws {@link WrongSecretError}.
     */
    unwrapWithSessionKey(row: UserSecretKeyRow, sessionKey: Buffer): Buffer {
        if (this.kdfOf(row)?.scheme !== 'session') throw new Error('DEK is not wrapped by a session key');
        // Une clé venue d'un client : mal formée, elle est fausse, pas un bug.
        if (sessionKey.length !== DEK_BYTES || sessionKey.every((b) => b === 0)) throw new WrongSecretError();
        const dek = Encryption.decryptWithKeyRaw(sessionKey, row.dek_wrapped);
        if (!dek) throw new WrongSecretError();
        return dek;
    }

    /** Comme {@link kdfOf}, pour le code de récupération. `null` : le compte n'en a pas. */
    recoveryKdfOf(row: UserSecretKeyRow): SecrecyKdf | null {
        if (row.wrap_mode !== 'password' || !row.recovery_wrapped || !row.recovery_salt) return null;
        const profile = KDF_VERSIONS[row.recovery_version];
        if (!profile?.session) return { scheme: 'legacy' };
        return {
            scheme: 'session',
            salt: Buffer.from(row.recovery_salt).toString('base64url'),
            memoryKiB: profile.argon2.memoryKiB,
            iterations: profile.argon2.iterations,
            parallelism: profile.argon2.parallelism
        };
    }

    /** Unwrap the DEK with the session key a device derived from the recovery code. Throws {@link WrongSecretError}. */
    unwrapWithRecoverySessionKey(row: UserSecretKeyRow, sessionKey: Buffer): Buffer {
        if (this.recoveryKdfOf(row)?.scheme !== 'session' || !row.recovery_wrapped) {
            throw new Error('No recovery code under a session key');
        }
        if (sessionKey.length !== DEK_BYTES || sessionKey.every((b) => b === 0)) throw new WrongSecretError();
        const dek = Encryption.decryptWithKeyRaw(sessionKey, row.recovery_wrapped);
        if (!dek) throw new WrongSecretError();
        return dek;
    }

    /**
     * Unwrap the DEK with a recovery code the server stretches itself: the only
     * way for a code it drew, before devices drew their own. Throws {@link WrongSecretError}.
     */
    async unwrapWithRecovery(row: UserSecretKeyRow, recoveryCode: string): Promise<Buffer> {
        if (!row.recovery_wrapped || !row.recovery_salt) {
            throw new Error('No recovery code configured');
        }
        const key = await this.deriveKey(
            normalizeRecoveryCode(recoveryCode),
            Buffer.from(row.recovery_salt),
            row.recovery_version
        );
        try {
            const dek = Encryption.decryptWithKeyRaw(key, row.recovery_wrapped);
            if (!dek) throw new WrongSecretError();
            return dek;
        } finally {
            key.fill(0);
        }
    }

    /**
     * Resolve the DEK for read/write when the feature is OFF (server-wrapped).
     * Convenience for the password-mode-not-set path.
     */
    resolveServerDek(row: UserSecretKeyRow): Buffer {
        return this.unwrapWithServer(row);
    }

    /**
     * Le travail d'un (ré-)emballage sous la clé de session qu'un appareil a
     * tirée d'un mot de passe, sans toucher la base.
     *
     * `salt` : celui que l'appareil a tiré pour ce mot de passe, et sous lequel
     * il dérive aussi la clé de ses clés de navigateur.
     *
     * `recovery` : `keep` reconduit la copie de récupération telle quelle,
     * `none` la retire, sinon elle se refait sous la clé de session du code que
     * l'appareil vient de tirer.
     */
    prepareWrapWithSessionKey(
        dek: Buffer,
        sessionKey: Buffer,
        recovery: RecoveryInput | 'keep' | 'none',
        existing: UserSecretKeyRow,
        salt: Buffer
    ): WrapState {
        if (sessionKey.length !== DEK_BYTES) throw new Error('A session key is 32 bytes');
        const dekWrapped = Encryption.encryptWithKey(sessionKey, dek);
        const kept =
            recovery === 'keep'
                ? {
                      recoveryWrapped: existing.recovery_wrapped,
                      recoverySalt: existing.recovery_salt ? Buffer.from(existing.recovery_salt) : null,
                      recoveryVersion: existing.recovery_version
                  }
                : recovery === 'none'
                  ? NO_RECOVERY
                  : this.recoveryWrap(dek, recovery);
        return { dekWrapped, wrapMode: 'password', kdfSalt: salt, version: CURRENT_KDF_VERSION, ...kept };
    }

    /**
     * Le même emballage quand c'est le serveur qui a le mot de passe en main
     * et en tire la clé de session lui-même. `salt` est tiré ici quand aucun
     * appareil n'en dépend encore : la montée d'une ligne d'avant.
     */
    async prepareWrapWithPassword(
        dek: Buffer,
        password: string,
        recovery: RecoveryInput | 'keep' | 'none',
        existing: UserSecretKeyRow,
        salt: Buffer = crypto.randomBytes(SALT_BYTES)
    ): Promise<WrapState> {
        const key = await this.deriveKey(password, salt, CURRENT_KDF_VERSION);
        try {
            return this.prepareWrapWithSessionKey(dek, key, recovery, existing, salt);
        } finally {
            key.fill(0);
        }
    }

    /** La copie de la DEK sous la clé de session d'un code de récupération. */
    recoveryWrap(dek: Buffer, recovery: RecoveryInput): RecoveryState {
        return {
            recoveryWrapped: Encryption.encryptWithKey(recovery.sessionKey, dek),
            recoverySalt: recovery.salt,
            recoveryVersion: CURRENT_KDF_VERSION
        };
    }

    /** Une ligne d'avant la clé de session y monte, le mot de passe en main, sans toucher à son code de récupération. */
    async upgradeWrap(userId: number, dek: Buffer, password: string, existing: UserSecretKeyRow): Promise<void> {
        await this.db.userSecretKeys.setWrap(
            userId,
            await this.prepareWrapWithPassword(dek, password, 'keep', existing)
        );
    }

    /**
     * A password change: the new wrap and the hash of the new auth key land in one
     * transaction, with whatever `also` writes (the client keys under the new
     * password). Written apart, a failure in between would leave a DEK only the
     * new password opens behind a login only the old one passes.
     */
    async rewrapPasswordAndHash(
        userId: number,
        state: WrapState,
        authKeyHash: string,
        also?: (tx: Database) => Promise<void>
    ): Promise<void> {
        await this.db.transaction(async (tx) => {
            await tx.userSecretKeys.setWrap(userId, state);
            await tx.users.setAuthKeyHash(userId, authKeyHash);
            await also?.(tx);
        });
    }

    /** L'emballage d'une DEK par la clé serveur : le chiffrement par mot de passe s'arrête, le code de récupération avec. */
    serverWrap(userId: number, dek: Buffer): WrapState {
        return {
            dekWrapped: this.crypt.sealFor('user-dek', dek, userDekContext(userId)),
            wrapMode: 'server',
            kdfSalt: null,
            version: CURRENT_KDF_VERSION,
            ...NO_RECOVERY
        };
    }

    /** DEK read/write codec, keyed by the resolved DEK. */
    static encrypt(dek: Buffer, plaintext: string): string {
        return Encryption.encryptWithKey(dek, plaintext);
    }

    static decrypt(dek: Buffer, blob: string): string | null {
        return Encryption.decryptWithKey(dek, blob);
    }

    /** Whether a given wrap mode means the feature is enabled. */
    static modeEnabled(mode: SecrecyWrapMode): boolean {
        return mode === 'password';
    }
}

/** Canonicalize a recovery code so display formatting doesn't affect the KDF. */
export function normalizeRecoveryCode(code: string): string {
    return code.replace(/[\s-]/g, '').toUpperCase();
}
