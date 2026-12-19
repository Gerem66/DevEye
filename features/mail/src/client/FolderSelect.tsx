import { SearchSelect, TextInput, type SearchSelectOption } from 'deveye-sdk-client';

import { buildFolderTree, depthFirstIds, folderPathLabel } from './folderTree';
import styles from './style.module.css';

import { MAIL_FOLDER_NAME_MAX_LENGTH, type MailFolder } from '../contracts/domain';

/** Un dossier de la boîte, ou un dossier à créer sous ce nom ; `null` tant que rien n'est choisi. */
export type FolderChoice = { kind: 'folder'; folderId: number } | { kind: 'new'; name: string } | null;

/** Le choix désigne-t-il de quoi ranger : un dossier, ou un nom à donner au nouveau ? */
export function isFolderChoiceReady(choice: FolderChoice): choice is Exclude<FolderChoice, null> {
    return choice !== null && (choice.kind === 'folder' || choice.name.trim() !== '');
}

interface FolderSelectProps {
    folders: readonly MailFolder[];
    /** Les dossiers à ne pas proposer : celui d'où l'on range, ceux qui ne peuvent pas recevoir. */
    excludeIds?: readonly number[];
    value: FolderChoice;
    onChange: (value: FolderChoice) => void;
    id?: string;
    autoFocus?: boolean;
}

const NEW = 'new';

/**
 * Où ranger : un dossier de la boîte, lu par son chemin (« Clients / Dupont »),
 * ou un dossier neuf dont le nom se tape sur place. Rien n'est créé ici : l'hôte
 * le fait au moment d'agir.
 */
export function FolderSelect({ folders, excludeIds = [], value, onChange, id, autoFocus }: FolderSelectProps) {
    const options: SearchSelectOption[] = [
        ...depthFirstIds(buildFolderTree(folders))
            .filter((folderId) => !excludeIds.includes(folderId))
            .map((folderId) => ({
                value: String(folderId),
                label: folderPathLabel(folders, folderId),
                prefix: <span className='icon icon-folder' aria-hidden='true' />
            })),
        {
            value: NEW,
            label: 'Nouveau dossier…',
            prefix: <span className='icon icon-folder-plus' aria-hidden='true' />
        }
    ];
    const selected = value === null ? '' : value.kind === 'new' ? NEW : String(value.folderId);

    return (
        <div className={styles.folderSelect}>
            <SearchSelect
                id={id}
                autoFocus={autoFocus}
                aria-label='Dossier'
                placeholder='Choisir un dossier'
                searchPlaceholder='Chercher un dossier'
                options={options}
                value={selected}
                onChange={(next) =>
                    onChange(next === NEW ? { kind: 'new', name: '' } : { kind: 'folder', folderId: Number(next) })
                }
            />
            {value?.kind === 'new' && (
                <TextInput
                    placeholder='Nom du nouveau dossier'
                    aria-label='Nom du nouveau dossier'
                    value={value.name}
                    maxLength={MAIL_FOLDER_NAME_MAX_LENGTH}
                    onChange={(e) => onChange({ kind: 'new', name: e.target.value })}
                />
            )}
        </div>
    );
}

export default FolderSelect;
