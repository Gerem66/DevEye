import { useRef, useState } from 'react';

import styles from './style.module.css';

import {
    Button,
    ClosePopup,
    DialogCancelButton,
    errorNote,
    ErrorNote,
    FeatureSettingsButton,
    openInfo,
    OpenPopup,
    Popup,
    Term,
    UnlockCancelledError,
    useActiveWorkspace,
    useSecrecy,
    type ErrorNoteInput
} from 'deveye-sdk-client';
import BlockEditor from './BlockEditor';
import { exportNotePdf } from './exportPdf';
import { NOTE_CONFIRM_POPUP, type ConfirmInput } from './ConfirmPopup';

import { NOTE_TITLE_MAX_LENGTH, type Note, type NoteBlock } from '../contracts/domain';

export const NOTE_EDITOR_POPUP = 'popup-note-editor';

export interface NoteDraft {
    title: string;
    folderId: number | null;
    blocks: NoteBlock[];
    /** Scellée par ce navigateur plutôt que chiffrée par le serveur sous la clé de l'espace. */
    private: boolean;
}

export type NoteEditorResult = 'saved' | 'delete' | null;

/**
 * `note` is the note to edit, or null to create. `folderId` files a *new* note
 * into the section whose "+" was clicked; it is ignored when editing.
 */
export interface NoteEditorInput {
    note: Note | null;
    folderId: number | null;
    /**
     * Enregistre le brouillon. L'éditeur ne se referme qu'une fois la note
     * enregistrée : un refus le laisse ouvert, le texte intact, et s'y affiche.
     */
    save: (draft: NoteDraft) => Promise<void>;
}

function emptyBlocks(): NoteBlock[] {
    return [{ type: 'text', text: '' }];
}

function formatStamp(time: number): string {
    return new Date(time * 1000).toLocaleDateString('fr-FR', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    });
}

function formatDate(time: number): string {
    return new Date(time * 1000).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
}

function normalizeBlocks(blocks: NoteBlock[]): NoteBlock[] {
    return blocks.filter((b) => b.type === 'divider' || b.text.trim() !== '');
}

const NEEDS_PASSWORD_ENCRYPTION = 'Activez d’abord le chiffrement par mot de passe, dans Sécurité.';

function showPrivateInfo(passwordEncryption: boolean) {
    void openInfo({
        title: 'Notes privées',
        body: (
            <>
                <p>
                    Une note ordinaire est chiffrée avec une clé que le serveur sait déballer seul : elle s’ouvre sans
                    aucune saisie. Une note <strong>privée</strong> est{' '}
                    <Term id='browserEncryption'>chiffrée dans votre navigateur</Term> : son titre comme son contenu
                    partent déjà chiffrés, et le serveur les range sans pouvoir les lire, même pendant que vous vous en
                    servez. Votre mot de passe l’ouvre.
                </p>
                {!passwordEncryption && (
                    <p>
                        Le chiffrement par mot de passe n’est pas activé sur votre compte : sans lui, une note privée
                        s’ouvrirait sans saisie, et le serveur garderait de quoi la lire. {NEEDS_PASSWORD_ENCRYPTION}
                    </p>
                )}
                <p>
                    Dans la liste, une note privée verrouillée s’affiche avec un cadenas ; « Déchiffrer » demande votre
                    mot de passe et les révèle toutes d’un coup. Son aperçu et le compte de ses cases sont calculés par
                    votre navigateur. Basculer ce réglage re-chiffre la note à l’enregistrement.
                </p>
            </>
        )
    });
}

/**
 * Create and edit share this surface, driven imperatively via OpenPopup. The
 * note's folder and position are set from the main screen, never here.
 */
