import { useState } from 'react';

import { Button, ClosePopup, DialogCancelButton, Popup } from 'deveye-sdk-client';

import FolderSelect, { isFolderChoiceReady, type FolderChoice } from './FolderSelect';
import styles from './style.module.css';

import type { MailFolder } from '../contracts/domain';

export const MOVE_TO_FOLDER_POPUP = 'popup-mail-move-to-folder';

export interface MoveToFolderInput {
    /** Combien de messages partent : le titre le dit. */
    count: number;
    folders: MailFolder[];
    /** Le dossier où ils sont : il n'est pas proposé. */
    fromFolderId: number;
}

/** Où ranger, ou `null` sur annulation. */
export type MoveToFolderResult = Exclude<FolderChoice, null> | null;

const DEFAULT_INPUT: MoveToFolderInput = { count: 0, folders: [], fromFolderId: 0 };

/** Le dossier où ranger les messages cochés : un de la boîte, ou un nouveau. */
export function MoveToFolderPopup() {
    const [data, setData] = useState<MoveToFolderInput>(DEFAULT_INPUT);
    const [choice, setChoice] = useState<FolderChoice>(null);

    function close(result: MoveToFolderResult): void {
        ClosePopup(MOVE_TO_FOLDER_POPUP, result);
    }

    function confirm(): void {
        if (isFolderChoiceReady(choice)) close(choice);
    }

    return (
        <Popup<MoveToFolderInput | null>
            id={MOVE_TO_FOLDER_POPUP}
            title={`Déplacer ${data.count} message${data.count > 1 ? 's' : ''}`}
            width={440}
            onInputChange={(input) => {
                setData(input ?? DEFAULT_INPUT);
                setChoice(null);
            }}
            onClosePopup={() => close(null)}
            onSubmit={confirm}
        >
            <FolderSelect
                folders={data.folders}
                excludeId={data.fromFolderId}
                value={choice}
                onChange={setChoice}
                autoFocus
            />
            <div className={styles.popupActions}>
                <div className={styles.popupActionsLeft}>
                    <DialogCancelButton>Annuler</DialogCancelButton>
                </div>
                <Button icon='move-to-right' onClick={confirm} disabled={!isFolderChoiceReady(choice)}>
                    Déplacer
                </Button>
            </div>
        </Popup>
    );
}

export default MoveToFolderPopup;
