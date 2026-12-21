import {
    isStaleKeyRefusal,
    LIVE_CHANGED_EVENT,
    type AccountIdentity,
    type AccountKeyPins,
    type CommandOutput,
    type SecrecyStatus,
    type WorkspaceClientKey
} from '@deveye/types';
import {
    admitKeys,
    cellCipher,
    grantPendingKeys,
    importHeldKey,
    keyStanding,
    newClientKey,
    newIdentity,
    newMemberKey,
    openIdentity,
    openMemberKeys,
    openPins,
    pinKey,
    pinsKey,
    renewMemberKey,
    resealStaleCells,
    sealedKid,
    sealPins,
    type AesKey,
    type CellCipher,
    type KeyPins,
    type MemberSelf
} from '@deveye/types/crypto';

import { moduleManifest } from '@/features/_sdk/register';
import { maintenance } from '@/Services/maintenance';
import { releaseRenewalLease } from '@/Services/memberKeys';

import type { TestSession } from '../accounts';
import { deviceAuthKey, deviceCellCipher, deviceCrypto, deviceKeys, freshKdf } from '../device';
import { check, expectRefusal, type E2eContext, type E2eScenario } from '../scenario';

type Status = { status: SecrecyStatus };
type Mine = CommandOutput<'memberKeys.mine'>;
type Standing = CommandOutput<'memberKeys.status'>;
type Pending = CommandOutput<'memberKeys.pending'>;
type Begun = CommandOutput<'memberKeys.rotateBegin'>;
type Finished = CommandOutput<'memberKeys.rotateFinish'>;
type Exported = CommandOutput<'memberKeys.export'>;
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
    kek: AesKey;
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
    const device: Device = { sessionKey: keys.sessionKey, kek: keys.kek, self: { userId: account.userId, ...pair } };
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

/** Passe sous la clé courante ce que l'appareil de ce compte sait ouvrir ; rend le nombre de cellules envoyées. */
async function reseal(account: TestSession, ctx: E2eContext, cipherOf = memberCipher): Promise<number> {
    const cipher = await cipherOf(account, ctx);
    return resealStaleCells(
        () => cipher,
        (after) =>
            account.client.send(
                'memberKeys.stale',
                after === undefined ? { feature: VAULT } : { feature: VAULT, after },
                shared(ctx)
            ),
        (ticket, cells) => account.client.send('memberKeys.reseal', { feature: VAULT, ticket, cells }, shared(ctx))
    );
}

const begin = (account: TestSession, ctx: E2eContext): Promise<Begun> =>
    account.client.send<Begun>('memberKeys.rotateBegin', { feature: VAULT }, shared(ctx));
const finish = (account: TestSession, ctx: E2eContext): Promise<Finished> =>
    account.client.send<Finished>('memberKeys.rotateFinish', { feature: VAULT }, shared(ctx));

/** Invite un compte dans l'espace de l'essai, qui accepte. */
async function join(ctx: E2eContext, owner: TestSession, member: TestSession): Promise<void> {
    const { workspaceId } = shared(ctx);
    await owner.client.send('workspace.invite', { email: member.email }, shared(ctx));
    const { invitations } = await member.client.send<{ invitations: { id: number; workspaceId: number }[] }>(
        'user.invitations',
        {}
    );
    const invitation = invitations.find((i) => i.workspaceId === workspaceId);
    check(invitation, 'L’invité ne voit pas l’invitation');
    await member.client.send('workspace.acceptInvite', { invitationId: invitation.id });
}

