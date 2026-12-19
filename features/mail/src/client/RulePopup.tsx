import { useState } from 'react';

import {
    Button,
    Checkbox,
    ClosePopup,
    DialogCancelButton,
    ErrorNote,
    Popup,
    Switch,
    TextInput,
    withSecrecy,
    type ErrorNoteInput
} from 'deveye-sdk-client';

import FolderSelect, { isFolderChoiceReady, type FolderChoice } from './FolderSelect';
import SearchToolbar from './SearchToolbar';
import { api, errorNote } from './api';
import { folderPathLabel } from './folderTree';
import { useQueryCaret } from './queryCaret';
import { isRuleQueryReady, ruleEffect, ruleQueryIssue } from './rules';
import { openSearchHelp } from './searchHelp';
import styles from './style.module.css';

import { MAIL_SEARCH_QUERY_MAX_LENGTH, type MailFolder, type MailRule } from '../contracts/domain';

export const RULE_POPUP = 'popup-mail-rule';

export interface RulePopupInput {
    accountId: number;
    folders: MailFolder[];
    /** La règle à modifier ; `null` pour en créer une, que les champs suivants préparent. */
    rule: MailRule | null;
    /** La recherche d'où part une règle neuve ; vide, elle s'écrit ici. */
    query: string;
    /** Le dossier d'arrivée proposé d'office à une règle neuve. */
    targetId: number | null;
    /**
     * Le dossier dont les messages partent dès la création, et ce que la
     * recherche y a trouvé pour `query` (`null` : elle n'a pas tourné).
     */
    source: { folderId: number; found: { count: number; truncated: boolean } | null } | null;
}

/**
 * La règle enregistrée, et si l'hôte doit ranger tout de suite ce qui lui
 * correspond ; la règle supprimée ; `null` sur annulation.
 */
export type RulePopupResult =
    { kind: 'saved'; rule: MailRule; apply: boolean } | { kind: 'deleted'; ruleId: number } | null;

const DEFAULT_INPUT: RulePopupInput = {
    accountId: 0,
    folders: [],
    rule: null,
    query: '',
    targetId: null,
    source: null
};

/**
 * Une règle de tri : une recherche, un dossier d'arrivée. Le formulaire
 * enregistre lui-même, pour qu'un refus du serveur se lise ici sans rien
 * perdre de ce qui a été saisi.
 */
