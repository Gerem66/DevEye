import {
    LIVE_CHANGED_EVENT,
    type AccountIdentity,
    type CommandOutput,
    type SecrecyStatus,
    type WorkspaceClientKey
} from '@deveye/types';
import {
    cellCipher,
    grantPendingKeys,
    importHeldKey,
    newClientKey,
    newIdentity,
    newMemberKey,
    openIdentity,
    openMemberKeys,
    resealStaleCells,
    sealedKid,
    type AesKey,
    type CellCipher,
    type MemberSelf
} from '@deveye/types/crypto';

import { moduleManifest } from '@/features/_sdk/register';
import { maintenance } from '@/Services/maintenance';

import type { TestSession } from '../accounts';
import { deviceAuthKey, deviceCellCipher, deviceCrypto, deviceKeys, freshKdf } from '../device';
import { check, expectRefusal, type E2eContext, type E2eScenario } from '../scenario';

type Status = { status: SecrecyStatus };
type Mine = CommandOutput<'memberKeys.mine'>;
type Standing = CommandOutput<'memberKeys.status'>;
type Pending = CommandOutput<'memberKeys.pending'>;
type Listed = { entries: { id: number; sealed: string | null }[] };

const VAULT = 'password';
const CELL = 'entry';
const ROLE = { name: 'Coffre', color: '#22d3ee', capabilities: [], allFeatures: false };
const entry = (service: string): string =>
    JSON.stringify({
        category: 'Essai',
        service,
        email: 'essai@example.test',
        password: `secret-${service}`,
        status: 'active'
    });

/** Ce que l'appareil d'un compte chiffré tient, et que le serveur n'a jamais. */
interface Device {
    sessionKey: string;
    self: MemberSelf;
}

const shared = (ctx: E2eContext): { workspaceId: number } => ({ workspaceId: ctx.state.get('workspaceId') as number });
const deviceOf = (ctx: E2eContext, account: TestSession): Device => ctx.state.get(`device:${account.userId}`) as Device;
const memberKid = (ctx: E2eContext): number => ctx.state.get('kid') as number;

/** Chiffre le compte par son mot de passe, sa paire de clés tirée avec : ce que son appareil en garde. */
async function encrypt(ctx: E2eContext, account: TestSession): Promise<Device> {
    const held = await account.client.send<{ keys: { kid: number }[] }>('clientKeys.mine', {});
    const kdf = freshKdf();
    const keys = await deviceKeys(account.password, kdf);
    const kid = held.keys.reduce((max, k) => Math.max(max, k.kid), 0) + 1;
    const clientKey = await newClientKey(deviceCrypto, { userId: account.userId, kid }, keys.kek);
    const { status } = await account.client.send<Status>('secrecy.enable', {
        proof: { authKey: await deviceAuthKey(account.client, account.password) },
        kdfSalt: kdf.salt,
        sessionKey: keys.sessionKey,
        clientKey: { kid, wrapped: clientKey.wrapped },
        identity: await newIdentity(deviceCrypto, account.userId, keys.kek)
    });
    check(status.enabled, 'Le chiffrement par mot de passe n’est pas actif');
    ctx.ledger.defer('Oublier la paire de clés', async () => {
        await ctx.deps.db.userIdentityKeys.remove(account.userId);
    });
    const { identity } = await account.client.send<{ identity: AccountIdentity | null }>('identity.mine', {});
    check(identity, 'Le compte chiffré n’a pas de paire de clés');
    const pair = await openIdentity(deviceCrypto, account.userId, { kek: keys.kek, copy: 'password' }, identity);
    const device: Device = { sessionKey: keys.sessionKey, self: { userId: account.userId, ...pair } };
    ctx.state.set(`device:${account.userId}`, device);
    return device;
}

/** Les clés de l'espace que le serveur garde, telles qu'il les remet à un membre. */
async function escrowKeys(account: TestSession, ctx: E2eContext): Promise<Map<number, AesKey>> {
    const { keys } = await account.client.send<{ keys: WorkspaceClientKey[] }>('clientKeys.workspace', {}, shared(ctx));
    const out = new Map<number, AesKey>();
    for (const key of keys) out.set(key.kid, await importHeldKey(deviceCrypto, key.held));
    return out;
}

const sealedVault = (mine: Mine): Mine['features'][number] | undefined =>
    mine.features.find((f) => f.feature === VAULT);