/** L'appareil d'un détenteur transmet la clé à ceux qui l'attendent. */
async function handOver(ctx: E2eContext, holder: TestSession): Promise<void> {
    const { pending } = await holder.client.send<Pending>('memberKeys.pending', {});
    await grantPendingKeys(deviceCrypto, deviceOf(ctx, holder).self, pending, async (slot, copies) => {
        await holder.client.send(
            'memberKeys.grant',
            { feature: slot.feature, kid: slot.kid, copies },
            { workspaceId: slot.workspaceId }
        );
    });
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
                await join(ctx, owner, member);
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
                // Resceller se fait sous le bail : sans lui, le serveur ne remet aucune cellule.
                await expectRefusal(owner.client.send('memberKeys.stale', { feature: VAULT }, shared(ctx)), 'conflict');
                const begun = await begin(owner, ctx);
                check(begun.step === 'cells', `Des cellules à resceller attendues, reçu ${JSON.stringify(begun)}`);
                const sent = await reseal(owner, ctx);
                check(sent === 2, `Deux entrées rescellées attendues, reçu ${sent}`);
                const finished = await finish(owner, ctx);
                check(finished.done && finished.stale === 0, `La passe n’est pas finie : ${JSON.stringify(finished)}`);
                check((await begin(owner, ctx)).step === 'idle', 'Il reste du travail sur une clé à jour');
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
            label: 'L’export du propriétaire rend le coffre et ses exemplaires de la clé : celui du membre n’en rend rien',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                const page = await owner.client.send<Exported>('memberKeys.export', {});
                check(
                    page.sealed?.workspaceId === shared(ctx).workspaceId && page.sealed.feature === VAULT,
                    'L’export ne nomme pas le coffre de cet espace'
                );
                check(
                    page.cells.length === 4 && page.next === null,
                    `Quatre cellules attendues, reçu ${page.cells.length}`
                );
                check(
                    page.cells.every(
                        (c) =>
                            c.feature === VAULT &&
                            /^Espaces\/Essai du coffre de bout en bout\/.+\/mots-de-passe\.json$/.test(c.path)
                    ),
                    `Chemin inattendu : ${page.cells[0]?.path}`
                );
                const opened = await openMemberKeys(
                    deviceCrypto,
                    { ...shared(ctx), feature: VAULT },
                    deviceOf(ctx, owner).self,
                    page.sealed.copies
                );
                const cipher = cellCipher(deviceCrypto, VAULT, { current: memberKid(ctx), keys: opened });
                const plain = await Promise.all(page.cells.map((c) => cipher.open(c.sealed, CELL)));
                check(
                    plain.includes(entry('un')) && plain.includes(entry('du membre')),
                    'Les cellules exportées ne se rouvrent pas avec l’exemplaire du propriétaire'
                );
                // L'espace personnel du propriétaire n'en porte aucune : elles ne passent que par ici.
                const own = await owner.client.send<{ cells: unknown[] }>('clientKeys.export', {});
                check(own.cells.length === 0, 'Le coffre partagé sort aussi par l’export de l’espace personnel');

                // Le membre détient la clé, mais l'archive de son compte ne porte pas cet espace.
                const theirs = await member.client.send<Exported>('memberKeys.export', {});
                check(
                    theirs.sealed === null && theirs.cells.length === 0 && theirs.next === null,
                    'Le membre reçoit le coffre d’un espace qui n’est pas le sien'
                );
                await expectRefusal(owner.client.send('memberKeys.export', { after: 'inconnue' }), 'validation');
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
                    status.sealed.departed.length === 1 && status.sealed.departed[0].userId === member.userId,
                    `Le départ du membre n’est pas noté : ${JSON.stringify(status.sealed.departed)}`
                );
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
            label: 'Le droit rendu avant tout renouvellement, la clé n’est plus à renouveler : il attend, et le détenteur l’apprend',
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
                const status = await owner.client.send<Standing>('memberKeys.status', { feature: VAULT }, shared(ctx));
                check(
                    status.members.find((m) => m.userId === member.userId)?.standing === 'waiting',
                    'Le membre n’attend pas la clé'
                );
                check(
                    status.sealed?.renewalDue === null && status.sealed.departed.length === 0,
                    'La clé reste à renouveler pour un membre qui a retrouvé son droit'
                );
                const { pending, renewals } = await owner.client.send<Pending>('memberKeys.pending', {});
                check(
                    pending.length === 1 && pending[0].waiting[0]?.userId === member.userId,
                    `Le propriétaire n’a pas ce membre à servir : ${JSON.stringify(pending)}`
                );
                check(renewals.length === 0, `Rien n’est à renouveler : ${JSON.stringify(renewals)}`);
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

/**
 * Le hub étouffe une diffusion qui suit de moins de 200 ms la précédente du
 * même sujet, ce qu'une page rattrape en regroupant ses relectures. Un essai
 * qui guette une diffusion précise laisse d'abord passer ce délai.
 */
const pastFloor = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 250));

const LEFT = 'ancien';
/** Le chiffre que l'appareil d'un membre gardait avant qu'on lui retire l'espace. */
const formerCipher = (ctx: E2eContext): CellCipher => ctx.state.get(LEFT) as CellCipher;
const listEntries = async (account: TestSession, ctx: E2eContext): Promise<string[]> =>
    (await account.client.send<Listed>('password.list', {}, shared(ctx))).entries.map((e) => e.sealed ?? '');

/**
 * Un membre retiré de l'espace gardait la clé du coffre : elle est renouvelée
 * par l'appareil d'un détenteur, sous un bail qu'un onglet fermé laisse courir,
 * et un autre détenteur finit le travail. Ce que l'ancien membre tenait
 * n'ouvre plus rien de ce qui est écrit ensuite. Jamais plus de deux membres à
 * la fois : c'est ce qu'admet l'offre gratuite quand un module d'offre est
 * installé.
 */
