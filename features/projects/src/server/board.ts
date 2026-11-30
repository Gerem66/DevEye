import {
    projectBoard,
    projectCardAdd,
    projectCardArchive,
    projectCardMove,
    projectCardRestore,
    projectColumnPurge,
    projectCardUpdate,
    projectColumnAdd,
    projectColumnRemove,
    projectColumnReorder,
    projectColumnUpdate
} from '../contracts/commands';
import { PROJECT_MAX_COLUMNS, projectEventText, requiredOpenCount, stampChecklist } from '../contracts/domain';
import type {
    ProjectCardDraft,
    ProjectCardRow,
    ProjectChecklistItem,
    ProjectColumnRow,
    ProjectRow,
    SealedCardDraft,
    StoredCard,
    StoredColumn
} from '../contracts/domain';
import { defineSdkFeature, FeatureError } from '@deveye/types/sdk/server';

import {
    acceptCell,
    acceptEvents,
    assertForm,
    assertProjectUnlocked,
    decryptCard,
    decryptColumn,
    encryptCard,
    encryptColumn,
    isSealed,
    loadProject,
    MANAGE,
    priorityToDb,
    projectCipher,
    projectOfCard,
    projectOfColumn,
    recordEvent,
    recordSealedEvents,
    TASKS,
    toSealedCard,
    toSealedColumn,
    toCard,
    toColumn,
    WRITE,
    type Ctx,
    type ItemLevel
} from './_shared';

/**
 * Le tableau d'un projet : colonnes et cartes. Toutes les lignes d'un projet
 * suivent son étage, jamais un palier par carte. Un projet ouvert est chiffré
 * sous la clé de son espace : projeté ici, il se lit et s'écrit chez lui, avec
 * les droits d'ici. Un projet confidentiel est fait de cellules que le
 * navigateur scelle : le serveur les range et les rend, et c'est le navigateur
 * qui horodate les sous-tâches et compte celles qui restent.
 */

/**
 * Charge la colonne et son projet, visible d'ici au niveau demandé. La colonne se lit
 * par son seul identifiant : c'est le projet qui est l'élément gardé, et la colonne
 * porte son espace par construction.
 */
async function loadColumn(
    ctx: Ctx,
    columnId: number,
    level: ItemLevel = 'read'
): Promise<{ column: ProjectColumnRow; project: ProjectRow }> {
    const column = await ctx.repo.board.findColumn(columnId);
    if (!column) throw new FeatureError('not_found', 'Colonne introuvable');
    const project = await loadProject(ctx, column.project_id, level);
    return { column, project };
}

/** Charge la carte et son projet, même règle que la colonne. */
export async function loadCard(
    ctx: Ctx,
    cardId: number,
    level: ItemLevel = 'read'
): Promise<{ card: ProjectCardRow; project: ProjectRow }> {
    const card = await ctx.repo.board.findCard(cardId);
    if (!card) throw new FeatureError('not_found', 'Carte introuvable');
    const project = await loadProject(ctx, card.project_id, level);
    return { card, project };
}

/**
 * Les dates d'une carte relèvent de la planification, que `cardUpdate` ne peut
 * pas exiger d'emblée : elle écrit un brouillon entier, dont les dates ne sont
 * qu'un champ. La garde vit donc ici, où la carte visée est connue, et laisse
 * chacun dater la sienne : celle qu'il porte, ou celle qu'il a écrite et que
 * personne n'a prise. Une carte qu'on crée se date donc librement, et cesse de
 * se replanifier dès qu'elle passe à quelqu'un d'autre.
 */
async function assertDatable(
    ctx: Ctx,
    project: ProjectRow,
    card: { assigneeUserId: number | null; authorUserId: number | null },
    dated: boolean
): Promise<void> {
    if (!dated) return;
    const mine =
        card.assigneeUserId === ctx.userId || (card.assigneeUserId === null && card.authorUserId === ctx.userId);
    if (mine || (await ctx.items.canExtra(String(project.id), 'plan'))) return;
    throw new FeatureError('forbidden', 'La planification ne vous est pas confiée sur ce projet.');
}

/**
 * Un assigné, de carte ou de sous-tâche, doit appartenir à l'espace actif, même sur
 * un projet projeté : on assigne parmi les gens qu'on voit. Sans cette garde, un
 * identifiant quelconque passerait et la carte s'afficherait attribuée à un inconnu.
 * Les sous-tâches d'un projet confidentiel sont dans sa cellule : seul l'assigné de
 * la carte, en clair, s'y contrôle.
 */
