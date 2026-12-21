import {
    isStaleKeyRefusal,
    LIVE_CHANGED_EVENT,
    type AccountIdentity,
    type ClientKey,
    type SecrecyStatus
} from '@deveye/types';
import {
    newClientKey,
    newIdentity,
    newRecoveryCode,
    normalizeRecoveryCode,
    recoveryCopyOf,
    rewrapIdentity,
    sealedKid,
    type AesKey
} from '@deveye/types/crypto';

import { moduleClientCells, moduleManifest } from '@/features/_sdk/register';
import { convertHeldCell } from '@/Services/clientTier';
import Encryption from '@/Services/Encryption';
import { maintenance } from '@/Services/maintenance';
import { createUngatedSessionCipher } from '@/Services/SecureStore';
import { env } from '@/Utils/Env';

import type { TestSession } from '../accounts';
import { deviceAuthKey, deviceCellCipher, deviceCrypto, deviceKeys, freshKdf } from '../device';
import { check, expectRefusal, type E2eContext, type E2eScenario } from '../scenario';

type Mine = { userId: number; keys: ClientKey[] };
type MyIdentity = { identity: AccountIdentity | null };
type Status = { status: SecrecyStatus };
type Pending = { legacy: number; stale: number };
type Stale = {
    ticket: string;
    cells: { ref: string; feature: string; label: string; plain: string | null; sealed: string | null }[];
    next: string | null;
};
type Listed = { entries: { id: number; sealed: string | null }[] };
type Exported = { cells: { path: string; key: Record<string, unknown>; feature: string; sealed: string }[] };

const CELL = 'entry';
const entry = (service: string): string =>
    JSON.stringify({
        category: 'Essai',
        service,
        email: 'essai@example.test',
        password: `secret-${service}`,
        status: 'active'
    });

/** Le chiffre du coffre, tel que l'appareil du compte le tient à cet instant. */
const cipherOf = (account: TestSession) =>
    deviceCellCipher((command, input, opts) => account.client.send(command, input, opts), account.password, 'password');

const crypt = (): Encryption => new Encryption(env.CRYPT_KEY_A, env.CRYPT_KEY_B);

/** Les pages du compte apprennent, sans rien demander, que ces fonctionnalités sont à relire. */
function toldToReread(account: TestSession, features: readonly string[]): Promise<void> {
    const waiting = new Set(features);
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            off();
            reject(new Error(`Aucune annonce de relecture pour ${[...waiting].join(', ')}`));
        }, 10_000);
        const off = account.client.onPush((command, data) => {
            const frame = data as { workspaceId?: number; topics?: string[] };
            if (command !== LIVE_CHANGED_EVENT || frame.workspaceId !== account.workspaceId) return;
            for (const topic of frame.topics ?? []) waiting.delete(topic);
            if (waiting.size > 0) return;
            clearTimeout(timer);
            off();
            resolve();
        });
    });
}

function vaultCell() {
    const cell = moduleClientCells().find((c) => c.feature === 'password');
    if (!cell) throw new Error('Le coffre ne déclare pas sa cellule');
    return cell;
}

/**
 * Pose dans le coffre d'un espace du compte une entrée telle qu'un serveur
 * d'avant l'écrivait : sous l'étage de session, que le serveur ouvre encore
 * tant que le mot de passe ne le garde pas.
 */
async function plant(ctx: E2eContext, account: TestSession, workspaceId: number, service: string): Promise<number> {
    const { db } = ctx.deps;
    const workspace = await db.workspaces.findById(workspaceId);
    check(workspace, 'Espace introuvable');
    const session = await createUngatedSessionCipher(db, crypt(), workspace);
    check(session, 'L’étage de session de cet espace n’est pas lisible par le serveur');
    const id = await db.debug.plantTestVaultEntry(account.userId, workspaceId, await session.encrypt(entry(service)));
    check(id > 0, 'L’entrée d’avant n’a pas été posée');
    return id;
}