export const memberKeysRenewal: E2eScenario = {
    id: 'core.memberKeysRenewal',
    label: 'Espace partagé : la clé du coffre renouvelée',
    sourceLabel: 'DevEye',
    accounts: 3,
    skip: memberKeys.skip,
    steps: [
        {
            label: 'Un coffre chiffré de bout en bout, sa clé chez deux membres, deux entrées dessous',
            run: async (ctx) => {
                const [owner, , leaver] = ctx.accounts;
                const { workspace } = await owner.client.send<{ workspace: { id: number } }>('workspace.add', {
                    name: 'Essai du renouvellement de clé'
                });
                ctx.state.set('workspaceId', workspace.id);
                ctx.ledger.defer('Supprimer l’espace partagé', async () => {
                    await owner.client.send('workspace.delete', { workspaceId: workspace.id });
                });
                const { role } = await owner.client.send<{ role: { id: number } }>(
                    'workspace.roleCreate',
                    { ...ROLE, features: [{ feature: VAULT, access: 'write', channels: false }] },
                    shared(ctx)
                );
                ctx.state.set('roleId', role.id);
                await join(ctx, owner, leaver);
                await owner.client.send(
                    'workspace.assignRole',
                    { userId: leaver.userId, roleId: role.id },
                    shared(ctx)
                );
                for (const account of ctx.accounts) await encrypt(ctx, account);

                const { self } = deviceOf(ctx, owner);
                const { nextKid: kid } = await owner.client.send<Standing>(
                    'memberKeys.status',
                    { feature: VAULT },
                    shared(ctx)
                );
                const made = await newMemberKey(deviceCrypto, { ...shared(ctx), feature: VAULT, kid }, self);
                await owner.client.send('memberKeys.enable', { feature: VAULT, kid, sealed: made.sealed }, shared(ctx));
                ctx.state.set('kid', kid);
                await handOver(ctx, owner);

                const cipher = await memberCipher(owner, ctx);
                for (const service of ['un', 'deux']) {
                    await owner.client.send(
                        'password.add',
                        { sealed: await cipher.seal(entry(service), CELL) },
                        shared(ctx)
                    );
                }
                const status = await owner.client.send<Standing>('memberKeys.status', { feature: VAULT }, shared(ctx));
                check(
                    status.members.length === 2 && status.members.every((m) => m.standing === 'holder'),
                    `Deux détenteurs attendus : ${JSON.stringify(status.members)}`
                );
                check(status.sealed?.stale === 0 && status.canRenew, 'Le coffre n’est pas prêt');

                // Ce que l'appareil du futur ancien membre garde en main, et que rien ne lui reprendra.
                ctx.state.set(LEFT, await memberCipher(leaver, ctx));
                await owner.client.send('live.here', { path: [`view:${VAULT}`] }, shared(ctx));
                return `clé n° ${kid}`;
            }
        },
        {
            label: 'Un membre retiré de l’espace : son exemplaire part, la clé est à renouveler, le détenteur l’apprend',
            run: async (ctx) => {
                const [owner, , leaver] = ctx.accounts;
                const told = toldToReread(owner, ctx);
                await owner.client.send('workspace.removeMember', { userId: leaver.userId }, shared(ctx));
                await told;

                const status = await owner.client.send<Standing>('memberKeys.status', { feature: VAULT }, shared(ctx));
                check(status.sealed?.renewalDue, 'La clé que l’ancien membre tenait n’est pas notée à renouveler');
                check(
                    status.sealed.departed.length === 1 &&
                        status.sealed.departed[0].userId === leaver.userId &&
                        status.sealed.departed[0].username === leaver.username,
                    `Le départ n’est pas noté à son nom : ${JSON.stringify(status.sealed.departed)}`
                );
                check(
                    status.members.length === 1 && status.members[0].userId === owner.userId && status.canRenew,
                    `Seul le propriétaire doit rester, en mesure de renouveler : ${JSON.stringify(status.members)}`
                );
                const copies = await ctx.deps.db.memberKeys.copies(shared(ctx).workspaceId);
                check(
                    copies.length === 1 && copies[0].user_id === owner.userId,
                    'L’exemplaire de l’ancien membre est resté dans la base'
                );
                const { renewals } = await owner.client.send<Pending>('memberKeys.pending', {});
                check(
                    renewals.length === 1 &&
                        renewals[0].workspaceId === shared(ctx).workspaceId &&
                        renewals[0].renewalDue !== null &&
                        renewals[0].renewing === null,
                    `Le renouvellement n’est pas annoncé au détenteur : ${JSON.stringify(renewals)}`
                );
                await expectRefusal(leaver.client.send('password.list', {}, shared(ctx)), 'forbidden');
            }
        },
        {
            label: 'Un membre arrive avant le renouvellement : il reçoit la clé, et la sait à renouveler',
            run: async (ctx) => {
                const [owner, writer] = ctx.accounts;
                await join(ctx, owner, writer);
                await owner.client.send(
                    'workspace.assignRole',
                    { userId: writer.userId, roleId: ctx.state.get('roleId') },
                    shared(ctx)
                );
                check(
                    (await standingOf(owner, ctx, writer.userId)) === 'waiting',
                    'Le nouveau membre n’attend pas la clé'
                );
                await handOver(ctx, owner);
                check((await standingOf(owner, ctx, writer.userId)) === 'holder', 'Le nouveau membre n’a pas la clé');
                await writer.client.send('live.here', { path: [`view:${VAULT}`] }, shared(ctx));

                const { renewals } = await writer.client.send<Pending>('memberKeys.pending', {});
                check(
                    renewals.length === 1 && renewals[0].renewalDue !== null,
                    `Le renouvellement n’est pas annoncé au nouveau détenteur : ${JSON.stringify(renewals)}`
                );
                const entries = await listEntries(writer, ctx);
                check(
                    (await (await memberCipher(writer, ctx)).open(entries[0], CELL)) === entry('un'),
                    'Le nouveau membre ne relit pas le coffre'
                );
            }
        },
        {
            label: 'Le bail : un seul appareil renouvelle à la fois, et pas une session verrouillée',
            run: async (ctx) => {
                const [owner, writer, leaver] = ctx.accounts;
                await owner.client.send('secrecy.lock', {});
                await expectRefusal(begin(owner, ctx), 'locked');
                await owner.client.send('secrecy.unlock', { sessionKey: deviceOf(ctx, owner).sessionKey });

                const begun = await begin(writer, ctx);
                check(begun.step === 'key', `Une clé à tirer attendue, reçu ${JSON.stringify(begun)}`);
                check(begun.kid > memberKid(ctx), `Le rang annoncé n’est pas le suivant : ${begun.kid}`);
                check(
                    begun.recipients.length === 1 &&
                        begun.recipients[0].userId === owner.userId &&
                        begun.lease.userId === writer.userId,
                    `La clé ne doit aller qu’au membre resté : ${JSON.stringify(begun)}`
                );
                check(
                    !begun.recipients.some((r) => r.userId === leaver.userId),
                    'L’ancien membre est encore destinataire'
                );
                ctx.state.set('begun', begun);

                const other = await begin(owner, ctx);
                check(
                    other.step === 'busy' && other.lease.userId === writer.userId,
                    `Un second appareil prend le bail : ${JSON.stringify(other)}`
                );
                await expectRefusal(owner.client.send('memberKeys.stale', { feature: VAULT }, shared(ctx)), 'conflict');
                const mine = sealedVault(await owner.client.send<Mine>('memberKeys.mine', {}, shared(ctx)));
                check(mine?.renewing?.userId === writer.userId, 'Le détenteur ne voit pas qui s’en charge');
            }
        },
        {
            label: 'L’appareil pose la clé suivante, scellée pour ceux qui ont encore droit : l’ancienne ne scelle plus rien',
            run: async (ctx) => {
                const [owner, writer] = ctx.accounts;
                const begun = ctx.state.get('begun') as Extract<Begun, { step: 'key' }>;
                const { self } = deviceOf(ctx, writer);
                const before = await memberCipher(writer, ctx);
                const slot = { ...shared(ctx), feature: VAULT, kid: begun.kid };
                const copies = await renewMemberKey(deviceCrypto, slot, self, begun.recipients);
                const put = (kid: number, sent: typeof copies) =>
                    writer.client.send<{ kid: number; holders: number }>(
                        'memberKeys.rotatePut',
                        { feature: VAULT, kid, copies: sent },
                        shared(ctx)
                    );

                await expectRefusal(put(begun.kid + 1, copies), 'conflict');
                await expectRefusal(
                    put(
                        begun.kid,
                        copies.filter((c) => c.userId !== writer.userId)
                    ),
                    'validation'
                );
                // Qui ne tient pas le bail ne pose rien, même avec de quoi le faire.
                await expectRefusal(
                    owner.client.send('memberKeys.rotatePut', { feature: VAULT, kid: begun.kid, copies }, shared(ctx)),
                    'conflict'
                );

                await pastFloor();
                const told = toldToReread(owner, ctx);
                const done = await put(begun.kid, copies);
                await told;
                check(
                    done.kid === begun.kid && done.holders === 2,
                    `Deux détenteurs attendus : ${JSON.stringify(done)}`
                );
                ctx.state.set('kid', begun.kid);

                // Une page ouverte avant le renouvellement scelle encore sous l'ancienne : refus, et de quoi le reconnaître.
                const refused = await writer.client
                    .send('password.add', { sealed: await before.seal(entry('refusé'), CELL) }, shared(ctx))
                    .then(
                        () => null,
                        (e: unknown) => e
                    );
                check(isStaleKeyRefusal(refused), `Refus de clé périmée attendu, reçu ${JSON.stringify(refused)}`);
                const fresh = await memberCipher(writer, ctx);
                await writer.client.send(
                    'password.add',
                    { sealed: await fresh.seal(entry('trois'), CELL) },
                    shared(ctx)
                );

                const mine = sealedVault(await owner.client.send<Mine>('memberKeys.mine', {}, shared(ctx)));
                check(
                    mine?.current === begun.kid &&
                        mine.copies.map((c) => c.state).join() === 'retiring,current' &&
                        mine.stale === 2 &&
                        mine.escrowed === 0 &&
                        mine.renewalDue === null,
                    `L’autre détenteur ne voit pas la clé renouvelée : ${JSON.stringify(mine)}`
                );
                const { sealed } = await owner.client.send<Standing>(
                    'memberKeys.status',
                    { feature: VAULT },
                    shared(ctx)
                );
                check(
                    sealed?.renewalDue === null &&
                        sealed.renewed?.departed.length === 1 &&
                        sealed.departed.length === 0,
                    `Le renouvellement n’est pas noté : ${JSON.stringify(sealed)}`
                );
                return `clé n° ${begun.kid}`;
            }
        },
        {
            label: 'Son onglet se ferme au milieu : une entrée rescellée, le bail court encore, personne ne reprend',
            run: async (ctx) => {
                const [owner, writer] = ctx.accounts;
                const cipher = await memberCipher(writer, ctx);
                const page = await writer.client.send<CommandOutput<'memberKeys.stale'>>(
                    'memberKeys.stale',
                    { feature: VAULT },
                    shared(ctx)
                );
                check(page.cells.length === 2, `Deux entrées à resceller attendues, reçu ${page.cells.length}`);
                const [first] = page.cells;
                check(
                    first.sealed !== null && first.plain === null,
                    'Le serveur prétend ouvrir une cellule des membres'
                );
                const plain = await cipher.open(first.sealed, first.label);
                await writer.client.send(
                    'memberKeys.reseal',
                    {
                        feature: VAULT,
                        ticket: page.ticket,
                        cells: [{ ref: first.ref, sealed: await cipher.seal(plain, first.label) }]
                    },
                    shared(ctx)
                );

                const other = await begin(owner, ctx);
                check(other.step === 'busy', `Le bail d’un onglet fermé a été repris : ${JSON.stringify(other)}`);
                const { sealed } = await owner.client.send<Standing>(
                    'memberKeys.status',
                    { feature: VAULT },
                    shared(ctx)
                );
                check(
                    sealed?.stale === 1 && sealed.renewing?.userId === writer.userId,
                    `Une entrée en attente sous le bail du premier appareil attendue : ${JSON.stringify(sealed)}`
                );
            }
        },
        {
            label: 'Le bail a couru : un autre détenteur reprend, tout passe sous la nouvelle clé, l’ancienne est retirée',
            run: async (ctx) => {
                const [owner, writer] = ctx.accounts;
                const { workspaceId } = shared(ctx);
                // Cinq minutes en un geste : le serveur ne tient plus le bail pour personne.
                releaseRenewalLease(workspaceId, VAULT);
                const begun = await begin(owner, ctx);
                check(begun.step === 'cells', `Des cellules à resceller attendues, reçu ${JSON.stringify(begun)}`);
                // L'appareil revenu trop tard n'écrit plus rien.
                await expectRefusal(
                    writer.client.send('memberKeys.stale', { feature: VAULT }, shared(ctx)),
                    'conflict'
                );
                await pastFloor();
                const told = toldToReread(writer, ctx);
                const sent = await reseal(owner, ctx);
                await told;
                check(sent === 1, `Une entrée rescellée attendue, reçu ${sent}`);
                const finished = await finish(owner, ctx);
                check(finished.done && finished.stale === 0, `La passe n’est pas finie : ${JSON.stringify(finished)}`);

                const kid = memberKid(ctx);
                const keys = (await ctx.deps.db.memberKeys.keys(workspaceId)).filter((k) => k.feature === VAULT);
                check(
                    keys.length === 1 && keys[0].kid === kid && keys[0].state === 'current',
                    `Seule la clé n° ${kid} doit rester : ${JSON.stringify(keys.map((k) => [k.kid, k.state]))}`
                );
                const copies = await ctx.deps.db.memberKeys.copies(workspaceId);
                check(
                    copies.length === 2 && copies.every((c) => c.key_id === keys[0].id),
                    'Un exemplaire de l’ancienne clé est resté dans la base'
                );
                const kids = (await listEntries(owner, ctx)).map((sealed) => sealedKid(sealed));
                check(
                    kids.length === 3 && kids.every((k) => k === kid),
                    `Trois entrées sous la clé n° ${kid} attendues, reçu ${JSON.stringify(kids)}`
                );
                check((await begin(owner, ctx)).step === 'idle', 'Il reste du travail sur une clé à jour');
                const { sealed } = await owner.client.send<Standing>(
                    'memberKeys.status',
                    { feature: VAULT },
                    shared(ctx)
                );
                check(
                    sealed?.stale === 0 && sealed.renewing === null && sealed.renewalDue === null,
                    `Le coffre n’est pas au repos : ${JSON.stringify(sealed)}`
                );
            }
        },
        {
            label: 'Ce que l’ancien membre tenait n’ouvre plus rien, et les détenteurs relisent tout',
            run: async (ctx) => {
                const [owner, writer, leaver] = ctx.accounts;
                const former = formerCipher(ctx);
                const entries = await listEntries(writer, ctx);
                for (const sealed of entries) {
                    check((await former.tryOpen(sealed, CELL)) === null, 'L’ancienne clé ouvre encore une entrée');
                }
                const cipher = await memberCipher(writer, ctx);
                check((await cipher.open(entries[0], CELL)) === entry('un'), 'Une entrée rescellée ne se relit pas');
                check(
                    (await (await memberCipher(owner, ctx)).open(entries[2], CELL)) === entry('trois'),
                    'Le propriétaire ne relit pas ce qui a été scellé sous la nouvelle clé'
                );
                await expectRefusal(leaver.client.send('password.list', {}, shared(ctx)), 'forbidden');
                await expectRefusal(leaver.client.send('memberKeys.mine', {}, shared(ctx)), 'forbidden');
                const { renewals } = await leaver.client.send<Pending>('memberKeys.pending', {});
                check(renewals.length === 0, 'L’ancien membre a encore un renouvellement à faire');
            }
        }
    ]
};