async function assertAssignees(ctx: Ctx, draft: ProjectCardDraft | SealedCardDraft): Promise<void> {
    const checklist: readonly ProjectChecklistItem[] = 'sealed' in draft ? [] : draft.checklist;
    const wanted = new Set(
        [draft.assigneeUserId, ...checklist.map((i) => i.assigneeUserId)].filter((id): id is number => id !== null)
    );
    if (wanted.size === 0) return;
    const members = new Set((await ctx.deveye.members.list()).map((m) => m.userId));
    for (const id of wanted) {
        if (!members.has(id)) throw new FeatureError('validation', 'Cette personne n’est pas membre de cet espace.');
    }
}

/**
 * Une tâche rangée comme terminée ne peut pas rouvrir une sous-tâche obligatoire :
 * sa colonne dirait le contraire de son contenu.
 */
async function assertNotReopened(ctx: Ctx, card: ProjectCardRow, requiredOpen: number): Promise<void> {
    if (requiredOpen === 0 || card.column_id === null) return;
    const column = await ctx.repo.board.findColumn(card.column_id);
    if (column?.counts_as_done !== 1) return;
    throw new FeatureError(
        'conflict',
        'Cette tâche est dans une colonne terminée : sortez-l’en avant de rouvrir une sous-tâche obligatoire.'
    );
}

/**
 * Le contenu d'une colonne à ranger : sa cellule pour un projet confidentiel
 * (`payload` vaut alors `null`, le serveur n'en sait rien), son nom chiffré ici
 * pour un projet ouvert.
 */
async function columnBody(
    ctx: Ctx,
    project: ProjectRow,
    input: { name?: string; sealed?: string }
): Promise<{ content: string; payload: StoredColumn | null }> {
    assertForm(ctx, project, input.sealed !== undefined);
    if (input.sealed !== undefined) return { content: await acceptCell(ctx, input.sealed), payload: null };
    if (input.name === undefined) throw new FeatureError('validation', 'Le nom de la colonne manque.');
    const payload = { name: input.name };
    return { content: await encryptColumn(await projectCipher(ctx, project), payload), payload };
}

function toStoredCard(draft: ProjectCardDraft, checklist: ProjectChecklistItem[]): StoredCard {
    return { title: draft.title, description: draft.description, checklist };
}

export const projectBoardFeature = defineSdkFeature({
    ...projectBoard,
    handler: async (ctx: Ctx, input) => {
        const project = await loadProject(ctx, input.projectId);
        const wantArchived = input.archived === true;

        // Mieux vaut lever `locked` que rendre un tableau entier de cartes sans titre.
        await assertProjectUnlocked(ctx, project);

        // Les non-lus sont ceux de l'appelant, chez lui comme par une fenêtre.
        const [columnRows, cardRows, unreadRows] = await Promise.all([
            ctx.repo.board.listColumns(input.projectId, project.workspace_id),
            ctx.repo.board.listCards(input.projectId, project.workspace_id, wantArchived),
            ctx.repo.board.unreadByProject(input.projectId, project.workspace_id, ctx.userId)
        ]);

        const unread = new Map(unreadRows.map((u) => [u.card_id, u.unread]));
        const sealed = isSealed(ctx, project);
        const cipher = sealed ? null : await projectCipher(ctx, project);
        const columns = await Promise.all(
            columnRows.map(async (row) =>
                cipher ? toColumn(row, await decryptColumn(cipher, row.content)) : toSealedColumn(row)
            )
        );
        const cards = await Promise.all(
            cardRows.map(async (row) =>
                cipher
                    ? toCard(row, await decryptCard(cipher, row.content), unread.get(row.id) ?? 0)
                    : toSealedCard(row, unread.get(row.id) ?? 0)
            )
        );

        // L'archive ne montre pas de colonnes : elles décrivent un flux de travail
        // vivant, où une carte archivée ne circule plus.
        return { columns: wantArchived ? [] : columns, cards };
    }
});