/** Active le chiffrement par mot de passe du compte, sans code de récupération : sa clé neuve, et sa clé de session. */
async function enable(account: TestSession): Promise<{ kid: number; sessionKey: string }> {
    const before = await account.client.send<Mine>('clientKeys.mine', {});
    const kdf = freshKdf();
    const keys = await deviceKeys(account.password, kdf);
    const kid = before.keys.reduce((max, k) => Math.max(max, k.kid), 0) + 1;
    const made = await newClientKey(deviceCrypto, { userId: before.userId, kid }, keys.kek);
    const { status } = await account.client.send<Status>('secrecy.enable', {
        proof: { authKey: await deviceAuthKey(account.client, account.password) },
        kdfSalt: kdf.salt,
        sessionKey: keys.sessionKey,
        clientKey: { kid, wrapped: made.wrapped },
        identity: await newIdentity(deviceCrypto, before.userId, keys.kek)
    });
    check(status.enabled, 'Le chiffrement par mot de passe n’est pas actif');
    return { kid, sessionKey: keys.sessionKey };
}

/**
 * Pose un code de récupération neuf, avec la copie de chaque clé du navigateur
 * du compte et de sa paire de clés : ce que fait « J'ai noté mon code ».
 */
async function poseRecoveryCode(account: TestSession, password: { kek: AesKey; sessionKey: string }): Promise<void> {
    const mine = await account.client.send<Mine>('clientKeys.mine', {});
    const kdf = freshKdf();
    const recovery = await deviceKeys(normalizeRecoveryCode(newRecoveryCode(deviceCrypto)), kdf);
    const clientKeys: { kid: number; recoveryWrapped: string }[] = [];
    for (const { kid, wrapped } of mine.keys) {
        if (wrapped === null) continue;
        clientKeys.push({
            kid,
            recoveryWrapped: await recoveryCopyOf(
                deviceCrypto,
                { userId: mine.userId, kid },
                password.kek,
                recovery.kek,
                wrapped
            )
        });
    }
    const { identity } = await account.client.send<MyIdentity>('identity.mine', {});
    await account.client.send('secrecy.regenerateRecovery', {
        sessionKey: password.sessionKey,
        recovery: { salt: kdf.salt, sessionKey: recovery.sessionKey },
        clientKeys,
        ...(identity && {
            identity: {
                recoveryWrapped: await rewrapIdentity(
                    deviceCrypto,
                    mine.userId,
                    { kek: password.kek, copy: 'password' },
                    { kek: recovery.kek, copy: 'recovery' },
                    identity.wrapped
                )
            }
        })
    });
}

const kidsOf = (listed: Listed): (number | null)[] =>
    listed.entries.map((e) => (e.sealed ? sealedKid(e.sealed) : null));

/**
 * L'étage navigateur d'un compte qui active le chiffrement par mot de passe :
 * ce qu'il scellait sous la clé que le serveur gardait, et ce qui était resté
 * sous l'étage de session, passe sous une clé que le serveur n'a pas, par le
 * seul appareil ; puis le serveur oublie l'ancienne.
 */
