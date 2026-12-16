import { Controller, Get, Inject, Module, Query, Req } from '@nestjs/common';
import { hasCrossTeamStaffAccess } from '@slush/permissions';
import { DatabaseService } from '../../common/database/database.module';
import { Roles } from '../identity/decorators';
import type { AuthenticatedRequest } from '../identity/identity.types';

@Controller('api/v1/operations/overview')
export class AnalyticsController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Get()
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD', 'VOLUNTEER_LEAD')
  async overview(@Req() req: AuthenticatedRequest, @Query('teamId') teamId?: string) {
    const isStaff = hasCrossTeamStaffAccess(req.user!.roles);
    const scopedTeamId = isStaff
      ? teamId ?? null
      : req.user!.roles.find((r) => r.teamId)?.teamId ?? null;

    const appFunnelRes = await this.db.query(
      `SELECT status, COUNT(*)::int AS count
       FROM volunteer_applications
       WHERE event_id = $1
         AND ($2::uuid IS NULL OR assigned_team_id = $2)
       GROUP BY status`,
      [req.user!.eventId, scopedTeamId]
    );

    const shiftStatsRes = await this.db.query(
      `SELECT COUNT(*)::int AS total_shifts,
              COALESCE(SUM(capacity), 0)::int AS total_capacity,
              COALESCE(SUM(booked_count), 0)::int AS total_booked
       FROM shifts
       WHERE event_id = $1
         AND ($2::uuid IS NULL OR team_id = $2)`,
      [req.user!.eventId, scopedTeamId]
    );

    const understaffedRes = await this.db.query(
      `SELECT s.id, s.title, t.name AS team_name, oa.name AS area_name,
              s.starts_at, s.ends_at, s.booked_count, s.capacity
       FROM shifts s
       JOIN teams t ON t.id = s.team_id
       JOIN operational_areas oa ON oa.id = s.operational_area_id
       WHERE s.event_id = $1
         AND ($2::uuid IS NULL OR s.team_id = $2)
         AND s.booked_count < s.capacity
         AND s.status = 'OPEN'
       ORDER BY (s.capacity - s.booked_count) DESC, s.starts_at ASC
       LIMIT 10`,
      [req.user!.eventId, scopedTeamId]
    );

    const mealStatsRes = await this.db.query(
      `SELECT COUNT(*)::int AS total_periods,
              COALESCE(SUM(capacity), 0)::int AS total_capacity,
              COALESCE(SUM(booked_count), 0)::int AS total_reserved
       FROM meal_periods
       WHERE event_id = $1`,
      [req.user!.eventId]
    );

    const issueStatsRes = await this.db.query(
      `SELECT status, COUNT(*)::int AS count
       FROM operational_issues
       WHERE event_id = $1
       GROUP BY status`,
      [req.user!.eventId]
    );

    const shiftTotals = shiftStatsRes.rows[0] || { total_capacity: 0, total_booked: 0 };
    const coveragePercent =
      shiftTotals.total_capacity > 0
        ? Math.round((shiftTotals.total_booked / shiftTotals.total_capacity) * 100)
        : 0;

    return {
      scopedTeamId,
      applicationFunnel: appFunnelRes.rows,
      shifts: { ...shiftTotals, coveragePercent },
      understaffedShifts: understaffedRes.rows,
      meals: mealStatsRes.rows[0],
      issues: issueStatsRes.rows,
    };
  }
}

@Module({
  controllers: [AnalyticsController],
})
export class AnalyticsModule {}
