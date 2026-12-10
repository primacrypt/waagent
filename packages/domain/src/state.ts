/**
 * Conversation state machine.
 *
 * Rule: every human action bumps state_version. An AI reply may only be sent
 * when the conversation is still AI_ACTIVE and its state_version equals the
 * version captured when the AI job started.
 */
export const ConversationState = {
  AI_ACTIVE: 'AI_ACTIVE',
  HUMAN_ACTIVE: 'HUMAN_ACTIVE',
  AI_PAUSED: 'AI_PAUSED',
  HANDOFF_REQUIRED: 'HANDOFF_REQUIRED',
  CLOSED: 'CLOSED',
} as const;
export type ConversationState = (typeof ConversationState)[keyof typeof ConversationState];

export type ActorType = 'CUSTOMER' | 'AI' | 'USER' | 'SYSTEM' | 'APP_ECHO';

export type TransitionTrigger =
  | 'HUMAN_MESSAGE' // echo from the phone app or a reply sent from the dashboard
  | 'TAKEOVER' // dashboard "Take Over" button
  | 'HANDOFF' // AI is unsure / needs approval / outside the 24h window
  | 'PAUSE'
  | 'RESUME'
  | 'CLOSE'
  | 'CUSTOMER_REOPEN'; // a customer message on a CLOSED conversation

export interface TransitionResult {
  allowed: boolean;
  to: ConversationState;
  /** true when state_version must be incremented */
  bumpVersion: boolean;
  reason?: string;
}

const S = ConversationState;

/**
 * Pure transition function. It never performs I/O, so the same rules are used by
 * the API, the workers and the tests.
 */
export function transition(
  from: ConversationState,
  trigger: TransitionTrigger,
  actor: ActorType,
): TransitionResult {
  const deny = (reason: string): TransitionResult => ({ allowed: false, to: from, bumpVersion: false, reason });

  switch (trigger) {
    case 'HUMAN_MESSAGE':
      if (actor !== 'USER' && actor !== 'APP_ECHO') return deny('only humans send human messages');
      if (from === S.CLOSED) return { allowed: true, to: S.HUMAN_ACTIVE, bumpVersion: true };
      // Always bump: a human message while already HUMAN_ACTIVE still invalidates in-flight AI work.
      return { allowed: true, to: from === S.AI_PAUSED ? S.AI_PAUSED : S.HUMAN_ACTIVE, bumpVersion: true };

    case 'TAKEOVER':
      if (actor !== 'USER') return deny('takeover requires a user');
      if (from === S.HUMAN_ACTIVE) return { allowed: true, to: from, bumpVersion: false, reason: 'already human' };
      if (from === S.CLOSED) return deny('conversation closed');
      return { allowed: true, to: S.HUMAN_ACTIVE, bumpVersion: true };

    case 'HANDOFF':
      if (from !== S.AI_ACTIVE) return deny('handoff only from AI_ACTIVE');
      if (actor !== 'AI' && actor !== 'SYSTEM') return deny('handoff is raised by AI or system');
      return { allowed: true, to: S.HANDOFF_REQUIRED, bumpVersion: true };

    case 'PAUSE':
      if (actor !== 'USER') return deny('pause requires a user');
      if (from !== S.AI_ACTIVE && from !== S.HUMAN_ACTIVE) return deny(`cannot pause from ${from}`);
      return { allowed: true, to: S.AI_PAUSED, bumpVersion: true };

    case 'RESUME':
      // Customers can never re-enable the AI.
      if (actor !== 'USER') return deny('resume requires a user');
      if (from === S.AI_ACTIVE) return { allowed: true, to: from, bumpVersion: false, reason: 'already AI' };
      if (from === S.CLOSED) return deny('conversation closed');
      return { allowed: true, to: S.AI_ACTIVE, bumpVersion: true };

    case 'CLOSE':
      if (actor !== 'USER') return deny('close requires a user');
      if (from === S.CLOSED) return { allowed: true, to: from, bumpVersion: false };
      return { allowed: true, to: S.CLOSED, bumpVersion: true };

    case 'CUSTOMER_REOPEN':
      if (actor !== 'CUSTOMER') return deny('reopen is triggered by a customer message');
      if (from !== S.CLOSED) return { allowed: true, to: from, bumpVersion: false };
      return { allowed: true, to: S.AI_ACTIVE, bumpVersion: true };
  }
}

/** Should an inbound customer message trigger an AI reply job? */
export function aiShouldReply(state: ConversationState): boolean {
  return state === S.AI_ACTIVE;
}
