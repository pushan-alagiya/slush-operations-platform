import type { RoleAssignmentScope } from '@slush/permissions';
import type { RequestWithContext } from '../../common/correlation/correlation.middleware';

export interface AuthenticatedPrincipal {
  userId: string;
  email: string;
  eventId: string;
  channel: 'WEB' | 'MCP';
  scopes: string[];
  roles: RoleAssignmentScope[];
  clientId?: string;
}

export interface AuthenticatedRequest extends RequestWithContext {
  user?: AuthenticatedPrincipal;
}
