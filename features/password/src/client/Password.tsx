import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    Button,
    PlainHttpNotice,
    Term,
    copyText,
    errorNote,
    ErrorNote,
    invalidate,
    OpenPopup,
    StickyHeader,
    TextInput,
    UnlockCancelledError,
    useActiveWorkspace,
    useLiveSegment,
    useResourceVersion,
    useSecrecy,
    withSecrecy,
    type ErrorNoteInput
} from 'deveye-sdk-client';
import type { FeatureViewProps } from '@deveye/types/sdk/client';
import type { PasswordEntry } from '../contracts/domain';

import { api } from './api';
import { maskEntry, openEntry, openVault, sealEntry, type RowPassword } from './entries';
import LoadingTable from './loadingTable';
import PasswordRow from './passwordRow';
import { PasswordPopupAdd, type PopupResult } from './popups-add-password';
import styles from './style.module.css';

const COPY_FAILED = 'Impossible de copier le mot de passe.';
const OPEN_FAILED = 'Cette entrée ne s’ouvre pas avec les clés de ce navigateur.';

/** Ce que la liste n'a pas pu montrer, et ce que le serveur sait lire du coffre. */
interface VaultState {
    unreadable: number;
    waiting: number;
    zeroKnowledge: boolean;
}

/** Ce cas s'écrit avec son terme du glossaire, pas en chaîne. */
const ZERO_KNOWLEDGE = Symbol('zero knowledge');

const plural = (n: number, one: string, many: string): string => `${n} ${n > 1 ? many : one}`;