export const clientTier: E2eScenario = {
    id: 'core.clientTier',
    label: 'Étage navigateur : du séquestre au mot de passe',
    sourceLabel: 'DevEye',
    accounts: 1,
    skip: () => {
        if (!moduleManifest('password')) return 'Le coffre, qui porte cet essai, n’est pas installé';
        if (maintenance.featureLevel('password')) return 'Le coffre est en maintenance';
        return null;
    },
    steps: [
        {
            label: 'Sceller sous la clé que le serveur garde',
            run: async (ctx: E2eContext) => {
                const [account] = ctx.accounts;
                const cipher = await cipherOf(account);
                for (const service of ['un', 'deux']) {
                    await account.client.send('password.add', { sealed: await cipher.seal(entry(service), CELL) });
                }
                const pending = await account.client.send<Pending>('clientKeys.pending', {});
                check(
                    pending.legacy === 0 && pending.stale === 0,
                    `Rien ne doit attendre, reçu ${JSON.stringify(pending)}`
                );
            }
        },
        {
            label: 'Le serveur convertit seul une entrée d’avant, là où il garde la clé',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const { workspace } = await account.client.send<{ workspace: { id: number } }>('workspace.add', {
                    name: 'Étage navigateur, essai de bout en bout'
                });
                ctx.ledger.defer('Supprimer l’espace partagé', async () => {
                    await account.client.send('workspace.delete', { workspaceId: workspace.id });
                });
                await plant(ctx, account, account.workspaceId, 'serveur');
                await plant(ctx, account, workspace.id, 'partage');

                const spaces = [account.workspaceId, workspace.id];
                const first = await convertHeldCell(ctx.deps.db, crypt(), vaultCell(), spaces);
                check(
                    first.converted === 2 && first.unreadable === 0 && first.leftToDevices === 0,
                    `Deux entrées converties attendues, reçu ${JSON.stringify(first)}`
                );
                const again = await convertHeldCell(ctx.deps.db, crypt(), vaultCell(), spaces);
                check(again.converted === 0, 'Une seconde passe a reconverti');

                const mine = await account.client.send<Listed>('password.list', {});
                const cipher = await cipherOf(account);
                check(
                    (await cipher.open(mine.entries[2]?.sealed ?? '', CELL)) === entry('serveur'),
                    'L’entrée convertie de l’espace personnel ne s’ouvre pas avec la clé du compte'
                );
                const shared = await account.client.send<Listed>('password.list', {}, { workspaceId: workspace.id });
                const sharedCipher = await deviceCellCipher(
                    (command, input, opts) => account.client.send(command, input, opts),
                    account.password,
                    'password',
                    workspace.id
                );
                check(
                    (await sharedCipher.open(shared.entries[0]?.sealed ?? '', CELL)) === entry('partage'),
                    'L’entrée convertie de l’espace partagé ne s’ouvre pas avec la clé de l’espace'
                );
            }
        },
        {
            label: 'Garder une entrée d’avant, que le serveur n’a pas convertie',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                ctx.state.set('planted', await plant(ctx, account, account.workspaceId, 'avant'));
                const pending = await account.client.send<Pending>('clientKeys.pending', {});
                check(
                    pending.legacy === 1 && pending.stale === 0,
                    `Attendu 1 d’avant et 0 en retrait, reçu ${JSON.stringify(pending)}`
                );
                const listed = await account.client.send<Listed>('password.list', {});
                check(kidsOf(listed)[3] === null, 'L’entrée d’avant ne revient pas sans contenu');
            }
        },
        {
            label: 'Activer le chiffrement par mot de passe : la clé neuve, l’ancienne en retrait',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const { kid, sessionKey } = await enable(account);
                ctx.state.set('sessionKey', sessionKey);
                ctx.state.set('kid', kid);

                const pending = await account.client.send<Pending>('clientKeys.pending', {});
                check(
                    pending.legacy === 1 && pending.stale === 3,
                    `Attendu 1 d’avant et 3 en retrait, reçu ${JSON.stringify(pending)}`
                );
                await expectRefusal(account.client.send('clientKeys.drop', { kid: kid - 1 }), 'conflict');
                // Le mot de passe garde désormais l'étage de session : le serveur ne convertit plus rien ici.
                const left = await convertHeldCell(ctx.deps.db, crypt(), vaultCell(), [account.workspaceId]);
                check(
                    left.converted === 0 && left.leftToDevices === 1,
                    `Le serveur ne doit rien convertir pour ce compte, reçu ${JSON.stringify(left)}`
                );
            }
        },
        {
            label: 'Une session verrouillée ne lit ni ne convertit rien',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                await account.client.send('secrecy.lock', {});
                await expectRefusal(account.client.send('clientKeys.stale', {}), 'locked');
                await account.client.send('secrecy.unlock', { sessionKey: ctx.state.get('sessionKey') });
            }
        },
        {
            label: 'L’appareil rescelle tout sous sa clé, et seulement ce qu’il a lu',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const cipher = await cipherOf(account);
                check(cipher.kid === ctx.state.get('kid'), 'L’appareil ne scelle pas sous la clé neuve');
                const page = await account.client.send<Stale>('clientKeys.stale', {});
                check(
                    page.cells.length === 4 && page.next === null,
                    `Quatre cellules attendues, reçu ${page.cells.length}`
                );
                check(
                    page.cells.filter((c) => c.plain !== null).length === 1,
                    'Une seule cellule, celle d’avant, doit venir ouverte par le serveur'
                );
                const cells: { ref: string; sealed: string }[] = [];
                for (const cell of page.cells) {
                    const plain = cell.plain ?? (await cipher.open(cell.sealed ?? '', cell.label));
                    cells.push({ ref: cell.ref, sealed: await cipher.seal(plain, cell.label) });
                }
                await expectRefusal(
                    account.client.send('clientKeys.reseal', { ticket: 'un-ticket-invente', cells }),
                    'conflict'
                );
                const features = [...new Set(page.cells.map((cell) => cell.feature))];
                // Une annonce ne va qu'aux pages assises dans l'espace.
                await account.client.send('live.here', { path: [`view:${features[0]}`] });
                const told = toldToReread(account, features);
                const { written } = await account.client.send<{ written: number }>('clientKeys.reseal', {
                    ticket: page.ticket,
                    cells
                });
                check(written === 4, `Quatre cellules écrites attendues, reçu ${written}`);
                // Un autre onglet du compte tient encore les cellules d'avant : il apprend qu'elles sont à relire.
                await told;
                // Le ticket est consommé : il ne donne pas le droit de réécrire une seconde fois.
                await expectRefusal(
                    account.client.send('clientKeys.reseal', { ticket: page.ticket, cells }),
                    'conflict'
                );

                const pending = await account.client.send<Pending>('clientKeys.pending', {});
                check(
                    pending.legacy === 0 && pending.stale === 0,
                    `Plus rien ne doit attendre, reçu ${JSON.stringify(pending)}`
                );
            }
        },
        {
            label: 'Le serveur oublie l’ancienne clé, et ne garde plus rien qui ouvre le coffre',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const kid = ctx.state.get('kid') as number;
                const { keys } = await account.client.send<Mine>('clientKeys.drop', { kid: kid - 1 });
                check(
                    keys.length === 1 && keys[0].kid === kid && keys[0].held === null && keys[0].wrapped !== null,
                    'Il reste une clé que le serveur garde'
                );
                await expectRefusal(account.client.send('clientKeys.drop', { kid }), 'conflict');
            }
        },
        {
            label: 'Le coffre se relit en entier, entrée d’avant comprise, avec la seule clé du mot de passe',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const kid = ctx.state.get('kid') as number;
                const cipher = await cipherOf(account);
                const listed = await account.client.send<Listed>('password.list', {});
                check(
                    JSON.stringify(kidsOf(listed)) === JSON.stringify([kid, kid, kid, kid]),
                    'Toutes les entrées ne sont pas sous la clé neuve'
                );
                const opened = await Promise.all(listed.entries.map((e) => cipher.open(e.sealed ?? '', CELL)));
                check(
                    JSON.stringify(opened) ===
                        JSON.stringify([entry('un'), entry('deux'), entry('serveur'), entry('avant')]),
                    'Une entrée ne se rouvre pas telle qu’elle était'
                );
                const row = listed.entries.find((e) => e.id === ctx.state.get('planted'));
                check(row?.sealed, 'L’entrée d’avant n’est plus là');
            }
        },
        {
            label: 'L’export laisse ces cellules au navigateur, sous le fichier du coffre',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const cipher = await cipherOf(account);
                const { cells } = await account.client.send<Exported>('clientKeys.export', {});
                check(cells.length === 4, `Quatre cellules à exporter attendues, reçu ${cells.length}`);
                check(
                    cells.every((c) => c.feature === 'password' && /^Espaces\/.+\/mots-de-passe\.json$/.test(c.path)),
                    `Chemin inattendu : ${cells[0]?.path}`
                );
                check(typeof cells[0].key.id === 'number', 'La clé de la ligne manque');
                check((await cipher.open(cells[0].sealed, CELL)) === entry('un'), 'La cellule exportée ne s’ouvre pas');
            }
        },
        {
            label: 'Une clé tirée après le code de récupération ne reçoit rien tant qu’un code neuf ne la couvre pas',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const kid = ctx.state.get('kid') as number;
                const { status } = await account.client.send<Status>('secrecy.status', {});
                check(status.kdf?.scheme === 'session', 'Le compte n’est pas chiffré par une clé de l’appareil');
                const password = await deviceKeys(account.password, status.kdf);

                // Sans code de récupération, rien n'est à couvrir. Avec un code qui couvre la clé, elle reçoit toujours.
                await poseRecoveryCode(account, password);
                const covered = await cipherOf(account);
                await account.client.send('password.add', { sealed: await covered.seal(entry('couverte'), CELL) });

                // Une clé neuve, que l'appareil tire sans le code en main : la courante, sans copie sous lui.
                const mine = await account.client.send<Mine>('clientKeys.mine', {});
                const made = await newClientKey(deviceCrypto, { userId: mine.userId, kid: kid + 1 }, password.kek);
                const { keys } = await account.client.send<Mine>('clientKeys.create', {
                    kid: kid + 1,
                    wrapped: made.wrapped
                });
                const drawn = keys.find((k) => k.kid === kid + 1);
                check(
                    drawn?.state === 'current' && !drawn.recoveryCopy,
                    'La clé neuve n’est pas la courante, ou a déjà une copie sous le code'
                );

                const lagging = await cipherOf(account);
                check(lagging.kid === kid + 1, 'L’appareil ne scelle pas sous la clé neuve');
                const sealed = await lagging.seal(entry('en retard'), CELL);
                const refused = await account.client.send('password.add', { sealed }).then(
                    () => null,
                    (e: unknown) => e
                );
                check(
                    isStaleKeyRefusal(refused),
                    `Refus attendu sous une clé sans copie, reçu ${JSON.stringify(refused)}`
                );
                // La passe qui amène l'ancien sous la clé courante n'y écrit rien non plus.
                const page = await account.client.send<Stale>('clientKeys.stale', {});
                check(page.cells.length > 0, 'Rien n’attend sous l’ancienne clé');
                const moved: { ref: string; sealed: string }[] = [];
                for (const cell of page.cells) {
                    const plain = cell.plain ?? (await lagging.open(cell.sealed ?? '', cell.label));
                    moved.push({ ref: cell.ref, sealed: await lagging.seal(plain, cell.label) });
                }
                await expectRefusal(
                    account.client.send('clientKeys.reseal', { ticket: page.ticket, cells: moved }),
                    'conflict'
                );
                const before = await account.client.send<Listed>('password.list', {});
                check(!kidsOf(before).includes(kid + 1), 'Une cellule est entrée sous la clé sans copie');

                // Le code neuf noté, la même cellule passe.
                await poseRecoveryCode(account, password);
                await account.client.send('password.add', { sealed });
                const after = await account.client.send<Listed>('password.list', {});
                check(
                    kidsOf(after).filter((k) => k === kid + 1).length === 1,
                    'La cellule n’est pas entrée une fois la clé couverte'
                );
            }
        }
    ]
};

