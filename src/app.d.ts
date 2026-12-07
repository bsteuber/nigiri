import type { AuthUser } from './server/auth.ts';
import type { Lang } from './lib/i18n.ts';

declare global {
	namespace App {
		interface Locals {
			user: AuthUser | null;
			lang: Lang;
		}
	}
}

export {};
