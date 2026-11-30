import {
    projectAdd,
    projectArchive,
    projectCount,
    projectGet,
    projectList,
    projectReorder,
    projectRestore,
    projectSetStatus,
    projectSetVersion,
    projectUpdate
} from '../contracts/commands';
import { PROJECT_DEFAULT_COLUMNS, projectEventText } from '../contracts/domain';
import type { Project, ProjectDraft, ProjectRow, ProjectSummary, StoredProject } from '../contracts/domain';
import { defineSdkFeature, FeatureError } from '@deveye/types/sdk/server';

import {
    acceptCell,
    acceptEvents,
    assertAtHome,
    assertForm,
    assertGuardedAllowed,
    assertProjectUnlocked,
    decryptProject,
    encryptColumn,
    encryptProject,
    isForeign,
    isSealed,
    loadProject,
    MANAGE,
    projectCipher,
    recordEvent,
    recordSealedEvents,
    toProject,
    toSealedProject,
    toSealedSummary,
    toSummary,
    tryDecryptProject,
    type Ctx
} from './_shared';

/**
 * Le portefeuille : les projets de l'espace actif, plus ceux qu'un autre espace y
 * projette. Un projet projeté (`Docs/SHARING.md`) se lit et son arbre s'écrit chez
 * lui, sous le codec ouvert de son domicile, mais les droits restent ceux de
 * l'espace actif, restriction par élément comprise. Depuis la fenêtre, tout se fait
 * sauf ce qui référence d'autres objets de l'espace d'origine (`assertAtHome`).
 *
 * Un projet confidentiel est scellé par le navigateur de son titulaire : le
 * serveur range son profil sans l'ouvrir, et c'est le navigateur qui apporte, avec
 * chaque geste, ce que le serveur écrit lui-même pour un projet ouvert (les
 * colonnes de départ, les faits de son histoire).
 */

function toPayload(draft: ProjectDraft, version: string): StoredProject {
    return {
        title: draft.title,
        icon: draft.icon,
        description: draft.description,
        tags: draft.tags,
        version,
        timelineZoom: draft.timelineZoom
    };
}

/** Relit une ligne fraîchement écrite, sous son codec, pour la renvoyer entière. */
async function readProject(ctx: Ctx, row: ProjectRow): Promise<Project> {
    if (isSealed(ctx, row)) return toSealedProject(row);
    const payload = await decryptProject(await projectCipher(ctx, row), row.content);
    if (!payload) throw new FeatureError('internal', 'Le corps du projet est illisible');
    return toProject(row, payload, isForeign(ctx, row));
}

export const projectListFeature = defineSdkFeature({
    ...projectList,
    handler: async (ctx: Ctx, input) => {
        const wantArchived = input.archived === true;
        const [visible, hidden, scope] = await Promise.all([
            ctx.repo.projects.listVisible(ctx.workspaceId, wantArchived),
            ctx.items.restrictions(),
            ctx.sharing.scope()
        ]);
        // Les projets qu'une restriction masque disparaissent de la liste plutôt
        // que d'y figurer grisés : une ligne qu'on voit apprend déjà qu'elle existe.
        const rows = visible.filter((r) => hidden.get(String(r.id)) !== 'none');

        // Les compteurs ne dépendent d'aucune clé : ils s'affichent même sur un
        // projet gardé qu'on ne sait pas déchiffrer. Les non-lus sont ceux de
        // l'appelant, chez lui comme par une fenêtre.
        const stats = new Map(
            (
                await ctx.repo.projects.statsFor(
                    rows.map((r) => r.id),
                    ctx.userId,
                    Math.floor(Date.now() / 1000)
                )
            ).map((s) => [s.project_id, s])
        );

        // La cellule d'un projet confidentiel ne part que session déverrouillée, et
        // la question n'est posée (elle fait glisser la fenêtre de grâce) que s'il y
        // en a vraiment un à rendre.
        const unlocked = rows.some((r) => isSealed(ctx, r)) ? await ctx.secrecy.isUnlocked() : false;

        let skipped = 0;
        const projects = (
            await Promise.all(
                rows.map(async (row): Promise<ProjectSummary | null> => {
                    if (isSealed(ctx, row)) return toSealedSummary(row, stats.get(row.id), unlocked);
                    // Un projet projeté reste chiffré sous la clé de son espace
                    // d'origine, d'où un codec choisi projet par projet.
                    const payload = await tryDecryptProject(await projectCipher(ctx, row, scope), row.content);
                    if (!payload) {
                        // Ligne corrompue, ou clé qui ne correspond plus : mise de
                        // côté plutôt que de faire échouer toute la liste.
                        skipped += 1;
                        return null;
                    }
                    return toSummary(row, payload, stats.get(row.id), isForeign(ctx, row));
                })
            )
        ).filter((p): p is ProjectSummary => p !== null);

        if (skipped > 0) {
            ctx.logger.warn({ skipped, total: rows.length }, 'projects.list: skipped undecryptable rows');
        }
        return { projects };
    }
});