export const projectColumnAddFeature = defineSdkFeature({
    ...projectColumnAdd,
    mutates: true,
    access: { ...MANAGE, item: 'projectId' },
    handler: async (ctx: Ctx, input) => {
        const project = await loadProject(ctx, input.projectId, 'write');
        await assertProjectUnlocked(ctx, project);

        const existing = await ctx.repo.board.listColumns(input.projectId, project.workspace_id);
        if (existing.length >= PROJECT_MAX_COLUMNS) {
            throw new FeatureError('validation', `Un tableau ne peut pas dépasser ${PROJECT_MAX_COLUMNS} colonnes.`);
        }

        const body = await columnBody(ctx, project, input);
        const row = await ctx.repo.board.createColumn({
            projectId: input.projectId,
            workspaceId: project.workspace_id,
            content: body.content,
            countsAsDone: input.countsAsDone,
            wipLimit: input.wipLimit
        });
        return { column: body.payload ? toColumn(row, body.payload) : toSealedColumn(row) };
    }
});

export const projectColumnUpdateFeature = defineSdkFeature({
    ...projectColumnUpdate,
    mutates: true,
    access: { ...MANAGE, item: projectOfColumn },
    handler: async (ctx: Ctx, input) => {
        const { project } = await loadColumn(ctx, input.columnId, 'write');
        await assertProjectUnlocked(ctx, project);

        const body = await columnBody(ctx, project, input);
        const row = await ctx.repo.board.updateColumn(input.columnId, project.workspace_id, {
            content: body.content,
            countsAsDone: input.countsAsDone,
            wipLimit: input.wipLimit
        });
        if (!row) throw new FeatureError('not_found', 'Colonne introuvable');
        return { column: body.payload ? toColumn(row, body.payload) : toSealedColumn(row) };
    }
});

export const projectColumnRemoveFeature = defineSdkFeature({
    ...projectColumnRemove,
    mutates: true,
    access: { ...MANAGE, item: projectOfColumn },
    handler: async (ctx: Ctx, input) => {
        const { project } = await loadColumn(ctx, input.columnId, 'write');
        await assertProjectUnlocked(ctx, project);

        // Sans cette garde, la contrainte SQL détruirait des cartes vivantes, que
        // rien d'autre ici ne permet de supprimer. Les archivées, elles, sont
        // détachées : leur colonne ne veut plus rien dire.
        const held = await ctx.repo.board.countLiveCardsInColumn(input.columnId, project.workspace_id);
        if (held > 0) {
            throw new FeatureError(
                'conflict',
                `Cette colonne porte encore ${held} carte(s). Déplacez-les avant de la retirer.`
            );
        }

        const ok = await ctx.repo.board.deleteColumn(input.columnId, project.workspace_id);
        if (!ok) throw new FeatureError('not_found', 'Colonne introuvable');
        return { columnId: input.columnId };
    }
});

export const projectColumnReorderFeature = defineSdkFeature({
    ...projectColumnReorder,
    mutates: true,
    access: { ...MANAGE, item: 'projectId' },
    handler: async (ctx: Ctx, input) => {
        const project = await loadProject(ctx, input.projectId, 'write');
        // Ne touche à aucun corps chiffré : marche session verrouillée.
        await ctx.repo.board.reorderColumns(input.projectId, project.workspace_id, input.columnIds);
        return { columnIds: input.columnIds };
    }
});

export const projectCardAddFeature = defineSdkFeature({
    ...projectCardAdd,
    mutates: true,
    access: { ...TASKS, item: 'projectId' },
    handler: async (ctx: Ctx, input) => {
        const { column, project } = await loadColumn(ctx, input.columnId, 'write');
        if (column.project_id !== input.projectId) {
            throw new FeatureError('validation', 'Cette colonne n’appartient pas à ce projet.');
        }
        await assertProjectUnlocked(ctx, project);
        const draft = input.card;
        assertForm(ctx, project, 'sealed' in draft);
        await assertAssignees(ctx, draft);

        const columns = {
            projectId: input.projectId,
            workspaceId: project.workspace_id,
            columnId: input.columnId,
            authorUserId: ctx.userId,
            assigneeUserId: draft.assigneeUserId,
            priority: priorityToDb(draft.priority),
            startDate: draft.startDate,
            dueDate: draft.dueDate,
            estimateMinutes: draft.estimateMinutes
        };
        if ('sealed' in draft) {
            // Une carte ne naît pas dans une colonne terminée avec une sous-tâche
            // obligatoire ouverte : la même règle qu'à l'entrée par `cardMove`.
            if (column.counts_as_done === 1 && draft.requiredOpenCount > 0) {
                throw new FeatureError(
                    'conflict',
                    'Il reste des sous-tâches obligatoires à terminer avant d’entrer dans cette colonne.'
                );
            }
            const row = await ctx.repo.board.createCard({
                ...columns,
                requiredOpen: draft.requiredOpenCount,
                content: await acceptCell(ctx, draft.sealed)
            });
            return { card: toSealedCard(row, 0) };
        }

        const now = Math.floor(Date.now() / 1000);
        const payload = toStoredCard(draft, stampChecklist(draft.checklist, [], ctx.userId, now));
        const row = await ctx.repo.board.createCard({
            ...columns,
            requiredOpen: requiredOpenCount(payload.checklist),
            content: await encryptCard(await projectCipher(ctx, project), payload)
        });
        return { card: toCard(row, payload, 0) };
    }
});