export default function NoteEditor() {
    // Le drapeau « privée » n'existe que dans l'espace personnel, ce que le
    // serveur revérifie (`assertPrivateAllowed`).
    const isPersonalWorkspace = useActiveWorkspace()?.kind === 'personal';
    const passwordEncryption = useSecrecy().enabled;
    const [mode, setMode] = useState<'add' | 'edit'>('add');
    const [title, setTitle] = useState('');
    const [folderId, setFolderId] = useState<number | null>(null);
    const [blocks, setBlocks] = useState<NoteBlock[]>(emptyBlocks);
    const [isPrivate, setIsPrivate] = useState(false);
    const [created, setCreated] = useState<number | null>(null);
    const [updated, setUpdated] = useState<number | null>(null);
    /**
     * La note telle qu'elle est enregistrée, pour ce qui ne dépend pas du
     * brouillon : son identifiant, sa provenance, et si elle est privée en base,
     * ce que le serveur regarde pour accepter de la partager.
     */
    const [stored, setStored] = useState<{ id: number; private: boolean; foreign: boolean } | null>(null);
    // Snapshot of the editable state the editor opened with, to detect unsaved
    // edits (blocks compared structurally).
    const initial = useRef({ title: '', private: false, blocks: '' });
    const persist = useRef<NoteEditorInput['save'] | null>(null);
    const [saving, setSaving] = useState(false);
    const savingRef = useRef(false);
    const [saveError, setSaveError] = useState<ErrorNoteInput | null>(null);

    function handleOpen(input: NoteEditorInput) {
        persist.current = input?.save ?? null;
        setSaveError(null);
        const note = input?.note ?? null;
        if (!note) {
            setMode('add');
            setTitle('');
            setFolderId(input?.folderId ?? null);
            setBlocks(emptyBlocks());
            setIsPrivate(false);
            setCreated(null);
            setUpdated(null);
            setStored(null);
            initial.current = { title: '', private: false, blocks: JSON.stringify(emptyBlocks()) };
            return;
        }
        setMode('edit');
        setTitle(note.title);
        setFolderId(note.folderId);
        const openBlocks = note.blocks.length > 0 ? note.blocks : emptyBlocks();
        setBlocks(openBlocks);
        setIsPrivate(note.private);
        setCreated(note.created);
        setUpdated(note.updated);
        setStored({ id: note.id, private: note.private, foreign: note.foreign });
        initial.current = { title: note.title, private: note.private, blocks: JSON.stringify(openBlocks) };
    }

    const dirty =
        title !== initial.current.title ||
        isPrivate !== initial.current.private ||
        JSON.stringify(blocks) !== initial.current.blocks;

    function close(result: NoteEditorResult = null) {
        ClosePopup(NOTE_EDITOR_POPUP, result);
    }

    async function save() {
        if (savingRef.current) return;
        const draft: NoteDraft = {
            title: title.trim(),
            folderId,
            blocks: normalizeBlocks(blocks),
            private: isPrivate
        };
        // An entirely empty note (no title and no content) is a no-op cancel
        // rather than persisting a blank row.
        if ((draft.title === '' && draft.blocks.length === 0) || !persist.current) {
            close(null);
            return;
        }
        savingRef.current = true;
        setSaving(true);
        setSaveError(null);
        try {
            await persist.current(draft);
            close('saved');
        } catch (e) {
            setSaveError(
                e instanceof UnlockCancelledError
                    ? { message: 'Note non enregistrée : le mot de passe n’a pas été saisi.', code: 'locked' }
                    : errorNote(e, 'Enregistrement impossible.')
            );
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    }

    /** Confirm deletion in a popup over the editor; only close once confirmed. */
    async function requestDelete() {
        const confirmed = await OpenPopup<boolean>(NOTE_CONFIRM_POPUP, {
            title: 'Supprimer la note',
            message: `Supprimer « ${title.trim() || 'Sans titre'} » ? Elle part dans les archives, d’où vous pourrez la restaurer ou la supprimer définitivement.`,
            confirmLabel: 'Supprimer'
        } as ConfirmInput);
        if (confirmed === true) close('delete');
    }

    // Past ~10 lines the compact dialog gets cramped: the editor switches to a
    // tall popup whose title and footer stay pinned while only the block list
    // scrolls, and snaps back once the content drops below again.
    const lineCount = blocks.reduce(
        (n, b) => n + (b.type === 'divider' ? 1 : Math.max(1, b.text.split('\n').length)),
        0
    );
    const expanded = lineCount > 10;
    const editorWidth = expanded ? 960 : 560;

    return (
        <Popup<NoteEditorInput>
            id={NOTE_EDITOR_POPUP}
            title=''
            width={editorWidth}
            onInputChange={handleOpen}
            onClosePopup={() => close(null)}
            onSubmit={() => void save()}
            dirty={dirty}
            onSave={() => void save()}
            tall={expanded}
            headerAction={
                <>
                    {/* Une note privée est chiffrée par le navigateur de son
                        auteur, donc jamais projetable : l'onglet Partage ne lui est
                        pas proposé, plutôt qu'ouvert sur un refus. */}
                    {stored && (
                        <FeatureSettingsButton
                            variant='ghost'
                            scope={{
                                kind: 'item',
                                feature: 'notes',
                                itemId: String(stored.id),
                                itemLabel: title.trim() || 'Sans titre',
                                shareable: !stored.private
                            }}
                            // Déplacée dans un autre espace depuis ses réglages, la
                            // note n'est plus ici : l'éditeur se referme sur rien.
                            onGone={() => close(null)}
                        />
                    )}
                    <button
                        type='button'
                        className={styles.editorInfoBtn}
                        aria-label='À propos des notes privées'
                        title='Comment fonctionnent les notes privées ?'
                        onClick={() => showPrivateInfo(passwordEncryption)}
                    >
                        <span className='icon icon-info' />
                    </button>
                </>
            }
        >
            <div className={`${styles.editor} ${expanded ? styles.editorFill : ''}`}>
                <input
                    className={styles.editorTitleInput}
                    placeholder={mode === 'add' ? 'Titre de la nouvelle note' : 'Titre de la note'}
                    value={title}
                    maxLength={NOTE_TITLE_MAX_LENGTH}
                    onChange={(e) => setTitle(e.target.value)}
                />

                <hr className={styles.divider} />

                <BlockEditor
                    blocks={blocks}
                    onChange={setBlocks}
                    fill={expanded}
                    notice={
                        <>
                            {/* Sur place, près du bouton : l'éditeur n'a pas de titre sous lequel ranger le bandeau. */}
                            <ErrorNote note={saveError} inline />
                            {isPrivate !== initial.current.private && (
                                <p className={styles.privateNotice}>
                                    <span
                                        className={`icon ${styles.toggleIcon} icon-${isPrivate ? 'lock' : 'unlock'}`}
                                    />
                                    {isPrivate
                                        ? 'La note sera chiffrée dans votre navigateur à l’enregistrement.'
                                        : 'La note sera lisible sans mot de passe après l’enregistrement.'}
                                </p>
                            )}
                        </>
                    }
                    footerActions={
                        <>
                            {mode === 'edit' && (
                                <button
                                    type='button'
                                    className={styles.iconAction}
                                    aria-label='Supprimer la note'
                                    title='Supprimer la note'
                                    onClick={() => void requestDelete()}
                                >
                                    <span className={`icon ${styles.toggleIcon} icon-trash`} />
                                </button>
                            )}
                            {/* « Privée » est du chiffrement, pas un contrôle d'accès :
                                la clé est celle du propriétaire, donc la note serait
                                illisible pour les autres membres d'un espace partagé, et
                                illisible chez elle si elle vient d'un autre espace. Le
                                serveur refuse les deux, le bouton ne s'affiche pas. Sans
                                chiffrement par mot de passe, le serveur garde une copie
                                de la clé : le bouton s'explique au lieu de s'offrir. */}
                            {isPersonalWorkspace && !stored?.foreign && (
                                <button
                                    type='button'
                                    className={`${styles.iconToggle} ${isPrivate ? styles.iconToggleActive : ''}`}
                                    aria-pressed={isPrivate}
                                    aria-disabled={!isPrivate && !passwordEncryption}
                                    title={
                                        isPrivate
                                            ? 'Rendre la note lisible sans mot de passe'
                                            : passwordEncryption
                                              ? 'Rendre la note privée'
                                              : NEEDS_PASSWORD_ENCRYPTION
                                    }
                                    onClick={() => {
                                        if (isPrivate || passwordEncryption) setIsPrivate((v) => !v);
                                        else showPrivateInfo(false);
                                    }}
                                >
                                    <span
                                        className={`icon ${styles.toggleIcon} icon-${isPrivate ? 'lock' : 'unlock'}`}
                                    />
                                </button>
                            )}
                            <button
                                type='button'
                                className={styles.iconToggle}
                                title='Exporter en PDF'
                                aria-label='Exporter en PDF'
                                onClick={() =>
                                    exportNotePdf(
                                        title,
                                        normalizeBlocks(blocks),
                                        mode === 'edit' && updated !== null
                                            ? `Modifiée le ${formatDate(updated)}`
                                            : undefined
                                    )
                                }
                            >
                                <span className={`icon ${styles.toggleIcon} icon-download`} />
                            </button>
                        </>
                    }
                    footerDates={
                        mode === 'edit' && created !== null && updated !== null ? (
                            <p className={styles.editorDates}>
                                Créée le {formatStamp(created)} · Modifiée le {formatStamp(updated)}
                            </p>
                        ) : undefined
                    }
                    footerButtons={
                        <>
                            <DialogCancelButton>Annuler</DialogCancelButton>
                            <Button onClick={() => void save()} disabled={saving}>
                                {saving ? 'Enregistrement…' : 'Enregistrer'}
                            </Button>
                        </>
                    }
                />
            </div>
        </Popup>
    );
}
