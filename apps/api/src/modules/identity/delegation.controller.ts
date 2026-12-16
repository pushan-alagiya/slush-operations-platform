import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import { canManageTeam, hasCrossTeamStaffAccess } from '@slush/permissions';
import { createDelegationSchema } from '@slush/validation';
import { DatabaseService } from '../../common/database/database.module';
import { AuditService } from '../audit/audit.service';
import { RequireIdempotency, Roles } from './decorators';
import type { AuthenticatedRequest } from './identity.types';

@Controller('api/v1/delegations')
export class DelegationController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  @Get()
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD')
  async list(@Req() req: AuthenticatedRequest) {
    const isStaff = hasCrossTeamStaffAccess(req.user!.roles);
    const res = await this.db.query(
      `SELECT dag.id, dag.grantor_user_id, dag.grantee_user_id, up.full_name AS grantee_name,
              r.code AS role_code, dag.team_id, dag.operational_area_id, dag.reason,
              dag.starts_at, dag.ends_at, dag.revoked_at
       FROM delegated_access_grants dag
       JOIN roles r ON r.id = dag.role_id
       LEFT JOIN user_profiles up ON up.user_id = dag.grantee_user_id
       WHERE dag.event_id = $1
         AND ($2::boolean = true OR dag.grantor_user_id = $3)
       ORDER BY dag.created_at DESC
       LIMIT 50`,
      [req.user!.eventId, isStaff, req.user!.userId]
    );
    return { delegations: res.rows };
  }

  @Post()
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD')
  @RequireIdempotency()
  async create(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const dto = createDelegationSchema.parse(body);
    const isStaff = hasCrossTeamStaffAccess(req.user!.roles);
    if (!isStaff && (!dto.teamId || !canManageTeam(req.user!.roles, dto.teamId))) {
      throw new ForbiddenException({
        title: 'Cannot grant delegation outside your team',
        code: 'FORBIDDEN_TEAM_SCOPE',
      });
    }

    const roleRes = await this.db.query<{ id: string }>('SELECT id FROM roles WHERE code = $1', [
      dto.roleCode,
    ]);
    const roleId = roleRes.rows[0]?.id;
    if (!roleId) {
      throw new NotFoundException({ title: 'Role not found', code: 'ROLE_NOT_FOUND' });
    }

    const ins = await this.db.query<{ id: string }>(
      `INSERT INTO delegated_access_grants (
         event_id, grantor_user_id, grantee_user_id, role_id, team_id, operational_area_id, reason, starts_at, ends_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        req.user!.eventId,
        req.user!.userId,
        dto.granteeUserId,
        roleId,
        dto.teamId ?? null,
        dto.operationalAreaId ?? null,
        dto.reason,
        dto.startsAt,
        dto.endsAt,
      ]
    );

    await this.audit.record({
      correlationId: req.correlationId,
      actorUserId: req.user!.userId,
      channel: req.user!.channel,
      action: 'DELEGATION_GRANTED',
      resourceType: 'delegated_access_grant',
      resourceId: ins.rows[0].id,
      afterState: dto,
      reason: dto.reason,
      ip: req.ip,
    });

    return { delegationId: ins.rows[0].id, ...dto };
  }

  @Delete(':id')
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD')
  @RequireIdempotency()
  async revoke(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    const res = await this.db.query<{ id: string }>(
      `UPDATE delegated_access_grants SET revoked_at = NOW()
       WHERE id = $1 AND event_id = $2 AND revoked_at IS NULL
       RETURNING id`,
      [id, req.user!.eventId]
    );
    if (res.rowCount === 0) {
      throw new NotFoundException({ title: 'Delegation not found', code: 'DELEGATION_NOT_FOUND' });
    }

    await this.audit.record({
      correlationId: req.correlationId,
      actorUserId: req.user!.userId,
      channel: req.user!.channel,
      action: 'DELEGATION_REVOKED',
      resourceType: 'delegated_access_grant',
      resourceId: id,
      ip: req.ip,
    });

    return { delegationId: id, revoked: true };
  }
}
