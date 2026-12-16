import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { RoleAssignmentScope } from '@slush/permissions';
import type { RoleCode } from '@slush/shared-types';
import jwt from 'jsonwebtoken';
import { DatabaseService } from '../../common/database/database.module';
import { IS_PUBLIC_KEY } from './decorators';
import type { AuthenticatedPrincipal, AuthenticatedRequest } from './identity.types';

interface JwtPayload {
  sub: string;
  email: string;
  eventId: string;
  channel: 'WEB' | 'MCP';
  scopes: string[];
  clientId?: string;
  jti?: string;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(DatabaseService) private readonly db: DatabaseService
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authHeader = req.header('authorization');
    const token =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : undefined;

    if (!token) {
      throw new UnauthorizedException({
        title: 'Authentication required',
        detail: 'Missing Bearer access token.',
        code: 'AUTH_TOKEN_MISSING',
      });
    }

    const secret = process.env.JWT_SECRET;
    if (!secret) {
      throw new Error('JWT_SECRET is not configured');
    }

    let payload: JwtPayload;
    try {
      payload = jwt.verify(token, secret) as JwtPayload;
    } catch {
      throw new UnauthorizedException({
        title: 'Invalid or expired token',
        detail: 'Access token verification failed.',
        code: 'AUTH_TOKEN_INVALID',
      });
    }

    // Verify user is still ACTIVE
    const userRes = await this.db.query<{ status: string }>(
      'SELECT status FROM users WHERE id = $1',
      [payload.sub]
    );
    if (userRes.rowCount === 0 || userRes.rows[0].status !== 'ACTIVE') {
      throw new UnauthorizedException({
        title: 'Account inactive',
        code: 'AUTH_USER_INACTIVE',
      });
    }

    // Load active role assignments + active temporary delegated grants
    const rolesRes = await this.db.query<{
      role_code: RoleCode;
      event_id: string;
      team_id: string | null;
      operational_area_id: string | null;
    }>(
      `SELECT r.code AS role_code, ura.event_id, ura.team_id, ura.operational_area_id
       FROM user_role_assignments ura
       JOIN roles r ON r.id = ura.role_id
       WHERE ura.user_id = $1
       UNION
       SELECT r.code AS role_code, dag.event_id, dag.team_id, dag.operational_area_id
       FROM delegated_access_grants dag
       JOIN roles r ON r.id = dag.role_id
       WHERE dag.grantee_user_id = $1
         AND dag.starts_at <= NOW()
         AND dag.ends_at > NOW()
         AND dag.revoked_at IS NULL`,
      [payload.sub]
    );

    const roles: RoleAssignmentScope[] = rolesRes.rows.map((r) => ({
      roleCode: r.role_code,
      eventId: r.event_id,
      teamId: r.team_id,
      operationalAreaId: r.operational_area_id,
    }));

    const principal: AuthenticatedPrincipal = {
      userId: payload.sub,
      email: payload.email,
      eventId: payload.eventId,
      channel: payload.channel || 'WEB',
      scopes: Array.isArray(payload.scopes) ? payload.scopes : [],
      roles,
      clientId: payload.clientId,
    };

    req.user = principal;
    return true;
  }
}
