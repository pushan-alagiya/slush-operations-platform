import {
  BadRequestException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { DatabaseService } from '../../common/database/database.module';
import { AuditService } from '../audit/audit.service';
import { AuthService } from './auth.service';

@Injectable()
export class OAuthService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  getServerMetadata() {
    const issuer = process.env.OAUTH_ISSUER || 'http://localhost:4200';
    return {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/api/v1/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: [
        'slush:public',
        'slush:attendee:read',
        'slush:attendee:write',
        'slush:volunteer:read',
        'slush:volunteer:write',
        'slush:lead:read',
        'slush:lead:write',
      ],
    };
  }

  async registerClient(body: {
    client_name?: string;
    redirect_uris?: string[];
    scope?: string;
  }) {
    if (!body.redirect_uris || !Array.isArray(body.redirect_uris) || body.redirect_uris.length === 0) {
      throw new BadRequestException({
        title: 'Invalid client registration',
        detail: 'redirect_uris must be a non-empty array.',
        code: 'INVALID_CLIENT_METADATA',
      });
    }

    const clientId = `slush-mcp-${crypto.randomBytes(8).toString('hex')}`;
    const allowedScopes = body.scope
      ? body.scope.split(/\s+/).filter(Boolean)
      : ['slush:public', 'slush:volunteer:read', 'slush:volunteer:write'];

    await this.db.query(
      `INSERT INTO oauth_clients (client_id, client_name, redirect_uris, grant_types, allowed_scopes, is_public)
       VALUES ($1, $2, $3, ARRAY['authorization_code', 'refresh_token'], $4, true)`,
      [clientId, body.client_name || 'MCP Dynamic Client', body.redirect_uris, allowedScopes]
    );

    return {
      client_id: clientId,
      client_name: body.client_name || 'MCP Dynamic Client',
      redirect_uris: body.redirect_uris,
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'none',
      scope: allowedScopes.join(' '),
    };
  }

  async validateAuthorizeRequest(params: {
    client_id: string;
    redirect_uri: string;
    code_challenge: string;
    code_challenge_method?: string;
    scope?: string;
    resource?: string;
  }) {
    if (params.code_challenge_method && params.code_challenge_method !== 'S256') {
      throw new BadRequestException({
        title: 'Unsupported code_challenge_method',
        detail: 'OAuth 2.1 requires PKCE S256.',
        code: 'INVALID_PKCE_METHOD',
      });
    }
    if (!params.code_challenge) {
      throw new BadRequestException({
        title: 'Missing code_challenge',
        detail: 'PKCE code_challenge is required.',
        code: 'MISSING_PKCE',
      });
    }

    const clientRes = await this.db.query<{
      client_id: string;
      client_name: string;
      redirect_uris: string[];
      allowed_scopes: string[];
    }>('SELECT client_id, client_name, redirect_uris, allowed_scopes FROM oauth_clients WHERE client_id = $1', [
      params.client_id,
    ]);

    const client = clientRes.rows[0];
    if (!client || !client.redirect_uris.includes(params.redirect_uri)) {
      throw new BadRequestException({
        title: 'Invalid client or redirect_uri',
        code: 'INVALID_OAUTH_CLIENT',
      });
    }

    const requestedScopes = (params.scope || 'slush:public slush:volunteer:read')
      .split(/\s+/)
      .filter(Boolean);
    const grantedScopes = requestedScopes.filter((s) => client.allowed_scopes.includes(s));

    return {
      client,
      grantedScopes: grantedScopes.length > 0 ? grantedScopes : ['slush:public'],
      resourceUri: params.resource || process.env.MCP_RESOURCE_URL || 'http://localhost:4300/mcp',
    };
  }

  async issueAuthorizationCode(
    input: {
      email: string;
      password: string;
      client_id: string;
      redirect_uri: string;
      code_challenge: string;
      scope: string;
      resource: string;
    },
    ctx: { correlationId: string; ip?: string }
  ): Promise<string> {
    const validated = await this.validateAuthorizeRequest({
      client_id: input.client_id,
      redirect_uri: input.redirect_uri,
      code_challenge: input.code_challenge,
      code_challenge_method: 'S256',
      scope: input.scope,
      resource: input.resource,
    });

    const userRes = await this.db.query<{
      id: string;
      password_hash: string;
      status: string;
    }>('SELECT id, password_hash, status FROM users WHERE email = $1', [input.email]);

    const user = userRes.rows[0];
    if (!user || user.status !== 'ACTIVE' || !bcrypt.compareSync(input.password, user.password_hash)) {
      throw new UnauthorizedException({
        title: 'Invalid credentials',
        code: 'INVALID_CREDENTIALS',
      });
    }

    const code = crypto.randomBytes(24).toString('base64url');
    const codeHash = crypto.createHash('sha256').update(code).digest('hex');

    await this.db.withTransaction(async (client) => {
      await client.query(
        `INSERT INTO oauth_tokens (token_hash, token_type, client_id, user_id, resource_uri, scopes, code_challenge, expires_at)
         VALUES ($1, 'AUTH_CODE', $2, $3, $4, $5, $6, NOW() + interval '5 minutes')`,
        [
          codeHash,
          validated.client.client_id,
          user.id,
          validated.resourceUri,
          validated.grantedScopes,
          input.code_challenge,
        ]
      );

      await this.audit.record(
        {
          correlationId: ctx.correlationId,
          actorUserId: user.id,
          channel: 'MCP',
          action: 'OAUTH_CODE_ISSUED',
          resourceType: 'oauth_client',
          resourceId: validated.client.client_id,
          afterState: { scopes: validated.grantedScopes, resource: validated.resourceUri },
          ip: ctx.ip,
        },
        client
      );
    });

    return code;
  }

  async exchangeToken(
    body: {
      grant_type: string;
      code?: string;
      code_verifier?: string;
      client_id?: string;
      resource?: string;
      refresh_token?: string;
    },
    ctx: { correlationId: string; ip?: string }
  ) {
    if (body.grant_type === 'authorization_code') {
      if (!body.code || !body.code_verifier || !body.client_id) {
        throw new BadRequestException({
          title: 'Missing required token parameters',
          code: 'INVALID_TOKEN_REQUEST',
        });
      }

      const codeHash = crypto.createHash('sha256').update(body.code).digest('hex');
      const codeRes = await this.db.query<{
        id: string;
        client_id: string;
        user_id: string;
        email: string;
        resource_uri: string;
        scopes: string[];
        code_challenge: string;
      }>(
        `SELECT ot.id, ot.client_id, ot.user_id, u.email, ot.resource_uri, ot.scopes, ot.code_challenge
         FROM oauth_tokens ot
         JOIN users u ON u.id = ot.user_id
         WHERE ot.token_hash = $1
           AND ot.token_type = 'AUTH_CODE'
           AND ot.revoked_at IS NULL
           AND ot.expires_at > NOW()`,
        [codeHash]
      );

      const row = codeRes.rows[0];
      if (!row || row.client_id !== body.client_id) {
        throw new UnauthorizedException({
          title: 'Invalid or expired authorization code',
          code: 'INVALID_AUTH_CODE',
        });
      }

      if (body.resource && body.resource !== row.resource_uri) {
        throw new UnauthorizedException({
          title: 'Resource indicator mismatch (RFC 8707)',
          code: 'RESOURCE_MISMATCH',
        });
      }

      const expectedChallenge = crypto
        .createHash('sha256')
        .update(body.code_verifier)
        .digest('base64url');

      if (expectedChallenge !== row.code_challenge) {
        throw new UnauthorizedException({
          title: 'PKCE verification failed',
          code: 'PKCE_VERIFICATION_FAILED',
        });
      }

      const eventRes = await this.db.query<{ id: string }>(
        `SELECT id FROM events WHERE status = 'ACTIVE' ORDER BY starts_at DESC LIMIT 1`
      );
      const eventId = eventRes.rows[0]?.id;

      const refreshToken = crypto.randomBytes(32).toString('base64url');
      const refreshHash = crypto.createHash('sha256').update(refreshToken).digest('hex');

      await this.db.withTransaction(async (client) => {
        await client.query('UPDATE oauth_tokens SET revoked_at = NOW() WHERE id = $1', [row.id]);
        await client.query(
          `INSERT INTO oauth_tokens (token_hash, token_type, client_id, user_id, resource_uri, scopes, expires_at)
           VALUES ($1, 'REFRESH', $2, $3, $4, $5, NOW() + interval '7 days')`,
          [refreshHash, row.client_id, row.user_id, row.resource_uri, row.scopes]
        );
        await this.audit.record(
          {
            correlationId: ctx.correlationId,
            actorUserId: row.user_id,
            channel: 'MCP',
            action: 'OAUTH_TOKEN_ISSUED',
            resourceType: 'oauth_client',
            resourceId: row.client_id,
            afterState: { resource: row.resource_uri, scopes: row.scopes },
            ip: ctx.ip,
          },
          client
        );
      });

      const accessToken = this.authService.signAccessToken({
        userId: row.user_id,
        email: row.email,
        eventId,
        channel: 'MCP',
        scopes: row.scopes,
        clientId: row.client_id,
        audience: row.resource_uri,
      });

      return {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: 900,
        refresh_token: refreshToken,
        scope: row.scopes.join(' '),
      };
    }

    throw new BadRequestException({
      title: 'Unsupported grant_type',
      code: 'UNSUPPORTED_GRANT_TYPE',
    });
  }
}
