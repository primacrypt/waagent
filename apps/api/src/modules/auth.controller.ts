import { BadRequestException, Body, Controller, Get, Inject, Post, UnauthorizedException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import bcrypt from 'bcryptjs';
import { authenticator } from 'otplib';
import { z } from 'zod';
import type { Container } from '@ordexhaust/runtime';
import { AuthUser, CurrentUser, Public, signToken } from '../auth/auth';
import { decryptSecret, encryptSecret } from '../crypto';
import { CONTAINER } from '../tokens';
import { parse } from '../validate';

const Login = z.object({ email: z.string().email(), password: z.string().min(1), otp: z.string().regex(/^\d{6}$/).optional() });

@Controller('auth')
export class AuthController {
  constructor(@Inject(CONTAINER) private readonly app: Container) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  async login(@Body() body: unknown) {
    const b = parse(Login, body);
    const u = (await this.app.pool.query(`SELECT id, email, password_hash, mfa_secret_enc FROM users WHERE lower(email) = lower($1) AND is_active`, [b.email])).rows[0];
    const ok = u && (await bcrypt.compare(b.password, u.password_hash));
    if (!ok) throw new UnauthorizedException('wrong email or password');
    const isAdmin = (await this.app.pool.query(`SELECT 1 FROM user_business_roles WHERE user_id = $1 AND role IN ('owner','admin')`, [u.id])).rowCount;
    if (u.mfa_secret_enc) {
      if (!b.otp) throw new UnauthorizedException('otp_required');
      if (!authenticator.check(b.otp, decryptSecret(u.mfa_secret_enc, this.app.env.CREDENTIALS_KEY))) throw new UnauthorizedException('wrong otp');
    }
    await this.app.pool.query(`INSERT INTO audit_logs (user_id, action) VALUES ($1, 'auth.login')`, [u.id]);
    return { token: signToken(u, this.app.env.JWT_SECRET), mfaEnabled: Boolean(u.mfa_secret_enc), mfaRequiredButMissing: Boolean(isAdmin && !u.mfa_secret_enc) };
  }

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return user;
  }

  /** Step 1: generate a secret (shown as otpauth:// URI for an authenticator app). */
  @Post('mfa/setup')
  async mfaSetup(@CurrentUser() user: AuthUser) {
    const secret = authenticator.generateSecret();
    return { secret, otpauthUrl: authenticator.keyuri(user.email, 'ORDexhaust AI', secret) };
  }

  /** Step 2: confirm with a code; only then is MFA stored and enforced. */
  @Post('mfa/enable')
  async mfaEnable(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const b = parse(z.object({ secret: z.string().min(16), otp: z.string().regex(/^\d{6}$/) }), body);
    if (!authenticator.check(b.otp, b.secret)) throw new UnauthorizedException('wrong otp');
    await this.app.pool.query(`UPDATE users SET mfa_secret_enc = $2 WHERE id = $1`, [user.id, encryptSecret(b.secret, this.app.env.CREDENTIALS_KEY)]);
    await this.app.pool.query(`INSERT INTO audit_logs (user_id, action) VALUES ($1, 'auth.mfa.enable')`, [user.id]);
    return { ok: true };
  }

  /** Ganti password sendiri. Wajib password lama; password baru minimal 12 karakter. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('password')
  async changePassword(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const b = parse(z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(12, 'password baru minimal 12 karakter').max(200) }), body);
    const u = (await this.app.pool.query(`SELECT password_hash FROM users WHERE id = $1`, [user.id])).rows[0];
    if (!u || !(await bcrypt.compare(b.currentPassword, u.password_hash))) throw new UnauthorizedException('wrong_current_password');
    if (b.currentPassword === b.newPassword) throw new BadRequestException('password baru harus berbeda dari password lama');
    await this.app.pool.query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [user.id, await bcrypt.hash(b.newPassword, 12)]);
    await this.app.pool.query(`INSERT INTO audit_logs (user_id, action) VALUES ($1, 'auth.password.change')`, [user.id]);
    return { ok: true };
  }
}
