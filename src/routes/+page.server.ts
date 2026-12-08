import { listPendingSignupInvitesForUser } from '../server/auth.ts';
import { getDb } from '../server/db.ts';
import { listTournamentsForUser } from '../server/tournaments.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals }) => {
  if (!locals.user) {
    return { tournaments: [], pendingInvites: [] };
  }
  const db = getDb();
  return {
    tournaments: listTournamentsForUser(db, locals.user),
    pendingInvites: listPendingSignupInvitesForUser(db, locals.user.id),
  };
};