export const projectCountFeature = defineSdkFeature({
    ...projectCount,
    handler: async (ctx: Ctx) => {
        // Les mêmes lignes que la liste, comptées sur les métadonnées claires :
        // aucune DEK, aucun verrou. Une tuile qui compte autre chose que la liste
        // qu'elle ouvre se lit comme un bug.
        const [visible, hidden] = await Promise.all([
            ctx.repo.projects.listVisible(ctx.workspaceId, false),
            ctx.items.restrictions()
        ]);
        return { count: visible.filter((r) => hidden.get(String(r.id)) !== 'none').length };
    }
});

export const projectGetFeature = defineSdkFeature({
    ...projectGet,
    handler: async (ctx: Ctx, input) => {
        const row = await loadProject(ctx, input.projectId);
        // `locked` plutôt qu'un projet vide : c'est ce qui ouvre l'invite du client.
        await assertProjectUnlocked(ctx, row);
        return { project: await readProject(ctx, row) };
    }
});

export const projectAddFeature = defineSdkFeature({
    ...projectAdd,
    mutates: true,
    access: MANAGE,
    handler: async (ctx: Ctx, input) => {
        assertGuardedAllowed(ctx, input.securityTier);
        const base = {
            userId: ctx.userId,
            workspaceId: ctx.workspaceId,
            status: input.project.status,
            showOverview: input.project.showOverview,
            showTimeline: input.project.showTimeline,
            securityTier: input.securityTier,
            startDate: input.project.startDate,
            dueDate: input.project.dueDate
        };
        const audit = (projectId: number): void =>
            ctx.audit({
                action: 'projects.create',
                description: 'Projet créé',
                metadata: { projectId, securityTier: input.securityTier }
            });

        if (input.securityTier === 'guarded') {
            // Tout est contrôlé avant la première écriture : une cellule sous une
            // clé périmée refuse la création entière, pas sa moitié.
            if (!(await ctx.secrecy.isUnlocked())) {
                throw new FeatureError(
                    'locked',
                    'Le chiffrement par mot de passe est verrouillé ; saisissez-le pour continuer'
                );
            }
            const content = await acceptCell(ctx, input.project.sealed);
            for (const column of input.columns) await acceptCell(ctx, column.sealed);
            for (const event of input.events ?? []) {
                if (event.kind !== 'projects.created') {
                    throw new FeatureError('validation', 'Ce geste n’inscrit pas ce fait dans l’histoire du projet.');
                }
                await acceptCell(ctx, event.sealed);
            }
            const row = await ctx.repo.projects.create({ ...base, content });
            for (const column of input.columns) {
                await ctx.repo.board.createColumn({
                    projectId: row.id,
                    workspaceId: ctx.workspaceId,
                    content: column.sealed,
                    countsAsDone: column.countsAsDone,
                    wipLimit: column.wipLimit
                });
            }
            await recordSealedEvents(ctx, row, input.events ?? []);
            audit(row.id);
            return { project: toSealedProject(row) };
        }

        const cipher = ctx.cipher();
        const payload = toPayload(input.project, '');
        const row = await ctx.repo.projects.create({ ...base, content: await encryptProject(cipher, payload) });
        for (const column of PROJECT_DEFAULT_COLUMNS) {
            await ctx.repo.board.createColumn({
                projectId: row.id,
                workspaceId: ctx.workspaceId,
                content: await encryptColumn(cipher, { name: column.name }),
                countsAsDone: column.countsAsDone
            });
        }

        await recordEvent(ctx, row, projectEventText.created(payload.title));
        audit(row.id);
        return { project: toProject(row, payload, false) };
    }
});

