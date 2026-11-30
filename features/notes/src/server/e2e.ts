import { toHex, webCryptoProvider } from '@deveye/types/crypto';
import type { FeatureE2eEntry, SdkE2eContext } from '@deveye/types/sdk/server';

import { NOTE_CELL, type ListedNote, type NoteBlock, type NotePayload, type NoteRecord } from '../contracts/domain';
import type { NotesRepo } from './repo';

type Ctx = SdkE2eContext<NotesRepo>;

const TITLE = 'Note d’essai de bout en bout';
/** Ce que l'intrus tente d'écrire : valide pour la victime, donc refusé pour la seule raison qui compte. */
const INTRUDER_DRAFT = { title: 'Écrit par l’intrus', private: false, blocks: [{ type: 'text', text: 'Intrus.' }] };

function check(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(message);
}

/** Une note ne se supprime qu'archivée ; déjà partie (la dernière étape), il n'y a plus rien à faire. */
async function archiveThenDelete(ctx: Ctx, noteId: number, workspaceId?: number) {
    const opts = workspaceId === undefined ? undefined : { workspaceId };
    try {
        await ctx.send('notes.archive', { noteId }, opts);
        await ctx.send('notes.delete', { noteId }, opts);
    } catch (e) {
        if ((e as { code?: string }).code !== 'not_found') throw e;
    }
}

async function refused(attempt: Promise<unknown>, code: string, what: string): Promise<void> {
    try {
        await attempt;
    } catch (e) {
        const got = (e as { code?: string }).code;
        check(got === code, `${what} : refus « ${code} » attendu, reçu « ${got ?? (e as Error).message} »`);
        return;
    }
    throw new Error(`${what} : refus « ${code} » attendu, la commande a réussi`);
}

const SECRET: NotePayload = {
    title: 'Note privée de bout en bout',
    blocks: [
        { type: 'text', text: 'Ce que le serveur ne lit pas.' },
        { type: 'check', text: 'Scellée par l’appareil', done: true }
    ]
};

/** La cellule d'une note privée dans une réponse du serveur. */
function sealedOf(note: NoteRecord | ListedNote | undefined, what: string): string {
    check(note?.private, `${what} : la note ne revient pas privée`);
    check(note.sealed, `${what} : la note ne revient pas par sa cellule`);
    return note.sealed;
}

const privateNoteId = (ctx: Ctx): number => ctx.state.get('noteId') as number;

interface CopyManifest {
    exportId: string;
    chunks: number;
    tier: string;
    cells: { table: string; column: string; label: string }[];
}

/**
 * La copie d'une note privée vers `to`, comme le navigateur la mène : le
 * paquet entier pris à la source, chaque cellule ouverte avec les clés de
 * l'appareil, puis rescellée ou remise en clair selon le palier d'arrivée.
 * `asArrived: false` laisse les cellules scellées quoi que dise l'arrivée.
 */
async function copyPrivate(ctx: Ctx, noteId: number, to: number, asArrived = true): Promise<number> {
    const ref = { feature: 'notes', itemId: String(noteId) };
    const into = { workspaceId: to };
    const manifest = await ctx.send<CopyManifest>('share.copyExport', ref);
    check(manifest.tier === 'client', `Le paquet part au palier « ${manifest.tier} », pas à celui du navigateur`);
    check(manifest.cells.length === 1, 'Le paquet ne nomme pas la colonne que le navigateur scelle');
    let json = '';
    for (let index = 0; index < manifest.chunks; index++) {
        json += (await ctx.send<{ data: string }>('share.copyChunk', { exportId: manifest.exportId, index })).data;
    }
    check(!json.includes(SECRET.title), 'Le paquet de la source porte le titre en clair');

    const arrival = await ctx.send<{ tier: string }>('share.copyTarget', { feature: 'notes', tier: 'client' }, into);
    const tier = asArrived ? arrival.tier : 'client';
    const cipher = await ctx.clientCipher();
    const bundle = JSON.parse(json) as { tier: string; rows: Record<string, Record<string, unknown>[]> };
    for (const cell of manifest.cells) {
        for (const row of bundle.rows[cell.table] ?? []) {
            const plain = await cipher.open(String(row[cell.column]), cell.label);
            row[cell.column] = tier === 'client' ? await cipher.seal(plain, cell.label) : plain;
        }
    }
    bundle.tier = tier;
    const out = JSON.stringify(bundle);
    const bytes = new TextEncoder().encode(out);
    const { importId } = await ctx.send<{ importId: string }>(
        'share.copyBegin',
        { feature: 'notes', bytes: bytes.length, chunks: 1, sha256: toHex(await webCryptoProvider().sha256(bytes)) },
        into
    );
    await ctx.send('share.copyPut', { importId, index: 0, data: out }, into);
    const { itemId } = await ctx.send<{ itemId: string }>('share.copyCommit', { importId, feature: 'notes' }, into);
    return Number(itemId);
}

