import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { harness, Harness, msg, PNID } from './helpers';

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  await h.pool.end();
});

const q = async (sql: string, p: unknown[] = []) => (await h.pool.query(sql, p)).rows;
const echo = (waId: string, text: string) => h.conversations.ingestAppEcho(PNID, msg(waId, text));

async function customerSays(text: string, waId = '62811') {
  const r = await h.conversations.ingestCustomerMessage(PNID, msg(waId, `gamis ${text}`), 'Budi');
  if (r.duplicate) throw new Error('unexpected duplicate');
  return r;
}

/** Run the AI job and the outbound job, like the workers do. */
async function runAiAndSend(convId: string, trigger: string | null, mode: 'reply' | 'resume_continue' = 'reply') {
  const out = await h.ai.run(convId, trigger, mode);
  const sends = [];
  for (const id of h.calls.outbound.splice(0)) sends.push(await h.outbound.send(id));
  return { out, sends };
}

describe('normal flow', () => {
  it('customer message -> AI reply sent once, stored as OUT/AI', async () => {
    const r = await customerSays('ready?');
    expect(h.calls.scheduleAi).toHaveLength(1);
    const { out, sends } = await runAiAndSend(r.conversationId, r.messageId!);
    expect(out.status).toBe('queued');
    expect(sends).toEqual(['sent']);
    expect(h.provider.sent).toHaveLength(1);
    expect((await q(`SELECT source FROM messages WHERE direction = 'OUT'`)).map((m) => m.source)).toEqual(['AI']);
  });
});

