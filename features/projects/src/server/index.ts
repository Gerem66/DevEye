import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PROJECTS_USAGE_PROVIDER } from '@deveye/types/sdk';
import type { FeatureServer } from '@deveye/types/sdk/server';

import { projectsAccountExport } from './accountExport';
import { projectsHandlers } from './handlers';
import { projectsCopy } from './copy';
import { createDomainHooks } from './domains';
import { projectsE2e } from './e2e';
import { projectsMove } from './move';
import { setPublicPages } from './publication';
import { createPublicPages } from './publicPage/routes';
import { createRepo, type ProjectsRepo } from './repo';
import { tryDecryptProject } from './_shared';
import { createProjectsUsageProvider } from './usageProvider';
import { PROJECT_CELL } from '../contracts/domain';

/** Les lignes de l'arbre d'un projet confidentiel : seules celles-là sont des cellules du navigateur. */
const OF_SEALED_PROJECT = "project_id IN (SELECT id FROM projects WHERE security_tier = 'guarded')";

/**
 * Ce que le navigateur scelle d'un projet confidentiel, colonne par colonne. Les
 * mêmes colonnes portent, pour un projet ouvert, un contenu sous la clé de
 * l'espace. Les indicateurs du tableau de bord n'y sont pas : un projet
 * confidentiel n'en porte aucun.
 */
const PROJECT_CLIENT_CELLS = [
    { table: 'projects', label: PROJECT_CELL.project, where: "security_tier = 'guarded'" },
    { table: 'project_columns', label: PROJECT_CELL.column, where: OF_SEALED_PROJECT },
    { table: 'project_cards', label: PROJECT_CELL.card, where: OF_SEALED_PROJECT },
    { table: 'project_milestones', label: PROJECT_CELL.milestone, where: OF_SEALED_PROJECT },
    { table: 'project_messages', label: PROJECT_CELL.message, where: OF_SEALED_PROJECT },
    { table: 'project_events', label: PROJECT_CELL.event, where: OF_SEALED_PROJECT }
].map((cell) => ({ ...cell, column: 'content', key: ['id'] as [string], from: 'session' as const }));

/**
 * L'entrée serveur du module. `createService` ne fait tourner aucune boucle : rien
 * de Projets ne travaille en fond. Il publie le contrat que les modules qu'un
 * projet relie lisent par `providers.get` (`PROJECTS_USAGE_PROVIDER` : les projets
 * qui relient un élément, la frise où inscrire un déploiement, la version qui suit
 * les releases d'un dépôt), et sert les tableaux publics. Dans l'autre sens,
 * Projets consomme leurs contrats d'éléments (`*_ITEMS_PROVIDER`) : `exists` avant
 * de poser une liaison, `labelOf` pour nommer celles qui existent.
 *
 * `items` est ce que le partage sait des projets sans ouvrir la feature
 * (`Docs/SHARING.md`) ; `shareTier: 'perItem'` l'exige, le boot refuse un module qui
 * déclare sans l'offrir.
 *
 * Les treize tables du module datent du socle et l'allowlist de
 * `deveye-feature.json` les dispense du préfixe `ft_projects_`. `uninstall.sql`
 * ne détruit que ce que le module possède vraiment, ses tables `ft_projects_*` :
 * le SQL de démontage ne peut pas toucher aux tables historiques.
 */
export const serverEntry: FeatureServer<ProjectsRepo> = {
    createRepo,
    features: projectsHandlers,
    migrationsDir: path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations'),
    domains: createDomainHooks(),
    quotas: { pages: { list: (repo, owned) => repo.publication.listStock(owned) } },
    createService(deps) {
        const pages = createPublicPages(deps);
        return {
            start() {
                setPublicPages(pages);
            },
            stop() {
                setPublicPages(null);
            },
            providers: { [PROJECTS_USAGE_PROVIDER]: createProjectsUsageProvider(deps) },
            publicRoutes: (app) => pages.routes(app),
            domainRoot: (req, reply, domain) => pages.root(req, reply, domain)
        };
    },
    items: {
        homeOf: async (repo, itemId, workspaceId) =>
            (await repo.projects.findVisible(Number(itemId), workspaceId))?.workspace_id ?? null,
        // Le titre vit dans le contenu chiffré : un projet confidentiel, que seul
        // le navigateur ouvre, un contenu illisible ou un projet disparu valent `null`.
        labelOf: async (repo, cipher, itemId, workspaceId) => {
            const row = await repo.projects.findById(Number(itemId), workspaceId);
            if (!row || row.security_tier !== 'open') return null;
            const payload = await tryDecryptProject(cipher, row.content);
            if (!payload) return null;
            return payload.title.length > 0 ? payload.title : 'Sans titre';
        },
        // Seul un projet ouvert se lit sous une clé que le serveur tient seul, donc
        // depuis un autre espace : projeter un projet confidentiel ouvrirait une
        // fenêtre sur rien, et `share.set` refuse en le disant.
        shareable: async (repo, itemId, workspaceId) =>
            (await repo.projects.findById(Number(itemId), workspaceId))?.security_tier === 'open',
        move: projectsMove,
        copy: projectsCopy
    },
    accountExport: projectsAccountExport,
    clientTier: { cells: PROJECT_CLIENT_CELLS },
    e2e: projectsE2e
};
