import { describe, it, expect } from 'vitest';
import { transition, checkOutbound, ConversationState as S } from '../src';

describe('state machine', () => {
  it('a human message from the app takes over from AI', () => {
    const r = transition(S.AI_ACTIVE, 'HUMAN_MESSAGE', 'APP_ECHO');
    expect(r).toMatchObject({ allowed: true, to: S.HUMAN_ACTIVE, bumpVersion: true });
  });
  it('a human message while already HUMAN_ACTIVE still bumps the version', () => {
    expect(transition(S.HUMAN_ACTIVE, 'HUMAN_MESSAGE', 'APP_ECHO').bumpVersion).toBe(true);
  });
  it('customers can never resume the AI', () => {
    for (const from of [S.HUMAN_ACTIVE, S.AI_PAUSED, S.HANDOFF_REQUIRED]) {
      expect(transition(from, 'RESUME', 'CUSTOMER').allowed).toBe(false);
      expect(transition(from, 'CUSTOMER_REOPEN', 'CUSTOMER').to).toBe(from);
    }
  });
  it('users can resume', () => {
    expect(transition(S.HUMAN_ACTIVE, 'RESUME', 'USER')).toMatchObject({ allowed: true, to: S.AI_ACTIVE });
  });
  it('closed conversation reopens to AI on customer message', () => {
    expect(transition(S.CLOSED, 'CUSTOMER_REOPEN', 'CUSTOMER').to).toBe(S.AI_ACTIVE);
  });
});

describe('outbound guard', () => {
  const now = new Date('2026-12-10T10:00:00Z');
  const base = {
    origin: 'AI' as const,
    state: S.AI_ACTIVE,
    stateVersion: 3,
    expectedStateVersion: 3,
    lastCustomerMessageAt: new Date('2026-12-10T09:59:00Z'),
    now,
  };
  it('allows a fresh AI reply', () => expect(checkOutbound(base).ok).toBe(true));
  it('blocks after takeover (stale version)', () =>
    expect(checkOutbound({ ...base, stateVersion: 4 })).toMatchObject({ ok: false, code: 'STALE_VERSION' }));
  it('blocks when not AI_ACTIVE', () =>
    expect(checkOutbound({ ...base, state: S.HUMAN_ACTIVE })).toMatchObject({ ok: false, code: 'STATE_NOT_AI' }));
  it('blocks free text outside the 24h window', () =>
    expect(checkOutbound({ ...base, lastCustomerMessageAt: new Date('2026-12-09T09:00:00Z') })).toMatchObject({
      ok: false,
      code: 'OUTSIDE_WINDOW',
    }));
  it('no 24h window when the provider has none (scan QR mode)', () =>
    expect(checkOutbound({ ...base, lastCustomerMessageAt: new Date('2026-12-09T09:00:00Z'), windowApplies: false }).ok).toBe(true));
  it('human dashboard replies ignore AI state but respect the window', () => {
    expect(checkOutbound({ ...base, origin: 'HUMAN_DASHBOARD', state: S.HUMAN_ACTIVE, expectedStateVersion: null }).ok).toBe(true);
  });
});
