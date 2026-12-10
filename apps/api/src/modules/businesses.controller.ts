import { BadRequestException, Body, Controller, Get, Inject, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { UnsupportedFileError } from '@ordexhaust/ai';
import { z } from 'zod';
import type { Container } from '@ordexhaust/runtime';
import { AuthUser, CurrentUser, assertRole } from '../auth/auth';
import { CONTAINER } from '../tokens';
import { parse } from '../validate';

const BusinessBody = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,40}$/),
  name: z.string().min(2).max(100),
  routingKeywords: z.array(z.string().min(2)).default([]),
  systemPrompt: z.string().max(8000).default(''),
  policies: z.record(z.string(), z.unknown()).default({}),
  operatingHours: z.record(z.string(), z.unknown()).default({}),
});

const Ingest = z.object({
  title: z.string().min(1).max(200),
  kind: z.enum(['faq', 'product', 'policy', 'general']),
  format: z.enum(['text', 'csv', 'faq']),
  content: z.string().min(1).max(2_000_000),
  filename: z.string().optional(),
});

const IngestFile = z.object({
  title: z.string().min(1).max(200),
  kind: z.enum(['faq', 'product', 'policy', 'general']),
  filename: z.string().min(3).max(255),
  dataBase64: z.string().min(4).max(20_000_000), // ~15 MB file
});

@Controller('businesses')
export class BusinessesController {
  constructor(@Inject(CONTAINER) private readonly app: Container) {}

  @Get()
  async list(@CurrentUser() user: AuthUser) {
    const rows = (await this.app.pool.query(`SELECT id, slug, name, routing_keywords, system_prompt, policies, operating_hours, is_active FROM businesses ORDER BY name`)).rows;
    return user.roles['*'] ? rows : rows.filter((b) => user.roles[b.id]);
  }

  @Post()
  async create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    assertRole(user, null, 'admin');
    const b = parse(BusinessBody, body);
    const r = await this.app.pool.query(
      `INSERT INTO businesses (slug, name, routing_keywords, system_prompt, policies, operating_hours) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [b.slug, b.name, b.routingKeywords, b.systemPrompt, b.policies, b.operatingHours],
    );
    await this.app.pool.query(`INSERT INTO audit_logs (user_id, business_id, action) VALUES ($1,$2,'business.create')`, [user.id, r.rows[0].id]);
    return r.rows[0];
  }

  @Patch(':id')
  async update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    assertRole(user, id, 'admin');
    const b = parse(BusinessBody.partial(), body);
    const r = await this.app.pool.query(
      `UPDATE businesses SET name = COALESCE($2, name), routing_keywords = COALESCE($3, routing_keywords), system_prompt = COALESCE($4, system_prompt),
         policies = COALESCE($5, policies), operating_hours = COALESCE($6, operating_hours) WHERE id = $1 RETURNING *`,
      [id, b.name ?? null, b.routingKeywords ?? null, b.systemPrompt ?? null, b.policies ?? null, b.operatingHours ?? null],
    );
    await this.app.pool.query(`INSERT INTO audit_logs (user_id, business_id, action, data) VALUES ($1,$2,'business.update',$3)`, [user.id, id, b]);
    return r.rows[0];
  }

  // ----- knowledge -----
  @Get(':id/knowledge')
  async knowledge(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    assertRole(user, id, 'viewer');
    return this.app.knowledge.list(id);
  }

  @Post(':id/knowledge')
  async ingest(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    assertRole(user, id, 'admin');
    return this.app.knowledge.ingest({ businessId: id, userId: user.id, ...parse(Ingest, body) });
  }

  /** PDF, Word (.docx), Excel (.xlsx), CSV or TXT, sent as base64 JSON. Becomes a draft like any other document. */
  @Post(':id/knowledge/file')
  async ingestFile(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    assertRole(user, id, 'admin');
    const b = parse(IngestFile, body);
    try {
      return await this.app.knowledge.ingestFile({ businessId: id, userId: user.id, title: b.title, kind: b.kind, filename: b.filename, data: Buffer.from(b.dataBase64, 'base64') });
    } catch (e) {
      if (e instanceof UnsupportedFileError) throw new BadRequestException(e.message);
      if ((e as Error).message === 'document has no content') throw new BadRequestException('File tidak berisi teks yang bisa dipakai.');
      if (/Embedding provider/.test((e as Error).message)) throw e;
      throw new BadRequestException(`File tidak bisa dibaca: ${(e as Error).message.slice(0, 200)}`);
    }
  }

  @Post(':id/knowledge/:docId/publish')
  async publish(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('docId', ParseUUIDPipe) docId: string) {
    assertRole(user, id, 'owner');
    await this.app.knowledge.publish(id, docId, user.id);
    return { ok: true };
  }

  @Get(':id/knowledge/search')
  async search(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query('q') q: string) {
    assertRole(user, id, 'viewer');
    return this.app.knowledge.search(id, q ?? '', 8);
  }

  // ----- communication style -----
  @Post(':id/style/import')
  async importStyle(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    assertRole(user, id, 'admin');
    const b = parse(z.object({ ownerNames: z.array(z.string().min(1)).min(1), raw: z.string().min(10).max(20_000_000) }), body);
    return this.app.style.importChatExport({ businessId: id, ownerNames: b.ownerNames, raw: b.raw, userId: user.id });
  }

  @Get(':id/style/examples')
  async examples(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query('status') status?: string) {
    assertRole(user, id, 'viewer');
    return this.app.style.listExamples(id, status);
  }

  @Get(':id/style/profiles')
  async profiles(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    assertRole(user, id, 'viewer');
    return this.app.style.listProfiles(id);
  }

  @Post(':id/style/examples/:exampleId/review')
  async review(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('exampleId', ParseUUIDPipe) exampleId: string, @Body() body: unknown) {
    assertRole(user, id, 'owner');
    const b = parse(z.object({ approve: z.boolean() }), body);
    await this.app.style.reviewExample(id, exampleId, b.approve, user.id);
    return { ok: true };
  }

  @Post(':id/style/profiles/:profileId/approve')
  async approveProfile(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('profileId', ParseUUIDPipe) profileId: string, @Body() body: unknown) {
    assertRole(user, id, 'owner');
    const b = parse(z.object({ edits: z.record(z.string(), z.unknown()).optional() }), body ?? {});
    await this.app.style.approveProfile(id, profileId, user.id, b.edits as never);
    return { ok: true };
  }
}
