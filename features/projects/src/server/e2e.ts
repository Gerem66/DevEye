import { toHex, webCryptoProvider, type CellCipher } from '@deveye/types/crypto';
import type { FeatureE2eEntry, SdkE2eContext } from '@deveye/types/sdk/server';

import {
    PROJECT_CELL,
    projectEventText,
    requiredOpenCount,
    stampChecklist,
    type Project,
    type ProjectCard,
    type ProjectColumn,
    type ProjectEvent,
    type ProjectMessage,
    type ProjectMilestone,
    type StoredCard,
    type StoredEvent,
    type StoredProject
} from '../contracts/domain';
import type { ProjectsRepo } from './repo';

type Ctx = SdkE2eContext<ProjectsRepo>;

function check(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(message);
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

const PROFILE: StoredProject = {
    title: 'Projet confidentiel de bout en bout',
    icon: '',
    description: 'Ce que le serveur ne lit pas.',
    tags: [{ kind: 'type', label: 'essai' }],
    version: '',
    timelineZoom: 'week'
};
const CLEAR = { status: 'active', showOverview: true, showTimeline: true, startDate: null, dueDate: null };
const CARD_TITLE = 'Carte scellée par l’appareil';

const projectId = (ctx: Ctx): number => ctx.state.get('projectId') as number;
const seal = (cipher: CellCipher, value: unknown, label: string): Promise<string> =>
    cipher.seal(JSON.stringify(value), label);
const sealedEvent = async (cipher: CellCipher, { kind, ...text }: { kind: string } & StoredEvent) => ({
    kind,
    sealed: await seal(cipher, text, PROJECT_CELL.event)
});

/** Ouvre la cellule d'un objet rendu par le serveur ; échoue s'il n'en porte pas. */
async function opened<T>(cipher: CellCipher, dto: { sealed?: string | null }, label: string, what: string): Promise<T> {
    check(dto.sealed, `${what} : ne revient pas par sa cellule`);
    return JSON.parse(await cipher.open(dto.sealed, label)) as T;
}

function cardDraft(cipher: CellCipher, userId: number, required: boolean, done: boolean, saved: StoredCard | null) {
    const checklist = stampChecklist(
        [
            {
                id: 'a',
                label: 'Relire',
                done,
                assigneeUserId: null,
                required,
                createdAt: null,
                doneAt: null,
                doneBy: null
            }
        ],
        saved?.checklist ?? [],
        userId,
        Math.floor(Date.now() / 1000)
    );
    const stored: StoredCard = { title: CARD_TITLE, description: '', checklist };
    return seal(cipher, stored, PROJECT_CELL.card).then((sealed) => ({
        sealed,
        priority: 'normal',
        assigneeUserId: null,
        startDate: null,
        dueDate: null,
        estimateMinutes: null,
        requiredOpenCount: requiredOpenCount(checklist)
    }));
}

interface CopyManifest {
    exportId: string;
    chunks: number;
    tier: string;
    cells: { table: string; column: string; label: string }[];
}

/**
 * La copie d'un projet confidentiel vers `to`, comme le navigateur la mène : le
 * paquet entier pris à la source, chaque cellule ouverte avec les clés de
 * l'appareil, puis rescellée ou remise en clair selon le palier d'arrivée.
 */
async function copyProject(ctx: Ctx, to: number): Promise<number> {
    const ref = { feature: 'projects', itemId: String(projectId(ctx)) };
    const into = { workspaceId: to };
    const manifest = await ctx.send<CopyManifest>('share.copyExport', ref);
    check(manifest.tier === 'client', `Le paquet part au palier « ${manifest.tier} », pas à celui du navigateur`);
    let json = '';
    for (let index = 0; index < manifest.chunks; index++) {
        json += (await ctx.send<{ data: string }>('share.copyChunk', { exportId: manifest.exportId, index })).data;
    }
    check(!json.includes(PROFILE.title) && !json.includes(CARD_TITLE), 'Le paquet de la source porte du clair');

    const arrival = await ctx.send<{ tier: string }>('share.copyTarget', { feature: 'projects', tier: 'client' }, into);
    const cipher = await ctx.clientCipher();
    const bundle = JSON.parse(json) as { tier: string; rows: Record<string, Record<string, unknown>[]> };
    let cells = 0;
    for (const cell of manifest.cells) {
        for (const row of bundle.rows[cell.table] ?? []) {
            const blob = row[cell.column];
            if (typeof blob !== 'string' || blob === '') continue;
            const plain = await cipher.open(blob, cell.label);
            row[cell.column] = arrival.tier === 'client' ? await cipher.seal(plain, cell.label) : plain;
            cells += 1;
        }
    }
    check(cells >= 5, `Le paquet ne porte que ${cells} cellule(s) : profil, colonnes, carte et message attendus`);
    bundle.tier = arrival.tier;
    const out = JSON.stringify(bundle);
    const bytes = new TextEncoder().encode(out);
    const { importId } = await ctx.send<{ importId: string }>(
        'share.copyBegin',
        { feature: 'projects', bytes: bytes.length, chunks: 1, sha256: toHex(await webCryptoProvider().sha256(bytes)) },
        into
    );
    await ctx.send('share.copyPut', { importId, index: 0, data: out }, into);
    const { itemId } = await ctx.send<{ itemId: string }>('share.copyCommit', { importId, feature: 'projects' }, into);
    return Number(itemId);
}

/**
 * Un projet confidentiel de bout en bout : tout ce que le serveur chiffre pour un
 * projet ouvert est ici scellé par l'appareil, et le serveur le range sans rien
 * en lire.
 */
export const projectsE2e: FeatureE2eEntry<ProjectsRepo> = {
    scenarios: [
        {
            id: 'confidential',
            label: 'Un projet confidentiel, scellé par l’appareil',
            steps: [
                {
                    label: 'Créer un projet confidentiel scellé, avec ses colonnes et sa première ligne d’histoire',
                    run: async (ctx) => {
                        const cipher = await ctx.clientCipher();
                        const column = (name: string, countsAsDone: boolean) =>
                            seal(cipher, { name }, PROJECT_CELL.column).then((sealed) => ({
                                sealed,
                                countsAsDone,
                                wipLimit: null
                            }));
                        const { project } = await ctx.send<{ project: Project }>('projects.add', {
                            securityTier: 'guarded',
                            project: { ...CLEAR, sealed: await seal(cipher, PROFILE, PROJECT_CELL.project) },
                            columns: [await column('À faire', false), await column('Terminé', true)],
                            events: [await sealedEvent(cipher, projectEventText.created(PROFILE.title))]
                        });
                        ctx.state.set('projectId', project.id);
                        ctx.defer('Archiver le projet confidentiel', async () => {
                            await ctx.send('projects.archive', { projectId: project.id }).catch(() => undefined);
                        });
                        return `Projet ${project.id}, sous la clé ${cipher.kid}`;
                    }
                },
                {
                    label: 'Le retrouver dans le portefeuille et ouvrir son tableau avec les clés de l’appareil',
                    run: async (ctx) => {
                        const cipher = await ctx.clientCipher();
                        const { projects } = await ctx.send<{ projects: { project: Project; masked: boolean }[] }>(
                            'projects.list',
                            {}
                        );
                        const mine = projects.find((p) => p.project.id === projectId(ctx));
                        check(mine && !mine.masked, 'Le projet ne figure pas, ouvert, dans le portefeuille');
                        check(!JSON.stringify(mine).includes(PROFILE.title), 'Le portefeuille porte le titre en clair');
                        const profile = await opened<StoredProject>(
                            cipher,
                            mine.project,
                            PROJECT_CELL.project,
                            'Le portefeuille'
                        );
                        check(profile.title === PROFILE.title, 'Le titre ouvert n’est pas celui scellé');

                        const board = await ctx.send<{ columns: ProjectColumn[] }>('projects.board', {
                            projectId: projectId(ctx)
                        });
                        const names = await Promise.all(
                            board.columns.map((c) =>
                                opened<{ name: string }>(cipher, c, PROJECT_CELL.column, 'La colonne')
                            )
                        );
                        check(
                            names.map((n) => n.name).join(',') === 'À faire,Terminé',
                            'Les colonnes ne sont pas celles scellées'
                        );
                        ctx.state.set('todo', board.columns[0].id);
                        ctx.state.set('done', board.columns[1].id);
                    }
                },
                {
                    label: 'Refuser un contenu en clair, et une cellule d’une autre clé',
                    run: async (ctx) => {
                        const { title, icon, description, tags, timelineZoom } = PROFILE;
                        await refused(
                            ctx.send('projects.update', {
                                projectId: projectId(ctx),
                                project: { ...CLEAR, title, icon, description, tags, timelineZoom }
                            }),
                            'validation',
                            'Un profil en clair'
                        );
                        const cipher = await ctx.clientCipher();
                        const sealed = await seal(cipher, PROFILE, PROJECT_CELL.project);
                        await refused(
                            ctx.send('projects.update', {
                                projectId: projectId(ctx),
                                project: { ...CLEAR, sealed: sealed.replace(/^S1\.\d+\./, `S1.${cipher.kid + 7}.`) }
                            }),
                            'conflict',
                            'Un profil sous une clé qui n’est pas la courante'
                        );
                    }
                },
                {
                    label: 'Une carte scellée : sa sous-tâche obligatoire la tient hors de la colonne terminée',
                    run: async (ctx) => {
                        const cipher = await ctx.clientCipher();
                        const todo = ctx.state.get('todo');
                        const done = ctx.state.get('done');
                        const { card } = await ctx.send<{ card: ProjectCard }>('projects.cardAdd', {
                            projectId: projectId(ctx),
                            columnId: todo,
                            card: await cardDraft(cipher, ctx.account.userId, true, false, null)
                        });
                        ctx.state.set('cardId', card.id);
                        const stored = await opened<StoredCard>(cipher, card, PROJECT_CELL.card, 'La carte');
                        check(
                            stored.checklist[0]?.createdAt !== null,
                            'La sous-tâche n’est pas horodatée par l’appareil'
                        );
                        await refused(
                            ctx.send('projects.cardMove', { columnId: done, cardIds: [card.id] }),
                            'conflict',
                            'Entrer dans la colonne terminée avec une sous-tâche obligatoire ouverte'
                        );
                        await ctx.send('projects.cardUpdate', {
                            cardId: card.id,
                            card: await cardDraft(cipher, ctx.account.userId, true, true, stored)
                        });
                        await ctx.send('projects.cardMove', { columnId: done, cardIds: [card.id] });
                        await refused(
                            ctx.send('projects.cardUpdate', {
                                cardId: card.id,
                                card: await cardDraft(cipher, ctx.account.userId, true, false, stored)
                            }),
                            'conflict',
                            'Rouvrir une sous-tâche obligatoire dans la colonne terminée'
                        );
                    }
                },
                {
                    label: 'Un message, un jalon atteint, et l’histoire relue par ses cellules',
                    run: async (ctx) => {
                        const cipher = await ctx.clientCipher();
                        const { message } = await ctx.send<{ message: ProjectMessage }>('projects.messageSend', {
                            cardId: ctx.state.get('cardId'),
                            sealed: await seal(cipher, { text: 'Message scellé' }, PROJECT_CELL.message),
                            mentions: []
                        });
                        const said = await opened<{ text: string }>(
                            cipher,
                            message,
                            PROJECT_CELL.message,
                            'Le message'
                        );
                        check(said.text === 'Message scellé', 'Le message ouvert n’est pas celui scellé');

                        const { milestone } = await ctx.send<{ milestone: ProjectMilestone }>('projects.milestoneAdd', {
                            projectId: projectId(ctx),
                            milestone: {
                                sealed: await seal(
                                    cipher,
                                    { name: 'Version 1', description: '', color: null },
                                    PROJECT_CELL.milestone
                                ),
                                dueDate: Math.floor(Date.now() / 1000) + 86_400
                            }
                        });
                        await ctx.send('projects.milestoneSetReached', {
                            milestoneId: milestone.id,
                            reached: true,
                            events: [await sealedEvent(cipher, projectEventText.milestoneReached('Version 1'))]
                        });

                        const { events } = await ctx.send<{ events: ProjectEvent[] }>('projects.eventList', {
                            projectId: projectId(ctx)
                        });
                        const labels = await Promise.all(
                            events.map(async (e) => [
                                e.kind,
                                (await opened<StoredEvent>(cipher, e, PROJECT_CELL.event, 'Le fait')).label
                            ])
                        );
                        check(
                            JSON.stringify(labels) ===
                                JSON.stringify([
                                    ['milestone.reached', 'Version 1'],
                                    ['projects.created', PROFILE.title]
                                ]),
                            `L’histoire n’est pas celle écrite : ${JSON.stringify(labels)}`
                        );
                    }
                },
                {
                    label: 'Vérifier que la base ne tient que des cellules scellées',
                    run: async (ctx) => {
                        const workspaceId = ctx.account.workspaceId;
                        const project = await ctx.repo.projects.findById(projectId(ctx), workspaceId);
                        check(project, 'Le projet est introuvable en base');
                        const rows = [
                            project.content,
                            ...(await ctx.repo.board.listColumns(project.id, workspaceId)).map((c) => c.content),
                            ...(await ctx.repo.board.listCards(project.id, workspaceId, false)).map((c) => c.content),
                            ...(await ctx.repo.plan.listMilestones(project.id, workspaceId)).map((m) => m.content),
                            ...(await ctx.repo.history.listByProject(project.id, workspaceId, null, 50)).map(
                                (e) => e.content
                            )
                        ];
                        check(rows.length >= 7, `Seulement ${rows.length} ligne(s) relue(s)`);
                        check(
                            rows.every((content) => content.startsWith('S1.')),
                            'Une ligne du projet n’est pas une cellule de l’étage navigateur'
                        );
                        check(
                            !rows.some((content) => content.includes(PROFILE.title) || content.includes(CARD_TITLE)),
                            'Un titre est lisible en base'
                        );
                    }
                },
                {
                    label: 'Le copier dans un espace partagé : il y arrive ouvert, lisible par le serveur',
                    run: async (ctx) => {
                        const { workspace } = await ctx.send<{ workspace: { id: number } }>('workspace.add', {
                            name: 'Essai des projets confidentiels'
                        });
                        ctx.defer('Supprimer l’espace partagé', async () => {
                            await ctx.send('workspace.delete', { workspaceId: workspace.id });
                        });
                        const there = { workspaceId: workspace.id };
                        const copyId = await copyProject(ctx, workspace.id);
                        const { project } = await ctx.send<{ project: Project }>(
                            'projects.get',
                            { projectId: copyId },
                            there
                        );
                        check(
                            project.securityTier === 'open',
                            'La copie est restée confidentielle dans un espace partagé'
                        );
                        check(project.title === PROFILE.title, 'La copie ouverte n’a pas le même titre');
                        const board = await ctx.send<{ columns: ProjectColumn[]; cards: ProjectCard[] }>(
                            'projects.board',
                            { projectId: copyId },
                            there
                        );
                        check(
                            board.columns.map((c) => c.name).join(',') === 'À faire,Terminé' &&
                                board.cards[0]?.title === CARD_TITLE,
                            'Le tableau de la copie ne se lit pas en clair'
                        );
                    }
                },
                {
                    label: 'Le copier dans son espace : la copie reste confidentielle',
                    run: async (ctx) => {
                        const copyId = await copyProject(ctx, ctx.account.workspaceId);
                        ctx.defer('Archiver la copie confidentielle', async () => {
                            await ctx.send('projects.archive', { projectId: copyId }).catch(() => undefined);
                        });
                        const { project } = await ctx.send<{ project: Project }>('projects.get', { projectId: copyId });
                        check(project.securityTier === 'guarded', 'La copie n’est plus confidentielle');
                        const cipher = await ctx.clientCipher();
                        const profile = await opened<StoredProject>(cipher, project, PROJECT_CELL.project, 'La copie');
                        check(profile.title === PROFILE.title, 'La copie ne s’ouvre pas sur le même titre');
                        const row = await ctx.repo.projects.findById(copyId, ctx.account.workspaceId);
                        check(row?.content.startsWith('S1.'), 'La copie n’est pas une cellule de l’étage navigateur');
                    }
                }
            ]
        }
    ]
};
