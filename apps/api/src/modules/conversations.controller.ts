import { Body, Controller, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import type { Container } from '@ordexhaust/runtime';
import { AuthUser, CurrentUser, assertRole, businessIdsFor } from '../auth/auth';
import { CONTAINER } from '../tokens';
import { parse } from '../validate';

@Controller('conversations')
export class ConversationsController {
  constructor(@Inject(CONTAINER) private readonly app: Container) {}

  private async businessOf(id: string): Promise<string | null> {
    const r = await this.app.pool.query(`SELECT active_business_id FROM conversations WHERE id = $1`, [id]);
    if (!r.rowCount) throw new NotFoundException();
    return r.rows[0].active_business_id;
  }

  @Get('stats')
  stats() {
    return this.app.queries.stats();
  }

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query('businessId') businessId?: string, @Query('state') state?: string, @Query('q') q?: string) {
    const rows = await this.app.queries.listConversations({ businessId, state, search: q });
    if (user.roles['*']) return rows;
    const allowed = new Set(businessIdsFor(user, []));
    // Conversations whose business is still unknown are visible to every agent so they can be routed.
    return rows.filter((r) => !r.active_business_id || allowed.has(r.active_business_id));
  }

  @Get(':id')
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    assertRole(user, await this.businessOf(id), 'viewer');
    const r = await this.app.queries.getConversation(id);
    if (!r) throw new NotFoundException();
    return r;
  }

  @Post(':id/takeover')
  async takeover(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    assertRole(user, await this.businessOf(id), 'agent');
    return this.app.conversations.takeover(id, user.id);
  }

  @Post(':id/resume')
  async resume(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(z.object({ mode: z.enum(['reply', 'resume_continue']).default('reply') }), body ?? {});
    assertRole(user, await this.businessOf(id), 'agent');
    return this.app.conversations.resume(id, user.id, b.mode);
  }

  @Post(':id/pause')
  async pause(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    assertRole(user, await this.businessOf(id), 'agent');
    return this.app.conversations.pause(id, user.id);
  }

  @Post(':id/close')
  async close(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    assertRole(user, await this.businessOf(id), 'agent');
    return this.app.conversations.close(id, user.id);
  }

  @Post(':id/reply')
  async reply(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(z.object({ text: z.string().min(1).max(4096), idempotencyKey: z.string().min(8).max(100).optional() }), body);
    assertRole(user, await this.businessOf(id), 'agent');
    return this.app.conversations.sendHumanReply(id, user.id, b.text, b.idempotencyKey);
  }

  @Post(':id/business')
  async setBusiness(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(z.object({ businessId: z.string().uuid() }), body);
    assertRole(user, b.businessId, 'agent');
    await this.app.pool.query(`UPDATE conversations SET active_business_id = $2 WHERE id = $1`, [id, b.businessId]);
    await this.app.pool.query(
      `INSERT INTO conversation_events (conversation_id, type, state_version, actor_type, actor_id, payload) SELECT id, 'BUSINESS_SWITCHED', state_version, 'USER', $2, $3 FROM conversations WHERE id = $1`,
      [id, user.id, { to: b.businessId, reason: 'manual' }],
    );
    return { ok: true };
  }
}