/** Plus qu'une page de conversion n'en porte, et plusieurs lectures de la table. */
const MANY = 430;

/**
 * Le même passage pour un coffre trop grand pour une page : la conversion et
 * l'export se reprennent où ils se sont arrêtés, sans rien sauter ni rien
 * convertir deux fois.
 */
export const clientTierPages: E2eScenario = {
    id: 'core.clientTierPages',
    label: 'Étage navigateur : un coffre de plusieurs pages',
    sourceLabel: 'DevEye',
    accounts: 1,
    skip: clientTier.skip,
    steps: [
        {
            label: `Remplir le coffre de ${MANY} entrées d’avant, puis activer le chiffrement par mot de passe`,
            timeoutMs: 60_000,
            run: async (ctx) => {
                const [account] = ctx.accounts;
                for (let n = 0; n < MANY; n += 1) await plant(ctx, account, account.workspaceId, `n${n}`);
                await enable(account);
                const pending = await account.client.send<Pending>('clientKeys.pending', {});
                check(pending.legacy === MANY, `${MANY} entrées d’avant attendues, reçu ${pending.legacy}`);
            }
        },
        {
            label: 'L’appareil convertit page après page',
            timeoutMs: 60_000,
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const cipher = await cipherOf(account);
                const sizes: number[] = [];
                let written = 0;
                let after: string | undefined;
                do {
                    const page: Stale = await account.client.send<Stale>(
                        'clientKeys.stale',
                        after === undefined ? {} : { after }
                    );
                    sizes.push(page.cells.length);
                    const cells: { ref: string; sealed: string }[] = [];
                    for (const cell of page.cells) {
                        cells.push({ ref: cell.ref, sealed: await cipher.seal(cell.plain ?? '', cell.label) });
                    }
                    if (cells.length > 0) {
                        const done = await account.client.send<{ written: number }>('clientKeys.reseal', {
                            ticket: page.ticket,
                            cells
                        });
                        written += done.written;
                    }
                    after = page.next ?? undefined;
                } while (after !== undefined);
                check(sizes.length >= 2, `Plusieurs pages attendues, reçu ${JSON.stringify(sizes)}`);
                check(written === MANY, `${MANY} cellules écrites attendues, reçu ${written}`);
                const pending = await account.client.send<Pending>('clientKeys.pending', {});
                check(pending.legacy === 0, `Plus rien ne doit attendre, reçu ${JSON.stringify(pending)}`);
                return `Pages de ${sizes.join(', ')} cellules`;
            }
        },
        {
            label: 'Chaque entrée se rouvre, et l’export les rend toutes, une seule fois',
            timeoutMs: 60_000,
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const cipher = await cipherOf(account);
                const listed = await account.client.send<Listed>('password.list', {});
                check(listed.entries.length === MANY, `${MANY} entrées attendues, reçu ${listed.entries.length}`);
                const opened = await Promise.all(listed.entries.map((e) => cipher.open(e.sealed ?? '', CELL)));
                check(
                    opened.every((plain, n) => plain === entry(`n${n}`)),
                    'Une entrée ne se rouvre pas telle qu’elle était, ou pas à son rang'
                );
                const ids = new Set<unknown>();
                let after: string | undefined;
                do {
                    const page: Exported & { next: string | null } = await account.client.send(
                        'clientKeys.export',
                        after === undefined ? {} : { after }
                    );
                    for (const cell of page.cells) ids.add(cell.key.id);
                    after = page.next ?? undefined;
                } while (after !== undefined);
                check(ids.size === MANY, `${MANY} cellules à exporter attendues, reçu ${ids.size}`);
            }
        }
    ]
};

