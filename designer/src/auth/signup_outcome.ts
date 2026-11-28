// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * How a sign-in failure is worded for the user.
 *
 * The messages here are the ones the sign-in form shows: a refused password, an
 * address that already has an account, and a request that never reached the
 * server. They were written against a hosted auth service's error strings, and
 * they are kept because they are what the form still says — `describeAuthError`
 * maps a raw error to one of them and passes anything else through unchanged.
 *
 * `signUpOutcome` used to live here too: it read a hosted sign-up response's
 * three non-error shapes so the form could tell "we sent a code" from "that
 * address already has an account". With no hosted sign-up left to answer in
 * those shapes it had no caller, so it is gone rather than kept as a decoder for
 * a protocol nothing speaks.
 */

export const ACCOUNT_EXISTS_MESSAGE = 'Email already registered';

/**
 * The refused-password error, as the sign-in form shows it. Also what an
 * account from before encryption (2026-09-10) gets with its RIGHT password: the
 * server still holds that password, while sign-in now sends the login secret
 * derived from it (`loginSecret`). It cannot be retried with the raw password -
 * for an encrypted account that would hand the server the key's root - so the
 * form says how such an account gets in: one password reset, which needs no
 * recovery key because the account has no keys yet (`completeRecovery`).
 */
export const INCORRECT_PASSWORD_MESSAGE = 'Incorrect password or email not registered';

/**
 * A request that never reached the server, in plain words. Each browser says it its own way -
 * Firefox "NetworkError when attempting to fetch resource. (<host>)", Chrome "Failed to fetch",
 * Safari "Load failed" - and every one of them read as the app being broken.
 */
export const NETWORK_ERROR_MESSAGE =
  "Couldn't reach Vyzorix EDA's server. Check your internet connection and try again.";

/** What an auth call's error says to the person who made it. */
export function describeAuthError(aMessage: string): string {
  if (/invalid login credentials/i.test(aMessage)) return INCORRECT_PASSWORD_MESSAGE;

  if (
    /NetworkError when attempting to fetch|Failed to fetch|Load failed|fetch failed/i.test(aMessage)
  )
    return NETWORK_ERROR_MESSAGE;

  return aMessage;
}
