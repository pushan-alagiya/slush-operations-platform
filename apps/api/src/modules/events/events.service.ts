import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { hasCrossTeamStaffAccess } from '@slush/permissions';
import { DatabaseService } from '../../common/database/database.module';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedPrincipal } from '../identity/identity.types';

@Injectable()
export class EventsService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  async listVolunteerEvents(principal: AuthenticatedPrincipal) {
    const appRes = await this.db.query<{ status: string; assigned_team_id: string | null }>(
      `SELECT status, assigned_team_id FROM volunteer_applications WHERE user_id = $1 AND event_id = $2`,
      [principal.userId, principal.eventId]
    );
    const app = appRes.rows[0];
    const isStaff = hasCrossTeamStaffAccess(principal.roles);

    const eventsRes = await this.db.query<{
      id: string;
      title: string;
      category: string;
      description: string | null;
      location: string;
      starts_at: string;
      ends_at: string;
      capacity: number;
      registered_count: number;
      registration_deadline: string;
      status: string;
      eligible_teams: string[] | null;
      is_registered: boolean;
    }>(
      `SELECT ve.id, ve.title, ve.category, ve.description, ve.location,
              ve.starts_at, ve.ends_at, ve.capacity, ve.registered_count,
              ve.registration_deadline, ve.status,
              ARRAY_REMOVE(ARRAY_AGG(ee.team_id), NULL) AS eligible_teams,
              EXISTS (
                SELECT 1 FROM event_registrations er
                WHERE er.volunteer_event_id = ve.id AND er.user_id = $1 AND er.status IN ('REGISTERED', 'CHECKED_IN')
              ) AS is_registered
       FROM volunteer_events ve
       LEFT JOIN event_eligibility ee ON ee.volunteer_event_id = ve.id
       WHERE ve.event_id = $2 AND ve.status IN ('OPEN', 'FULL')
       GROUP BY ve.id
       ORDER BY ve.starts_at ASC`,
      [principal.userId, principal.eventId]
    );

    const visible = eventsRes.rows.filter((ev) => {
      if (isStaff) return true;
      if (!ev.eligible_teams || ev.eligible_teams.length === 0) return true;
      return Boolean(app?.assigned_team_id && ev.eligible_teams.includes(app.assigned_team_id));
    });

