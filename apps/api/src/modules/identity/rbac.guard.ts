import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { canManageTeam, hasCrossTeamStaffAccess } from '@slush/permissions';
import type { RoleCode } from '@slush/shared-types';
import {
  IS_PUBLIC_KEY,
  ROLES_KEY,
  SCOPE_PARAMS_KEY,
  SCOPES_KEY,
  type ScopeParamConfig,
} from './decorators';
import type { AuthenticatedRequest } from './identity.types';

@Injectable()
export class RbacGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const requiredRoles = this.reflector.getAllAndOverride<RoleCode[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const requiredScopes = this.reflector.getAllAndOverride<string[]>(SCOPES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const scopeParams = this.reflector.getAllAndOverride<ScopeParamConfig>(SCOPE_PARAMS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const principal = req.user;
    if (!principal) {
      throw new ForbiddenException({
        title: 'Access denied',
        code: 'RBAC_PRINCIPAL_MISSING',
      });
    }

    if (requiredScopes && requiredScopes.length > 0) {
      const hasAllScopes = requiredScopes.every((s) => principal.scopes.includes(s));
      if (!hasAllScopes) {
        throw new ForbiddenException({
          title: 'Insufficient OAuth scope',
          detail: `Required scopes: ${requiredScopes.join(', ')}`,
          code: 'INSUFFICIENT_SCOPE',
        });
      }
    }

    if (requiredRoles && requiredRoles.length > 0) {
      const userRoleCodes = new Set(principal.roles.map((r) => r.roleCode));
      const matchesRole = requiredRoles.some((r) => userRoleCodes.has(r));
      if (!matchesRole) {
        throw new ForbiddenException({
          title: 'Insufficient role permissions',
          detail: `Requires one of: ${requiredRoles.join(', ')}`,
          code: 'FORBIDDEN_ROLE',
        });
      }
    }

    if (scopeParams && !hasCrossTeamStaffAccess(principal.roles)) {
      if (scopeParams.teamIdParam) {
        const rawTeamId = req.params[scopeParams.teamIdParam];
        const targetTeamId = Array.isArray(rawTeamId) ? rawTeamId[0] : rawTeamId;
        if (targetTeamId) {
          const teamScopedOk =
            canManageTeam(principal.roles, targetTeamId) ||
            principal.roles.some((r) => r.teamId === targetTeamId);
          if (!teamScopedOk) {
            throw new ForbiddenException({
              title: 'Cross-team access denied',
              detail: 'You do not have permission for the requested team.',
              code: 'FORBIDDEN_TEAM_SCOPE',
            });
          }
        }
      }

      if (scopeParams.areaIdParam) {
        const targetAreaId = req.params[scopeParams.areaIdParam];
        if (targetAreaId) {
          const areaScopedOk = principal.roles.some(
            (r) =>
              r.operationalAreaId === targetAreaId ||
              (r.roleCode === 'TEAM_LEAD' && r.teamId !== null)
          );
          if (!areaScopedOk) {
            throw new ForbiddenException({
              title: 'Cross-area access denied',
              detail: 'You do not have permission for the requested operational area.',
              code: 'FORBIDDEN_AREA_SCOPE',
            });
          }
        }
      }
    }

    return true;
  }
}
