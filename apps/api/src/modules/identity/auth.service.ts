import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { DatabaseService } from '../../common/database/database.module';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedPrincipal } from './identity.types';

const WEB_SCOPES = [
  'slush:public',
  'slush:attendee:read',
  'slush:attendee:write',
  'slush:volunteer:read',
  'slush:volunteer:write',
  'slush:lead:read',
  'slush:lead:write',
];

@Injectable()
export class AuthService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  async login(
    email: string,
    password: string,
    ctx: { correlationId: string; ip?: string }
  ) {
    const userRes = await this.db.query<{
      id: string;
      email: string;
      password_hash: string;
      status: string;
      full_name: string;
    }>(
      `SELECT u.id, u.email, u.password_hash, u.status, up.full_name
       FROM users u
       LEFT JOIN user_profiles up ON up.user_id = u.id
       WHERE u.email = $1`,
      [email]
    );

    const user = userRes.rows[0];
    if (!user || user.status !== 'ACTIVE' || !bcrypt.compareSync(password, user.password_hash)) {
      throw new UnauthorizedException({
        title: 'Invalid credentials',
        detail: 'Email or password is incorrect.',
        code: 'INVALID_CREDENTIALS',
      });
    }

    const eventRes = await this.db.query<{ id: string }>(
      `SELECT id FROM events WHERE status = 'ACTIVE' ORDER BY starts_at DESC LIMIT 1`
    );
    const eventId = eventRes.rows[0]?.id;
    if (!eventId) {
      throw new Error('No active event found');
    }

    const accessToken = this.signAccessToken({
      userId: user.id,
      email: user.email,
      eventId,
      channel: 'WEB',
      scopes: WEB_SCOPES,
    });

    const refreshToken = crypto.randomBytes(32).toString('hex');
    const refreshHash = crypto.createHash('sha256').update(refreshToken).digest('hex');

    await this.db.withTransaction(async (client) => {
      await client.query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [user.id]);
      await client.query(
        `INSERT INTO oauth_tokens (token_hash, token_type, client_id, user_id, resource_uri, scopes, expires_at)
         VALUES ($1, 'REFRESH', 'slush-mcp-public-client', $2, 'web-session', $3, NOW() + interval '7 days')`,
        [refreshHash, user.id, WEB_SCOPES]
      );
      await this.audit.record(
        {
          correlationId: ctx.correlationId,
          actorUserId: user.id,
          channel: 'WEB',
          action: 'AUTH_LOGIN',
          resourceType: 'user',
          resourceId: user.id,
          ip: ctx.ip,
        },
        client
      );
    });

    return {
      accessToken,
      refreshToken,
      expiresIn: 900,
      user: { id: user.id, email: user.email, fullName: user.full_name },
    };
  }

  async refresh(refreshToken: string, ctx: { correlationId: string; ip?: string }) {
    const refreshHash = crypto.createHash('sha256').update(refreshToken).digest('hex');
    const tokenRes = await this.db.query<{
      id: string;
      user_id: string;
      email: string;
      scopes: string[];
    }>(
      `SELECT ot.id, ot.user_id, u.email, ot.scopes
       FROM oauth_tokens ot
       JOIN users u ON u.id = ot.user_id
       WHERE ot.token_hash = $1
         AND ot.token_type = 'REFRESH'
         AND ot.revoked_at IS NULL
         AND ot.expires_at > NOW()
         AND u.status = 'ACTIVE'`,
      [refreshHash]
    );

    const row = tokenRes.rows[0];
    if (!row) {
      throw new UnauthorizedException({
        title: 'Invalid refresh token',
        code: 'REFRESH_TOKEN_INVALID',
      });
    }

    const eventRes = await this.db.query<{ id: string }>(
      `SELECT id FROM events WHERE status = 'ACTIVE' ORDER BY starts_at DESC LIMIT 1`
    );
    const eventId = eventRes.rows[0]?.id;

    const newRefresh = crypto.randomBytes(32).toString('hex');
    const newRefreshHash = crypto.createHash('sha256').update(newRefresh).digest('hex');

    await this.db.withTransaction(async (client) => {
      await client.query('UPDATE oauth_tokens SET revoked_at = NOW() WHERE id = $1', [row.id]);
      await client.query(
        `INSERT INTO oauth_tokens (token_hash, token_type, client_id, user_id, resource_uri, scopes, expires_at)
         VALUES ($1, 'REFRESH', 'slush-mcp-public-client', $2, 'web-session', $3, NOW() + interval '7 days')`,
        [newRefreshHash, row.user_id, row.scopes]
      );
      await this.audit.record(
        {
          correlationId: ctx.correlationId,
          actorUserId: row.user_id,
          channel: 'WEB',
          action: 'AUTH_REFRESH',
          resourceType: 'user',
          resourceId: row.user_id,
          ip: ctx.ip,
        },
        client
      );
    });

    const accessToken = this.signAccessToken({
      userId: row.user_id,
      email: row.email,
      eventId,
      channel: 'WEB',
      scopes: row.scopes,
    });

    return { accessToken, refreshToken: newRefresh, expiresIn: 900 };
  }

  async logout(
    refreshToken: string | undefined,
    userId: string | undefined,
    ctx: { correlationId: string; ip?: string }
  ): Promise<void> {
    if (refreshToken) {
      const hash = crypto.createHash('sha256').update(refreshToken).digest('hex');
      await this.db.query('UPDATE oauth_tokens SET revoked_at = NOW() WHERE token_hash = $1', [
        hash,
      ]);
    }
    if (userId) {
      await this.audit.record({
        correlationId: ctx.correlationId,
        actorUserId: userId,
        channel: 'WEB',
        action: 'AUTH_LOGOUT',
        resourceType: 'user',
        resourceId: userId,
        ip: ctx.ip,
      });
    }
  }

  async getMe(principal: AuthenticatedPrincipal) {
    const profileRes = await this.db.query(
      `SELECT u.id, u.email, up.full_name, up.country, up.preferred_language
       FROM users u
       LEFT JOIN user_profiles up ON up.user_id = u.id
       WHERE u.id = $1`,
      [principal.userId]
    );

    const scopesRes = await this.db.query(
      `SELECT r.code AS role_code, r.name AS role_name, ura.event_id,
              t.id AS team_id, t.name AS team_name,
              oa.id AS operational_area_id, oa.name AS operational_area_name
       FROM user_role_assignments ura
       JOIN roles r ON r.id = ura.role_id
       LEFT JOIN teams t ON t.id = ura.team_id
       LEFT JOIN operational_areas oa ON oa.id = ura.operational_area_id
       WHERE ura.user_id = $1`,
      [principal.userId]
    );

    return {
      user: profileRes.rows[0],
      channel: principal.channel,
      scopes: principal.scopes,
      roleAssignments: scopesRes.rows,
    };
  }

  async recordConsent(
    principal: AuthenticatedPrincipal,
    body: { purpose: string; policyVersion: string; granted: boolean },
    ctx: { correlationId: string; ip?: string }
  ) {
    return this.db.withTransaction(async (client) => {
      const res = await client.query<{ id: string; granted_at: string }>(
        `INSERT INTO consent_records (user_id, purpose, policy_version, granted)
         VALUES ($1, $2, $3, $4)
         RETURNING id, granted_at`,
        [principal.userId, body.purpose, body.policyVersion, body.granted]
      );

      await this.audit.record(
        {
          correlationId: ctx.correlationId,
          actorUserId: principal.userId,
          channel: principal.channel,
          action: 'CONSENT_RECORDED',
          resourceType: 'consent_record',
          resourceId: res.rows[0].id,
          afterState: body,
          ip: ctx.ip,
        },
        client
      );

      return {
        consentId: res.rows[0].id,
        purpose: body.purpose,
        policyVersion: body.policyVersion,
        granted: body.granted,
        grantedAt: res.rows[0].granted_at,
      };
    });
  }

  public signAccessToken(input: {
    userId: string;
    email: string;
    eventId: string;
    channel: 'WEB' | 'MCP';
    scopes: string[];
    clientId?: string;
    audience?: string;
  }): string {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error('JWT_SECRET is not configured');

    return jwt.sign(
      {
        sub: input.userId,
        email: input.email,
        eventId: input.eventId,
        channel: input.channel,
        scopes: input.scopes,
        clientId: input.clientId,
      },
      secret,
      {
        expiresIn: '15m',
        issuer: process.env.OAUTH_ISSUER || 'http://localhost:4200',
        audience: input.audience || 'slush-operations-api',
        jwtid: crypto.randomUUID(),
      }
    );
  }
}
