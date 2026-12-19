import { Button, Dialog, StatusBadge } from 'deveye-sdk-client';

import { groupRules } from './rules';
import styles from './style.module.css';

import type { MailFolder, MailRule } from '../contracts/domain';

interface RulesPopupProps {
    open: boolean;
    onClose: () => void;
    rules: readonly MailRule[];
    folders: readonly MailFolder[];
    /** Les règles qui rangent dans ce seul dossier ; `null` : toutes celles de la boîte. */
    folderId: number | null;
    /** Une boîte protégée n'est relevée qu'ouverte : ses règles n'agissent qu'à ce moment-là. */
    guarded: boolean;
    onAdd: () => void;
    onEdit: (rule: MailRule) => void;
}

/**
 * Les règles de tri d'une boîte, par dossier d'arrivée. La liste reste ouverte
 * sous le formulaire d'une règle et suit ce qu'il enregistre.
 */
export function RulesPopup({ open, onClose, rules, folders, folderId, guarded, onAdd, onEdit }: RulesPopupProps) {
    const folder = folderId === null ? null : (folders.find((f) => f.id === folderId) ?? null);
    const groups = groupRules(rules, folders).filter((group) => folderId === null || group.folderId === folderId);

    return (
        <Dialog
            open={open}
            onClose={onClose}
            title={folder ? `Règles de « ${folder.name} »` : 'Règles de tri'}
            width={560}
        >
            <div className={styles.rules}>
                <p className={styles.status}>
                    Une règle range dans un dossier les nouveaux messages de la boîte de réception qui correspondent à
                    une recherche. Quand plusieurs règles correspondent, la plus ancienne l’emporte.
                </p>
                {guarded && (
                    <p className={styles.status}>
                        Cette boîte est protégée : ses règles s’appliquent à l’ouverture de sa boîte de réception.
                    </p>
                )}
                <Button variant='secondary' icon='plus' className={styles.ruleAdd} onClick={onAdd}>
                    Ajouter une règle
                </Button>

                {groups.length === 0 && (
                    <p className={styles.empty}>
                        {folder
                            ? 'Aucune règle ne range dans ce dossier.'
                            : 'Aucune règle pour l’instant. Le plus simple : cherchez des messages, puis « Créer une règle » à côté de la recherche.'}
                    </p>
                )}

                {groups.map((group) => (
                    <section key={group.folderId ?? 'orphans'} className={styles.ruleGroup} aria-label={group.label}>
                        {/* Le titre du dialogue nomme déjà le dossier quand il n'y en a qu'un. */}
                        {folder === null && (
                            <h4 className={styles.ruleGroupTitle}>
                                <span
                                    className={`icon icon-${group.folderId === null ? 'warning' : 'folder'}`}
                                    aria-hidden='true'
                                />
                                {group.label}
                            </h4>
                        )}
                        {group.folderId === null && (
                            <p className={styles.fieldHint}>
                                Leur dossier a quitté la boîte : ces règles ne rangent plus rien. Ouvrez-en une pour lui
                                donner un autre dossier.
                            </p>
                        )}
                        <ul className={styles.ruleList}>
                            {group.rules.map((rule) => (
                                <li key={rule.id}>
                                    <button type='button' className={styles.ruleRow} onClick={() => onEdit(rule)}>
                                        <span className={styles.ruleRowQuery}>{rule.query}</span>
                                        {rule.markRead && (
                                            <StatusBadge tone='neutral' dot={false}>
                                                marque lu
                                            </StatusBadge>
                                        )}
                                        {!rule.enabled && (
                                            <StatusBadge tone='warning' dot={false}>
                                                en pause
                                            </StatusBadge>
                                        )}
                                        <span className='icon icon-chevron' aria-hidden='true' />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </section>
                ))}
            </div>
        </Dialog>
    );
}

export default RulesPopup;