/**
 * Le chiffre du coffre tel que l'appareil d'un membre le tient : les clés que
 * le serveur garde, pour lire ce qui attend sa conversion, et celles que ses
 * exemplaires ouvrent, sous la plus récente desquelles il scelle.
 */
async function memberCipher(account: TestSession, ctx: E2eContext): Promise<CellCipher> {
    const feature = sealedVault(await account.client.send<Mine>('memberKeys.mine', {}, shared(ctx)));
    check(feature, 'Le coffre n’est pas chiffré de bout en bout pour ce compte');
    const opened = await openMemberKeys(
        deviceCrypto,
        { ...shared(ctx), feature: VAULT },
        deviceOf(ctx, account).self,
        feature.copies
    );
    check(opened.has(feature.current), 'Ce compte n’ouvre pas son exemplaire de la clé courante');
    const keys = new Map([...(await escrowKeys(account, ctx)), ...opened]);
    return cellCipher(deviceCrypto, VAULT, { current: feature.current, keys });
}

const standingOf = async (reader: TestSession, ctx: E2eContext, userId: number): Promise<string | undefined> =>
    (await reader.client.send<Standing>('memberKeys.status', { feature: VAULT }, shared(ctx))).members.find(
        (m) => m.userId === userId
    )?.standing;

/** La page d'un membre apprend, sans rien demander, que les clés de l'espace sont à relire. */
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
 * Le coffre d'un espace partagé passé de bout en bout : la clé tirée par
 * l'appareil d'un membre remplace celle que le serveur garde, ce qui était
 * scellé passe dessous, et elle ne va qu'aux membres dont le compte est
 * chiffré par mot de passe, d'un appareil à l'autre.
 */
