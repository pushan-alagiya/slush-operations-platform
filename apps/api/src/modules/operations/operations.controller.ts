import { Body, Controller, Get, Inject, NotFoundException, Param, Patch, Post, Req } from '@nestjs/common';
import { hasCrossTeamStaffAccess } from '@slush/permissions';
import { createIssueSchema, updateIssueStatusSchema } from '@slush/validation';
import { DatabaseService } from '../../common/database/database.module';
import { AuditService } from '../audit/audit.service';
import { RequireIdempotency, Roles } from '../identity/decorators';
import type { AuthenticatedRequest } from '../identity/identity.types';

@Controller('api/v1/operations/issues')
export class OperationsController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  @Get()
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD', 'VOLUNTEER_LEAD')
  async listIssues(@Req() req: AuthenticatedRequest) {
    const isStaff = hasCrossTeamStaffAccess(req.user!.roles);
    const areaIds = req.user!.roles
      .map((r) => r.operationalAreaId)
      .filter((x): x is string => Boolean(x));

    const res = await this.db.query(
      `SELECT oi.id, oi.severity, oi.title, oi.description, oi.status,
              oi.operational_area_id, oa.name AS area_name,
              up.full_name AS reported_by_name, oi.created_at, oi.resolved_at
       FROM operational_issues oi
       LEFT JOIN operational_areas oa ON oa.id = oi.operational_area_id
       LEFT JOIN user_profiles up ON up.user_id = oi.reported_by
       WHERE oi.event_id = $1
         AND ($2::boolean = true OR oi.reported_by = $3 OR oi.operational_area_id = ANY($4::uuid[]))
       ORDER BY oi.status = 'OPEN' DESC, oi.created_at DESC
       LIMIT 50`,
      [req.user!.eventId, isStaff, req.user!.userId, areaIds]
    );
    return { issues: res.rows };
  }

  @Post()
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD', 'VOLUNTEER_LEAD')
  @RequireIdempotency()
  async reportIssue(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const dto = createIssueSchema.parse(body);
    const ins = await this.db.query<{ id: string; created_at: string }>(
      `INSERT INTO operational_issues (event_id, operational_area_id, shift_id, reported_by, severity, title, description, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'OPEN')
       RETURNING id, created_at`,
      [
        req.user!.eventId,
        dto.operationalAreaId ?? null,
        dto.shiftId ?? null,
        req.user!.userId,
        dto.severity,
        dto.title,
        dto.description,
      ]
    );

    await this.audit.record({
      correlationId: req.correlationId,
      actorUserId: req.user!.userId,
      channel: req.user!.channel,
      action: 'OPERATIONAL_ISSUE_REPORTED',
      resourceType: 'operational_issue',
      resourceId: ins.rows[0].id,
      afterState: dto,
      ip: req.ip,
    });

    return { issueId: ins.rows[0].id, status: 'OPEN', createdAt: ins.rows[0].created_at, ...dto };
  }

  @Patch(':id')
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD', 'VOLUNTEER_LEAD')
  @RequireIdempotency()
  async updateStatus(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest
  ) {
    const dto = updateIssueStatusSchema.parse(body);
    const res = await this.db.query<{ id: string }>(
      `UPDATE operational_issues
       SET status = $2,
           escalated_at = CASE WHEN $2 = 'ESCALATED' THEN NOW() ELSE escalated_at END,
           resolved_at = CASE WHEN $2 = 'RESOLVED' THEN NOW() ELSE resolved_at END
       WHERE id = $1 AND event_id = $3
       RETURNING id`,
      [id, dto.status, req.user!.eventId]
    );
    if (res.rowCount === 0) {
      throw new NotFoundException({ title: 'Issue not found', code: 'ISSUE_NOT_FOUND' });
    }

    await this.audit.record({
      correlationId: req.correlationId,
      actorUserId: req.user!.userId,
      channel: req.user!.channel,
      action: `OPERATIONAL_ISSUE_${dto.status}`,
      resourceType: 'operational_issue',
      resourceId: id,
      afterState: dto,
      ip: req.ip,
    });

    return { issueId: id, status: dto.status };
  }
}