type NoteGot = { note: { id: number; private: boolean; title?: string; sealed?: string | null } };
type NotesListed = { notes: { id: number; private: boolean; title?: string; sealed?: string | null }[] };

const NOTE_CELL = 'note';
const noteText = (title: string): string =>
    JSON.stringify({ title, blocks: [{ type: 'text', text: `Corps de la note ${title}.` }] });

const notesCipherOf = (account: TestSession) =>
    deviceCellCipher((command, input, opts) => account.client.send(command, input, opts), account.password, 'notes');

function notesCell() {
    const cell = moduleClientCells().find((c) => c.feature === 'notes');
    if (!cell) throw new Error('Les notes ne déclarent pas leur cellule');
    return cell;
}

/** Pose dans l'espace personnel du compte une note privée telle qu'un serveur d'avant l'écrivait. */
async function plantNote(ctx: E2eContext, account: TestSession, title: string): Promise<number> {
    const { db } = ctx.deps;
    const workspace = await db.workspaces.findById(account.workspaceId);
    check(workspace, 'Espace introuvable');
    const session = await createUngatedSessionCipher(db, crypt(), workspace);
    check(session, 'L’étage de session de cet espace n’est pas lisible par le serveur');
    const id = await db.debug.plantTestPrivateNote(
        account.userId,
        account.workspaceId,
        await session.encrypt(noteText(title))
    );
    check(id > 0, 'La note d’avant n’a pas été posée');
    return id;
}

