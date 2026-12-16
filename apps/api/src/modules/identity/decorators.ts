import { SetMetadata } from '@nestjs/common';
import type { RoleCode } from '@slush/shared-types';

export const IS_PUBLIC_KEY = 'slush:is_public';
export const ROLES_KEY = 'slush:roles';
export const SCOPES_KEY = 'slush:scopes';
export const SCOPE_PARAMS_KEY = 'slush:scope_params';
export const REQUIRE_IDEMPOTENCY_KEY = 'slush:require_idempotency';

export interface ScopeParamConfig {
  teamIdParam?: string;
  areaIdParam?: string;
}

export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
export const Roles = (...roles: RoleCode[]) => SetMetadata(ROLES_KEY, roles);
export const RequireScopes = (...scopes: string[]) => SetMetadata(SCOPES_KEY, scopes);
export const ScopeParams = (config: ScopeParamConfig) => SetMetadata(SCOPE_PARAMS_KEY, config);
export const RequireIdempotency = () => SetMetadata(REQUIRE_IDEMPOTENCY_KEY, true);
