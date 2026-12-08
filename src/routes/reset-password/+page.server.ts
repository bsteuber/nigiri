import { getPasswordResetByToken } from '../../server/auth.ts';
import { getDb } from '../../server/db.ts';
import type { PageServerLoad } from './$types';

export const trailingSlash = 'ignore';

export const load: PageServerLoad = ({ url }) => {
  const token = url.searchParams.get('token')?.trim() ?? '';
  const reset = token ? getPasswordResetByToken(getDb(), token) : null;
  return {
    token,
    reset,
  };
};