/** Une note, de la création à la suppression : l'aller-retour par le chiffrement, et rien en clair au repos. */
export const notesE2e: FeatureE2eEntry<NotesRepo> = {
    scenarios: [
        {
            id: 'lifecycle',
            label: 'Une note, de la création à la suppression',
            steps: [
                {
                    label: 'Créer une note',
                    run: async (ctx) => {
                        const { note } = await ctx.send<{ note: NoteRecord }>('notes.add', {
                            note: {
                                title: TITLE,
                                folderId: null,
                                private: false,
                                blocks: [
                                    { type: 'text', text: 'Premier jet.' },
                                    { type: 'check', text: 'À relire', done: false }
                                ]
                            }
                        });
                        ctx.state.set('noteId', note.id);
                        ctx.defer('Supprimer la note', () => archiveThenDelete(ctx, note.id));
                        return `Note ${note.id}`;
                    }
                },
                {
                    label: 'La modifier',
                    run: async (ctx) => {
                        await ctx.send('notes.edit', {
                            noteId: ctx.state.get('noteId'),
                            note: {
                                title: `${TITLE} (relue)`,
                                folderId: null,
                                private: false,
                                blocks: [
                                    { type: 'text', text: 'Premier jet.' },
                                    { type: 'check', text: 'À relire', done: true }
                                ]
                            }
                        });
                    }
                },
                {
                    label: 'La relire déchiffrée',
                    run: async (ctx) => {
                        const { note } = await ctx.send<{ note: NoteRecord }>('notes.get', {
                            noteId: ctx.state.get('noteId')
                        });
                        check(!note.private, 'Une note ordinaire revient comme privée');
                        check(note.title === `${TITLE} (relue)`, 'Le titre relu n’est pas celui écrit');
                        const check0 = note.blocks.find((b: NoteBlock) => b.type === 'check');
                        check(check0?.type === 'check' && check0.done, 'La case cochée ne l’est plus à la relecture');
                    }
                },
                {
                    label: 'Vérifier qu’elle est chiffrée au repos',
                    run: async (ctx) => {
                        const row = await ctx.repo.findNote(ctx.state.get('noteId') as number, ctx.account.workspaceId);
                        check(row, 'La note est introuvable en base');
                        check(!row.content.includes('Premier jet'), 'Le contenu est lisible en base');
                    }
                },
                {
                    label: 'L’archiver puis la supprimer',
                    run: async (ctx) => {
                        const noteId = ctx.state.get('noteId') as number;
                        await ctx.send('notes.archive', { noteId });
                        await ctx.send('notes.delete', { noteId });
                        const { notes } = await ctx.send<{ notes: ListedNote[] }>('notes.list', {});
                        check(!notes.some((n) => n.id === noteId), 'La note est encore listée');
                    }
                }
            ]
        },
        {
            id: 'private',
            label: 'Une note privée, scellée par l’appareil',
            steps: [
                {
                    label: 'Créer une note privée scellée',
                    run: async (ctx) => {
                        const cipher = await ctx.clientCipher();
                        const { note } = await ctx.send<{ note: NoteRecord }>('notes.add', {
                            note: {
                                private: true,
                                folderId: null,
                                sealed: await cipher.seal(JSON.stringify(SECRET), NOTE_CELL)
                            }
                        });
                        ctx.state.set('noteId', note.id);
                        ctx.defer('Supprimer la note privée', () => archiveThenDelete(ctx, note.id));
                        return `Note ${note.id}, sous la clé ${cipher.kid}`;
                    }
                },
                {
                    label: 'La retrouver par sa cellule, et l’ouvrir avec les clés de l’appareil',
                    run: async (ctx) => {
                        const noteId = privateNoteId(ctx);
                        const cipher = await ctx.clientCipher();
                        const { notes } = await ctx.send<{ notes: ListedNote[] }>('notes.list', {});
                        const listed = notes.find((n) => n.id === noteId);
                        check(!JSON.stringify(listed).includes(SECRET.title), 'La liste porte le titre en clair');
                        const fromList = JSON.parse(await cipher.open(sealedOf(listed, 'La liste'), NOTE_CELL));
                        check(
                            fromList.title === SECRET.title,
                            'Le titre ouvert depuis la liste n’est pas celui scellé'
                        );
                        const { note } = await ctx.send<{ note: NoteRecord }>('notes.get', { noteId });
                        const opened = JSON.parse(await cipher.open(sealedOf(note, 'La lecture'), NOTE_CELL));
                        check(opened.blocks.length === SECRET.blocks.length, 'Le corps ouvert n’est pas celui scellé');
                    }
                },
                {
                    label: 'Vérifier que la base ne tient que la cellule scellée',
                    run: async (ctx) => {
                        const row = await ctx.repo.findNote(privateNoteId(ctx), ctx.account.workspaceId);
                        check(row, 'La note est introuvable en base');
                        check(row.is_private === 1, 'La note n’est pas marquée privée');
                        check(row.content.startsWith('S1.'), 'La base ne tient pas une cellule de l’étage navigateur');
                        check(!row.content.includes(SECRET.title), 'Le titre est lisible en base');
                    }
                },
                {
                    label: 'Refuser un contenu en clair, et une cellule d’une autre clé',
                    run: async (ctx) => {
                        const noteId = privateNoteId(ctx);
                        const draft = { private: true, folderId: null };
                        await refused(
                            ctx.send('notes.edit', { noteId, note: { ...draft, sealed: JSON.stringify(SECRET) } }),
                            'validation',
                            'Un contenu en clair'
                        );
                        const cipher = await ctx.clientCipher();
                        const sealed = await cipher.seal(JSON.stringify(SECRET), NOTE_CELL);
                        const elsewhere = sealed.replace(/^S1\.\d+\./, `S1.${cipher.kid + 7}.`);
                        await refused(
                            ctx.send('notes.edit', { noteId, note: { ...draft, sealed: elsewhere } }),
                            'conflict',
                            'Une cellule sous une clé qui n’est pas la courante'
                        );
                    }
                },
                {
                    label: 'La copier dans le même espace : l’appareil la rescelle en route',
                    run: async (ctx) => {
                        const ref = { feature: 'notes', itemId: String(privateNoteId(ctx)) };
                        // Les réglages n'offrent que la copie : ni projection ni déplacement.
                        const state = await ctx.send<{ blocker: string | null; movable: boolean; copyable: boolean }>(
                            'share.get',
                            ref
                        );
                        check(
                            state.blocker === 'item' && !state.movable && state.copyable,
                            `Une note privée doit ne s’offrir qu’à la copie, reçu ${JSON.stringify(state)}`
                        );
                        const plan = await ctx.send<{ tier: string }>('share.copyPlan', ref);
                        check(plan.tier === 'client', `La copie s’annonce au palier « ${plan.tier} »`);
                        const copyId = await copyPrivate(ctx, privateNoteId(ctx), ctx.account.workspaceId);
                        ctx.defer('Supprimer la copie privée', () => archiveThenDelete(ctx, copyId));
                        const row = await ctx.repo.findNote(copyId, ctx.account.workspaceId);
                        check(row?.is_private === 1, 'La copie n’est pas privée');
                        check(row.content.startsWith('S1.'), 'La copie n’est pas une cellule de l’étage navigateur');
                        const { note } = await ctx.send<{ note: NoteRecord }>('notes.get', { noteId: copyId });
                        const cipher = await ctx.clientCipher();
                        const opened = JSON.parse(await cipher.open(sealedOf(note, 'La copie'), NOTE_CELL));
                        check(opened.title === SECRET.title, 'La copie ne s’ouvre pas sur le même titre');
                        return `Copie ${copyId}`;
                    }
                },
                {
                    label: 'La copier dans un espace partagé : elle y arrive ordinaire',
                    run: async (ctx) => {
                        const { workspace } = await ctx.send<{ workspace: { id: number } }>('workspace.add', {
                            name: 'Essai des notes privées'
                        });
                        ctx.defer('Supprimer l’espace partagé', async () => {
                            await ctx.send('workspace.delete', { workspaceId: workspace.id });
                        });
                        // Des cellules scellées ne se rangent pas hors d'un espace personnel.
                        await refused(
                            copyPrivate(ctx, privateNoteId(ctx), workspace.id, false),
                            'validation',
                            'Un paquet resté scellé, dans un espace partagé'
                        );
                        const copyId = await copyPrivate(ctx, privateNoteId(ctx), workspace.id);
                        const { note } = await ctx.send<{ note: NoteRecord }>(
                            'notes.get',
                            { noteId: copyId },
                            { workspaceId: workspace.id }
                        );
                        check(!note.private, 'La copie est restée privée dans un espace partagé');
                        check(note.title === SECRET.title, 'La copie ordinaire n’a pas le même titre');
                        const row = await ctx.repo.findNote(copyId, workspace.id);
                        check(row && !row.content.startsWith('S1.'), 'La copie ordinaire est restée une cellule');
                        check(!row.content.includes(SECRET.title), 'La copie ordinaire est lisible en base');
                    }
                },
                {
                    label: 'La repasser ordinaire, puis la retirer',
                    run: async (ctx) => {
                        const noteId = privateNoteId(ctx);
                        await ctx.send('notes.edit', { noteId, note: { private: false, folderId: null, ...SECRET } });
                        const row = await ctx.repo.findNote(noteId, ctx.account.workspaceId);
                        check(row?.is_private === 0, 'La note est restée privée');
                        check(!row.content.startsWith('S1.'), 'La note ordinaire est restée une cellule');
                        check(!row.content.includes(SECRET.title), 'La note ordinaire est lisible en base');
                        await archiveThenDelete(ctx, noteId);
                    }
                }
            ]
        }
    ],
    isolation: {
        sampleIds: { noteId: 1, folderId: 1 },
        async seed(ctx) {
            const { folder } = await ctx.send<{ folder: { id: number } }>('notes.folderAdd', {
                name: `Dossier ${ctx.canary}`
            });
            const { note } = await ctx.send<{ note: NoteRecord }>('notes.add', {
                note: {
                    title: `Note ${ctx.itemCanary}`,
                    folderId: folder.id,
                    private: false,
                    blocks: [{ type: 'text', text: `Corps ${ctx.itemCanary}` }]
                }
            });
            return { noteId: note.id, folderId: folder.id };
        },
        reads: (ids) => [
            ['notes.get', { noteId: ids.noteId }],
            ['notes.list', {}],
            ['notes.count', {}],
            ['notes.folderList', {}]
        ],
        probes: (ids) => [
            ['notes.add', { note: { ...INTRUDER_DRAFT, folderId: ids.folderId } }],
            ['notes.edit', { noteId: ids.noteId, note: { ...INTRUDER_DRAFT, folderId: null } }],
            ['notes.reorder', { folderId: ids.folderId, noteIds: [ids.noteId] }],
            ['notes.folderRename', { folderId: ids.folderId, name: 'Renommé par l’intrus' }],
            ['notes.folderReorder', { folderIds: [ids.folderId] }]
        ],
        items: ['noteId'],
        lenient: {
            'notes.folderReorder': 'Un dossier qui n’est pas de l’espace est ignoré : la liste envoyée peut dater.'
        }
    }
};
