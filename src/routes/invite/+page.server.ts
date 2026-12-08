import { getInviteByToken } from '../../server/auth.ts';
import { getDb } from '../../server/db.ts';
import type { PageServerLoad } from './$types';

export const trailingSlash = 'ignore';

export const load: PageServerLoad = ({ url, locals }) => {
  const token = url.searchParams.get('token')?.trim() ?? '';
  const invite = token ? getInviteByToken(getDb(), token) : null;
  return {
    token,
    invite,
    currentUser: locals.user,
  };
};