export const projectUpdateFeature = defineSdkFeature({
    ...projectUpdate,
    mutates: true,
    access: { ...MANAGE, item: 'projectId' },
    handler: async (ctx: Ctx, input) => {
        const existing = await loadProject(ctx, input.projectId, 'write');
        await assertProjectUnlocked(ctx, existing);
        const draft = input.project;
        assertForm(ctx, existing, 'sealed' in draft);
        const events = await acceptEvents(ctx, existing, input.events, ['projects.renamed', 'projects.status']);
        const columns = {
            status: draft.status,
            showOverview: draft.showOverview,
            showTimeline: draft.showTimeline,
            startDate: draft.startDate,
            dueDate: draft.dueDate
        };

        if ('sealed' in draft) {
            // Le navigateur a rescellé le profil entier, version comprise : c'est
            // lui qui la tenait.
            const row = await ctx.repo.projects.update(input.projectId, existing.workspace_id, {
                ...columns,
                content: await acceptCell(ctx, draft.sealed)
            });
            if (!row) throw new FeatureError('not_found', 'Projet introuvable');
            await recordSealedEvents(ctx, row, events);
            return { project: toSealedProject(row) };
        }

        // Le profil se réécrit d'où l'on est, mais chez lui : codec et ligne du
        // domicile.
        const cipher = await projectCipher(ctx, existing);
        // La version n'est pas dans le brouillon : on relit celle en place pour
        // qu'une édition du profil n'écrase jamais une valeur synchronisée.
        const previous = await decryptProject(cipher, existing.content);
        if (!previous) throw new FeatureError('internal', 'Le corps du projet est illisible');

        const payload = toPayload(draft, previous.version);
        const row = await ctx.repo.projects.update(input.projectId, existing.workspace_id, {
            ...columns,
            content: await encryptProject(cipher, payload)
        });
        if (!row) throw new FeatureError('not_found', 'Projet introuvable');

        // Seuls les changements qu'on cherche des mois plus tard entrent dans la
        // frise : un renommage ou un statut, pas une retouche de description.
        if (previous.title !== payload.title) {
            await recordEvent(ctx, row, projectEventText.renamed(previous.title, payload.title));
        }
        if (existing.status !== draft.status) {
            await recordEvent(ctx, row, projectEventText.status(existing.status, draft.status));
        }
        return { project: toProject(row, payload, isForeign(ctx, row)) };
    }
});

export const projectSetStatusFeature = defineSdkFeature({
    ...projectSetStatus,
    mutates: true,
    access: { ...MANAGE, item: 'projectId' },
    handler: async (ctx: Ctx, input) => {
        const existing = await loadProject(ctx, input.projectId, 'write');
        await assertProjectUnlocked(ctx, existing);
        const events = await acceptEvents(ctx, existing, input.events, ['projects.status']);
        const row = await ctx.repo.projects.setStatus(input.projectId, existing.workspace_id, input.status);
        if (!row) throw new FeatureError('not_found', 'Projet introuvable');
        if (existing.status !== input.status) {
            await recordEvent(ctx, row, projectEventText.status(existing.status, input.status));
            await recordSealedEvents(ctx, row, events);
        }
        return { project: await readProject(ctx, row) };
    }
});

export const projectSetVersionFeature = defineSdkFeature({
    ...projectSetVersion,
    mutates: true,
    access: { ...MANAGE, item: 'projectId' },
    handler: async (ctx: Ctx, input) => {
        const existing = await loadProject(ctx, input.projectId, 'write');
        await assertProjectUnlocked(ctx, existing);

        if (input.source === 'github_release') {
            // Suivre les releases référence un dépôt de l'espace d'origine, que la
            // fenêtre ne voit pas ; une version manuelle se pose d'où l'on est.
            assertAtHome(ctx, existing, 'le suivi des releases');
            // Le service de fond du module Git lit sans session : il n'atteindra
            // jamais l'étage de session. Refus explicite plutôt qu'un réglage sans effet.
            if (existing.security_tier === 'guarded') {
                throw new FeatureError(
                    'validation',
                    'Un projet confidentiel ne peut pas suivre les releases : sa synchronisation automatique est impossible.'
                );
            }
        }

        const events = await acceptEvents(ctx, existing, input.events, ['projects.version']);
        const columns = {
            status: existing.status,
            showOverview: existing.show_overview === 1,
            showTimeline: existing.show_timeline === 1,
            startDate: existing.start_date,
            dueDate: existing.due_date
        };

        if (isSealed(ctx, existing)) {
            // La version vit dans le profil scellé : le navigateur le rescelle
            // en entier avec la version neuve.
            if (input.sealed === undefined) assertForm(ctx, existing, false);
            const row = await ctx.repo.projects.update(input.projectId, existing.workspace_id, {
                ...columns,
                content: await acceptCell(ctx, input.sealed ?? '')
            });
            if (!row) throw new FeatureError('not_found', 'Projet introuvable');
            await recordSealedEvents(ctx, row, events);
            return { project: toSealedProject(row) };
        }
        if (input.sealed !== undefined) assertForm(ctx, existing, true);

        const cipher = await projectCipher(ctx, existing);
        const previous = await decryptProject(cipher, existing.content);
        if (!previous) throw new FeatureError('internal', 'Le corps du projet est illisible');

        // En `github_release` le numéro appartient au module Git (`applyVersion`) :
        // on garde celui en place et on ignore ce que demande le client.
        const version = input.source === 'github_release' ? previous.version : input.version;
        const payload: StoredProject = { ...previous, version };

        const updated = await ctx.repo.projects.update(input.projectId, existing.workspace_id, {
            ...columns,
            content: await encryptProject(cipher, payload)
        });
        if (!updated) throw new FeatureError('not_found', 'Projet introuvable');
        const row = await ctx.repo.projects.setVersionSource(input.projectId, existing.workspace_id, input.source);
        if (!row) throw new FeatureError('not_found', 'Projet introuvable');
        if (previous.version !== version) {
            await recordEvent(ctx, row, projectEventText.version(previous.version, version));
        }
        return { project: toProject(row, payload, isForeign(ctx, row)) };
    }
});

