import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OpenPopup } from 'deveye-sdk-client';
import { fakeServer, Refusal } from 'deveye-sdk-client/testing';

import type { MailFolder, MailRule } from '../contracts/domain';
import { manifest } from '../manifest';
import { RULE_POPUP, RulePopup, type RulePopupInput, type RulePopupResult } from './RulePopup';

/**
 * Le formulaire d'une règle enregistre lui-même : ces tests regardent ce
 * qu'il annonce avant d'agir, ce qu'il envoie, et ce qu'il rend à l'hôte.
 */

const server = fakeServer();

function folder(id: number, name: string): MailFolder {
    return {
        id,
        accountId: 1,
        parentId: null,
        name,
        specialUse: id === 1 ? 'inbox' : 'other',
        sortOrder: id,
        unreadCount: 0,
        totalCount: 0
    };
}

const FOLDERS = [folder(1, 'Réception'), folder(2, 'Clients')];

const RULE: MailRule = {
    id: 7,
    accountId: 1,
    folderId: 2,
    query: 'de:dupont',
    markRead: false,
    enabled: true,
    created: 1
};

/** Une règle neuve, partie de la recherche `de:dupont` qui a trouvé douze messages en réception. */
const FROM_SEARCH: RulePopupInput = {
    accountId: 1,
    folders: FOLDERS,
    rule: null,
    query: 'de:dupont',
    targetId: null,
    source: { folderId: 1, found: { count: 12, truncated: false } }
};

const EDITING: RulePopupInput = { accountId: 1, folders: FOLDERS, rule: RULE, query: '', targetId: null, source: null };

/** Ce que le formulaire rend à sa fermeture. */
async function open(input: RulePopupInput): Promise<RulePopupResult> {
    await server.connect();
    render(<RulePopup />);
    return OpenPopup<RulePopupResult>(RULE_POPUP, input);
}

async function pickFolder(user: ReturnType<typeof userEvent.setup>, name: string): Promise<void> {
    await user.click(screen.getByRole('button', { name: /^Dossier/ }));
    await user.click(screen.getByRole('option', { name }));
}

const effect = (): string => screen.getByRole('status').textContent ?? '';
const button = (name: string): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name });

test('une recherche devient une règle : le formulaire annonce ce qui part, puis l’enregistre', async () => {
    const mail = server.feature(manifest);
    mail.on('mail.ruleCreate', (input) => ({ rule: { ...RULE, ...input } }));
    const result = open(FROM_SEARCH);
    const user = userEvent.setup();

    assert.ok(await screen.findByText('Nouvelle règle'));
    assert.equal(screen.getByRole<HTMLInputElement>('textbox', { name: 'Messages concernés' }).value, 'de:dupont');
    assert.equal(effect(), 'Choisissez le dossier où ranger les messages qui correspondent.');
    assert.ok(button('Créer la règle').disabled);

    await user.click(screen.getByRole('button', { name: /^Dossier/ }));
    // Une règle range hors de la boîte de réception : elle n'est pas une destination.
    assert.ok(!screen.queryByRole('option', { name: 'Réception' }));
    await user.click(screen.getByRole('option', { name: 'Clients' }));
    assert.equal(
        effect(),
        'Les 12 messages trouvés dans « Réception » partent tout de suite dans « Clients », puis chaque nouveau message de la boîte de réception qui correspond.'
    );

    await user.click(button('Créer la règle'));
    assert.deepEqual(mail.calls('mail.ruleCreate'), [
        { accountId: 1, folderId: 2, query: 'de:dupont', markRead: false }
    ]);
    // Créer une règle range toujours ce qui est déjà là.
    assert.deepEqual(await result, { kind: 'saved', rule: RULE, apply: true });
});

test('une recherche récrite n’annonce plus le compte de l’ancienne, et illisible elle ne s’enregistre pas', async () => {
    void open({ ...FROM_SEARCH, targetId: 2 });
    const user = userEvent.setup();
    const field = await screen.findByRole('textbox', { name: 'Messages concernés' });

    // La barre de filtres écrit dans ce champ comme dans celui de la recherche.
    await user.click(screen.getByRole('button', { name: 'Non lu' }));
    assert.equal((field as HTMLInputElement).value, 'de:dupont est:nonlu');
    assert.equal(
        effect(),
        'Les messages de « Réception » qui correspondent partent tout de suite dans « Clients », puis chaque nouveau message de la boîte de réception qui correspond.'
    );
    assert.ok(!button('Créer la règle').disabled);

    await user.type(field, ' avant:hier');
    assert.ok(screen.getByRole('alert').textContent);
    assert.ok(button('Créer la règle').disabled);
});

