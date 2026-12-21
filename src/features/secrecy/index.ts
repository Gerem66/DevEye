import {
    maybeFeatureDescriptor,
    secrecyDisable,
    secrecyEnable,
    secrecyHold,
    secrecyLock,
    secrecyRegenerateRecovery,
    secrecySetReauth,
    secrecyStatus,
    secrecyTouch,
    secrecyUnlock,
    type FeatureId,
    type RecoveryMaterial,
    type SecrecyStatus
} from '@deveye/types';

import { checkPasswordProof } from '@/auth/passwordScheme';
import { clearAttempts, guardAttempt, recordFailedAttempt, type AttemptScope } from '@/Services/attempts';
import { addWrappedClientKey, holdClientKeys, setRecoveryCopies } from '@/Services/clientKeys';
import { addIdentity, announceIdentity, dropIdentity, setIdentityRecoveryCopy } from '@/Services/identityKeys';
import { forgetCopiesOf, soleHoldings } from '@/Services/memberKeys';
import { WrongSecretError, type RecoveryInput } from '@/Services/SecretKeyService';
import {
    DEFAULT_DEK_GRACE_MS,
    forgetSessionDek,
    holdSessionDek,
    peekDekExpiry,
    rememberSessionDek,
    touchSessionDek
} from '@/Services/SecureStore';
import { invalidateAccess } from '../_access';
import { defineFeature, FeatureError, type FeatureContext, type FeatureDefinition } from '../_define';
import { assertAccountPassword } from '../_password';

/**
 * The user's configured re-validation interval in seconds, or `null` when unset.
 * `null` falls back to the server default at unlock time; `0` disables caching.
 */
async function reAuthInterval(ctx: FeatureContext): Promise<number | null> {
    const user = await ctx.db.users.findById(ctx.userId);
    return user?.re_auth_interval ?? null;
}

/** Grace window in ms to hand to {@link rememberSessionDek} for this user. */
async function graceMs(ctx: FeatureContext): Promise<number> {
    const seconds = await reAuthInterval(ctx);
    return seconds === null ? DEFAULT_DEK_GRACE_MS : seconds * 1000;
}

/** Build the status payload from the user's secret-key row + session state. */
async function buildStatus(ctx: FeatureContext): Promise<SecrecyStatus> {
    const row = await ctx.secretKeys.ensureRow(ctx.userId);
    const enabled = ctx.secretKeys.isPasswordWrapped(row);
    return {
        enabled,
        unlocked: await ctx.secure.isUnlockedPassive(),
        recoveryEnabled: row.recovery_wrapped !== null,
        kdf: ctx.secretKeys.kdfOf(row),
        recovery: ctx.secretKeys.recoveryKdfOf(row),
        reAuthInterval: await reAuthInterval(ctx),
        // Only meaningful while the feature is on and the session is unlocked with
        // a real (non single-use) cached DEK; null otherwise (see peekDekExpiry).
        unlockedUntil: enabled ? peekDekExpiry(ctx.sessionId) : null
    };
}

/**
 * Un secret faux : compté pour le verrouillage du compte, audité, puis rendu au
 * client sous un message unique. Ces commandes sont des oracles de mot de passe
 * atteignables par toute session vivante ; sans compteur ni trace, un cookie
 * volé suffirait à deviner le coffre à la vitesse d'Argon2.
 */
function refuseSecret(ctx: FeatureContext, scope: AttemptScope, action: string, message: string): never {
    recordFailedAttempt(scope, String(ctx.userId));
    ctx.audit({ action: `${action}_failed`, level: 'warning', description: `${message} (${action})` });
    throw new FeatureError('auth_invalid', message);
}

/**
 * Le mode d'emballage vient de changer : les autres connexions du compte gardent
 * leur `SecureStore`, donc l'ancienne ligne, et liraient encore l'étage de session
 * sous la clé serveur. L'époque d'accès les force à tout rebâtir.
 */
async function wrapModeChanged(ctx: FeatureContext): Promise<void> {
    ctx.secure.invalidate();
    invalidateAccess();
    // L'époque ne se relit qu'à la commande suivante : les connexions assises du compte retrouvent leurs droits d'ici.
    await ctx.live?.resync(ctx.db, ctx.workspaceId);
}

/** Ce que l'appareil a remis d'un code de récupération, en octets. */
function recoveryInput(material: RecoveryMaterial): RecoveryInput {
    return {
        salt: Buffer.from(material.salt, 'base64url'),
        sessionKey: Buffer.from(material.sessionKey, 'base64url')
    };
}

