import type { FeatureAccountExport } from '@deveye/types/sdk/server';

import type { MailRepo } from './repo';

export const mailAccountExport: FeatureAccountExport<MailRepo> = {
    tables: {
        mail_accounts: {
            file: 'comptes.json',
            where: 'workspace_id = ?',
            key: ['id'],
            sealed: ['display_name_enc', 'email_address_enc', 'last_sync_error_enc'],
            dates: { last_sync_at: 's', last_error_at: 's', created: 's' },
            omit: ['credentials_enc']
        },
        mail_settings: {
            file: 'reglages.json',
            where: 'workspace_id = ?',
            key: ['workspace_id'],
            json: ['trusted_image_domains']
        },
        ft_mail_rules: {
            file: 'regles.json',
            where: 'account_id IN (SELECT id FROM mail_accounts WHERE workspace_id = ?)',
            key: ['id'],
            sealed: ['query_enc'],
            dates: { created: 's' }
        },
        mail_folders: {
            skip: 'Les dossiers des boîtes restent sur leur serveur de messagerie, d’où la relève les relit.'
        },
        mail_messages: {
            skip: 'Les messages restent sur le serveur de messagerie de chaque boîte : DevEye n’en garde qu’un aperçu, que la relève reconstruit.'
        },
        ft_mail_bodies: {
            skip: 'Un cache de sept jours des derniers corps lus, que la relève reconstruit depuis le serveur de messagerie.'
        }
    }
};