type Identity = { identity: AccountIdentity | null; pins: AccountKeyPins };
type Escrow = { keys: WorkspaceClientKey[]; lost: number[] };

const KNOWN = 'connues';
const knownKeys = (ctx: E2eContext): { pins: KeyPins; revision: number } =>
    ctx.state.get(KNOWN) as { pins: KeyPins; revision: number };

/** Range la liste des clés que ce compte connaît, scellée par son appareil ; rend sa révision. */
async function storePins(ctx: E2eContext, account: TestSession, pins: KeyPins, revision: number): Promise<number> {
    const key = await pinsKey(deviceCrypto, deviceOf(ctx, account).self.privateKey);
    const sealed = await sealPins(deviceCrypto, account.userId, key, pins);
    return (await account.client.send<{ revision: number }>('identity.pinsSet', { sealed, revision })).revision;
}

/** Remplace la paire de clés d'un compte, comme le fait celui dont le mot de passe ne l'ouvre plus ; rend sa clé publique. */
async function replacePair(ctx: E2eContext, account: TestSession): Promise<string> {
    const device = deviceOf(ctx, account);
    const { identity } = await account.client.send<{ identity: AccountIdentity }>(
        'identity.replace',
        await newIdentity(deviceCrypto, account.userId, device.kek)
    );
    const pair = await openIdentity(deviceCrypto, account.userId, { kek: device.kek, copy: 'password' }, identity);
    ctx.state.set(`device:${account.userId}`, { ...device, self: { userId: account.userId, ...pair } });
    return identity.publicKey;
}