/**
 * La DEK du compte, ouverte par la clé de session que son appareil tire du mot
 * de passe : la preuve des gestes qui touchent à l'emballage. Une clé fausse
 * est comptée et refusée.
 */
function dekBySessionKey(
    ctx: FeatureContext,
    row: Awaited<ReturnType<FeatureContext['secretKeys']['ensureRow']>>,
    sessionKey: string,
    action: string
): Buffer {
    // Une ligne d'avant la clé de session ne s'ouvre que par le mot de passe :
    // l'appareil déverrouille d'abord, ce qui la fait monter.
    if (ctx.secretKeys.kdfOf(row)?.scheme === 'legacy') {
        throw new FeatureError('conflict', 'La façon de déverrouiller ce compte a changé : réessayez');
    }
    guardAttempt('unlock', String(ctx.userId));
    try {
        const dek = ctx.secretKeys.unwrapWithSessionKey(row, Buffer.from(sessionKey, 'base64url'));
        clearAttempts('unlock', String(ctx.userId));
        return dek;
    } catch (e) {
        if (e instanceof WrongSecretError) refuseSecret(ctx, 'unlock', action, 'Mot de passe incorrect');
        throw e;
    }
}

export const secrecyStatusFeature: FeatureDefinition<
    typeof secrecyStatus.command,
    typeof secrecyStatus.input,
    typeof secrecyStatus.output
> = defineFeature({
    ...secrecyStatus,
    access: { scope: 'account' },
    handler: async (ctx) => ({ status: await buildStatus(ctx) })
});

export const secrecyUnlockFeature: FeatureDefinition<
    typeof secrecyUnlock.command,
    typeof secrecyUnlock.input,
    typeof secrecyUnlock.output
> = defineFeature({
    ...secrecyUnlock,
    access: { scope: 'account' },
    handler: async (ctx, input) => {
        const row = await ctx.secretKeys.ensureRow(ctx.userId);
        if (!ctx.secretKeys.isPasswordWrapped(row)) {
            // Nothing to unlock — server-wrapped data is always accessible.
            return { status: await buildStatus(ctx) };
        }
        // Le mot de passe ne voyage que pour une ligne d'avant la clé de session, et
        // une clé de session ne dit rien à une telle ligne. Refusé avant tout
        // décompte : l'appareil relit le statut et recommence dans la bonne forme.
        const legacy = ctx.secretKeys.kdfOf(row)?.scheme === 'legacy';
        if (legacy !== 'password' in input) {
            throw new FeatureError('conflict', 'La façon de déverrouiller ce compte a changé : réessayez');
        }
        guardAttempt('unlock', String(ctx.userId));
        let dek;
        try {
            dek =
                'password' in input
                    ? await ctx.secretKeys.unwrapWithPassword(row, input.password)
                    : ctx.secretKeys.unwrapWithSessionKey(row, Buffer.from(input.sessionKey, 'base64url'));
        } catch (e) {
            if (e instanceof WrongSecretError) refuseSecret(ctx, 'unlock', 'secrecy.unlock', 'Mot de passe incorrect');
            throw e;
        }
        clearAttempts('unlock', String(ctx.userId));
        // Le mot de passe est en main pour la dernière fois : la ligne passe sous
        // clé de session, que l'appareil tirera seul au prochain déverrouillage.
        if ('password' in input) {
            await ctx.secretKeys.upgradeWrap(ctx.userId, dek, input.password, row);
            // Un compte d'avant passe à la clé de connexion par la même occasion.
            const user = await ctx.db.users.findById(ctx.userId);
            if (user?.auth_scheme === 'password') {
                await checkPasswordProof(ctx.db, ctx.secretKeys, user, { password: input.password });
            }
            await wrapModeChanged(ctx);
        }
        rememberSessionDek(ctx.sessionId, ctx.userId, dek, await graceMs(ctx));
        ctx.audit({ action: 'secrecy.unlock', description: 'Coffre chiffré déverrouillé pour la session' });
        return { status: await buildStatus(ctx) };
    }
});

export const secrecyEnableFeature: FeatureDefinition<
    typeof secrecyEnable.command,
    typeof secrecyEnable.input,
    typeof secrecyEnable.output
