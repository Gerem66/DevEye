import { projectEventList } from '../contracts/commands';
import { parseStoredEvent, PROJECT_EVENT_PAGE_SIZE, projectEventSchema } from '../contracts/domain';
import type { ProjectEvent, ProjectEventRow, StoredEvent } from '../contracts/domain';
import { defineSdkFeature, type SdkCipher } from '@deveye/types/sdk/server';

import { assertProjectUnlocked, cellOf, HISTORY, isSealed, loadProject, projectCipher, type Ctx } from './_shared';

/**
 * La frise verticale d'un projet, en lecture seule : les événements sont posés par
 * les mutations elles-mêmes (`recordEvent`) et par les autres modules à travers
 * `PROJECTS_USAGE_PROVIDER.recordEvent`, au moment où le fait se produit, ce qui
 * interdit de réécrire une histoire après coup. Ceux d'un projet confidentiel
 * sont des cellules que le navigateur a scellées avec le geste qui les cause.
 */

const EMPTY_EVENT: StoredEvent = { label: '', from: null, to: null };

/** Ne lève jamais : un événement illisible reste sur la frise, sans son libellé. */
async function decryptEvent(cipher: SdkCipher, content: string): Promise<StoredEvent> {
    const plain = await cipher.tryDecrypt(content);
    return plain === null ? EMPTY_EVENT : parseStoredEvent(plain);
}

/** `sealed` : la cellule d'un fait d'un projet confidentiel, dont le libellé part vide. */
function toEvent(row: ProjectEventRow, payload: StoredEvent, sealed?: string | null): ProjectEvent {
    return projectEventSchema.parse({
        ...(sealed === undefined ? {} : { sealed }),
        id: row.id,
        projectId: row.project_id,
        actorUserId: row.actor_user_id,
        kind: row.kind,
        refType: row.ref_type,
        refId: row.ref_id,
        label: payload.label,
        from: payload.from,
        to: payload.to,
        created: row.created
    });
}

export const projectEventListFeature = defineSdkFeature({
    ...projectEventList,
    access: HISTORY,
    handler: async (ctx: Ctx, input) => {
        const project = await loadProject(ctx, input.projectId);
        await assertProjectUnlocked(ctx, project);

        const limit = input.limit ?? PROJECT_EVENT_PAGE_SIZE;
        // Une ligne de plus que demandé : sa présence dit qu'il reste de la
        // frise en dessous, sans second COUNT.
        const rows = await ctx.repo.history.listByProject(
            input.projectId,
            project.workspace_id,
            input.before ?? null,
            limit + 1
        );
        const hasMore = rows.length > limit;
        const page = hasMore ? rows.slice(0, limit) : rows;

        const cipher = isSealed(ctx, project) ? null : await projectCipher(ctx, project);
        const events = await Promise.all(
            page.map(async (row) =>
                cipher
                    ? toEvent(row, await decryptEvent(cipher, row.content))
                    : toEvent(row, EMPTY_EVENT, cellOf(row.content))
            )
        );
        return { events, hasMore };
    }
});

export const projectHistoryFeatures = [projectEventListFeature];