/**
 * Ce que fait l'onglet d'un détenteur : il ne scelle la clé que pour ceux dont
 * il admet la clé publique. Rend la liste qu'il retient, ceux qu'il a retenus
 * faute de confirmation, et le nombre d'exemplaires transmis.
 */
async function handOverAdmitted(
    ctx: E2eContext,
    holder: TestSession,
    known: KeyPins
): Promise<{ pins: KeyPins; held: number[]; granted: number }> {
    const { pending, members } = await holder.client.send<Pending>('memberKeys.pending', {});
    const sorted = admitKeys(known, members);
    const admitted = new Map(sorted.admitted.map((m) => [m.userId, m.publicKey]));
    const served = pending.map((slot) => ({
        ...slot,
        waiting: slot.waiting.filter((m) => admitted.get(m.userId) === m.publicKey)
    }));
    const granted = await grantPendingKeys(deviceCrypto, deviceOf(ctx, holder).self, served, async (slot, copies) => {
        await holder.client.send(
            'memberKeys.grant',
            { feature: slot.feature, kid: slot.kid, copies },
            { workspaceId: slot.workspaceId }
        );
    });
    return { pins: sorted.pins, held: sorted.held.map((m) => m.userId), granted };
}

/** Le chiffre d'un coffre qui quitte la clé des membres : il ouvre tout ce que le compte tient, et scelle sous la clé de l'espace. */
async function unsealingCipher(account: TestSession, ctx: E2eContext): Promise<CellCipher> {
    const feature = sealedVault(await account.client.send<Mine>('memberKeys.mine', {}, shared(ctx)));
    check(feature?.unsealing, 'Le coffre ne quitte pas la clé des membres');
    const opened = await openMemberKeys(
        deviceCrypto,
        { ...shared(ctx), feature: VAULT },
        deviceOf(ctx, account).self,
        feature.copies
    );
    const escrow = await escrowKeys(account, ctx);
    return cellCipher(deviceCrypto, VAULT, {
        current: Math.max(...escrow.keys()),
        keys: new Map([...escrow, ...opened])
    });
}