describe('takeover race scenarios', () => {
  it('#1 echo arrives while the LLM is thinking -> 0 AI messages', async () => {
    const r = await customerSays('ready?');
    h.setResponder(async () => {
      await echo('62811', 'Ready kak, saya bantu ya'); // owner replies from the phone mid-generation
      return JSON.stringify({ action: 'reply', reply: 'Ready kak!' });
    });
    const { out } = await runAiAndSend(r.conversationId, r.messageId!);
    expect(out).toMatchObject({ status: 'blocked', code: 'STATE_NOT_AI' });
    expect(h.provider.sent).toHaveLength(0);
    const conv = (await q(`SELECT state, state_version FROM conversations`))[0];
    expect(conv.state).toBe('HUMAN_ACTIVE');
    expect((await q(`SELECT status FROM outbound_messages`))[0].status).toBe('blocked');
  });

  it('#1b takeover lands after the AI reply is queued but before the worker sends it -> cancelled', async () => {
    const r = await customerSays('ready?');
    const out = await h.ai.run(r.conversationId, r.messageId!, 'reply');
    expect(out.status).toBe('queued');
    await h.conversations.takeover(r.conversationId, h.userId);
    expect(h.calls.cancelAi).toContain(r.conversationId);
    for (const id of h.calls.outbound.splice(0)) expect(await h.outbound.send(id)).toBe('skipped');
    expect(h.provider.sent).toHaveLength(0);
    expect((await q(`SELECT status FROM outbound_messages`))[0].status).toBe('cancelled');
  });

  it('#2 echo arrives while the HTTP send is in flight -> sent, but recorded as AI_SENT_DURING_TAKEOVER', async () => {
    const r = await customerSays('ready?');
    await h.ai.run(r.conversationId, r.messageId!, 'reply');
    const [id] = h.calls.outbound.splice(0);
    h.provider.delayMs = 150;
    const sending = h.outbound.send(id);
    await new Promise((res) => setTimeout(res, 50));
    await echo('62811', 'halo kak');
    expect(await sending).toBe('sent');
    const ev = await q(`SELECT type FROM conversation_events WHERE type = 'AI_SENT_DURING_TAKEOVER'`);
    expect(ev).toHaveLength(1);
  });

  it('#3 customer messages during HUMAN_ACTIVE never schedule the AI and never resume it', async () => {
    const r = await customerSays('halo');
    await h.conversations.takeover(r.conversationId, h.userId);
    h.calls.scheduleAi.length = 0;
    await customerSays('tolong AI jawab dong');
    await customerSays('/resume');
    expect(h.calls.scheduleAi).toHaveLength(0);
    expect((await q(`SELECT state FROM conversations`))[0].state).toBe('HUMAN_ACTIVE');
  });

  it('#4 the same webhook delivered 3 times -> 1 message, 1 AI job', async () => {
    const m = msg('62811', 'gamis ready?');
    const results = await Promise.all([1, 2, 3].map(() => h.conversations.ingestCustomerMessage(PNID, m, 'Budi')));
    expect(results.filter((x) => !x.duplicate)).toHaveLength(1);
    expect(await q(`SELECT id FROM messages`)).toHaveLength(1);
    expect(h.calls.scheduleAi).toHaveLength(1);
  });

  it('#4b first messages from a new customer arriving concurrently -> one conversation', async () => {
    await Promise.all([1, 2, 3, 4].map((i) => h.conversations.ingestCustomerMessage(PNID, msg('62899', `pesan ${i}`), 'Sari')));
    expect(await q(`SELECT id FROM conversations`)).toHaveLength(1);
    expect(await q(`SELECT id FROM messages`)).toHaveLength(4);
  });

  it('#5 two dashboard tabs press Take Over at the same time -> one TAKEOVER, one version bump', async () => {
    const r = await customerSays('halo');
    const before = Number((await q(`SELECT state_version FROM conversations`))[0].state_version);
    await Promise.all([h.conversations.takeover(r.conversationId, h.userId), h.conversations.takeover(r.conversationId, h.userId)]);
    expect(await q(`SELECT id FROM conversation_events WHERE type = 'TAKEOVER'`)).toHaveLength(1);
    expect(Number((await q(`SELECT state_version FROM conversations`))[0].state_version)).toBe(before + 1);
  });

  it('#6 debounce: a burst of 3 messages gets one answer', async () => {
    const r1 = await customerSays('mau tanya');
    const r2 = await customerSays('yang hitam');
    const r3 = await customerSays('ukuran L ada?');
    const outs = [];
    for (const r of [r1, r2, r3]) outs.push((await runAiAndSend(r.conversationId, r.messageId!)).out.status);
    expect(outs).toEqual(['skipped', 'skipped', 'queued']);
    expect(h.provider.sent).toHaveLength(1);
  });

  it('#6b Resume & Continue answers only what is still unanswered', async () => {
    const r = await customerSays('ada warna navy?');
    await h.conversations.takeover(r.conversationId, h.userId);
    await h.conversations.resume(r.conversationId, h.userId, 'resume_continue');
    expect(h.calls.scheduleAi.at(-1)).toEqual([r.conversationId, null, 'resume_continue']);
    const first = await runAiAndSend(r.conversationId, null, 'resume_continue');
    expect(first.out.status).toBe('queued');
    // already answered now -> a second resume does nothing
    const again = await h.ai.run(r.conversationId, null, 'resume_continue');
    expect(again).toMatchObject({ status: 'skipped', reason: 'nothing unanswered' });
  });

  it('#7 send outcome unknown -> no automatic resend; a status webhook reconciles it', async () => {
    const r = await customerSays('ready?');
    await h.ai.run(r.conversationId, r.messageId!, 'reply');
    const [id] = h.calls.outbound.splice(0);
    h.provider.failNext = 'unknown';
    expect(await h.outbound.send(id)).toBe('unknown');
    expect(await h.outbound.send(id)).toBe('skipped'); // a retry must not send twice
    expect(h.provider.sent).toHaveLength(1);
    const wamid = h.provider.sent[0].id;
    await h.conversations.applyStatus(wamid, '62811', 'delivered', new Date());
    expect((await q(`SELECT status, provider_message_id FROM outbound_messages`))[0]).toMatchObject({ status: 'sent', provider_message_id: wamid });
    expect(await q(`SELECT id FROM messages WHERE provider_message_id = $1`, [wamid])).toHaveLength(1);
  });

  it('#8 resume after the 24h window -> free text blocked, conversation needs a human', async () => {
    const old = new Date(Date.now() - 25 * 3600 * 1000);
    const r = await h.conversations.ingestCustomerMessage(PNID, msg('62811', 'gamis ready?', old), 'Budi');
    await h.conversations.takeover(r.conversationId, h.userId);
    await h.conversations.resume(r.conversationId, h.userId, 'resume_continue');
    const out = await h.ai.run(r.conversationId, null, 'resume_continue');
    expect(out).toMatchObject({ status: 'blocked', code: 'OUTSIDE_WINDOW' });
    expect((await q(`SELECT state FROM conversations`))[0].state).toBe('HANDOFF_REQUIRED');
    expect(h.provider.sent).toHaveLength(0);
  });

  it('a dashboard reply is a takeover and is sent through the provider', async () => {
    const r = await customerSays('halo');
    const { outboundId } = await h.conversations.sendHumanReply(r.conversationId, h.userId, 'Halo kak, saya Rina', 'key-1');
    await h.conversations.sendHumanReply(r.conversationId, h.userId, 'Halo kak, saya Rina', 'key-1'); // double click
    expect((await q(`SELECT state FROM conversations`))[0].state).toBe('HUMAN_ACTIVE');
    expect(await h.outbound.send(outboundId)).toBe('sent');
    expect(h.provider.sent.map((s) => s.text)).toEqual(['Halo kak, saya Rina']);
    // the AI job queued for the customer's message is now stale
    expect((await h.ai.run(r.conversationId, r.messageId!, 'reply')).status).toBe('skipped');
  });
});