async function openNote(account: TestSession, noteId: number): Promise<string> {
    const { note } = await account.client.send<NoteGot>('notes.get', { noteId });
    check(note.private && note.sealed, `La note ${noteId} ne revient pas par sa cellule`);
    return (await notesCipherOf(account)).open(note.sealed, NOTE_CELL);
}

async function assertOrdinary(ctx: E2eContext, account: TestSession): Promise<void> {
    const { note } = await account.client.send<NoteGot>('notes.get', { noteId: ctx.state.get('ordinary') });
    check(!note.private && note.title === 'ordinaire', 'La note ordinaire ne se lit plus comme avant');
}

/**
 * Une colonne qui porte deux étages à la fois : le contenu d'une note privée
 * est une cellule du navigateur, celui d'une note ordinaire reste sous la clé
 * de l'espace. La conversion, par le serveur puis par l'appareil, ne doit voir
 * que les premières.
 */
export const clientTierMixed: E2eScenario = {
    id: 'core.clientTierMixed',
    label: 'Étage navigateur : une colonne qui mêle les étages',
    sourceLabel: 'DevEye',
    accounts: 1,
    skip: () => {
        if (!moduleManifest('notes')) return 'Les notes, qui portent cet essai, ne sont pas installées';
        if (maintenance.featureLevel('notes')) return 'Les notes sont en maintenance';
        return null;
    },
    steps: [
        {
            label: 'Une note ordinaire et une note privée d’avant : seule la seconde attend',
            run: async (ctx: E2eContext) => {
                const [account] = ctx.accounts;
                const { note } = await account.client.send<NoteGot>('notes.add', {
                    note: { private: false, folderId: null, title: 'ordinaire', blocks: [] }
                });
                ctx.state.set('ordinary', note.id);
                ctx.state.set('first', await plantNote(ctx, account, 'un'));
                const pending = await account.client.send<Pending>('clientKeys.pending', {});
                check(
                    pending.legacy === 1 && pending.stale === 0,
                    `Attendu 1 d’avant et 0 en retrait, reçu ${JSON.stringify(pending)}`
                );
                const { notes } = await account.client.send<NotesListed>('notes.list', {});
                const waiting = notes.find((n) => n.id === ctx.state.get('first'));
                check(waiting?.private && waiting.sealed === null, 'La note d’avant ne revient pas sans contenu');
            }
        },
        {
            label: 'Le serveur convertit la note privée, et laisse l’ordinaire sous la clé de l’espace',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const spaces = [account.workspaceId];
                const first = await convertHeldCell(ctx.deps.db, crypt(), notesCell(), spaces);
                check(
                    first.converted === 1 && first.unreadable === 0 && first.leftToDevices === 0,
                    `Une note convertie attendue, reçu ${JSON.stringify(first)}`
                );
                const again = await convertHeldCell(ctx.deps.db, crypt(), notesCell(), spaces);
                check(again.converted === 0 && again.unreadable === 0, 'Une seconde passe a touché à une note');

                await assertOrdinary(ctx, account);
                check(
                    (await openNote(account, ctx.state.get('first') as number)) === noteText('un'),
                    'La note convertie ne se rouvre pas telle qu’elle était'
                );
                const pending = await account.client.send<Pending>('clientKeys.pending', {});
                check(
                    pending.legacy === 0 && pending.stale === 0,
                    `Rien ne doit attendre, reçu ${JSON.stringify(pending)}`
                );
            }
        },
        {
            label: 'Compte chiffré : l’appareil reprend les notes privées, et elles seules',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                ctx.state.set('second', await plantNote(ctx, account, 'deux'));
                const { kid } = await enable(account);

                const pending = await account.client.send<Pending>('clientKeys.pending', {});
                check(
                    pending.legacy === 1 && pending.stale === 1,
                    `Attendu 1 d’avant et 1 en retrait, reçu ${JSON.stringify(pending)}`
                );
                const cipher = await notesCipherOf(account);
                check(cipher.kid === kid, 'L’appareil ne scelle pas sous la clé neuve');
                const page = await account.client.send<Stale>('clientKeys.stale', {});
                check(
                    page.cells.length === 2 && page.cells.every((c) => c.feature === 'notes' && c.label === NOTE_CELL),
                    `Deux cellules des notes attendues, reçu ${JSON.stringify(page.cells.map((c) => c.feature))}`
                );
                const cells: { ref: string; sealed: string }[] = [];
                for (const cell of page.cells) {
                    const plain = cell.plain ?? (await cipher.open(cell.sealed ?? '', cell.label));
                    cells.push({ ref: cell.ref, sealed: await cipher.seal(plain, cell.label) });
                }
                const { written } = await account.client.send<{ written: number }>('clientKeys.reseal', {
                    ticket: page.ticket,
                    cells
                });
                check(written === 2, `Deux cellules écrites attendues, reçu ${written}`);
                const after = await account.client.send<Pending>('clientKeys.pending', {});
                check(
                    after.legacy === 0 && after.stale === 0,
                    `Plus rien ne doit attendre, reçu ${JSON.stringify(after)}`
                );
                const { keys } = await account.client.send<Mine>('clientKeys.drop', { kid: kid - 1 });
                check(keys.length === 1 && keys[0].held === null, 'Il reste une clé que le serveur garde');

                check(
                    (await openNote(account, ctx.state.get('first') as number)) === noteText('un') &&
                        (await openNote(account, ctx.state.get('second') as number)) === noteText('deux'),
                    'Une note privée ne se rouvre pas telle qu’elle était'
                );
                await assertOrdinary(ctx, account);
            }
        },
        {
            label: 'L’export laisse les notes privées au navigateur, sous le fichier des notes',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const { cells } = await account.client.send<Exported>('clientKeys.export', {});
                check(cells.length === 2, `Deux cellules à exporter attendues, reçu ${cells.length}`);
                check(
                    cells.every((c) => c.feature === 'notes' && /^Espaces\/.+\/notes\.json$/.test(c.path)),
                    `Chemin inattendu : ${cells[0]?.path}`
                );
                const ids = cells.map((c) => c.key.id).sort();
                check(
                    JSON.stringify(ids) === JSON.stringify([ctx.state.get('first'), ctx.state.get('second')].sort()),
                    'L’export ne rend pas les deux notes privées, et elles seules'
                );
            }
        }
    ]
};
