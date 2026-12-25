import { ConversationState } from './state';

export const CUSTOMER_SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface OutboundCheckInput {
  origin: 'AI' | 'HUMAN_DASHBOARD';
  state: ConversationState;
  stateVersion: number;
  expectedStateVersion: number | null;
  lastCustomerMessageAt: Date | null;
  /** id-ordering: newest customer message the AI saw when generating */
  aiInputLastMessageAt?: Date | null;
  now: Date;
  isTemplate?: boolean;
  /** false = provider tanpa jendela 24 jam (mode scan QR). Default true. */
  windowApplies?: boolean;
}

export type OutboundDecision =
  | { ok: true }
  | { ok: false; code: 'STATE_NOT_AI' | 'STALE_VERSION' | 'OUTSIDE_WINDOW' | 'NEWER_CUSTOMER_MESSAGE'; detail: string };

/**
 * Outbound guard. Evaluated inside a transaction holding the conversation row lock,
 * right before a message is handed to the WhatsApp provider.
 */
export function checkOutbound(i: OutboundCheckInput): OutboundDecision {
  const inWindow =
    i.lastCustomerMessageAt !== null && i.now.getTime() - i.lastCustomerMessageAt.getTime() <= CUSTOMER_SERVICE_WINDOW_MS;
  if (!inWindow && !i.isTemplate && i.windowApplies !== false) {
    return { ok: false, code: 'OUTSIDE_WINDOW', detail: 'free-form messages need a customer message within 24h' };
  }
  if (i.origin === 'HUMAN_DASHBOARD') return { ok: true };

  if (i.state !== ConversationState.AI_ACTIVE) {
    return { ok: false, code: 'STATE_NOT_AI', detail: `state is ${i.state}` };
  }
  if (i.expectedStateVersion === null || i.expectedStateVersion !== i.stateVersion) {
    return { ok: false, code: 'STALE_VERSION', detail: `expected v${i.expectedStateVersion}, now v${i.stateVersion}` };
  }
  if (i.aiInputLastMessageAt && i.lastCustomerMessageAt && i.lastCustomerMessageAt > i.aiInputLastMessageAt) {
    return { ok: false, code: 'NEWER_CUSTOMER_MESSAGE', detail: 'customer wrote again; regenerate' };
  }
  return { ok: true };
}
