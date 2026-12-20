import type { Database } from '@/db';
import type { LiveTransport } from '@/live/hub';
import { logger } from '@/logger';
import { accountDeletedMail } from '@/Services/accountMails';
import { markDeparture } from '@/Services/memberKeys';
import { forgetSessionsOf } from '@/Services/SecureStore';
import { forgetStepUpsOf } from '@/Services/stepUp';
import { serverMail } from '@/Services/serverMail';
import { invalidateAccess } from './_access';
import { notifyAdmins } from './admin/notify';
import { ORIGINS } from './_sdk/context';
import { notifyModulesAccountDeleted } from './_sdk/register';

export interface DeleteUserDeps {
    db: Database;
    live?: Pick<LiveTransport, 'evictEverywhere' | 'closeSessionsOf' | 'evictRoom' | 'userChanged'>;
}

/**
 * Supprime un compte avec tout ce qu'il possède, que ce soit par un
 * administrateur, par son titulaire ou par le ménage des essais. Les modules
 * d'abord (un abonnement ne survit pas au compte), puis les FK ON DELETE
 * CASCADE emportent l'espace personnel, les espaces partagés dont il est
 * propriétaire et tout leur contenu ; le reste ici prévient ceux qui les
 * partageaient, et le titulaire par mail.
 */
export async function deleteUserEverywhere(
    { db, live }: DeleteUserDeps,
    userId: number,
    by: { userId: number; workspaceId: number }
): Promise<void> {
    const target = await db.users.findById(userId);
    if (!target) return;
    // Relevés AVANT la suppression : la cascade emporte les rattachements,
    // et il n'y aurait plus personne à prévenir après coup.
    const shared = (await db.workspaces.findAccessibleByUser(userId)).filter((w) => w.kind === 'shared');
    const members = await db.workspaceMembers.listByWorkspaceIds(shared.map((w) => w.id));
    const notes = await notifyModulesAccountDeleted(userId);

    // Ses signalements perdent ce qui le désigne ; leur partie technique reste.
    await db.feedback.anonymizeAllOf(userId, Math.floor(Date.now() / 1000));
    // Avant la cascade, qui emporte ses exemplaires : les clés qu'il a tenues sont à renouveler.
    await markDeparture(db, userId);
    await db.users.delete(userId);
    invalidateAccess();
    forgetSessionsOf(userId);
    forgetStepUpsOf(userId);
    if (serverMail.configured) {
        const mail = accountDeletedMail({
            username: target.username,
            by: by.userId === userId ? 'self' : 'admin',
            at: Math.floor(Date.now() / 1000),
            notes,
            site: ORIGINS.site
        });
        // Le compte est parti : un mail qui échoue ne le fait pas revenir.
        void serverMail
            .send(target.email, mail)
            .catch((e: Error) => logger.warn({ err: e.message }, 'Mail de suppression de compte non envoyé'));
    }
    if (!live) return;
    live.evictEverywhere(userId);
    // Les espaces qu'il possédait ont disparu avec lui : leurs salles se vident.
    for (const w of shared) {
        if (w.owner_user_id === userId) live.evictRoom(w.id);
    }
    // Chaque membre de ses espaces relit sa session : le supprimé sort des
    // listes de membres, et un espace qu'il possédait sort des menus. Par
    // compte : assis ailleurs, un membre ne recevrait rien de la salle.
    for (const m of members) {
        if (m.user_id !== userId) live.userChanged(m.user_id, m.workspace_id, ['workspace'], by.userId);
    }
    await notifyAdmins(db, live, by.workspaceId, by.userId);
    // En dernier, après la dernière attente : un titulaire qui se supprime
    // lui-même tient sa réponse de cette socket, et la reçoit avant qu'elle
    // se ferme (`user.deleteAccount` ne ferme qu'au tour de boucle suivant).
    live.closeSessionsOf(userId);
}
