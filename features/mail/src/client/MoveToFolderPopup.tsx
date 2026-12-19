import { useState } from 'react';

import { Button, ClosePopup, DialogCancelButton, Popup } from 'deveye-sdk-client';

import FolderSelect, { isFolderChoiceReady, type FolderChoice } from './FolderSelect';
import styles from './style.module.css';

import type { MailFolder } from '../contracts/domain';

export const MOVE_TO_FOLDER_POPUP = 'popup-mail-move-to-folder';

export interface MoveToFolderInput {
    title: string;
    confirmLabel: string;
    folders: MailFolder[];
    /** Les dossiers qui ne sont pas une destination. */
    excludeIds: number[];
}

/** Où ranger, ou `null` sur annulation. */
export type MoveToFolderResult = Exclude<FolderChoice, null> | null;

const DEFAULT_INPUT: MoveToFolderInput = { title: '', confirmLabel: '', folders: [], excludeIds: [] };

/** Où ranger des messages cochés, ou un dossier : un dossier de la boîte, ou un nouveau. */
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
            title={data.title}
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
                excludeIds={data.excludeIds}
                value={choice}
                onChange={setChoice}
                autoFocus
            />
            <div className={styles.popupActions}>
                <div className={styles.popupActionsLeft}>
                    <DialogCancelButton>Annuler</DialogCancelButton>
                </div>
                <Button icon='move-to-right' onClick={confirm} disabled={!isFolderChoiceReady(choice)}>
                    {data.confirmLabel}
                </Button>
            </div>
        </Popup>
    );
}

export default MoveToFolderPopup;