export const projectArchiveFeature = defineSdkFeature({
    ...projectArchive,
    mutates: true,
    access: { ...MANAGE, item: 'projectId' },
    handler: async (ctx: Ctx, input) => {
        const existing = await loadProject(ctx, input.projectId, 'write');
        await assertProjectUnlocked(ctx, existing);
        const events = await acceptEvents(ctx, existing, input.events, ['projects.archived']);
        // Chez lui, même depuis une fenêtre : le projet quitte toutes ses fenêtres
        // à la fois.
        const ok = await ctx.repo.projects.archive(
            input.projectId,
            existing.workspace_id,
            Math.floor(Date.now() / 1000)
        );
        if (!ok) throw new FeatureError('not_found', 'Projet introuvable');
        await recordEvent(ctx, existing, projectEventText.archived());
        await recordSealedEvents(ctx, existing, events);
        ctx.audit({
            action: 'projects.archive',
            description: 'Projet archivé',
            metadata: { projectId: input.projectId }
        });
        return { projectId: input.projectId };
    }
});

export const projectRestoreFeature = defineSdkFeature({
    ...projectRestore,
    mutates: true,
    access: { ...MANAGE, item: 'projectId' },
    handler: async (ctx: Ctx, input) => {
        const existing = await loadProject(ctx, input.projectId, 'write');
        await assertProjectUnlocked(ctx, existing);
        const events = await acceptEvents(ctx, existing, input.events, ['projects.restored']);
        const ok = await ctx.repo.projects.restore(input.projectId, existing.workspace_id);
        if (!ok) throw new FeatureError('not_found', 'Projet introuvable');
        await recordEvent(ctx, existing, projectEventText.restored());
        await recordSealedEvents(ctx, existing, events);
        return { projectId: input.projectId };
    }
});

export const projectReorderFeature = defineSdkFeature({
    ...projectReorder,
    mutates: true,
    access: MANAGE,
    handler: async (ctx: Ctx, input) => {
        // Un projet projeté se classe chez lui. Refus franc plutôt qu'abandon
        // silencieux : le client ne le propose pas au glisser, un appel qui l'inclut
        // est une erreur qu'il vaut mieux voir.
        const [scope, hidden] = await Promise.all([ctx.sharing.scope(), ctx.items.restrictions()]);
        if (input.projectIds.some((id) => scope.foreignIds.has(String(id)))) {
            throw new FeatureError(
                'validation',
                'Un projet partagé depuis un autre espace se classe chez lui, pas ici.'
            );
        }
        // Un projet que ce rôle ne peut pas écrire est laissé de côté en silence :
        // c'est le portefeuille d'ici qu'on range, avec ce qu'on y voit.
        const projectIds = input.projectIds.filter((id) => !hidden.has(String(id)));
        // Ne touche jamais au corps chiffré : fonctionne sur des projets masqués.
        await ctx.repo.projects.reorder(ctx.workspaceId, projectIds);
        return { projectIds };
    }
});

export const projectPortfolioFeatures = [
    projectListFeature,
    projectCountFeature,
    projectGetFeature,
    projectAddFeature,
    projectUpdateFeature,
    projectSetStatusFeature,
    projectSetVersionFeature,
    projectArchiveFeature,
    projectRestoreFeature,
    projectReorderFeature
];