export function RulePopup() {
    const [data, setData] = useState<RulePopupInput>(DEFAULT_INPUT);
    /** Les dossiers de la boîte, plus celui que ce formulaire vient de créer. */
    const [folders, setFolders] = useState<MailFolder[]>([]);
    const [query, setQuery] = useState('');
    const [choice, setChoice] = useState<FolderChoice>(null);
    const [markRead, setMarkRead] = useState(false);
    const [enabled, setEnabled] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<ErrorNoteInput | null>(null);
    const caret = useQueryCaret(query);

    const editing = data.rule !== null;
    const inboxId = folders.find((folder) => folder.specialUse === 'inbox')?.id ?? null;
    const ready = isRuleQueryReady(query) && isFolderChoiceReady(choice);

    function close(result: RulePopupResult): void {
        ClosePopup(RULE_POPUP, result);
    }

    function load(input: RulePopupInput): void {
        const targetId = input.rule ? input.rule.folderId : input.targetId;
        setData(input);
        setFolders(input.folders);
        setQuery(input.rule?.query ?? input.query);
        setChoice(
            targetId !== null && input.folders.some((folder) => folder.id === targetId)
                ? { kind: 'folder', folderId: targetId }
                : null
        );
        setMarkRead(input.rule?.markRead ?? false);
        setEnabled(input.rule?.enabled ?? true);
        setBusy(false);
        setError(null);
    }

    /** Le dossier d'arrivée d'abord, s'il est à créer, puis la règle. */
    async function persist(): Promise<MailRule | null> {
        if (!isFolderChoiceReady(choice) || !isRuleQueryReady(query)) return null;
        const text = query.trim();
        let folderId: number;
        if (choice.kind === 'folder') {
            folderId = choice.folderId;
        } else {
            const name = choice.name.trim();
            const { folder } = await withSecrecy(() =>
                api.send('mail.folderCreate', { accountId: data.accountId, parentId: null, name })
            );
            // Il existe désormais : un second essai le choisit au lieu de le recréer.
            setFolders((prev) => [...prev, folder]);
            setChoice({ kind: 'folder', folderId: folder.id });
            folderId = folder.id;
        }
        const ruleId = data.rule?.id;
        const { rule } = await withSecrecy(() =>
            ruleId === undefined
                ? api.send('mail.ruleCreate', { accountId: data.accountId, folderId, query: text, markRead })
                : api.send('mail.ruleUpdate', { ruleId, folderId, query: text, markRead, enabled })
        );
        return rule;
    }

    async function save(apply: boolean): Promise<void> {
        if (!ready || busy) return;
        setBusy(true);
        setError(null);
        try {
            const rule = await persist();
            if (rule) close({ kind: 'saved', rule, apply });
        } catch (e) {
            setError(errorNote(e, 'Cette règle n’a pas pu être enregistrée.'));
        } finally {
            setBusy(false);
        }
    }

    async function remove(): Promise<void> {
        const ruleId = data.rule?.id;
        if (ruleId === undefined || busy) return;
        setBusy(true);
        setError(null);
        try {
            await withSecrecy(() => api.send('mail.ruleDelete', { ruleId }));
            close({ kind: 'deleted', ruleId });
        } catch (e) {
            setError(errorNote(e, 'Cette règle n’a pas pu être supprimée.'));
        } finally {
            setBusy(false);
        }
    }

    const target =
        choice === null
            ? null
            : choice.kind === 'new'
              ? choice.name.trim() || null
              : folderPathLabel(folders, choice.folderId);
    const { source } = data;
    const sourceFolder = source ? (folders.find((folder) => folder.id === source.folderId) ?? null) : null;
    // Le compte de la recherche ne vaut que pour le texte qu'elle a cherché.
    const found = source?.found && query.trim() === data.query.trim() ? source.found : null;
    const leavesNow = sourceFolder !== null && !(choice?.kind === 'folder' && choice.folderId === sourceFolder.id);
    const effect = editing
        ? ruleEffect({ mode: 'edit', target, markRead, enabled })
        : ruleEffect({
              mode: 'create',
              target,
              markRead,
              existing: leavesNow
                  ? { folder: sourceFolder.name, count: found?.count ?? null, truncated: found?.truncated ?? false }
                  : null
          });

    return (
        <Popup<RulePopupInput | null>
            id={RULE_POPUP}
            title={editing ? 'Modifier la règle' : 'Nouvelle règle'}
            width={600}
            onInputChange={(input) => load(input ?? DEFAULT_INPUT)}
            onClosePopup={() => close(null)}
            onSubmit={() => void save(!editing)}
        >
            <ErrorNote note={error} />
            <div className={styles.ruleForm}>
                <label className={styles.sectionLabel} htmlFor='mail-rule-query'>
                    Messages concernés
                </label>
                <div className={styles.ruleQueryRow}>
                    <div className={styles.ruleQuery} ref={caret.ref}>
                        <TextInput
                            id='mail-rule-query'
                            placeholder='de:lettre objet:facture…'
                            maxLength={MAIL_SEARCH_QUERY_MAX_LENGTH}
                            error={ruleQueryIssue(query) ?? undefined}
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                        />
                    </div>
                    <button
                        type='button'
                        className={styles.iconBtn}
                        title='Ce qu’on peut écrire dans la recherche'
                        aria-label='Ce qu’on peut écrire dans la recherche'
                        onClick={openSearchHelp}
                    >
                        <span className='icon icon-info' />
                    </button>
                </div>
                <SearchToolbar
                    value={query}
                    onChange={(value, at) => {
                        caret.placeAfterWrite(at);
                        setQuery(value);
                    }}
                    caretAt={caret.caretAt}
                />

                <label className={styles.sectionLabel} htmlFor='mail-rule-folder'>
                    Ranger dans
                </label>
                <FolderSelect
                    id='mail-rule-folder'
                    folders={folders}
                    excludeIds={inboxId === null ? [] : [inboxId]}
                    value={choice}
                    onChange={setChoice}
                />

                <Checkbox checked={markRead} onChange={setMarkRead}>
                    Marquer comme lu
                </Checkbox>
                {editing && (
                    <Switch
                        checked={enabled}
                        onChange={setEnabled}
                        label='Active'
                        hint='En pause, la règle reste là et ne range rien.'
                    />
                )}

                <p className={styles.ruleEffect} role='status'>
                    {effect}
                </p>
            </div>

            <div className={styles.popupActions}>
                <div className={styles.popupActionsLeft}>
                    <DialogCancelButton>Annuler</DialogCancelButton>
                    {editing && (
                        <>
                            <Button
                                variant='secondary'
                                disabled={!ready || busy}
                                title='Enregistre la règle, puis range les messages de la boîte de réception qui correspondent'
                                onClick={() => void save(true)}
                            >
                                Appliquer maintenant
                            </Button>
                            <Button variant='danger' disabled={busy} onClick={() => void remove()}>
                                Supprimer
                            </Button>
                        </>
                    )}
                </div>
                <Button
                    icon={editing ? undefined : 'branch'}
                    disabled={!ready || busy}
                    onClick={() => void save(!editing)}
                >
                    {editing ? 'Enregistrer' : 'Créer la règle'}
                </Button>
            </div>
        </Popup>
    );
}

export default RulePopup;