export const projectCardUpdateFeature = defineSdkFeature({
    ...projectCardUpdate,
    mutates: true,
    access: { ...WRITE, item: projectOfCard },
    handler: async (ctx: Ctx, input) => {
        const { card, project } = await loadCard(ctx, input.cardId, 'write');
        await assertProjectUnlocked(ctx, project);
        const draft = input.card;
        assertForm(ctx, project, 'sealed' in draft);
        await assertAssignees(ctx, draft);
        await assertDatable(
            ctx,
            project,
            { assigneeUserId: card.assignee_user_id, authorUserId: card.author_user_id },
            draft.startDate !== card.start_date || draft.dueDate !== card.due_date
        );
        const columns = {
            assigneeUserId: draft.assigneeUserId,
            priority: priorityToDb(draft.priority),
            startDate: draft.startDate,
            dueDate: draft.dueDate,
            estimateMinutes: draft.estimateMinutes
        };

        if ('sealed' in draft) {
            await assertNotReopened(ctx, card, draft.requiredOpenCount);
            const row = await ctx.repo.board.updateCard(input.cardId, project.workspace_id, {
                ...columns,
                requiredOpen: draft.requiredOpenCount,
                content: await acceptCell(ctx, draft.sealed)
            });
            if (!row) throw new FeatureError('not_found', 'Carte introuvable');
            return { card: toSealedCard(row, 0) };
        }

        const cipher = await projectCipher(ctx, project);
        const saved = await decryptCard(cipher, card.content);
        const now = Math.floor(Date.now() / 1000);
        const payload = toStoredCard(draft, stampChecklist(draft.checklist, saved.checklist, ctx.userId, now));
        await assertNotReopened(ctx, card, requiredOpenCount(payload.checklist));

        const row = await ctx.repo.board.updateCard(input.cardId, project.workspace_id, {
            ...columns,
            requiredOpen: requiredOpenCount(payload.checklist),
            content: await encryptCard(cipher, payload)
        });
        if (!row) throw new FeatureError('not_found', 'Carte introuvable');
        return { card: toCard(row, payload, 0) };
    }
});

export const projectCardMoveFeature = defineSdkFeature({
    ...projectCardMove,
    mutates: true,
    access: { ...WRITE, item: projectOfColumn },
    handler: async (ctx: Ctx, input) => {
        const { column, project } = await loadColumn(ctx, input.columnId, 'write');

        // Chaque carte listée doit déjà appartenir au projet de la colonne
        // d'arrivée : sinon un glisser-déposer transplanterait une carte d'un projet
        // à l'autre, ce que l'interface ne propose jamais.
        const held: { cardId: number; remaining: number }[] = [];
        for (const cardId of input.cardIds) {
            const row = await ctx.repo.board.findCard(cardId);
            if (!row) throw new FeatureError('not_found', 'Carte introuvable');
            if (row.project_id !== column.project_id) {
                throw new FeatureError('validation', 'Une carte ne change pas de projet.');
            }
            // Seules les cartes qui ENTRENT sont jugées : `cardIds` porte la colonne
            // entière, ranger celles qui y sont déjà ne doit buter sur rien.
            if (column.counts_as_done === 1 && row.column_id !== column.id && row.required_open_count > 0) {
                held.push({ cardId: row.id, remaining: row.required_open_count });
            }
        }
        if (held.length > 0) {
            // Titres et libellés sont chiffrés : le client, qui les a en clair,
            // nomme ce qui reste à partir de `details`.
            throw new FeatureError(
                'conflict',
                'Il reste des sous-tâches obligatoires à terminer avant d’entrer dans cette colonne.',
                { cards: held }
            );
        }

        // Aucun corps chiffré n'est touché : un projet confidentiel se réordonne
        // sans déverrouiller.
        await ctx.repo.board.moveCards(project.workspace_id, input.columnId, input.cardIds);
        return { columnId: input.columnId, cardIds: input.cardIds };
    }
});