> = defineFeature({
    ...secrecyEnable,
    mutates: true,
    access: { scope: 'account' },
    handler: async (ctx, input) => {
        await assertAccountPassword(
            ctx,
            input.proof,
            { action: 'secrecy.enable_failed', description: 'Mot de passe incorrect (secrecy.enable)' },
            'unlock'
        );
        const row = await ctx.secretKeys.ensureRow(ctx.userId);
        if (ctx.secretKeys.isPasswordWrapped(row)) {
            throw new FeatureError('conflict', 'Le chiffrement par mot de passe est déjà activé');
        }
        // Un code de récupération et les copies sous ce code vont ensemble.
        if (
            Boolean(input.recovery) !== Boolean(input.clientKey.recoveryWrapped) ||
            Boolean(input.recovery) !== Boolean(input.identity.recoveryWrapped)
        ) {
            throw new FeatureError('validation', 'Le code de récupération et ses copies de clés vont ensemble');
        }

        // Feature currently OFF → the DEK is server-wrapped and readable here.
        const dek = ctx.secretKeys.resolveServerDek(row);
        const state = ctx.secretKeys.prepareWrapWithSessionKey(
            dek,
            Buffer.from(input.sessionKey, 'base64url'),
            input.recovery ? recoveryInput(input.recovery) : 'none',
            row,
            Buffer.from(input.kdfSalt, 'base64url')
        );
        // La DEK et la clé du navigateur changent de garde ensemble, ou pas du
        // tout, et la paire de clés du compte naît avec elles.
        await ctx.db.transaction(async (tx) => {
            await tx.userSecretKeys.setWrap(ctx.userId, state);
            await addWrappedClientKey(tx, ctx.userId, input.clientKey);
            await addIdentity(tx, ctx.userId, input.identity);
        });

        // Keep the session unlocked so the user isn't immediately prompted
        // (unless their window is 0, in which case rememberSessionDek wipes it).
        rememberSessionDek(ctx.sessionId, ctx.userId, dek, await graceMs(ctx));
        await wrapModeChanged(ctx);
        await announceIdentity(ctx.db, ctx.live, ctx.userId);
        ctx.audit({
            action: 'secrecy.enable',
            level: 'warning',
            description: 'Chiffrement par mot de passe activé',
            metadata: { recovery: Boolean(input.recovery) }
        });
        return { status: await buildStatus(ctx) };
    }
});

/**
 * Sans chiffrement par mot de passe, un compte n'a plus de paire de clés, donc
 * plus d'exemplaire des clés qu'on lui a transmises. S'il était seul à en tenir
 * une, ce qu'elle scelle ne s'ouvrirait plus pour personne.
 */
async function assertNotSoleHolder(ctx: FeatureContext): Promise<void> {
    const [sole] = await soleHoldings(ctx.db, ctx.userId);
    if (!sole) return;
    const workspace = await ctx.db.workspaces.findById(sole.workspaceId);
    const label = maybeFeatureDescriptor(sole.feature as FeatureId)?.label ?? sole.feature;
    throw new FeatureError(
        'conflict',
        `Vous êtes le seul membre à détenir la clé de « ${label} » dans l’espace « ${workspace?.name ?? ''} » : sans chiffrement par mot de passe, plus personne ne pourrait l’ouvrir. Un autre membre doit d’abord la recevoir.`
    );
}

export const secrecyDisableFeature: FeatureDefinition<
    typeof secrecyDisable.command,
    typeof secrecyDisable.input,
    typeof secrecyDisable.output
> = defineFeature({
    ...secrecyDisable,
    mutates: true,
    access: { scope: 'account' },
    handler: async (ctx, input) => {
        const row = await ctx.secretKeys.ensureRow(ctx.userId);
        if (!ctx.secretKeys.isPasswordWrapped(row)) {
            throw new FeatureError('conflict', "Le chiffrement par mot de passe n'est pas activé");
        }
        await assertNotSoleHolder(ctx);
        // Qui rend ses données à la clé du serveur prouve d'abord qu'il sait les lire.
        const dek = dekBySessionKey(ctx, row, input.sessionKey, 'secrecy.disable');
        await ctx.db.transaction(async (tx) => {
            await tx.userSecretKeys.setWrap(ctx.userId, ctx.secretKeys.serverWrap(ctx.userId, dek));
            await holdClientKeys(tx, ctx.crypt, ctx.userId, input.clientKeys);
            await dropIdentity(tx, ctx.userId);
            await forgetCopiesOf(tx, ctx.userId);
        });
        rememberSessionDek(ctx.sessionId, ctx.userId, dek, await graceMs(ctx));
        await wrapModeChanged(ctx);
        await announceIdentity(ctx.db, ctx.live, ctx.userId);
        ctx.audit({
            action: 'secrecy.disable',
            level: 'warning',
            description: 'Chiffrement par mot de passe désactivé'
        });
        return { status: await buildStatus(ctx) };
    }
});

export const secrecySetReauthFeature: FeatureDefinition<
    typeof secrecySetReauth.command,
    typeof secrecySetReauth.input,
    typeof secrecySetReauth.output
