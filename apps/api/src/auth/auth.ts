import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, SetMetadata, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import jwt from 'jsonwebtoken';
import type { Container } from '@ordexhaust/runtime';
import { CONTAINER } from '../tokens';

export type Role = 'owner' | 'admin' | 'agent' | 'viewer';
const RANK: Record<Role, number> = { viewer: 0, agent: 1, admin: 2, owner: 3 };

export interface AuthUser {
  id: string;
  email: string;
  /** business_id -> role; key '*' = every business */
  roles: Record<string, Role>;
}

export function signToken(user: { id: string; email: string }, secret: string) {
  return jwt.sign({ sub: user.id, email: user.email }, secret, { expiresIn: '12h' });
}

export async function loadAuthUser(app: Container, token: string): Promise<AuthUser> {
  let payload: jwt.JwtPayload;
  try {
    payload = jwt.verify(token, app.env.JWT_SECRET) as jwt.JwtPayload;
  } catch {
    throw new UnauthorizedException('invalid token');
  }
  const u = (await app.pool.query(`SELECT id, email FROM users WHERE id = $1 AND is_active`, [payload.sub])).rows[0];
  if (!u) throw new UnauthorizedException('user disabled');
  const roles: Record<string, Role> = {};
  for (const r of (await app.pool.query(`SELECT business_id, role FROM user_business_roles WHERE user_id = $1`, [u.id])).rows) {
    roles[r.business_id ?? '*'] = r.role;
  }
  return { id: u.id, email: u.email, roles };
}

/** Highest role the user holds for a business (global roles count everywhere). */
export function roleFor(user: AuthUser, businessId: string | null): Role | null {
  const cands = [user.roles['*'], businessId ? user.roles[businessId] : undefined].filter(Boolean) as Role[];
  return cands.sort((a, b) => RANK[b] - RANK[a])[0] ?? null;
}

export function assertRole(user: AuthUser, businessId: string | null, min: Role) {
  const r = roleFor(user, businessId);
  if (!r || RANK[r] < RANK[min]) throw new ForbiddenException(`requires ${min}`);
}

export function businessIdsFor(user: AuthUser, all: string[]): string[] {
  return user.roles['*'] ? all : Object.keys(user.roles).filter((k) => k !== '*');
}

export const PUBLIC = 'isPublic';
export const Public = () => SetMetadata(PUBLIC, true);

@Injectable()
export class JwtGuard implements CanActivate {
  constructor(@Inject(CONTAINER) private readonly app: Container, @Inject(Reflector) private readonly reflector: Reflector) {}
  async canActivate(ctx: ExecutionContext) {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest();
    const h: string | undefined = req.headers.authorization;
    if (!h?.startsWith('Bearer ')) throw new UnauthorizedException();
    req.user = await loadAuthUser(this.app, h.slice(7));
    return true;
  }
}

export const CurrentUser = createParamDecorator((_d: unknown, ctx: ExecutionContext): AuthUser => ctx.switchToHttp().getRequest().user);