export const projectCardArchiveFeature = defineSdkFeature({
    ...projectCardArchive,
    mutates: true,
    access: { ...TASKS, item: projectOfCard },
    handler: async (ctx: Ctx, input) => {
        const { card, project } = await loadCard(ctx, input.cardId, 'write');
        await assertProjectUnlocked(ctx, project);
        const events = await acceptEvents(ctx, project, input.events, ['card.archived']);
        const ok = await ctx.repo.board.archiveCard(input.cardId, project.workspace_id, Math.floor(Date.now() / 1000));
        if (!ok) throw new FeatureError('not_found', 'Carte introuvable');

        // Le libellé fige le titre du moment : la frise reste lisible même si la
        // carte est renommée ensuite.
        const ref = { refType: 'card', refId: card.id } as const;
        if (isSealed(ctx, project)) await recordSealedEvents(ctx, project, events, ref);
        else {
            const { title } = await decryptCard(await projectCipher(ctx, project), card.content);
            await recordEvent(ctx, project, { ...projectEventText.cardArchived(title), ...ref });
        }
        ctx.audit({
            action: 'projects.cardArchive',
            description: 'Carte archivée',
            metadata: { cardId: input.cardId, projectId: project.id }
        });
        return { cardId: input.cardId };
    }
});

export const projectColumnPurgeFeature = defineSdkFeature({
    ...projectColumnPurge,
    mutates: true,
    access: { ...TASKS, item: projectOfColumn },
    handler: async (ctx: Ctx, input) => {
        const { column, project } = await loadColumn(ctx, input.columnId, 'write');
        await assertProjectUnlocked(ctx, project);
        const events = await acceptEvents(ctx, project, input.events, ['column.purged']);

        const archived = await ctx.repo.board.archiveColumnCards(
            input.columnId,
            project.workspace_id,
            Math.floor(Date.now() / 1000)
        );
        // Une entrée pour la colonne et non une par carte : la frise du projet
        // garde le geste, sans que vingt lignes identiques la noient.
        if (archived > 0 && isSealed(ctx, project)) await recordSealedEvents(ctx, project, events);
        else if (archived > 0) {
            const { name } = await decryptColumn(await projectCipher(ctx, project), column.content);
            await recordEvent(ctx, project, projectEventText.columnPurged(name, archived));
        }
        ctx.audit({
            action: 'projects.columnPurge',
            description: 'Colonne vidée dans l’archive',
            metadata: { columnId: input.columnId, projectId: project.id, archived }
        });
        return { columnId: input.columnId, archived };
    }
});

export const projectCardRestoreFeature = defineSdkFeature({
    ...projectCardRestore,
    mutates: true,
    access: { ...TASKS, item: projectOfCard },
    handler: async (ctx: Ctx, input) => {
        const { card, project } = await loadCard(ctx, input.cardId, 'write');
        await assertProjectUnlocked(ctx, project);
        const events = await acceptEvents(ctx, project, input.events, ['card.restored']);
        // Sa colonne a pu être retirée pendant qu'elle dormait à l'archive : elle
        // revient alors dans la première du tableau.
        let columnId = card.column_id;
        if (columnId === null) {
            const columns = await ctx.repo.board.listColumns(card.project_id, project.workspace_id);
            if (columns.length === 0) {
                throw new FeatureError('conflict', 'Ce tableau n’a plus de colonne où la remettre.');
            }
            columnId = columns[0].id;
        }

        const ok = await ctx.repo.board.restoreCard(input.cardId, project.workspace_id, columnId);
        if (!ok) throw new FeatureError('not_found', 'Carte introuvable');
        const ref = { refType: 'card', refId: card.id } as const;
        if (isSealed(ctx, project)) await recordSealedEvents(ctx, project, events, ref);
        else {
            const { title } = await decryptCard(await projectCipher(ctx, project), card.content);
            await recordEvent(ctx, project, { ...projectEventText.cardRestored(title), ...ref });
        }
        return { cardId: input.cardId };
    }
});

export const projectBoardFeatures = [
    projectBoardFeature,
    projectColumnAddFeature,
    projectColumnUpdateFeature,
    projectColumnRemoveFeature,
    projectColumnReorderFeature,
    projectCardAddFeature,
    projectCardUpdateFeature,
    projectCardMoveFeature,
    projectCardArchiveFeature,
    projectColumnPurgeFeature,
    projectCardRestoreFeature
];