/** Le chiffre du coffre sous les seules clés que le serveur garde : ce que tout membre tient sans rien déverrouiller. */
async function escrowCipher(account: TestSession, ctx: E2eContext): Promise<CellCipher> {
    const escrow = await escrowKeys(account, ctx);
    return cellCipher(deviceCrypto, VAULT, { current: Math.max(...escrow.keys()), keys: escrow });
}

const statusOf = (account: TestSession, ctx: E2eContext): Promise<Standing> =>
    account.client.send<Standing>('memberKeys.status', { feature: VAULT }, shared(ctx));

/** Active le chiffrement de bout en bout du coffre depuis l'appareil de ce compte ; rend le rang de la clé. */
async function enable(ctx: E2eContext, account: TestSession): Promise<number> {
    const { nextKid: kid } = await statusOf(account, ctx);
    const made = await newMemberKey(deviceCrypto, { ...shared(ctx), feature: VAULT, kid }, deviceOf(ctx, account).self);
    await account.client.send('memberKeys.enable', { feature: VAULT, kid, sealed: made.sealed }, shared(ctx));
    ctx.state.set('kid', kid);
    return kid;
}

/**
 * Ce qui garde un coffre de bout en bout quand un compte change : une clé
 * publique qui n'est plus celle que le détenteur connaissait ne reçoit rien
 * avant qu'il l'ait confirmée, le chiffrement se retire en repassant sous la
 * clé de l'espace, et une clé que plus personne ne détient s'abandonne.
 */
