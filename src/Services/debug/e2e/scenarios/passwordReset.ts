import { randomBytes } from 'node:crypto';

import { maintenance } from '@/Services/maintenance';
import { passwordResetMail } from '@/Services/passwordReset/mails';
import type { AccountIdentity, ClientKey, SecrecyStatus } from '@deveye/types';
import {
    importHeldKey,
    newClientKey,
    newIdentity,
    newRecoveryCode,
    normalizeRecoveryCode,
    openClientKey,
    openSealed,
    passwordCopyFromRecovery,
    recoveryCopyOf,
    rewrapClientKey,
    rewrapIdentity,
    rewrapRecoveryCopy,
    seal,
    surrenderClientKey,
    type AesKey,
    type KdfSpec,
    type SecretKeys
} from '@deveye/types/crypto';

import type { TestSession } from '../accounts';
import { deviceAuthKey, deviceCrypto, deviceIdentityFingerprint, deviceKeys, freshKdf } from '../device';
import { check, expectRefusal, type E2eContext, type E2eScenario } from '../scenario';

const RESET_SUBJECT = passwordResetMail('', '', false).subject;
const RESET_LINK = /\/reset-password#([\w-]+)/;

type LoginReply = { status: string; step?: string };
type Verified = {
    username: string;
    recoveryRequired: boolean;
    recovery: SecrecyStatus['recovery'];
    userId: number;
    clientKeys: { kid: number; recoveryWrapped: string }[];
    identity: { recoveryWrapped: string } | null;
};
type Status = { status: SecrecyStatus };
type Mine = { userId: number; keys: ClientKey[] };
type MyIdentity = { userId: number; identity: AccountIdentity | null };

/**
 * Ce que l'appareil du compte a en main, et que le serveur n'a jamais : le
 * mot de passe et le code, les clés qu'il en tire, sa clé du navigateur, et un
 * témoin scellé sous elle. Le témoin dit si la clé a survécu à chaque geste,
 * l'empreinte si la paire de clés du compte a survécu aussi.
 */
interface Device {
    userId: number;
    kid: number;
    password: SecretKeys;
    code: string;
    recovery: SecretKeys;
    witness: string;
    fingerprint: string;
}

const WITNESS = 'ce que seul l’appareil sait lire';

/** Les clés d'un secret neuf : la dérivation que l'appareil tire, et ce qui en sort. */
async function fresh(secret: string): Promise<{ kdf: KdfSpec; keys: SecretKeys }> {
    const kdf = freshKdf();
    return { kdf, keys: await deviceKeys(secret, kdf) };
}

async function readsWitness(device: Device, key: AesKey): Promise<boolean> {
    return openSealed(deviceCrypto, () => key, device.witness).then(
        (text) => text === WITNESS,
        () => false
    );
}

/** La paire de clés du compte s'ouvre-t-elle encore par la clé du mot de passe, la même ? */
async function keepsIdentity(account: TestSession, device: Device): Promise<boolean> {
    const mine = await account.client.send<MyIdentity>('identity.mine', {});
    if (!mine.identity) return false;
    return deviceIdentityFingerprint(mine.userId, device.password.kek, mine.identity).then(
        (fingerprint) => fingerprint === device.fingerprint,
        () => false
    );
}

const newPassword = (): string => randomBytes(24).toString('base64url');

/** Demande un lien et rend son jeton, lu dans le mail de la boîte d'essai. */
async function mailedToken(ctx: E2eContext, account: TestSession): Promise<{ token: string; text: string }> {
    await account.client.api('/api/auth/password-reset', { email: account.email });
    const mail = await ctx.deps.mailbox.next(account.email, 15_000, ctx.signal);
    check(mail.subject === RESET_SUBJECT, `Sujet inattendu : ${mail.subject}`);
    const token = RESET_LINK.exec(mail.text)?.[1];
    check(token, 'Aucun lien de réinitialisation dans le mail');
    return { token, text: mail.text };
}

async function logIn(account: TestSession, password: string): Promise<LoginReply> {
    account.client.close();
    return account.client.api<LoginReply>('/api/auth/login', {
        username: account.username,
        authKey: await deviceAuthKey(account.client, password)
    });
}

