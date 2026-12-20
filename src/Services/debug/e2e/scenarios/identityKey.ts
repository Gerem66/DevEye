import { LIVE_CHANGED_EVENT, type AccountIdentity, type MemberIdentity, type SecrecyStatus } from '@deveye/types';
import {
    identityFingerprint,
    identityKeyFromBase64Url,
    newClientKey,
    newIdentity,
    newRecoveryCode,
    normalizeRecoveryCode,
    recoveryCopyOf,
    rewrapIdentity,
    surrenderClientKey,
    type KdfSpec,
    type SecretKeys
} from '@deveye/types/crypto';

import type { TestSession } from '../accounts';
import { deviceAuthKey, deviceCrypto, deviceIdentityFingerprint, deviceKeys, freshKdf } from '../device';
import { check, expectRefusal, type E2eContext, type E2eScenario } from '../scenario';

type Status = { status: SecrecyStatus };
type Mine = { userId: number; identity: AccountIdentity | null };
type Members = { members: MemberIdentity[] };

/** Ce que l'appareil du compte chiffré tient, et que le serveur n'a jamais. */
interface Device {
    password: SecretKeys;
    recovery: SecretKeys;
    fingerprint: string;
}

async function fresh(secret: string): Promise<{ kdf: KdfSpec; keys: SecretKeys }> {
    const kdf = freshKdf();
    return { kdf, keys: await deviceKeys(secret, kdf) };
}

const deviceOf = (ctx: E2eContext): Device => ctx.state.get('device') as Device;
const shared = (ctx: E2eContext): { workspaceId: number } => ({ workspaceId: ctx.state.get('workspaceId') as number });

/** L'empreinte qu'un autre compte lit : sur la clé publique que le serveur lui donne. */
async function seenFingerprint(reader: TestSession, ctx: E2eContext, userId: number): Promise<string | null> {
    const { members } = await reader.client.send<Members>('identity.members', {}, shared(ctx));
    const entry = members.find((m) => m.userId === userId);
    const key = entry ? identityKeyFromBase64Url(entry.publicKey) : null;
    return key ? identityFingerprint(deviceCrypto, key) : null;
}

/** La page d'un membre apprend, sans rien demander, que les clés de l'espace partagé sont à relire. */
function toldToReread(reader: TestSession, ctx: E2eContext): Promise<void> {
    const { workspaceId } = shared(ctx);
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            off();
            reject(new Error('La page du membre n’a pas été prévenue du changement de clé'));
        }, 10_000);
        const off = reader.client.onPush((command, data) => {
            const frame = data as { workspaceId?: number; topics?: string[] };
            if (command !== LIVE_CHANGED_EVENT || frame.workspaceId !== workspaceId) return;
            if (!frame.topics?.includes('workspace')) return;
            clearTimeout(timer);
            off();
            resolve();
        });
    });
}

/**
 * La paire de clés d'un compte chiffré par mot de passe : elle naît avec le
 * chiffrement, se lit pareil d'un navigateur à l'autre et chez un membre de
 * l'espace, et disparaît avec lui.
 */
