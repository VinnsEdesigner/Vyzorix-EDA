// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Whether accounts exist in this build.
 *
 * Supabase was the account system: sign-up, sign-in, password reset and the
 * wrapped-key table all lived in its auth service. It has been removed, and
 * what is left is a local-first application: projects live in IndexedDB
 * (`home/projectStore.ts`) or in the local SQLite daemon
 * (`cloud/sqliteBackend.ts`), and there is no hosted account to sign in to.
 *
 * This module is the seam the rest of the app already read
 * (`authEnabled`), kept so the ~20 call sites did not have to change shape.
 * It answers `false` permanently, which the app has always handled: every
 * `authEnabled` check in the codebase already had a signed-out path, because
 * running with no Supabase configured was a supported mode from the start
 * ("when either is missing, the app runs fully offline with auth disabled").
 *
 * A future local account system (a passphrase sealing the SQLite file, say)
 * would set this to true again and supply its own `AuthProvider`; nothing
 * else in the app needs to know.
 */

/** False: this build has no account system. */
export const authEnabled = false;

/** The URL an account system would live at, if one were configured. */
export const authUrl: string | undefined = undefined;

/**
 * The current session's user id, or null.
 *
 * Always null here. Kept as a function rather than a constant so a caller that
 * awaited it does not need rewriting if accounts return.
 */
export function currentUserId(): string | null {
  return null;
}
