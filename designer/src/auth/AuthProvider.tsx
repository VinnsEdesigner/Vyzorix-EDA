// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The auth context, in a build with no account server.
 *
 * A hosted auth service supplied four things this file used to lean on: a
 * session, an Argon2id-wrapped key table, a password reset by email, and an OTP
 * flow. All four are gone with it, and what is left is a local-first
 * application whose projects live in IndexedDB or in the local SQLite daemon.
 *
 * This module keeps the *shape* the rest of the app already consumes -- the
 * `AuthContextValue` interface and `useAuth()` -- and answers it for the one
 * state that exists: no session, no keys, no progress. That is deliberate.
 * Twenty-odd components read `session`, `keyState` and `signOut`; rewriting
 * them to a smaller interface would be a large diff that changed no behaviour,
 * and the interface is the natural place for a local account system to return
 * (a passphrase sealing the vault, for instance) without touching them.
 *
 * Every method either answers with the empty state or returns an error saying
 * accounts are not configured. None of them throws: the callers already handle
 * `{ error }`, because an unconfigured build was always a supported mode.
 */

import { createContext, useContext, useMemo, type ReactNode, type JSX } from 'react';
import type { AccountKeys } from '../cloud/crypto.js';
import type { AuthProgress } from './auth_progress.js';
import { AUTH_STAGE } from './auth_progress.js';
import { authEnabled } from './authConfig.js';

export interface SignUpResult {
  error: string | null;
  /** True when signup succeeded but email confirmation is required before a session exists. */
  needsConfirm: boolean;
}

/** Where the account's keys are, beside the session. */
export type KeyState = 'absent' | 'loading' | 'none' | 'locked' | 'unlocked';

/**
 * The minimum of a session this app reads.
 *
 * `null` everywhere in this build; the type exists so `session?.user.id` and
 * friends keep type-checking at the call sites.
 */
export interface LocalSession {
  user: { id: string; email?: string };
}

const NO_ACCOUNTS = 'Accounts are not configured in this build.';

interface AuthContextValue {
  session: LocalSession | null;
  loading: boolean;
  keyState: KeyState;
  opening: boolean;
  keys: AccountKeys | null;
  pendingRecoveryKey: string | null;
  acknowledgeRecoveryKey: () => void;
  recoveryKeyMnemonic: () => Promise<string | null>;
  signIn: (email: string, password: string) => Promise<{ error: string | null }>;
  signUp: (email: string, password: string) => Promise<SignUpResult>;
  requestPasswordReset: (email: string) => Promise<{ error: string | null }>;
  recovering: boolean;
  cancelRecovery: () => void;
  completeRecovery: (
    newPassword: string,
    recoveryKey: string | null,
  ) => Promise<{ error: string | null }>;
  signOut: (scope?: 'global' | 'local') => Promise<void>;
  deleteAccount: (
    password: string,
    reason: string,
    feedback: string,
  ) => Promise<{ error: string | null }>;
  resendSignupCode: (email: string) => Promise<{ error: string | null }>;
  verifyOtp: (email: string, token: string) => Promise<{ error: string | null }>;
  progress: AuthProgress | null;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }): JSX.Element {
  const value = useMemo<AuthContextValue>(
    () => ({
      session: null,
      loading: false,
      keyState: 'absent',
      opening: false,
      keys: null,
      pendingRecoveryKey: null,
      acknowledgeRecoveryKey: () => {},
      recoveryKeyMnemonic: async () => null,
      signIn: async () => ({ error: NO_ACCOUNTS }),
      signUp: async () => ({ error: NO_ACCOUNTS, needsConfirm: false }),
      requestPasswordReset: async () => ({ error: NO_ACCOUNTS }),
      recovering: false,
      cancelRecovery: () => {},
      completeRecovery: async () => ({ error: NO_ACCOUNTS }),
      signOut: async () => {},
      deleteAccount: async () => ({ error: NO_ACCOUNTS }),
      resendSignupCode: async () => ({ error: NO_ACCOUNTS }),
      verifyOtp: async () => ({ error: NO_ACCOUNTS }),
      progress: null,
    }),
    [],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within <AuthProvider>');
  return ctx;
}

/** Re-exported for callers that imported it from here. */
export { authEnabled, AUTH_STAGE };
export type { AuthProgress };