export const memberKeysTrust: E2eScenario = {
    id: 'core.memberKeysTrust',
    label: 'Espace partagé : clé changée, chiffrement retiré, clé abandonnée',
    sourceLabel: 'DevEye',
    accounts: 2,
    skip: memberKeys.skip,
    steps: [
        {
            label: 'Un coffre chiffré de bout en bout, sa clé chez le propriétaire, un membre qui l’attend',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                const { workspace } = await owner.client.send<{ workspace: { id: number } }>('workspace.add', {
                    name: 'Essai des clés connues'
                });
                ctx.state.set('workspaceId', workspace.id);
                ctx.ledger.defer('Supprimer l’espace partagé', async () => {
                    await owner.client.send('workspace.delete', { workspaceId: workspace.id });
                });
                const { role } = await owner.client.send<{ role: { id: number } }>(
                    'workspace.roleCreate',
                    { ...ROLE, features: [{ feature: VAULT, access: 'write', channels: false }] },
                    shared(ctx)
                );
                await join(ctx, owner, member);
                await owner.client.send(
                    'workspace.assignRole',
                    { userId: member.userId, roleId: role.id },
                    shared(ctx)
                );
                for (const account of ctx.accounts) await encrypt(ctx, account);
                const kid = await enable(ctx, owner);
                const cipher = await memberCipher(owner, ctx);
                for (const service of ['un', 'deux']) {
                    await owner.client.send(
                        'password.add',
                        { sealed: await cipher.seal(entry(service), CELL) },
                        shared(ctx)
                    );
                }
                check((await standingOf(owner, ctx, member.userId)) === 'waiting', 'Le membre n’attend pas la clé');
                return `clé n° ${kid}`;
            }
        },
        {
            label: 'L’appareil du détenteur retient la clé du membre au premier contact, dans une liste que le serveur ne lit pas',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                const { sessionKey, self } = deviceOf(ctx, owner);
                const before = await owner.client.send<Identity>('identity.mine', {});
                check(
                    before.pins.sealed === null && before.pins.revision === 0,
                    `Un compte neuf connaît déjà des clés : ${JSON.stringify(before.pins)}`
                );
                const { members } = await owner.client.send<Pending>('memberKeys.pending', {});
                const announced = members.find((m) => m.userId === member.userId);
                check(announced, 'Le détenteur n’apprend pas la clé publique du membre qui attend');
                const first = admitKeys(new Map(), members);
                check(
                    first.held.length === 0 && first.admitted.some((m) => m.userId === member.userId),
                    'Une clé jamais vue n’est pas admise au premier contact'
                );
                const revision = await storePins(ctx, owner, first.pins, 0);
                check(revision === 1, `Révision 1 attendue, reçu ${revision}`);
                // Un autre onglet qui écrirait sur ce qu'il a lu avant.
                await expectRefusal(storePins(ctx, owner, first.pins, 0), 'conflict');
                await owner.client.send('secrecy.lock', {});
                await expectRefusal(storePins(ctx, owner, first.pins, revision), 'locked');
                await owner.client.send('secrecy.unlock', { sessionKey });

                const { pins } = await owner.client.send<Identity>('identity.mine', {});
                check(pins.sealed !== null && pins.revision === revision, 'La liste rangée ne se relit pas');
                const reopened = await openPins(
                    deviceCrypto,
                    owner.userId,
                    await pinsKey(deviceCrypto, self.privateKey),
                    pins.sealed
                );
                check(
                    keyStanding(reopened, member.userId, announced.publicKey) === 'known',
                    'La clé retenue ne se retrouve pas dans la liste relue'
                );
                ctx.state.set(KNOWN, { pins: first.pins, revision });
            }
        },
        {
            label: 'Le membre remplace sa paire de clés : sa clé n’est plus celle retenue, et rien n’est scellé pour lui',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                // Ce que le membre connaissait lui-même part avec sa paire, qui le scellait.
                const own = await member.client.send<Pending>('memberKeys.pending', {});
                await storePins(ctx, member, admitKeys(new Map(), own.members).pins, 0);
                const publicKey = await replacePair(ctx, member);
                const mine = await member.client.send<Identity>('identity.mine', {});
                check(
                    mine.identity?.publicKey === publicKey && mine.pins.sealed === null && mine.pins.revision === 0,
                    `Une paire neuve garde la liste de l’ancienne : ${JSON.stringify(mine.pins)}`
                );

                const { pins } = knownKeys(ctx);
                check(
                    keyStanding(pins, member.userId, publicKey) === 'changed',
                    'La clé remplacée passe pour celle que le détenteur connaissait'
                );
                const handed = await handOverAdmitted(ctx, owner, pins);
                check(
                    handed.granted === 0 && handed.held.includes(member.userId),
                    `Une clé changée a reçu la clé du coffre : ${JSON.stringify(handed.held)}, ${handed.granted} exemplaire(s)`
                );
                check((await standingOf(owner, ctx, member.userId)) === 'waiting', 'Le membre n’attend plus la clé');
                const vault = sealedVault(await member.client.send<Mine>('memberKeys.mine', {}, shared(ctx)));
                check(vault?.copies.length === 0, 'Le membre tient un exemplaire sous une clé non confirmée');
                ctx.state.set('replaced', publicKey);
            }
        },
        {
            label: 'Le détenteur confirme la nouvelle clé avec le membre : elle est retenue comme comparée, et la clé du coffre lui passe',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                const known = knownKeys(ctx);
                const pins = pinKey(known.pins, member.userId, ctx.state.get('replaced') as string, true);
                const revision = await storePins(ctx, owner, pins, known.revision);
                ctx.state.set(KNOWN, { pins, revision });
                const handed = await handOverAdmitted(ctx, owner, pins);
                check(
                    handed.granted === 1 && handed.held.length === 0,
                    `Un exemplaire attendu pour la clé confirmée, reçu ${handed.granted}`
                );
                check(
                    keyStanding(handed.pins, member.userId, ctx.state.get('replaced') as string) === 'verified',
                    'La clé confirmée n’est pas retenue comme comparée'
                );
                check((await standingOf(owner, ctx, member.userId)) === 'holder', 'Le membre ne détient pas la clé');
                const cipher = await memberCipher(member, ctx);
                const listed = await member.client.send<Listed>('password.list', {}, shared(ctx));
                check(
                    (await cipher.open(listed.entries[0]?.sealed ?? '', CELL)) === entry('un'),
                    'Le membre n’ouvre pas le coffre avec sa nouvelle paire'
                );
            }
        },
        {
            label: 'Retirer le chiffrement : un détenteur qui gère l’espace le demande, et la clé de l’espace scelle de nouveau',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                const disable = (account: TestSession): Promise<unknown> =>
                    account.client.send('memberKeys.disable', { feature: VAULT }, shared(ctx));
                await expectRefusal(disable(member), 'forbidden');
                await owner.client.send('secrecy.lock', {});
                await expectRefusal(disable(owner), 'locked');
                await owner.client.send('secrecy.unlock', { sessionKey: deviceOf(ctx, owner).sessionKey });
                const before = await statusOf(owner, ctx);
                check(before.canDisable && !before.canForget, 'Le propriétaire détenteur ne peut pas retirer');
                check(!(await statusOf(member, ctx)).canDisable, 'Un membre sans la gestion de l’espace peut retirer');

                const memberSide = await memberCipher(owner, ctx);
                await disable(owner);
                await expectRefusal(disable(owner), 'conflict');
                const during = await statusOf(owner, ctx);
                check(
                    during.sealed?.unsealing != null && !during.canDisable,
                    `Le retrait n’est pas en cours : ${JSON.stringify(during.sealed)}`
                );
                // La clé des membres ne scelle plus rien ; celle que le serveur garde, si.
                await expectRefusal(
                    owner.client.send(
                        'password.add',
                        { sealed: await memberSide.seal(entry('refusé'), CELL) },
                        shared(ctx)
                    ),
                    'conflict'
                );
                const cipher = await unsealingCipher(owner, ctx);
                await owner.client.send(
                    'password.add',
                    { sealed: await cipher.seal(entry('trois'), CELL) },
                    shared(ctx)
                );
            }
        },
        {
            label: 'Son appareil repasse le coffre sous la clé de l’espace : la clé des membres s’en va, sans rien de perdu',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                const kid = memberKid(ctx);
                const begun = await begin(owner, ctx);
                check(begun.step === 'cells', `Des cellules à resceller attendues, reçu ${JSON.stringify(begun)}`);
                const sent = await reseal(owner, ctx, unsealingCipher);
                check(sent === 2, `Deux entrées rescellées attendues, reçu ${sent}`);
                const finished = await finish(owner, ctx);
                check(finished.done && finished.stale === 0, `Le retrait n’est pas fini : ${JSON.stringify(finished)}`);

                const mine = await owner.client.send<Mine>('memberKeys.mine', {}, shared(ctx));
                check(mine.features.length === 0, 'Le coffre est encore chiffré de bout en bout');
                const after = await statusOf(owner, ctx);
                check(
                    after.sealed === null && after.nextKid > kid,
                    `Le rang n° ${kid} de la clé retirée pourrait resservir : ${after.nextKid}`
                );
                const escrow = await owner.client.send<Escrow>('clientKeys.workspace', {}, shared(ctx));
                check(escrow.lost.length === 0, 'Une clé retirée proprement est annoncée perdue');

                // Le membre lit de nouveau le coffre avec les seules clés que le serveur garde.
                const held = await escrowCipher(member, ctx);
                const listed = await member.client.send<Listed>('password.list', {}, shared(ctx));
                check(listed.entries.length === 3, `Trois entrées attendues, reçu ${listed.entries.length}`);
                for (const e of listed.entries) {
                    check(
                        (await held.tryOpen(e.sealed ?? '', CELL)) !== null,
                        'Une entrée ne s’ouvre pas sous la clé de l’espace'
                    );
                }
            }
        },
        {
            label: 'Réactivé, le seul détenteur remplace sa paire de clés : plus personne ne détient la clé, qui peut alors s’abandonner',
            run: async (ctx) => {
                const [owner, member] = ctx.accounts;
                const forget = (account: TestSession): Promise<{ lost: number }> =>
                    account.client.send<{ lost: number }>('memberKeys.forget', { feature: VAULT }, shared(ctx));
                const kid = await enable(ctx, owner);
                const cipher = await memberCipher(owner, ctx);
                await owner.client.send(
                    'password.add',
                    { sealed: await cipher.seal(entry('perdue'), CELL) },
                    shared(ctx)
                );
                await expectRefusal(forget(owner), 'conflict');

                await replacePair(ctx, owner);
                const status = await statusOf(owner, ctx);
                check(
                    status.sealed !== null && status.members.every((m) => m.standing !== 'holder'),
                    `Un membre détient encore la clé : ${JSON.stringify(status.members)}`
                );
                check(status.canForget && !status.canDisable, 'La clé sans détenteur ne peut pas être abandonnée');
                await expectRefusal(forget(member), 'forbidden');
                return `clé n° ${kid}`;
            }
        },
        {
            label: 'Abandonner la clé : le coffre revient sous la clé de l’espace, et ses entrées perdues se retirent sans rien déverrouiller',
            run: async (ctx) => {
                const [owner] = ctx.accounts;
                const kid = memberKid(ctx);
                const { lost } = await owner.client.send<{ lost: number }>(
                    'memberKeys.forget',
                    { feature: VAULT },
                    shared(ctx)
                );
                check(lost === 1, `Une entrée perdue attendue, reçu ${lost}`);
                const mine = await owner.client.send<Mine>('memberKeys.mine', {}, shared(ctx));
                check(mine.features.length === 0, 'Le coffre est encore chiffré de bout en bout');
                const escrow = await owner.client.send<Escrow>('clientKeys.workspace', {}, shared(ctx));
                check(
                    escrow.lost.length === 1 && escrow.lost[0] === kid,
                    `Le rang n° ${kid} n’est pas annoncé perdu : ${JSON.stringify(escrow.lost)}`
                );
                check((await statusOf(owner, ctx)).nextKid > kid, 'Le rang d’une clé perdue pourrait resservir');

                const listed = await owner.client.send<Listed>('password.list', {}, shared(ctx));
                const gone = listed.entries.filter((e) => e.sealed !== null && sealedKid(e.sealed) === kid);
                check(gone.length === 1, `Une entrée sous la clé perdue attendue, reçu ${gone.length}`);
                await owner.client.send('secrecy.lock', {});
                await owner.client.send('password.delete', { passwordId: gone[0]?.id }, shared(ctx));
                await owner.client.send('secrecy.unlock', { sessionKey: deviceOf(ctx, owner).sessionKey });

                const held = await escrowCipher(owner, ctx);
                await owner.client.send(
                    'password.add',
                    { sealed: await held.seal(entry('quatre'), CELL) },
                    shared(ctx)
                );
                const after = await owner.client.send<Listed>('password.list', {}, shared(ctx));
                check(after.entries.length === 4, `Quatre entrées attendues, reçu ${after.entries.length}`);
                for (const e of after.entries) {
                    check(
                        (await held.tryOpen(e.sealed ?? '', CELL)) !== null,
                        'Une entrée ne s’ouvre pas sous la clé de l’espace'
                    );
                }
            }
        }
    ]
};
