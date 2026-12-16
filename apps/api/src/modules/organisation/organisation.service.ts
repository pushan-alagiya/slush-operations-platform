import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type pg from 'pg';
import { DatabaseService } from '../../common/database/database.module';

@Injectable()
export class OrganisationService {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  async listTeams(eventId: string) {
    const res = await this.db.query(
      `SELECT t.id, t.slug, t.name, t.description,
              COUNT(DISTINCT oa.id)::int AS operational_area_count,
              COUNT(DISTINCT tm.user_id)::int AS member_count
       FROM teams t
       LEFT JOIN operational_areas oa ON oa.team_id = t.id
       LEFT JOIN team_members tm ON tm.team_id = t.id AND tm.status = 'ACTIVE'
       WHERE t.event_id = $1
       GROUP BY t.id
       ORDER BY t.name ASC`,
      [eventId]
    );
    return { teams: res.rows };
  }

  async listOperationalAreas(eventId: string, teamId?: string) {
    const params: unknown[] = [eventId];
    let teamFilter = '';
    if (teamId) {
      params.push(teamId);
      teamFilter = `AND oa.team_id = $${params.length}`;
    }

    const res = await this.db.query(
      `SELECT oa.id, oa.team_id, t.name AS team_name, oa.name, oa.location_name,
              oa.min_coverage, oa.description,
              oa.lead_user_id, up.full_name AS volunteer_lead_name
       FROM operational_areas oa
       JOIN teams t ON t.id = oa.team_id
       LEFT JOIN user_profiles up ON up.user_id = oa.lead_user_id
       WHERE oa.event_id = $1 ${teamFilter}
       ORDER BY t.name ASC, oa.name ASC`,
      params
    );
    return { operationalAreas: res.rows };
  }

  async listTeamVolunteers(teamId: string) {
    const teamCheck = await this.db.query<{ id: string; name: string }>(
      'SELECT id, name FROM teams WHERE id = $1',
      [teamId]
    );
    if (teamCheck.rowCount === 0) {
      throw new NotFoundException({
        title: 'Team not found',
        code: 'TEAM_NOT_FOUND',
      });
    }

    // Intentionally excludes dietary_preferences and emergency_contact_* for privacy
    const res = await this.db.query(
      `SELECT u.id AS user_id, up.full_name, vp.badge_code,
              va.status AS application_status,
              vp.onboarding_completed_at,
              tm.status AS membership_status,
              tm.assigned_at
       FROM team_members tm
       JOIN users u ON u.id = tm.user_id
       LEFT JOIN user_profiles up ON up.user_id = u.id
       LEFT JOIN volunteer_profiles vp ON vp.user_id = u.id
       LEFT JOIN volunteer_applications va ON va.user_id = u.id AND va.event_id = vp.event_id
       WHERE tm.team_id = $1 AND tm.status = 'ACTIVE'
       ORDER BY up.full_name ASC`,
      [teamId]
    );

    return {
      team: teamCheck.rows[0],
      volunteers: res.rows,
    };
  }

  async assertTeamExists(
    teamId: string,
    eventId: string,
    client?: pg.PoolClient
  ): Promise<{ id: string; name: string }> {
    const runner = client ?? this.db.pool;
    const res = await runner.query<{ id: string; name: string }>(
      'SELECT id, name FROM teams WHERE id = $1 AND event_id = $2',
      [teamId, eventId]
    );
    if (res.rowCount === 0) {
      throw new NotFoundException({
        title: 'Team not found in active event',
        code: 'TEAM_NOT_FOUND',
      });
    }
    return res.rows[0];
  }
}