function Password({ closeFeature }: FeatureViewProps) {
    // L'espace borne le coffre ; son changement recharge la liste.
    const workspace = useActiveWorkspace();
    const workspaceId = workspace?.id ?? null;
    const [loaded, setLoaded] = useState(false);
    const [search, setSearch] = useState('');
    const [allPasswords, setAllPasswords] = useState<RowPassword[]>([]);
    const [vault, setVault] = useState<VaultState | null>(null);
    /** La cellule de chaque entrée listée : ce qu'un geste rouvre pour en tirer le mot de passe. */
    const cells = useRef(new Map<number, string>());
    const [actionError, setActionError] = useState<ErrorNoteInput | null>(null);
    const [loadError, setLoadError] = useState<ErrorNoteInput | null>(null);
    /** L'entrée ouverte dans le formulaire : le niveau profond du coffre. */
    const [openEntryId, setOpenEntryId] = useState<number | null>(null);
    useLiveSegment('l1', openEntryId === null ? null : String(openEntryId));
    const reloadRef = useRef<Promise<void> | null>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    // Read at call time so the load effect never depends on this changing prop.
    const closeFeatureRef = useRef(closeFeature);
    closeFeatureRef.current = closeFeature;

    const reload = useCallback(async () => {
        if (reloadRef.current) return reloadRef.current;
        const task = (async () => {
            try {
                // Le chiffre d'abord : c'est lui qui demande le mot de passe à un onglet sans clés.
                const cipher = await api.clientCipher();
                const res = await withSecrecy(() => api.send('password.list', {}));
                const opened = await openVault(cipher, res.entries);
                cells.current = opened.sealed;
                setAllPasswords(opened.entries);
                setVault({
                    unreadable: opened.unreadable,
                    waiting: opened.waiting,
                    zeroKnowledge: cipher.zeroKnowledge
                });
                setLoadError(null);
            } catch (e) {
                // L'invite refermée sans mot de passe (`UnlockCancelledError`) :
                // rien à montrer, on ferme plutôt que de laisser une vue vide.
                if (e instanceof UnlockCancelledError) closeFeatureRef.current();
                else setLoadError(errorNote(e, 'Les mots de passe n’ont pas pu être chargés.'));
            } finally {
                setLoaded(true);
            }
        })();
        reloadRef.current = task;
        try {
            await task;
        } finally {
            reloadRef.current = null;
        }
    }, [workspaceId]);

    useEffect(() => {
        setLoaded(false);
        setAllPasswords([]);
        cells.current = new Map();
        setVault(null);
        setActionError(null);
        setLoadError(null);
        void reload();
    }, [reload]);

    // La liste chargée, donc le coffre déverrouillé : la recherche se tape d'emblée.
    // Pas sur écran tactile, où le focus ouvrirait le clavier virtuel.
    useEffect(() => {
        if (loaded && !window.matchMedia('(pointer: coarse)').matches) searchRef.current?.focus();
    }, [loaded]);

    /**
     * Le coffre qui se referme (délai écoulé, verrouillé ailleurs, connexion
     * perdue) emporte la liste et ce qui était révélé, puis redemande le mot de
     * passe ; déverrouillé ailleurs, la liste se relit.
     */
    const { enabled, unlocked } = useSecrecy();
    const wasUnlocked = useRef(unlocked);
    useEffect(() => {
        if (!enabled || unlocked === wasUnlocked.current) return;
        wasUnlocked.current = unlocked;
        if (!unlocked) {
            setLoaded(false);
            setAllPasswords([]);
            cells.current = new Map();
            setActionError(null);
        }
        void reload();
    }, [enabled, unlocked, reload]);

    /**
     * Sans invite, délibérément : relire la liste sur une session reverrouillée
     * renverrait `locked`, et une invite déclenchée par le geste de quelqu'un
     * d'autre n'a pas de sens. Sans les clés en main, on garde ce qui est à
     * l'écran, et seule une vraie panne se dit.
     */
    const listVersion = useResourceVersion('password.list');
    useEffect(() => {
        if (listVersion === 0) return;
        let cancelled = false;
        void (async () => {
            const cipher = await api.peekClientCipher();
            if (!cipher) return;
            const opened = await openVault(cipher, (await api.send('password.list', {})).entries);
            if (cancelled) return;
            cells.current = opened.sealed;
            setAllPasswords(opened.entries);
            setVault({ unreadable: opened.unreadable, waiting: opened.waiting, zeroKnowledge: cipher.zeroKnowledge });
        })().catch((e: unknown) => {
            const note = errorNote(e, 'Les mots de passe n’ont pas pu être relus.');
            if (!cancelled && note.code !== 'locked') setLoadError(note);
        });
        return () => {
            cancelled = true;
        };
    }, [listVersion]);

    /** Replace a single revealed entry inside the cache (used by reveal). */
    const replaceEntry = useCallback((entry: PasswordEntry) => {
        setAllPasswords((prev) => prev.map((p) => (p.id === entry.id ? entry : p)));
    }, []);

    /**
     * Upsert an entry into the cache in its MASKED form. Use after add/edit so a
     * freshly saved password is never left in clear in the table.
     */
    const upsertMasked = useCallback((entry: PasswordEntry) => {
        const masked = maskEntry(entry);
        setAllPasswords((prev) => {
            const exists = prev.some((p) => p.id === masked.id);
            return exists ? prev.map((p) => (p.id === masked.id ? masked : p)) : [...prev, masked];
        });
    }, []);

    /** Mask a revealed entry back to its masked form. */
    const hideEntry = useCallback((id: number) => {
        setAllPasswords((prev) =>
            prev.map((p) => (p.id === id ? { ...p, password: '', hasPassword: p.password !== '' } : p))
        );
    }, []);

    /**
     * Rouvre la cellule d'une entrée listée, avec un chiffre demandé pour ce
     * geste : un compte qui redonne son mot de passe à chaque action le redonne
     * ici. Lève quand la cellule ne s'ouvre pas.
     */
    const reopen = useCallback(async (id: number): Promise<PasswordEntry> => {
        const sealed = cells.current.get(id);
        const entry = sealed === undefined ? null : await openEntry(await api.clientCipher(), id, sealed);
        if (!entry) throw new Error(OPEN_FAILED);
        return entry;
    }, []);

    const getPassword = useCallback(
        async (id: number) => {
            setActionError(null);
            try {
                replaceEntry(await reopen(id));
            } catch (e) {
                setActionError(errorNote(e, 'Impossible de récupérer le mot de passe.'));
            }
        },
        [workspaceId, replaceEntry, reopen]
    );

    /**
     * Open the entry and copy its password to the clipboard WITHOUT revealing it
     * in the table. Same prompt logic as a reveal. Returns true on success so the
     * row can show its "copied" feedback.
     */
    const copyPassword = useCallback(
        async (id: number): Promise<boolean> => {
            setActionError(null);
            try {
                if (await copyText((await reopen(id)).password)) return true;
                // Le presse-papiers refusé par le navigateur.
                setActionError({ message: COPY_FAILED, code: 'forbidden' });
            } catch (e) {
                setActionError(errorNote(e, COPY_FAILED));
            }
            return false;
        },
        [workspaceId, reopen]
    );

    const openEditPopup = useCallback(
        async (id: number | null) => {
            setActionError(null);
            let initial: PasswordEntry | null = null;

            if (id !== null) {
                // Need the real entry (clear password) before editing.
                try {
                    // Hand the clear entry to the edit popup ONLY, never write it
                    // into `allPasswords`, or the table would reveal the password.
                    initial = await reopen(id);
                } catch (e) {
                    setActionError(errorNote(e, 'Impossible de récupérer le mot de passe.'));
                    return;
                }
            }

            setOpenEntryId(id);
            const result = await OpenPopup<PopupResult>('popup-add-password', initial);
            setOpenEntryId(null);
            if (result === null) return;

            if (result === 'delete' && id !== null) {
                try {
                    await api.send('password.delete', { passwordId: id });
                    cells.current.delete(id);
                    setAllPasswords((prev) => prev.filter((p) => p.id !== id));
                    invalidate('password.count');
                } catch (e) {
                    setActionError(errorNote(e, 'Suppression impossible.'));
                }
                return;
            }

            if (typeof result === 'object') {
                try {
                    const { id: _omit, ...payload } = result;
                    void _omit;
                    const sealed = await sealEntry(await api.clientCipher(), payload);
                    if (id === null || result.id === 0) {
                        const res = await withSecrecy(() => api.send('password.add', { sealed }));
                        cells.current.set(res.passwordId, sealed);
                        upsertMasked({ id: res.passwordId, ...payload });
                        invalidate('password.count');
                    } else {
                        await withSecrecy(() => api.send('password.edit', { passwordId: id, sealed }));
                        cells.current.set(id, sealed);
                        upsertMasked({ id, ...payload });
                    }
                } catch (e) {
                    setActionError(errorNote(e, 'Enregistrement impossible.'));
                }
            }
        },
        [workspaceId, upsertMasked, reopen]
    );

    /** Categories grouped + filtered by search. */
    const categories = useMemo<Record<string, RowPassword[]>>(() => {
        const lowerSearch = search.trim().toLowerCase();
        const filtered = lowerSearch
            ? allPasswords.filter(
                  (p) =>
                      p.service.toLowerCase().includes(lowerSearch) ||
                      p.email.toLowerCase().includes(lowerSearch) ||
                      p.category.toLowerCase().includes(lowerSearch)
              )
            : allPasswords;
        const out: Record<string, RowPassword[]> = {};
        for (const entry of filtered) {
            const key = entry.category || 'Autres';
            (out[key] ||= []).push(entry);
        }
        return out;
    }, [allPasswords, search]);

    const visibleCategories = Object.keys(categories).filter((c) => categories[c].length > 0);

    // Le serveur ne garde aucune clé du coffre que dans un espace personnel
    // dont le compte a activé le chiffrement par mot de passe.
    const whoReads =
        workspace?.kind === 'shared'
            ? 'Coffre d’un espace partagé : ses membres y accèdent, et le serveur garde de quoi le lire.'
            : !enabled
              ? 'Le chiffrement par mot de passe n’est pas activé (Sécurité) : le serveur garde de quoi lire ce coffre.'
              : vault === null
                ? null
                : vault.zeroKnowledge
                  ? ZERO_KNOWLEDGE
                  : 'Ce coffre finit de passer sous la clé de ce navigateur : d’ici là, le serveur garde de quoi en lire une partie.';
    const hidden = [
        vault && vault.unreadable > 0
            ? `${plural(vault.unreadable, 'entrée ne s’ouvre pas', 'entrées ne s’ouvrent pas')} avec les clés de ce navigateur : leur clé s’est perdue avec un mot de passe oublié.`
            : null,
        vault && vault.waiting > 0
            ? `${plural(vault.waiting, 'entrée attend', 'entrées attendent')} encore d’être chiffrée${vault.waiting > 1 ? 's' : ''} par ce navigateur : reconnectez-vous, puis rouvrez le coffre.`
            : null
    ].filter((line): line is string => line !== null);

    return (
        <div className={styles.container}>
            <StickyHeader className={styles.headerBand}>
                <header className={styles.header}>
                    <div className={styles.headerText}>
                        <h2 className={styles.title}>Mots de passe</h2>
                        <p className={styles.subtitle}>
                            {allPasswords.length} entrée{allPasswords.length !== 1 ? 's' : ''} enregistrée
                            {allPasswords.length !== 1 ? 's' : ''}
                        </p>
                        {whoReads === ZERO_KNOWLEDGE ? (
                            <p className={styles.subtitle}>
                                <Term id='browserEncryption'>Chiffré dans votre navigateur</Term> : le serveur ne peut
                                pas lire ce coffre.
                            </p>
                        ) : (
                            whoReads && <p className={styles.subtitle}>{whoReads}</p>
                        )}
                        <PlainHttpNotice className={styles.subtitle} />
                        {hidden.map((line) => (
                            <p key={line} className={styles.subtitle}>
                                {line}
                            </p>
                        ))}
                    </div>
                    <Button icon='plus' onClick={() => void openEditPopup(null)}>
                        Ajouter
                    </Button>
                </header>
            </StickyHeader>

            <div className={styles.searchBar}>
                <TextInput
                    ref={searchRef}
                    placeholder='Rechercher un service, un email, une catégorie…'
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                />
            </div>

            <ErrorNote note={loadError} />
            <ErrorNote note={actionError} />

            {!loaded && <LoadingTable />}

            {loaded &&
                visibleCategories.map((category) => (
                    <section key={category} className={styles.categoryCard}>
                        <h3 className={styles.categoryTitle}>
                            {category}
                            <span className={styles.count}>{categories[category].length}</span>
                        </h3>
                        <div className={styles.tableWrap}>
                            <table className={styles.table}>
                                <thead>
                                    <tr>
                                        <th style={{ width: '20%' }}>Service</th>
                                        <th>{"Nom d'utilisateur / Email"}</th>
                                        <th style={{ width: '20%' }}>Mot de passe</th>
                                        <th style={{ width: '10%' }}>Statut</th>
                                        <th style={{ width: '5%' }}></th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {categories[category].map((password) => (
                                        <PasswordRow
                                            key={password.id}
                                            password={password}
                                            onEdit={(id) => void openEditPopup(id)}
                                            onReveal={(id) => void getPassword(id)}
                                            onMask={hideEntry}
                                            onCopyPassword={copyPassword}
                                        />
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </section>
                ))}

            {loaded && visibleCategories.length === 0 && (
                <div className={styles.empty}>
                    <span className={styles.emptyIcon}>🔒</span>
                    <p>{search ? 'Aucun résultat' : 'Aucun mot de passe trouvé'}</p>
                </div>
            )}

            <PasswordPopupAdd passwordCategories={Object.keys(categories)} />
        </div>
    );
}

export default Password;
