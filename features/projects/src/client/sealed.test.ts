import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
    PROJECT_CELL,
    projectEventText,
    type Project,
    type ProjectCard,
    type ProjectCardDraft,
    type ProjectSummary
} from '../contracts/domain';
import {
    hasWaiting,
    isSealed,
    openCard,
    openEvent,
    openProject,
    openSummaries,
    sealCardDraft,
    sealColumnDraft,
    sealEvents,
    sealMilestoneDraft,
    sealProjectDraft,
    whySealed
} from './sealed';

/** Un chiffre de papier : la cellule porte son nom et son texte. */
const cipher = {
    seal: async (plain: string, label: string) => `${label}|${plain}`,
    tryOpen: async (blob: string, label: string) => (blob.startsWith(`${label}|`) ? blob.slice(label.length + 1) : null)
};
const paper = (label: string, value: unknown): string => `${label}|${JSON.stringify(value)}`;

const PROFILE = { title: 'Secret', icon: '', description: 'd', tags: [], version: '1.0.0', timelineZoom: 'month' };
const DRAFT = {
    title: 'Secret',
    icon: '',
    description: 'd',
    tags: [],
    status: 'active' as const,
    showOverview: false,
    showTimeline: true,
    timelineZoom: 'month' as const,
    startDate: null,
    dueDate: 5
};

const project = (sealed?: string | null): Project =>
    ({
        id: 2,
        title: '',
        icon: '',
        description: '',
        tags: [],
        version: '',
        timelineZoom: 'week',
        securityTier: sealed === undefined ? 'open' : 'guarded',
        ...(sealed === undefined ? {} : { sealed })
    }) as unknown as Project;
const summary = (p: Project, masked = false): ProjectSummary =>
    ({
        project: p,
        masked,
        foreign: false,
        cardTotal: 0,
        cardDone: 0,
        cardOverdue: 0,
        nextDueDate: null,
        unread: 0
    }) as ProjectSummary;

const card = (sealed?: string): ProjectCard =>
    ({
        id: 7,
        title: '',
        description: '',
        checklist: [],
        ...(sealed === undefined ? {} : { sealed })
    }) as unknown as ProjectCard;

describe('un projet confidentiel dans le navigateur', () => {
    it('remplit un projet depuis sa cellule, qui disparaît une fois ouverte', async () => {
        const opened = await openProject(cipher, project(paper(PROJECT_CELL.project, PROFILE)));
        assert.deepEqual(
            [opened.title, opened.version, opened.timelineZoom, isSealed(opened)],
            ['Secret', '1.0.0', 'month', false]
        );
        // Un projet ouvert n'a pas de cellule : il traverse tel quel, sans rien demander.
        const open = project();
        assert.equal(await openProject(null, open), open);
    });

    it('laisse vide et scellé ce qui ne s’ouvre pas : pas de clés, une autre cellule, une cellule absente', async () => {
        const sealed = project(paper(PROJECT_CELL.project, PROFILE));
        assert.equal(isSealed(await openProject(null, sealed)), true);
        assert.equal(isSealed(await openProject(cipher, project(paper('autre', PROFILE)))), true);
        assert.equal(isSealed(await openProject(cipher, project(`${PROJECT_CELL.project}|pas du JSON`))), true);
        const waiting = await openProject(cipher, project(null));
        assert.deepEqual([isSealed(waiting), waiting.title], [true, '']);
        assert.match(whySealed(waiting), /attend encore d’être chiffré/);
        assert.match(whySealed(sealed), /ne s’ouvre pas avec les clés de ce navigateur/);
    });

    it('masque au portefeuille un projet resté scellé, et sait qu’il en attend un', async () => {
        const ok = summary(project(paper(PROJECT_CELL.project, PROFILE)));
        const waiting = summary(project(null));
        const locked = summary(project(), true);
        const shown = await openSummaries(cipher, [ok, waiting, locked, summary(project())]);
        assert.deepEqual(
            shown.map((s) => [s.project.title, s.masked]),
            [
                ['Secret', false],
                ['', true],
                ['', true],
                ['', false]
            ]
        );
        assert.deepEqual((await openSummaries(null, [ok]))[0].masked, true);
        assert.equal(hasWaiting([ok, waiting]), true);
        assert.equal(hasWaiting([ok, locked]), false);
    });

    it('scelle un profil entier, version comprise, et garde en clair ce que le serveur range', async () => {
        const sealed = await sealProjectDraft(cipher, DRAFT, '2.0.0');
        const { sealed: cell, ...clear } = sealed;
        assert.deepEqual(JSON.parse(cell.slice(PROJECT_CELL.project.length + 1)), {
            title: 'Secret',
            icon: '',
            description: 'd',
            tags: [],
            version: '2.0.0',
            timelineZoom: 'month'
        });
        assert.deepEqual(clear, {
            status: 'active',
            showOverview: false,
            showTimeline: true,
            startDate: null,
            dueDate: 5
        });
    });

    it('horodate les sous-tâches d’une carte et compte les obligatoires ouvertes, comme le serveur le fait ailleurs', async () => {
        const item = (id: string, done: boolean, required: boolean) => ({
            id,
            label: id,
            done,
            assigneeUserId: null,
            required,
            createdAt: null,
            doneAt: null,
            doneBy: null
        });
        const draft: ProjectCardDraft = {
            title: 'Relire',
            description: '',
            checklist: [item('a', true, true), item('b', false, true), item('c', false, false)],
            priority: 'high',
            assigneeUserId: 4,
            startDate: null,
            dueDate: null,
            estimateMinutes: 30
        };
        const saved = [{ ...item('a', true, true), createdAt: 10, doneAt: 20, doneBy: 9 }];
        const { draft: sealed, stored } = await sealCardDraft(cipher, draft, saved, 4, 100);
        // Déjà cochée : son horodatage reste. Neuve : créée maintenant.
        assert.deepEqual(
            stored.checklist.map((i) => [i.id, i.createdAt, i.doneAt, i.doneBy]),
            [
                ['a', 10, 20, 9],
                ['b', 100, null, null],
                ['c', 100, null, null]
            ]
        );
        assert.deepEqual(
            [sealed.requiredOpenCount, sealed.priority, sealed.assigneeUserId, sealed.estimateMinutes],
            [1, 'high', 4, 30]
        );
        const opened = await openCard(cipher, card(sealed.sealed));
        assert.deepEqual([opened.title, opened.checklist.length, isSealed(opened)], ['Relire', 3, false]);
    });

    it('scelle une colonne, un jalon et les faits d’un geste sous leur nom', async () => {
        const column = await sealColumnDraft(cipher, { name: 'À faire', countsAsDone: false, wipLimit: 3 });
        assert.deepEqual(column, {
            sealed: paper(PROJECT_CELL.column, { name: 'À faire' }),
            countsAsDone: false,
            wipLimit: 3
        });
        const milestone = await sealMilestoneDraft(cipher, { name: 'V1', description: '', color: 'red', dueDate: 9 });
        assert.deepEqual(milestone, {
            sealed: paper(PROJECT_CELL.milestone, { name: 'V1', description: '', color: 'red' }),
            dueDate: 9
        });
        const [renamed] = await sealEvents(cipher, [projectEventText.renamed('Avant', 'Après')]);
        assert.equal(renamed.kind, 'projects.renamed');
        const event = await openEvent(cipher, { label: '', from: null, to: null, sealed: renamed.sealed } as never);
        assert.deepEqual([event.label, event.from, event.to], ['Projet renommé', 'Avant', 'Après']);
    });
});
