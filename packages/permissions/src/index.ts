import type { RoleCode } from '@slush/shared-types';

export interface RoleAssignmentScope {
  roleCode: RoleCode;
  eventId: string;
  teamId?: string | null;
  operationalAreaId?: string | null;
}

export function hasCrossTeamStaffAccess(scopes: RoleAssignmentScope[]): boolean {
  return scopes.some((s) => s.roleCode === 'SUPER_ADMIN' || s.roleCode === 'SLUSH_STAFF');
}

export function canManageTeam(scopes: RoleAssignmentScope[], teamId: string): boolean {
  if (hasCrossTeamStaffAccess(scopes)) return true;
  return scopes.some((s) => s.roleCode === 'TEAM_LEAD' && s.teamId === teamId);
}