    return {
      events: visible.map((ev) => ({
        ...ev,
        remainingCapacity: ev.capacity - ev.registered_count,
      })),
    };
  }

  async getMyVolunteerEvents(principal: AuthenticatedPrincipal) {
    const res = await this.db.query(
      `SELECT er.id AS registration_id, er.status, er.registered_at,
              ve.id AS volunteer_event_id, ve.title, ve.category, ve.location, ve.starts_at, ve.ends_at
       FROM event_registrations er
       JOIN volunteer_events ve ON ve.id = er.volunteer_event_id
       WHERE er.user_id = $1 AND ve.event_id = $2
       ORDER BY ve.starts_at ASC`,
      [principal.userId, principal.eventId]
    );
    return { registrations: res.rows };
  }

  async registerForVolunteerEvent(
    principal: AuthenticatedPrincipal,
    volunteerEventId: string,
    ctx: { correlationId: string; ip?: string }
  ) {
    return this.db.withTransaction(async (client) => {
      const evRes = await client.query<{
        id: string;
        capacity: number;
        registered_count: number;
        status: string;
      }>(
        `SELECT id, capacity, registered_count, status
         FROM volunteer_events WHERE id = $1 AND event_id = $2 FOR UPDATE`,
        [volunteerEventId, principal.eventId]
      );
      const ev = evRes.rows[0];
      if (!ev) {
        throw new NotFoundException({ title: 'Volunteer event not found', code: 'EVENT_NOT_FOUND' });
      }
      if (ev.status !== 'OPEN' || ev.registered_count >= ev.capacity) {
        throw new ConflictException({ title: 'Volunteer event is full', code: 'EVENT_FULL' });
      }

      // Check team eligibility if restricted
      const eligRes = await client.query<{ team_id: string | null }>(
        'SELECT team_id FROM event_eligibility WHERE volunteer_event_id = $1',
        [ev.id]
      );
      if (eligRes.rowCount && eligRes.rowCount > 0 && !hasCrossTeamStaffAccess(principal.roles)) {
        const appRes = await client.query<{ assigned_team_id: string | null }>(
          'SELECT assigned_team_id FROM volunteer_applications WHERE user_id = $1 AND event_id = $2',
          [principal.userId, principal.eventId]
        );
        const userTeam = appRes.rows[0]?.assigned_team_id;
        const allowedTeams = eligRes.rows.map((r) => r.team_id).filter(Boolean);
        if (!userTeam || !allowedTeams.includes(userTeam)) {
          throw new ForbiddenException({
            title: 'Not eligible for this team-restricted event',
            code: 'FORBIDDEN_EVENT_ELIGIBILITY',
          });
        }
      }

      const dupCheck = await client.query(
        `SELECT id FROM event_registrations
         WHERE volunteer_event_id = $1 AND user_id = $2 AND status IN ('REGISTERED', 'CHECKED_IN')`,
        [ev.id, principal.userId]
      );
      if (dupCheck.rowCount && dupCheck.rowCount > 0) {
        throw new ConflictException({ title: 'Already registered', code: 'ALREADY_REGISTERED' });
      }

      const ins = await client.query<{ id: string; registered_at: string }>(
        `INSERT INTO event_registrations (volunteer_event_id, user_id, status)
         VALUES ($1, $2, 'REGISTERED') RETURNING id, registered_at`,
        [ev.id, principal.userId]
      );

      await client.query(
        `UPDATE volunteer_events
         SET registered_count = registered_count + 1,
             status = CASE WHEN registered_count + 1 >= capacity THEN 'FULL' ELSE status END
         WHERE id = $1`,
        [ev.id]
      );

      await client.query(
        `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, correlation_id, payload)
         VALUES ('VolunteerEventRegistered', 'event_registration', $1, $2, $3)`,
        [
          ins.rows[0].id,
          ctx.correlationId,
          JSON.stringify({ registrationId: ins.rows[0].id, volunteerEventId: ev.id, userId: principal.userId }),
        ]
      );

      await this.audit.record(
        {
          correlationId: ctx.correlationId,
          actorUserId: principal.userId,
          channel: principal.channel,
          action: 'VOLUNTEER_EVENT_REGISTERED',
          resourceType: 'event_registration',
          resourceId: ins.rows[0].id,
          afterState: { volunteerEventId: ev.id },
          ip: ctx.ip,
        },
        client
      );

      return {
        registrationId: ins.rows[0].id,
        volunteerEventId: ev.id,
        status: 'REGISTERED',
        registeredAt: ins.rows[0].registered_at,
      };
    });
  }

  async searchPublicSessions(query?: string, track?: string) {
    const params: unknown[] = [];
    const where: string[] = [];
    if (query) {
      params.push(query);
      where.push(`search_tsv @@ websearch_to_tsquery('english', $${params.length})`);
    }
    if (track) {
      params.push(track);
      where.push(`track ILIKE $${params.length}`);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const res = await this.db.query(
      `SELECT id, title, stage_name, track, description, starts_at, ends_at
       FROM public_sessions ${whereSql}
       ORDER BY starts_at ASC LIMIT 25`,
      params
    );
    return { sessions: res.rows };
  }

  async searchSpeakers(query?: string) {
    const params: unknown[] = [];
    let whereSql = '';
    if (query) {
      params.push(`%${query}%`);
      whereSql = `WHERE full_name ILIKE $1 OR company_name ILIKE $1`;
    }
    const res = await this.db.query(
      `SELECT id, full_name, role_title, company_name, topics FROM speakers ${whereSql} ORDER BY full_name ASC LIMIT 25`,
      params
    );
    return { speakers: res.rows };
  }

  async searchCompanies(query?: string) {
    const params: unknown[] = [];
    let whereSql = '';
    if (query) {
      params.push(`%${query}%`);
      whereSql = `WHERE name ILIKE $1 OR category ILIKE $1`;
    }
    const res = await this.db.query(
      `SELECT id, name, category, stage, country, booth_location, description FROM companies ${whereSql} ORDER BY name ASC LIMIT 25`,
      params
    );
    return { companies: res.rows };
  }

  async getVenueInfo() {
    return {
      venue: 'Messukeskus Helsinki (Synthetic Demo Info)',
      address: 'Messuaukio 1, 00520 Helsinki, Finland',
      openingHours: '08:00–20:00 EET',
      accessibility: 'Step-free access at Main Entrance West; Accessibility Desk staffed throughout event days.',
      notice: 'Public attendee free lunch policy excludes volunteers, staff, crew, and vendors.',
    };
  }

  async getAttendeeAgenda(principal: AuthenticatedPrincipal) {
    const agendaRes = await this.db.query(
      `SELECT aai.id, ps.id AS session_id, ps.title, ps.stage_name, ps.track, ps.starts_at, ps.ends_at
       FROM attendee_agenda_items aai
       JOIN public_sessions ps ON ps.id = aai.session_id
       WHERE aai.user_id = $1
       ORDER BY ps.starts_at ASC`,
      [principal.userId]
    );
    const meetingsRes = await this.db.query(
      `SELECT id, target_label, starts_at, ends_at, location, status
       FROM meeting_requests WHERE requester_user_id = $1 ORDER BY starts_at ASC`,
      [principal.userId]
    );
    return { agenda: agendaRes.rows, meetings: meetingsRes.rows };
  }

  async requestMeeting(
    principal: AuthenticatedPrincipal,
    dto: { targetCompanyId?: string; targetLabel: string; startsAt: string; endsAt: string; location?: string },
    ctx: { correlationId: string; ip?: string }
  ) {
    const ins = await this.db.query<{ id: string; status: string }>(
      `INSERT INTO meeting_requests (event_id, requester_user_id, target_company_id, target_label, starts_at, ends_at, location, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'PROPOSED') RETURNING id, status`,
      [
        principal.eventId,
        principal.userId,
        dto.targetCompanyId ?? null,
        dto.targetLabel,
        dto.startsAt,
        dto.endsAt,
        dto.location ?? 'Meeting Area M1',
      ]
    );
    await this.audit.record({
      correlationId: ctx.correlationId,
      actorUserId: principal.userId,
      channel: principal.channel,
      action: 'ATTENDEE_MEETING_REQUESTED',
      resourceType: 'meeting_request',
      resourceId: ins.rows[0].id,
      afterState: dto,
      ip: ctx.ip,
    });
    return { meetingRequestId: ins.rows[0].id, status: ins.rows[0].status, ...dto };
  }
}