export const identityKey: E2eScenario = {
    id: 'core.identityKey',
    label: 'Paire de clés du compte',
    sourceLabel: 'DevEye',
    accounts: 2,
    steps: [
        {
            label: 'Chiffrer le compte : sa paire de clés naît avec, hors de portée du serveur',
            run: async (ctx) => {
                const [owner] = ctx.accounts;
                check(
                    (await owner.client.send<Mine>('identity.mine', {})).identity === null,
                    'Un compte sans chiffrement par mot de passe a une paire de clés'
                );
                const password = await fresh(owner.password);
                const recovery = await fresh(normalizeRecoveryCode(newRecoveryCode(deviceCrypto)));
                const kek = [password.keys.kek, recovery.keys.kek] as const;
                const held = await owner.client.send<{ keys: { kid: number }[] }>('clientKeys.mine', {});
                const kid = held.keys.reduce((max, k) => Math.max(max, k.kid), 0) + 1;
                const clientKey = await newClientKey(deviceCrypto, { userId: owner.userId, kid }, ...kek);
                const identity = await newIdentity(deviceCrypto, owner.userId, ...kek);
                await owner.client.send<Status>('secrecy.enable', {
                    proof: { authKey: await deviceAuthKey(owner.client, owner.password) },
                    kdfSalt: password.kdf.salt,
                    sessionKey: password.keys.sessionKey,
                    clientKey: { kid, wrapped: clientKey.wrapped, recoveryWrapped: clientKey.recoveryWrapped },
                    identity,
                    recovery: { salt: recovery.kdf.salt, sessionKey: recovery.keys.sessionKey }
                });
                ctx.ledger.defer('Oublier la paire de clés', async () => {
                    await ctx.deps.db.userIdentityKeys.remove(owner.userId);
                });

                const mine = await owner.client.send<Mine>('identity.mine', {});
                check(
                    mine.identity?.publicKey === identity.publicKey && mine.identity.recoveryCopy,
                    'Le serveur ne rend pas la paire posée, avec sa copie sous le code'
                );
                const fingerprint = await deviceIdentityFingerprint(mine.userId, password.keys.kek, mine.identity);
                const device: Device = { password: password.keys, recovery: recovery.keys, fingerprint };
                ctx.state.set('device', device);
                return fingerprint;
            }
        },
        {
            label: 'Un second navigateur du compte lit la même empreinte',
            run: async (ctx) => {
                const [owner] = ctx.accounts;
                const device = deviceOf(ctx);
                // Lui n'a que le mot de passe : il le dérive sous ce que le serveur annonce.
                const { status } = await owner.client.send<Status>('secrecy.status', {});
                check(status.kdf?.scheme === 'session', 'Le compte n’annonce pas comment dériver sa clé');
                const second = await deviceKeys(owner.password, status.kdf);
                const mine = await owner.client.send<Mine>('identity.mine', {});
                check(mine.identity, 'La paire de clés a disparu');
                const read = await deviceIdentityFingerprint(mine.userId, second.kek, mine.identity);
                check(read === device.fingerprint, `Empreinte ${read} au lieu de ${device.fingerprint}`);

                const wrong = await deviceKeys(`${owner.password}?`, status.kdf);
                const opened = await deviceIdentityFingerprint(mine.userId, wrong.kek, mine.identity).then(
                    () => true,
                    () => false
                );
                check(!opened, 'Un autre mot de passe ouvre la paire de clés');
            }
        },
        {
            label: 'Un membre de l’espace partagé lit la même empreinte, et seulement lui',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                const { workspace } = await owner.client.send<{ workspace: { id: number } }>('workspace.add', {
                    name: 'Essai des paires de clés'
                });
                ctx.state.set('workspaceId', workspace.id);
                ctx.ledger.defer('Supprimer l’espace partagé', async () => {
                    await owner.client.send('workspace.delete', { workspaceId: workspace.id });
                });
                await owner.client.send('workspace.invite', { email: member.email }, shared(ctx));
                // Une invitation n'ouvre rien : la clé publique ne va qu'à un membre.
                await expectRefusal(member.client.send('identity.members', {}, shared(ctx)), 'forbidden');

                const { invitations } = await member.client.send<{
                    invitations: { id: number; workspaceId: number }[];
                }>('user.invitations', {});
                const invitation = invitations.find((i) => i.workspaceId === workspace.id);
                check(invitation, 'L’invité ne voit pas l’invitation');
                await member.client.send('workspace.acceptInvite', { invitationId: invitation.id });

                const seen = await seenFingerprint(member, ctx, owner.userId);
                check(
                    seen === deviceOf(ctx).fingerprint,
                    `Le membre lit ${seen} au lieu de ${deviceOf(ctx).fingerprint}`
                );
                check(
                    (await seenFingerprint(owner, ctx, member.userId)) === null,
                    'Un compte sans chiffrement par mot de passe annonce une clé publique'
                );
                const { members } = await member.client.send<Members>('identity.members', {}, shared(ctx));
                check(!JSON.stringify(members).includes('I1.'), 'La moitié privée sort avec la clé publique');
            }
        },
        {
            label: 'Un compte chiffré avant les paires de clés tire la sienne, session déverrouillée',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                const device = deviceOf(ctx);
                await ctx.deps.db.userIdentityKeys.remove(owner.userId);
                check(
                    (await owner.client.send<Mine>('identity.mine', {})).identity === null,
                    'La paire de clés n’a pas été retirée'
                );
                const drawn = await newIdentity(deviceCrypto, owner.userId, device.password.kek);
                await owner.client.send('secrecy.lock', {});
                await expectRefusal(owner.client.send('identity.create', drawn), 'locked');
                await owner.client.send('secrecy.unlock', { sessionKey: device.password.sessionKey });
                const told = toldToReread(member, ctx);
                await owner.client.send('identity.create', drawn);
                await told;
                // Un second onglet, parti au même instant avec la sienne : il relit celle du premier.
                await expectRefusal(
                    owner.client.send(
                        'identity.create',
                        await newIdentity(deviceCrypto, owner.userId, device.password.kek)
                    ),
                    'conflict'
                );

                const mine = await owner.client.send<Mine>('identity.mine', {});
                check(
                    mine.identity?.publicKey === drawn.publicKey && !mine.identity.recoveryCopy,
                    'La paire tirée n’est pas celle que le serveur rend, sans copie sous un code qu’il ne connaît pas'
                );
                const fingerprint = await deviceIdentityFingerprint(mine.userId, device.password.kek, mine.identity);
                check(fingerprint !== device.fingerprint, 'Une autre paire donne la même empreinte');
                check(
                    (await seenFingerprint(member, ctx, owner.userId)) === fingerprint,
                    'Le membre ne lit pas la nouvelle empreinte'
                );
                device.fingerprint = fingerprint;
                return fingerprint;
            }
        },
        {
            label: 'Un code de récupération refait couvre la paire, sinon il est refusé',
            run: async (ctx) => {
                const [owner] = ctx.accounts;
                const device = deviceOf(ctx);
                const recovery = await fresh(normalizeRecoveryCode(newRecoveryCode(deviceCrypto)));
                const { keys } = await owner.client.send<{ keys: { kid: number; wrapped: string | null }[] }>(
                    'clientKeys.mine',
                    {}
                );
                const clientKeys = [];
                for (const { kid, wrapped } of keys) {
                    if (wrapped === null) continue;
                    clientKeys.push({
                        kid,
                        recoveryWrapped: await recoveryCopyOf(
                            deviceCrypto,
                            { userId: owner.userId, kid },
                            device.password.kek,
                            recovery.keys.kek,
                            wrapped
                        )
                    });
                }
                const renewal = {
                    sessionKey: device.password.sessionKey,
                    recovery: { salt: recovery.kdf.salt, sessionKey: recovery.keys.sessionKey },
                    clientKeys
                };
                await expectRefusal(owner.client.send('secrecy.regenerateRecovery', renewal), 'conflict');
                const mine = await owner.client.send<Mine>('identity.mine', {});
                check(mine.identity, 'La paire de clés a disparu');
                await owner.client.send('secrecy.regenerateRecovery', {
                    ...renewal,
                    identity: {
                        recoveryWrapped: await rewrapIdentity(
                            deviceCrypto,
                            owner.userId,
                            { kek: device.password.kek, copy: 'password' },
                            { kek: recovery.keys.kek, copy: 'recovery' },
                            mine.identity.wrapped
                        )
                    }
                });
                device.recovery = recovery.keys;
                const after = await owner.client.send<Mine>('identity.mine', {});
                check(after.identity?.recoveryCopy, 'La paire n’a pas reçu sa copie sous le code neuf');
            }
        },
        {
            label: 'Renoncer au chiffrement retire la paire : le serveur n’en garde pas la moitié privée',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                const device = deviceOf(ctx);
                const { keys } = await owner.client.send<{ keys: { kid: number; wrapped: string | null }[] }>(
                    'clientKeys.mine',
                    {}
                );
                const clientKeys = [];
                for (const { kid, wrapped } of keys) {
                    if (wrapped === null) continue;
                    clientKeys.push({
                        kid,
                        key: await surrenderClientKey(
                            deviceCrypto,
                            { userId: owner.userId, kid },
                            device.password.kek,
                            wrapped
                        )
                    });
                }
                const told = toldToReread(member, ctx);
                await owner.client.send('secrecy.disable', { sessionKey: device.password.sessionKey, clientKeys });
                await told;
                check(
                    (await owner.client.send<Mine>('identity.mine', {})).identity === null,
                    'La paire de clés a survécu au chiffrement par mot de passe'
                );
                check(
                    (await seenFingerprint(member, ctx, owner.userId)) === null,
                    'Le membre lit encore une clé publique'
                );
                await expectRefusal(
                    owner.client.send(
                        'identity.create',
                        await newIdentity(deviceCrypto, owner.userId, device.password.kek)
                    ),
                    'conflict'
                );
            }
        }
    ]
};