> = defineFeature({
    ...secrecySetReauth,
    mutates: true,
    access: { scope: 'account' },
    handler: async (ctx, input) => {
        // Persist the new window. We don't reset the current session's live DEK:
        // the new value takes effect on the next unlock/access, which keeps the
        // change non-disruptive while the user is mid-session.
        await ctx.db.users.setReAuthInterval(ctx.userId, input.seconds);
        ctx.audit({
            action: 'secrecy.setReauth',
            description: 'Fenêtre de re-validation du mot de passe modifiée',
            metadata: { seconds: input.seconds }
        });
        return { status: await buildStatus(ctx) };
    }
});

export const secrecyHoldFeature: FeatureDefinition<
    typeof secrecyHold.command,
    typeof secrecyHold.input,
    typeof secrecyHold.output
> = defineFeature({
    ...secrecyHold,
    access: { scope: 'account' },
    handler: async (ctx, input) => {
        // Heartbeat from an open action popup: pin (or release) the cached DEK so a
        // long edit can't trip the re-validation prompt mid-action. A no-op when
        // locked / feature off (nothing cached to hold), so it's always safe to send.
        holdSessionDek(ctx.sessionId, input.active, await graceMs(ctx));
        return { status: await buildStatus(ctx) };
    }
});

export const secrecyTouchFeature: FeatureDefinition<
    typeof secrecyTouch.command,
    typeof secrecyTouch.input,
    typeof secrecyTouch.output
> = defineFeature({
    ...secrecyTouch,
    access: { scope: 'account' },
    handler: async (ctx) => {
        // Manual "postpone the flush" from the topbar timer widget.
        touchSessionDek(ctx.sessionId);
        return { status: await buildStatus(ctx) };
    }
});

export const secrecyLockFeature: FeatureDefinition<
    typeof secrecyLock.command,
    typeof secrecyLock.input,
    typeof secrecyLock.output
> = defineFeature({
    ...secrecyLock,
    access: { scope: 'account' },
    handler: async (ctx) => {
        // Manual re-lock from the topbar widget: drop the cached DEK now so the
        // next encrypted action re-prompts. No-op when nothing is cached.
        forgetSessionDek(ctx.sessionId);
        ctx.audit({ action: 'secrecy.lock', description: 'Coffre chiffré re-verrouillé manuellement' });
        return { status: await buildStatus(ctx) };
    }
});

/** Replace the recovery code: the old one stops opening the vault at once. */
export const secrecyRegenerateRecoveryFeature: FeatureDefinition<
    typeof secrecyRegenerateRecovery.command,
    typeof secrecyRegenerateRecovery.input,
    typeof secrecyRegenerateRecovery.output
> = defineFeature({
    ...secrecyRegenerateRecovery,
    mutates: true,
    access: { scope: 'account' },
    handler: async (ctx, input) => {
        const row = await ctx.secretKeys.ensureRow(ctx.userId);
        if (!ctx.secretKeys.isPasswordWrapped(row)) {
            throw new FeatureError('conflict', "Le chiffrement par mot de passe n'est pas activé");
        }
        const dek = dekBySessionKey(ctx, row, input.sessionKey, 'secrecy.regenerateRecovery');
        // La copie de la DEK, celles des clés du navigateur et celle de la paire
        // de clés passent au nouveau code ensemble. L'emballage par le mot de
        // passe ne bouge pas : les clés du navigateur en dépendent.
        const recovery = ctx.secretKeys.recoveryWrap(dek, recoveryInput(input.recovery));
        await ctx.db.transaction(async (tx) => {
            await tx.userSecretKeys.setRecovery(ctx.userId, recovery);
            await setRecoveryCopies(tx, ctx.userId, input.clientKeys);
            await setIdentityRecoveryCopy(tx, ctx.userId, input.identity);
        });
        rememberSessionDek(ctx.sessionId, ctx.userId, dek, await graceMs(ctx));
        await wrapModeChanged(ctx);
        ctx.audit({
            action: 'secrecy.regenerateRecovery',
            level: 'warning',
            description: 'Code de récupération renouvelé'
        });
        return { status: await buildStatus(ctx) };
    }
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const secrecyFeatures: FeatureDefinition<string, any, any>[] = [
    secrecyStatusFeature,
    secrecyUnlockFeature,
    secrecyEnableFeature,
    secrecyDisableFeature,
    secrecySetReauthFeature,
    secrecyHoldFeature,
    secrecyTouchFeature,
    secrecyLockFeature,
    secrecyRegenerateRecoveryFeature
];
