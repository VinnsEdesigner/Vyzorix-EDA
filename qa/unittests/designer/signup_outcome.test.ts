// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * How a sign-in failure is worded, and how far along a sign-in has got.
 *
 * `signUpOutcome`'s suite used to sit here: it decoded the three non-error
 * shapes a hosted sign-up could answer. That function had no caller left once
 * the hosted auth service was removed, so both the function and its fixtures
 * are gone; what remains is the wording the form still shows.
 */
import { describe, expect, it } from 'vitest';
import {
  describeAuthError,
  INCORRECT_PASSWORD_MESSAGE,
  NETWORK_ERROR_MESSAGE,
} from '@vyzorix/designer/src/auth/signup_outcome.js';
import { progressPercent } from '@vyzorix/designer/src/auth/auth_progress.js';

/**
 * A request that never reached the server reads as one plain sentence, in every browser's
 * wording - the Firefox one is what sign-up showed: "NetworkError when attempting to fetch
 * resource." (the real message carried the old account host in parentheses; the shape is
 * what matters, so the host here is a placeholder).
 */
describe('describeAuthError', () => {
  it('says a request that never arrived in plain words, whichever browser said it', () => {
    for (const raw of [
      'NetworkError when attempting to fetch resource. (auth.example.com)',
      'Failed to fetch',
      'Load failed',
      'TypeError: fetch failed',
    ])
      expect(describeAuthError(raw), raw).toBe(NETWORK_ERROR_MESSAGE);
  });

  it('keeps the wrong-password wording, and passes anything else through', () => {
    expect(describeAuthError('Invalid login credentials')).toBe(INCORRECT_PASSWORD_MESSAGE);
    expect(describeAuthError('Email rate limit exceeded')).toBe('Email rate limit exceeded');
  });
});

describe('progressPercent', () => {
  const at = (step: number, steps: number, expectMs: number) => ({
    stage: { label: '', why: '', expectMs },
    step,
    steps,
    startedAt: 1000,
  });

  it('counts the stages done and this one by its usual time', () => {
    expect(progressPercent(at(1, 3, 1000), 1000)).toBe(0);
    expect(progressPercent(at(1, 3, 1000), 1500)).toBe(17);
    expect(progressPercent(at(2, 3, 1000), 1000)).toBe(33);
  });

  it('waits short of the next stage when one runs long, rather than claiming it done', () => {
    expect(progressPercent(at(3, 3, 1000), 60_000)).toBe(98);
    expect(progressPercent(at(1, 2, 1000), 60_000)).toBeLessThan(50);
  });
});