test('un nouveau dossier est créé avant la règle, et un refus garde le formulaire sans le recréer', async () => {
    const mail = server.feature(manifest);
    mail.on('mail.folderCreate', (input) => ({ folder: { ...folder(9, input.name), accountId: input.accountId } }));
    let refuse = true;
    mail.on('mail.ruleCreate', (input) => {
        if (refuse) throw new Refusal('validation', 'Cette boîte a déjà 100 règles.');
        return { rule: { ...RULE, ...input } };
    });
    const result = open(FROM_SEARCH);
    const user = userEvent.setup();
    await screen.findByText('Nouvelle règle');

    await pickFolder(user, 'Nouveau dossier…');
    assert.ok(button('Créer la règle').disabled);
    await user.type(screen.getByRole('textbox', { name: 'Nom du nouveau dossier' }), 'Devis');
    await user.click(screen.getByRole('checkbox', { name: 'Marquer comme lu' }));
    assert.equal(
        effect(),
        'Les 12 messages trouvés dans « Réception » partent tout de suite dans « Devis », puis chaque nouveau message de la boîte de réception qui correspond. Tous y arrivent marqués comme lus.'
    );

    await user.click(button('Créer la règle'));
    assert.ok(await screen.findByText(/Cette boîte a déjà 100 règles/));
    // Le dossier existe désormais : il est choisi, plus à créer.
    assert.ok(!screen.queryByRole('textbox', { name: 'Nom du nouveau dossier' }));

    refuse = false;
    await user.click(button('Créer la règle'));
    const saved = await result;
    assert.deepEqual(mail.calls('mail.folderCreate'), [{ accountId: 1, parentId: null, name: 'Devis' }]);
    assert.deepEqual(mail.calls('mail.ruleCreate').at(-1), {
        accountId: 1,
        folderId: 9,
        query: 'de:dupont',
        markRead: true
    });
    assert.deepEqual(saved, { kind: 'saved', rule: { ...RULE, folderId: 9, markRead: true }, apply: true });
});

test('modifier : la pause s’enregistre sans rien ranger', async () => {
    const mail = server.feature(manifest);
    mail.on('mail.ruleUpdate', ({ ruleId, ...fields }) => ({ rule: { ...RULE, id: ruleId, ...fields } }));
    const result = open(EDITING);
    const user = userEvent.setup();

    assert.ok(await screen.findByText('Modifier la règle'));
    assert.equal(
        effect(),
        'Chaque nouveau message de la boîte de réception qui correspond est rangé dans « Clients ».'
    );
    await user.click(screen.getByRole('switch', { name: /^Active/ }));
    assert.equal(effect(), 'Cette règle est en pause : elle ne range rien.');

    await user.click(button('Enregistrer'));
    assert.deepEqual(mail.calls('mail.ruleUpdate'), [
        { ruleId: 7, folderId: 2, query: 'de:dupont', markRead: false, enabled: false }
    ]);
    assert.deepEqual(await result, { kind: 'saved', rule: { ...RULE, enabled: false }, apply: false });
});

test('modifier : « Appliquer maintenant » enregistre, puis demande le rangement', async () => {
    const mail = server.feature(manifest);
    mail.on('mail.ruleUpdate', ({ ruleId, ...fields }) => ({ rule: { ...RULE, id: ruleId, ...fields } }));
    const result = open(EDITING);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Appliquer maintenant' }));
    assert.equal(mail.calls('mail.ruleUpdate').length, 1);
    assert.deepEqual(await result, { kind: 'saved', rule: RULE, apply: true });
});

test('modifier : supprimer retire la règle', async () => {
    const mail = server.feature(manifest);
    mail.on('mail.ruleDelete', ({ ruleId }) => ({ id: ruleId }));
    const result = open(EDITING);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Supprimer' }));
    assert.deepEqual(mail.calls('mail.ruleDelete'), [{ ruleId: 7 }]);
    assert.deepEqual(await result, { kind: 'deleted', ruleId: 7 });
});

test('une règle dont le dossier a disparu en demande un autre', async () => {
    void open({ ...EDITING, rule: { ...RULE, folderId: null } });
    assert.ok(await screen.findByText('Modifier la règle'));
    assert.equal(effect(), 'Cette règle n’a plus de dossier : choisissez-en un pour qu’elle range à nouveau.');
    assert.ok(button('Enregistrer').disabled);
    assert.ok(button('Appliquer maintenant').disabled);
});

test('annuler ne rend rien', async () => {
    const result = open(FROM_SEARCH);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Annuler' }));
    assert.equal(await result, null);
});
