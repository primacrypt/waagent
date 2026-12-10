export type ConvState = 'AI_ACTIVE' | 'HUMAN_ACTIVE' | 'AI_PAUSED' | 'HANDOFF_REQUIRED' | 'CLOSED';

export interface ConversationListItem {
  id: string;
  state: ConvState;
  state_version: string;
  unread_count: number;
  last_message_at: string | null;
  active_business_id: string | null;
  business_name: string | null;
  wa_id: string;
  profile_name: string | null;
  last_body: string | null;
}

export interface Message {
  id: string;
  direction: 'IN' | 'OUT';
  source: 'CUSTOMER' | 'AI' | 'HUMAN_DASHBOARD' | 'HUMAN_APP' | 'SYSTEM' | 'HISTORY';
  body: string | null;
  type: string;
  status: string | null;
  created_at: string;
}

export interface ConvEvent {
  type: string;
  from_state: string | null;
  to_state: string | null;
  actor_type: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface ConversationDetail {
  conversation: {
    id: string;
    state: ConvState;
    state_version: string;
    wa_id: string;
    profile_name: string | null;
    business_name: string | null;
    active_business_id: string | null;
    last_customer_message_at: string | null;
    created_at: string;
  };
  messages: Message[];
  events: ConvEvent[];
  lastAiRun: LastAiRun | null;
}

export interface Business {
  id: string;
  slug: string;
  name: string;
  routing_keywords: string[];
  system_prompt: string;
}

export interface Stats {
  total: number;
  active: number;
  ai_active: number;
  human_active: number;
  handoff_required: number;
}

export const STATE_LABEL: Record<ConvState, string> = {
  AI_ACTIVE: 'AI aktif',
  HUMAN_ACTIVE: 'Manusia',
  AI_PAUSED: 'AI dijeda',
  HANDOFF_REQUIRED: 'Butuh admin',
  CLOSED: 'Ditutup',
};

export interface LastAiRun {
  id: string;
  decision: string | null;
  model: string;
  latencyMs: number | null;
  createdAt: string;
  error: string | null;
  references: Array<{ id: string; title: string; excerpt: string }>;
}
