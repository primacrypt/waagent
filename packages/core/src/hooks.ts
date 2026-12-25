export type AiMode = 'reply' | 'resume_continue';

/** Side effects the core asks the outside world to perform AFTER a transaction commits. */
export interface CoreHooks {
  scheduleAiReply?(conversationId: string, triggerMessageId: string | null, mode: AiMode): Promise<void>;
  cancelAiReply?(conversationId: string): Promise<void>;
  scheduleOutbound?(outboundId: string, delayMs?: number): Promise<void>;
  publish?(event: CoreEvent): Promise<void>;
  /** Apakah jendela layanan 24 jam WhatsApp berlaku untuk provider yang aktif (false untuk mode scan QR). */
  customerServiceWindow?(): boolean;
}

export type CoreEvent =
  | { type: 'conversation.state'; conversationId: string; state: string; stateVersion: number }
  | { type: 'message.new'; conversationId: string; messageId: string }
  | { type: 'message.status'; conversationId: string; providerMessageId: string; status: string }
  | { type: 'account.alert'; event: string };

/** Collects post-commit effects inside a transaction and runs them after COMMIT. */
export class Effects {
  private fns: Array<() => Promise<void> | void> = [];
  add(fn: (() => Promise<void> | void) | undefined) {
    if (fn) this.fns.push(fn);
  }
  async run() {
    for (const f of this.fns) {
      try {
        await f();
      } catch (e) {
        // Effects are best-effort: state is already committed and guarded in the DB.
        console.error('[effects]', (e as Error).message);
      }
    }
  }
}