export const memberKeys: E2eScenario = {
    id: 'core.memberKeys',
    label: 'Espace partagé : le coffre chiffré de bout en bout',
    sourceLabel: 'DevEye',
    accounts: 2,
    skip: () => {
        if (!moduleManifest(VAULT)) return 'Le coffre, qui porte cet essai, n’est pas installé';
        if (maintenance.featureLevel(VAULT)) return 'Le coffre est en maintenance';
        return null;
    },
    steps: [
        {
            label: 'Un espace partagé, un membre qui lit le coffre, deux entrées sous la clé que le serveur garde',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                const { workspace } = await owner.client.send<{ workspace: { id: number } }>('workspace.add', {
                    name: 'Essai du coffre de bout en bout'
                });
                ctx.state.set('workspaceId', workspace.id);
                ctx.ledger.defer('Supprimer l’espace partagé', async () => {
                    await owner.client.send('workspace.delete', { workspaceId: workspace.id });
                });
                await owner.client.send('workspace.invite', { email: member.email }, shared(ctx));
                const { invitations } = await member.client.send<{
                    invitations: { id: number; workspaceId: number }[];
                }>('user.invitations', {});
                const invitation = invitations.find((i) => i.workspaceId === workspace.id);
                check(invitation, 'L’invité ne voit pas l’invitation');
                await member.client.send('workspace.acceptInvite', { invitationId: invitation.id });
                const { role } = await owner.client.send<{ role: { id: number } }>(
                    'workspace.roleCreate',
                    { ...ROLE, features: [{ feature: VAULT, access: 'write', channels: false }] },
                    shared(ctx)
                );
                ctx.state.set('roleId', role.id);
                await owner.client.send(
                    'workspace.assignRole',
                    { userId: member.userId, roleId: role.id },
                    shared(ctx)
                );

                const cipher = await deviceCellCipher(
                    (command, input, opts) => owner.client.send(command, input, opts),
                    owner.password,
                    VAULT,
                    workspace.id
                );
                for (const service of ['un', 'deux']) {
                    await owner.client.send(
                        'password.add',
                        { sealed: await cipher.seal(entry(service), CELL) },
                        shared(ctx)
                    );
                }
                const mine = await owner.client.send<Mine>('memberKeys.mine', {}, shared(ctx));
                check(mine.features.length === 0 && !mine.identity, 'Un coffre neuf est déjà de bout en bout');
            }
        },
        {
            label: 'Sans chiffrement par mot de passe, le propriétaire ne peut pas l’activer',
            run: async (ctx) => {
                const [owner] = ctx.accounts;
                const before = await owner.client.send<Standing>('memberKeys.status', { feature: VAULT }, shared(ctx));
                check(before.sealed === null && !before.canEnable, 'Un compte sans paire de clés peut activer');
                check(
                    before.members.every((m) => m.standing === 'blocked'),
                    'Un compte sans chiffrement par mot de passe pourrait recevoir la clé'
                );
                const pair = await deviceCrypto.x25519KeyPair();
                const stray = await newMemberKey(
                    deviceCrypto,
                    { ...shared(ctx), feature: VAULT, kid: before.nextKid },
                    { userId: owner.userId, ...pair }
                );
                await expectRefusal(
                    owner.client.send(
                        'memberKeys.enable',
                        { feature: VAULT, kid: before.nextKid, sealed: stray.sealed },
                        shared(ctx)
                    ),
                    'conflict'
                );
                await encrypt(ctx, owner);
                const after = await owner.client.send<Standing>('memberKeys.status', { feature: VAULT }, shared(ctx));
                check(after.canEnable, 'Le propriétaire chiffré ne peut pas activer');
            }
        },
        {
            label: 'Activer : la clé tirée par l’appareil, scellée pour lui seul, que le serveur ne tient pas',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                const { self, sessionKey } = deviceOf(ctx, owner);
                const { nextKid: kid } = await owner.client.send<Standing>(
                    'memberKeys.status',
                    { feature: VAULT },
                    shared(ctx)
                );
                const slot = { ...shared(ctx), feature: VAULT, kid };
                const made = await newMemberKey(deviceCrypto, slot, self);
                const enable = { feature: VAULT, kid, sealed: made.sealed };
                await expectRefusal(member.client.send('memberKeys.enable', enable, shared(ctx)), 'forbidden');
                await owner.client.send('secrecy.lock', {});
                await expectRefusal(owner.client.send('memberKeys.enable', enable, shared(ctx)), 'locked');
                await owner.client.send('secrecy.unlock', { sessionKey });
                await owner.client.send('memberKeys.enable', enable, shared(ctx));
                await expectRefusal(owner.client.send('memberKeys.enable', enable, shared(ctx)), 'conflict');
                ctx.state.set('kid', kid);

                const vault = sealedVault(await owner.client.send<Mine>('memberKeys.mine', {}, shared(ctx)));
                check(
                    vault?.current === kid && vault.copies.length === 1 && vault.stale === 2,
                    `Une clé, un exemplaire et deux entrées à convertir attendus, reçu ${JSON.stringify(vault)}`
                );
                check(
                    vault.holders.length === 1 && vault.holders[0] === owner.userId,
                    'Le propriétaire n’est pas seul à détenir la clé'
                );
                const escrow = await escrowKeys(owner, ctx);
                check(!escrow.has(kid), 'Le serveur remet la clé des membres avec celles qu’il garde');

                // Ce que le serveur garde ne scelle plus rien ici.
                const old = cellCipher(deviceCrypto, VAULT, { current: Math.max(...escrow.keys()), keys: escrow });
                await expectRefusal(
                    owner.client.send('password.add', { sealed: await old.seal(entry('refusé'), CELL) }, shared(ctx)),
                    'conflict'
                );
                return `clé n° ${kid}`;
            }
        },
        {
            label: 'Son appareil passe le coffre sous cette clé : le serveur ne garde plus rien qu’il sache ouvrir',
            run: async (ctx) => {
                const [owner] = ctx.accounts;
                const kid = memberKid(ctx);
                const cipher = await memberCipher(owner, ctx);
                const sent = await resealStaleCells(
                    () => cipher,
                    (after) =>
                        owner.client.send(
                            'memberKeys.stale',
                            after === undefined ? { feature: VAULT } : { feature: VAULT, after },
                            shared(ctx)
                        ),
                    (ticket, cells) =>
                        owner.client.send('memberKeys.reseal', { feature: VAULT, ticket, cells }, shared(ctx))
                );
                check(sent === 2, `Deux entrées rescellées attendues, reçu ${sent}`);
                await owner.client.send(
                    'password.add',
                    { sealed: await cipher.seal(entry('trois'), CELL) },
                    shared(ctx)
                );

                const { sealed } = await owner.client.send<Standing>(
                    'memberKeys.status',
                    { feature: VAULT },
                    shared(ctx)
                );
                check(sealed?.stale === 0, `Il reste ${sealed?.stale} entrée(s) hors de la clé des membres`);
                const listed = await owner.client.send<Listed>('password.list', {}, shared(ctx));
                const kids = listed.entries.map((e) => (e.sealed ? sealedKid(e.sealed) : null));
                check(
                    kids.length === 3 && kids.every((k) => k === kid),
                    `Trois entrées sous la clé n° ${kid} attendues, reçu ${JSON.stringify(kids)}`
                );
                const escrow = await escrowKeys(owner, ctx);
                const held = cellCipher(deviceCrypto, VAULT, { current: Math.max(...escrow.keys()), keys: escrow });
                for (const e of listed.entries) {
                    check(
                        (await held.tryOpen(e.sealed ?? '', CELL)) === null,
                        'Une clé que le serveur garde ouvre encore une entrée'
                    );
                }
                check(
                    (await cipher.open(listed.entries[0]?.sealed ?? '', CELL)) === entry('un'),
                    'L’entrée convertie ne se relit pas sous la clé des membres'
                );
            }
        },
        {
            label: 'Un membre sans chiffrement par mot de passe est bloqué : personne ne scelle rien pour lui',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                const mine = await member.client.send<Mine>('memberKeys.mine', {}, shared(ctx));
                const vault = sealedVault(mine);
                check(
                    !mine.identity && vault?.copies.length === 0 && vault.holders[0] === owner.userId,
                    `Le membre sans paire de clés ne se voit pas en attente d’un détenteur : ${JSON.stringify(mine)}`
                );
                check((await standingOf(member, ctx, member.userId)) === 'blocked', 'Le membre n’est pas dit bloqué');
                const { pending } = await owner.client.send<Pending>('memberKeys.pending', {});
                check(pending.length === 0, 'Le propriétaire a quelque chose à transmettre à un compte sans clé');

                // Le serveur lui sert toujours les entrées, qu'aucune de ses clés n'ouvre.
                const listed = await member.client.send<Listed>('password.list', {}, shared(ctx));
                const escrow = await escrowKeys(member, ctx);
                const held = cellCipher(deviceCrypto, VAULT, { current: Math.max(...escrow.keys()), keys: escrow });
                check(
                    (await held.tryOpen(listed.entries[0]?.sealed ?? '', CELL)) === null,
                    'Le membre bloqué ouvre une entrée'
                );
                await expectRefusal(
                    member.client.send('password.add', { sealed: await held.seal(entry('refusé'), CELL) }, shared(ctx)),
                    'conflict'
                );
            }
        },
        {
            label: 'Il chiffre son compte : il attend, et les détenteurs l’apprennent',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                const told = toldToReread(owner, ctx);
                await encrypt(ctx, member);
                await told;

                const mine = await member.client.send<Mine>('memberKeys.mine', {}, shared(ctx));
                const vault = sealedVault(mine);
                check(
                    mine.identity && vault?.copies.length === 0 && vault.since !== null,
                    `Le membre chiffré n’attend pas la clé : ${JSON.stringify(mine)}`
                );
                check(
                    (await standingOf(owner, ctx, member.userId)) === 'waiting',
                    'Le membre n’est pas dit en attente'
                );
                const { pending } = await owner.client.send<Pending>('memberKeys.pending', {});
                check(
                    pending.length === 1 &&
                        pending[0].workspaceId === shared(ctx).workspaceId &&
                        pending[0].waiting.length === 1 &&
                        pending[0].waiting[0].userId === member.userId,
                    `Le propriétaire n’a pas ce membre à servir : ${JSON.stringify(pending)}`
                );
            }
        },
        {
            label: 'Le propriétaire déverrouille sa session : la clé passe au membre, qui ouvre le coffre',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                const { self, sessionKey } = deviceOf(ctx, owner);
                const { pending } = await owner.client.send<Pending>('memberKeys.pending', {});
                const grant = (slot: { workspaceId: number; feature: string; kid: number }, copies: unknown[]) =>
                    owner.client.send<{ granted: number }>(
                        'memberKeys.grant',
                        { feature: slot.feature, kid: slot.kid, copies },
                        { workspaceId: slot.workspaceId }
                    );

                // Un membre qui attend ne se sert pas lui-même, et une session verrouillée ne transmet rien.
                const forged = [{ userId: member.userId, sealed: pending[0].copy.sealed }];
                await expectRefusal(
                    member.client.send(
                        'memberKeys.grant',
                        { feature: VAULT, kid: memberKid(ctx), copies: forged },
                        shared(ctx)
                    ),
                    'forbidden'
                );
                await owner.client.send('secrecy.lock', {});
                await expectRefusal(grant(pending[0], forged), 'locked');
                await owner.client.send('secrecy.unlock', { sessionKey });

                // Assis devant le coffre fermé, le membre apprend que la clé est arrivée.
                await member.client.send('live.here', { path: [`view:${VAULT}`] }, shared(ctx));
                const told = toldToReread(member, ctx);
                let granted = 0;
                await grantPendingKeys(deviceCrypto, self, pending, async (slot, copies) => {
                    granted += (await grant(slot, copies)).granted;
                });
                await told;
                check(granted === 1, `Un exemplaire rangé attendu, reçu ${granted}`);
                check(
                    (await owner.client.send<Pending>('memberKeys.pending', {})).pending.length === 0,
                    'Il reste quelqu’un à servir après la transmission'
                );
                check((await standingOf(member, ctx, member.userId)) === 'holder', 'Le membre n’est pas dit détenteur');

                const cipher = await memberCipher(member, ctx);
                const listed = await member.client.send<Listed>('password.list', {}, shared(ctx));
                check(
                    (await cipher.open(listed.entries[2]?.sealed ?? '', CELL)) === entry('trois'),
                    'Le membre ne relit pas une entrée du coffre'
                );
                await member.client.send(
                    'password.add',
                    { sealed: await cipher.seal(entry('du membre'), CELL) },
                    shared(ctx)
                );
                const again = await owner.client.send<Listed>('password.list', {}, shared(ctx));
                check(
                    (await (await memberCipher(owner, ctx)).open(again.entries[3]?.sealed ?? '', CELL)) ===
                        entry('du membre'),
                    'Le propriétaire ne relit pas ce que le membre a scellé'
                );
            }
        },
        {
            label: 'Le membre perd le droit d’ouvrir le coffre : son exemplaire part, la clé est notée à renouveler',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                await owner.client.send(
                    'workspace.roleUpdate',
                    { ...ROLE, roleId: ctx.state.get('roleId'), features: [] },
                    shared(ctx)
                );
                const status = await owner.client.send<Standing>('memberKeys.status', { feature: VAULT }, shared(ctx));
                check(status.sealed?.renewalDue, 'La clé qu’un ancien lecteur a tenue n’est pas notée à renouveler');
                check(
                    status.members.length === 1 && status.members[0].userId === owner.userId,
                    `Seul le propriétaire doit rester : ${JSON.stringify(status.members)}`
                );
                const copies = await ctx.deps.db.memberKeys.copies(shared(ctx).workspaceId);
                check(
                    copies.length === 1 && copies[0].user_id === owner.userId,
                    'L’exemplaire du membre est resté dans la base'
                );
                const mine = await member.client.send<Mine>('memberKeys.mine', {}, shared(ctx));
                check(mine.features.length === 0, 'Le membre sans droit se voit encore servir la clé');
                await expectRefusal(member.client.send('password.list', {}, shared(ctx)), 'forbidden');
            }
        },
        {
            label: 'Le droit rendu, il attend de nouveau, et le détenteur l’apprend où qu’il soit assis',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                const told = toldToReread(owner, ctx);
                await owner.client.send(
                    'workspace.roleUpdate',
                    {
                        ...ROLE,
                        roleId: ctx.state.get('roleId'),
                        features: [{ feature: VAULT, access: 'read', channels: false }]
                    },
                    shared(ctx)
                );
                await told;
                check((await standingOf(owner, ctx, member.userId)) === 'waiting', 'Le membre n’attend pas la clé');
                const { pending } = await owner.client.send<Pending>('memberKeys.pending', {});
                check(
                    pending.length === 1 && pending[0].waiting[0]?.userId === member.userId,
                    `Le propriétaire n’a pas ce membre à servir : ${JSON.stringify(pending)}`
                );
            }
        },
        {
            label: 'Seul détenteur, le propriétaire ne peut pas renoncer au chiffrement par mot de passe',
            run: async (ctx) => {
                const [owner] = ctx.accounts;
                await expectRefusal(
                    owner.client.send('secrecy.disable', {
                        sessionKey: deviceOf(ctx, owner).sessionKey,
                        clientKeys: []
                    }),
                    'conflict'
                );
                const { identity } = await owner.client.send<{ identity: AccountIdentity | null }>('identity.mine', {});
                check(identity, 'Le refus a tout de même retiré la paire de clés');
            }
        }
    ]
};