/**
 * « Mot de passe oublié » : le lien par mail, le nouveau mot de passe, puis le
 * même geste sur un compte chiffré, qui exige son code de récupération et
 * garde ses données.
 */
export const passwordReset: E2eScenario = {
    id: 'core.passwordReset',
    label: 'Mot de passe oublié',
    sourceLabel: 'DevEye',
    accounts: 1,
    skip: (deps) => {
        if (maintenance.siteDown()) return 'Le site est en maintenance';
        if (!deps.mailer.configured) return 'Aucun serveur SMTP : le lien par mail ne peut pas être éprouvé';
        return null;
    },
    steps: [
        {
            label: 'Recevoir le lien',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                ctx.deps.mailbox.expect(account.email);
                ctx.ledger.defer('Oublier la boîte d’essai', async () => ctx.deps.mailbox.forget(account.email));
                const { token } = await mailedToken(ctx, account);
                const who = await account.client.api<Verified>('/api/auth/password-reset/verify', { token });
                check(who.username === account.username, 'Le lien ne désigne pas le bon compte');
                check(!who.recoveryRequired, 'Un compte non chiffré se voit demander un code');
                ctx.state.set('token', token);
            }
        },
        {
            label: 'Choisir le nouveau mot de passe, une seule fois',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const token = ctx.state.get('token') as string;
                const password = newPassword();
                await account.client.api('/api/auth/password-reset/complete', {
                    token,
                    authKey: await deviceAuthKey(account.client, password)
                });
                await expectRefusal(
                    account.client.api('/api/auth/password-reset/complete', {
                        token,
                        authKey: await deviceAuthKey(account.client, newPassword())
                    }),
                    'not_found'
                );
                ctx.state.set('old', account.password);
                account.password = password;
            }
        },
        {
            label: 'L’ancien mot de passe est refusé, le nouveau ouvre la session',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                await expectRefusal(logIn(account, ctx.state.get('old') as string), 'auth_invalid');
                const login = await logIn(account, account.password);
                check(login.status === 'signedIn', 'Le nouveau mot de passe n’a pas ouvert la session');
                await account.client.connect();
            }
        },
        {
            label: 'Chiffrer le compte : la clé du navigateur passe hors de portée du serveur',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                // Sans chiffrement par mot de passe, le serveur tire et garde la clé du navigateur.
                const before = await account.client.send<Mine>('clientKeys.mine', {});
                check(
                    before.keys.length === 1 && before.keys[0].held !== null,
                    'Le serveur ne garde pas la première clé'
                );

                const password = await fresh(account.password);
                const code = newRecoveryCode(deviceCrypto);
                const recovery = await fresh(normalizeRecoveryCode(code));
                const ref = { userId: before.userId, kid: 2 };
                const made = await newClientKey(deviceCrypto, ref, password.keys.kek, recovery.keys.kek);
                const identity = await newIdentity(deviceCrypto, ref.userId, password.keys.kek, recovery.keys.kek);
                const { status } = await account.client.send<Status>('secrecy.enable', {
                    proof: { authKey: await deviceAuthKey(account.client, account.password) },
                    kdfSalt: password.kdf.salt,
                    sessionKey: password.keys.sessionKey,
                    clientKey: { kid: 2, wrapped: made.wrapped, recoveryWrapped: made.recoveryWrapped },
                    identity,
                    recovery: { salt: recovery.kdf.salt, sessionKey: recovery.keys.sessionKey }
                });
                check(
                    status.enabled && status.recovery?.scheme === 'session',
                    'Le chiffrement n’est pas actif avec son code'
                );

                const { keys } = await account.client.send<Mine>('clientKeys.mine', {});
                check(keys[0].state === 'retiring' && keys[0].held !== null, 'L’ancienne clé n’est pas en retrait');
                check(
                    keys[1].state === 'current' && keys[1].held === null && keys[1].recoveryCopy,
                    'La clé neuve n’est pas hors de portée du serveur, avec sa copie sous le code'
                );
                const device: Device = {
                    ...ref,
                    password: password.keys,
                    code,
                    recovery: recovery.keys,
                    witness: await seal(deviceCrypto, made.key, 2, WITNESS),
                    fingerprint: await deviceIdentityFingerprint(ref.userId, password.keys.kek, identity)
                };
                ctx.state.set('device', device);
            }
        },
        {
            label: 'Changer de mot de passe : la clé du navigateur et la paire de clés suivent',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const device = ctx.state.get('device') as Device;
                const { keys } = await account.client.send<Mine>('clientKeys.mine', {});
                const wrapped = keys.find((k) => k.kid === device.kid)?.wrapped ?? '';
                const password = newPassword();
                const next = await fresh(password);
                // Ni l'un ni l'autre mot de passe ne part : la preuve de l'actuel, les clés du nouveau.
                const change = {
                    current: { authKey: await deviceAuthKey(account.client, account.password) },
                    newAuthKey: await deviceAuthKey(account.client, password),
                    sessionKey: device.password.sessionKey,
                    kdfSalt: next.kdf.salt,
                    newSessionKey: next.keys.sessionKey
                };
                const mine = await account.client.send<MyIdentity>('identity.mine', {});
                check(mine.identity, 'Le compte chiffré n’a pas de paire de clés');
                const identity = {
                    wrapped: await rewrapIdentity(
                        deviceCrypto,
                        device.userId,
                        { kek: device.password.kek, copy: 'password' },
                        { kek: next.keys.kek, copy: 'password' },
                        mine.identity.wrapped
                    )
                };
                const clientKeys = [
                    {
                        kid: device.kid,
                        wrapped: await rewrapClientKey(
                            deviceCrypto,
                            device,
                            device.password.kek,
                            next.keys.kek,
                            wrapped
                        )
                    }
                ];
                // Sans la clé ou sans la paire ré-emballées, le changement est refusé en entier.
                await expectRefusal(
                    account.client.api('/api/auth/change-password', { ...change, clientKeys: [], identity }),
                    'conflict'
                );
                await expectRefusal(
                    account.client.api('/api/auth/change-password', { ...change, clientKeys }),
                    'conflict'
                );
                await account.client.api('/api/auth/change-password', { ...change, clientKeys, identity });
                account.password = password;
                device.password = next.keys;

                const login = await logIn(account, password);
                check(login.status === 'signedIn', 'Le nouveau mot de passe n’a pas ouvert la session');
                await account.client.connect();
                const after = await account.client.send<Mine>('clientKeys.mine', {});
                const key = await openClientKey(
                    deviceCrypto,
                    device,
                    device.password.kek,
                    after.keys.find((k) => k.kid === device.kid)?.wrapped ?? ''
                );
                check(
                    await readsWitness(device, key),
                    'La clé du navigateur n’a pas suivi le changement de mot de passe'
                );
                check(
                    await keepsIdentity(account, device),
                    'La paire de clés n’a pas suivi le changement de mot de passe, ou son empreinte a changé'
                );
            }
        },
        {
            label: 'Le lien d’un compte chiffré demande la preuve du code',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const device = ctx.state.get('device') as Device;
                const { token, text } = await mailedToken(ctx, account);
                check(text.includes('code de récupération'), 'Le mail ne prévient pas que le code sera demandé');
                const who = await account.client.api<Verified>('/api/auth/password-reset/verify', { token });
                check(
                    who.recoveryRequired && who.recovery?.scheme === 'session',
                    'Le lien ne dit pas comment étirer le code'
                );
                check(who.userId === device.userId, 'Le lien ne nomme pas le compte dont il rend les clés');
                check(
                    who.clientKeys.length === 1 && who.clientKeys[0].kid === device.kid,
                    'Le lien ne rend pas la copie de la clé du navigateur'
                );
                check(who.identity, 'Le lien ne rend pas la copie de la paire de clés');
                await expectRefusal(
                    account.client.api('/api/auth/password-reset/complete', {
                        token,
                        authKey: await deviceAuthKey(account.client, newPassword())
                    }),
                    'validation'
                );
                if (who.recovery?.scheme !== 'session') return;
                const wrong = await deviceKeys('AAAAAAAAAAAAAAAA', who.recovery);
                const next = await fresh(newPassword());
                await expectRefusal(
                    account.client.api('/api/auth/password-reset/complete', {
                        token,
                        authKey: await deviceAuthKey(account.client, newPassword()),
                        recoverySessionKey: wrong.sessionKey,
                        kdfSalt: next.kdf.salt,
                        sessionKey: next.keys.sessionKey,
                        newRecovery: { salt: next.kdf.salt, sessionKey: next.keys.sessionKey },
                        clientKeys: []
                    }),
                    'auth_invalid'
                );
                ctx.state.set('token', token);
                ctx.state.set('opened', who);
            }
        },
        {
            label: 'Le bon code rend les données, la clé du navigateur et la paire de clés, et se remplace',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const device = ctx.state.get('device') as Device;
                const opened = ctx.state.get('opened') as Verified;
                if (opened.recovery?.scheme !== 'session') return;
                // L'appareil n'a plus que le code : il en retire tout le reste.
                const recovery = await deviceKeys(normalizeRecoveryCode(device.code), opened.recovery);
                const copy = opened.clientKeys[0].recoveryWrapped;
                const password = newPassword();
                const next = await fresh(password);
                const code = newRecoveryCode(deviceCrypto);
                const nextRecovery = await fresh(normalizeRecoveryCode(code));
                const fromCode = { kek: recovery.kek, copy: 'recovery' } as const;
                const identityCopy = opened.identity?.recoveryWrapped ?? '';
                await account.client.api('/api/auth/password-reset/complete', {
                    token: ctx.state.get('token') as string,
                    authKey: await deviceAuthKey(account.client, password),
                    recoverySessionKey: recovery.sessionKey,
                    kdfSalt: next.kdf.salt,
                    sessionKey: next.keys.sessionKey,
                    newRecovery: { salt: nextRecovery.kdf.salt, sessionKey: nextRecovery.keys.sessionKey },
                    clientKeys: [
                        {
                            kid: device.kid,
                            wrapped: await passwordCopyFromRecovery(
                                deviceCrypto,
                                device,
                                recovery.kek,
                                next.keys.kek,
                                copy
                            ),
                            recoveryWrapped: await rewrapRecoveryCopy(
                                deviceCrypto,
                                device,
                                recovery.kek,
                                nextRecovery.keys.kek,
                                copy
                            )
                        }
                    ],
                    identity: {
                        wrapped: await rewrapIdentity(
                            deviceCrypto,
                            device.userId,
                            fromCode,
                            { kek: next.keys.kek, copy: 'password' },
                            identityCopy
                        ),
                        recoveryWrapped: await rewrapIdentity(
                            deviceCrypto,
                            device.userId,
                            fromCode,
                            { kek: nextRecovery.keys.kek, copy: 'recovery' },
                            identityCopy
                        )
                    }
                });
                ctx.state.set('previousCode', { code: device.code, kdf: opened.recovery });
                account.password = password;
                Object.assign(device, { password: next.keys, code, recovery: nextRecovery.keys });

                const login = await logIn(account, password);
                check(login.status === 'signedIn', 'Le nouveau mot de passe n’a pas ouvert la session');
                await account.client.connect();
                const before = await account.client.send<Status>('secrecy.status', {});
                check(before.status.enabled, 'Le chiffrement par mot de passe n’a pas survécu au changement');
                check(!before.status.unlocked, 'La connexion a ouvert les données sans que l’appareil le demande');

                // La session s'ouvre verrouillée : c'est l'appareil qui la
                // déverrouille, par la clé qu'il tire du mot de passe. Lui ne part
                // pas, et le serveur le refuse.
                await expectRefusal(account.client.send('secrecy.unlock', { password }), 'conflict');
                await expectRefusal(
                    account.client.send('secrecy.unlock', { sessionKey: (await fresh(newPassword())).keys.sessionKey }),
                    'auth_invalid'
                );
                const { status } = await account.client.send<Status>('secrecy.unlock', {
                    sessionKey: device.password.sessionKey
                });
                check(status.enabled && status.unlocked, 'La clé de session n’ouvre pas les données chiffrées');

                const { keys } = await account.client.send<Mine>('clientKeys.mine', {});
                const key = await openClientKey(
                    deviceCrypto,
                    device,
                    device.password.kek,
                    keys.find((k) => k.kid === device.kid)?.wrapped ?? ''
                );
                check(await readsWitness(device, key), 'La clé du navigateur n’est pas revenue avec le code');
                check(
                    await keepsIdentity(account, device),
                    'La paire de clés n’est pas revenue avec le code, ou son empreinte a changé'
                );
            }
        },
        {
            label: 'Un code refait depuis la session remplace l’ancien',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const device = ctx.state.get('device') as Device;
                const { keys } = await account.client.send<Mine>('clientKeys.mine', {});
                const wrapped = keys.find((k) => k.kid === device.kid)?.wrapped ?? '';
                const code = newRecoveryCode(deviceCrypto);
                const recovery = await fresh(normalizeRecoveryCode(code));
                const renewal = {
                    sessionKey: device.password.sessionKey,
                    recovery: { salt: recovery.kdf.salt, sessionKey: recovery.keys.sessionKey }
                };
                await expectRefusal(
                    account.client.send('secrecy.regenerateRecovery', { ...renewal, clientKeys: [] }),
                    'conflict'
                );
                const mine = await account.client.send<MyIdentity>('identity.mine', {});
                await account.client.send('secrecy.regenerateRecovery', {
                    ...renewal,
                    identity: {
                        recoveryWrapped: await rewrapIdentity(
                            deviceCrypto,
                            device.userId,
                            { kek: device.password.kek, copy: 'password' },
                            { kek: recovery.keys.kek, copy: 'recovery' },
                            mine.identity?.wrapped ?? ''
                        )
                    },
                    clientKeys: [
                        {
                            kid: device.kid,
                            recoveryWrapped: await recoveryCopyOf(
                                deviceCrypto,
                                device,
                                device.password.kek,
                                recovery.keys.kek,
                                wrapped
                            )
                        }
                    ]
                });
                const replaced = device.recovery;
                Object.assign(device, { code, recovery: recovery.keys });

                // Le code d'avant ne prouve plus rien.
                const { token } = await mailedToken(ctx, account);
                const next = await fresh(newPassword());
                await expectRefusal(
                    account.client.api('/api/auth/password-reset/complete', {
                        token,
                        authKey: await deviceAuthKey(account.client, newPassword()),
                        recoverySessionKey: replaced.sessionKey,
                        kdfSalt: next.kdf.salt,
                        sessionKey: next.keys.sessionKey,
                        newRecovery: { salt: next.kdf.salt, sessionKey: next.keys.sessionKey },
                        clientKeys: []
                    }),
                    'auth_invalid'
                );
            }
        },
        {
            label: 'Renoncer au chiffrement rend la clé au serveur, la même',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const device = ctx.state.get('device') as Device;
                const { keys } = await account.client.send<Mine>('clientKeys.mine', {});
                const wrapped = keys.find((k) => k.kid === device.kid)?.wrapped ?? '';
                const proof = { sessionKey: device.password.sessionKey };
                await expectRefusal(account.client.send('secrecy.disable', { ...proof, clientKeys: [] }), 'conflict');
                await expectRefusal(
                    account.client.send('secrecy.disable', { sessionKey: device.recovery.sessionKey, clientKeys: [] }),
                    'auth_invalid'
                );
                const { status } = await account.client.send<Status>('secrecy.disable', {
                    ...proof,
                    clientKeys: [
                        {
                            kid: device.kid,
                            key: await surrenderClientKey(deviceCrypto, device, device.password.kek, wrapped)
                        }
                    ]
                });
                check(!status.enabled && status.recovery === null, 'Le chiffrement ou son code sont restés');

                const after = await account.client.send<Mine>('clientKeys.mine', {});
                const held = after.keys.find((k) => k.kid === device.kid);
                check(
                    held?.held && held.wrapped === null && !held.recoveryCopy,
                    'Le serveur ne garde pas la clé rendue'
                );
                check(
                    await readsWitness(device, await importHeldKey(deviceCrypto, held.held)),
                    'La clé que le serveur rend n’est pas celle qu’il a reçue'
                );
                const mine = await account.client.send<MyIdentity>('identity.mine', {});
                check(mine.identity === null, 'La paire de clés a survécu au chiffrement par mot de passe');
            }
        }
    ]
};
