import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { canManageTeam, hasCrossTeamStaffAccess } from '@slush/permissions';
import crypto from 'node:crypto';
import { DatabaseService } from '../../common/database/database.module';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedPrincipal } from '../identity/identity.types';
import { OrganisationService } from '../organisation/organisation.service';

const ALLOWED_REVIEW_TRANSITIONS: Record<string, string[]> = {
  SUBMITTED: ['UNDER_REVIEW', 'ACCEPTED', 'WAITLISTED', 'REJECTED'],
  UNDER_REVIEW: ['ACCEPTED', 'WAITLISTED', 'REJECTED'],
  WAITLISTED: ['UNDER_REVIEW', 'ACCEPTED', 'REJECTED'],
};

@Injectable()
export class VolunteerService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OrganisationService) private readonly organisation: OrganisationService
  ) {}

  async submitOrSaveApplication(
    principal: AuthenticatedPrincipal,
    dto: {
      preferredTeamIds: string[];
      preferredRoles: string[];
      skills: string[];
      experienceSummary?: string;
      availabilityNotes?: string;
      emergencyContactName?: string;
      emergencyContactPhone?: string;
      consentGranted: boolean;
      action: 'SAVE_DRAFT' | 'SUBMIT';
    },
    ctx: { correlationId: string; ip?: string }
  ) {
    if (dto.action === 'SUBMIT' && !dto.consentGranted) {
      throw new BadRequestException({
        title: 'Privacy consent required',
        detail: 'You must acknowledge the volunteer privacy notice before submitting.',
        code: 'CONSENT_REQUIRED',
      });
    }

    for (const tid of dto.preferredTeamIds) {
      await this.organisation.assertTeamExists(tid, principal.eventId);
    }

    return this.db.withTransaction(async (client) => {
      const existingRes = await client.query<{ id: string; status: string }>(
        `SELECT id, status FROM volunteer_applications WHERE event_id = $1 AND user_id = $2 FOR UPDATE`,
        [principal.eventId, principal.userId]
      );
      const existing = existingRes.rows[0];

      if (existing && !['DRAFT', 'SUBMITTED'].includes(existing.status)) {
        throw new ConflictException({
          title: 'Application already under review or decided',
          detail: `Cannot edit application in status ${existing.status}.`,
          code: 'APPLICATION_LOCKED',
        });
      }

      const targetStatus = dto.action === 'SUBMIT' ? 'SUBMITTED' : 'DRAFT';
      let applicationId: string;

      if (existing) {
        applicationId = existing.id;
        await client.query(
          `UPDATE volunteer_applications
           SET preferred_team_ids = $2,
               preferred_roles = $3,
               skills = $4,
               experience_summary = $5,
               availability_notes = $6,
               emergency_contact_name = $7,
               emergency_contact_phone = $8,
               status = $9,
               submitted_at = CASE WHEN $9 = 'SUBMITTED' AND submitted_at IS NULL THEN NOW() ELSE submitted_at END,
               updated_at = NOW()
           WHERE id = $1`,
          [
            applicationId,
            dto.preferredTeamIds,
            dto.preferredRoles,
            dto.skills,
            dto.experienceSummary ?? null,
            dto.availabilityNotes ?? null,
            dto.emergencyContactName ?? null,
            dto.emergencyContactPhone ?? null,
            targetStatus,
          ]
        );
      } else {
        const insRes = await client.query<{ id: string }>(
          `INSERT INTO volunteer_applications (
             event_id, user_id, preferred_team_ids, preferred_roles, skills,
             experience_summary, availability_notes, emergency_contact_name, emergency_contact_phone,
             status, submitted_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CASE WHEN $10 = 'SUBMITTED' THEN NOW() ELSE NULL END)
           RETURNING id`,
          [
            principal.eventId,
            principal.userId,
            dto.preferredTeamIds,
            dto.preferredRoles,
            dto.skills,
            dto.experienceSummary ?? null,
            dto.availabilityNotes ?? null,
            dto.emergencyContactName ?? null,
            dto.emergencyContactPhone ?? null,
            targetStatus,
          ]
        );
        applicationId = insRes.rows[0].id;
      }

      if (dto.consentGranted) {
        await client.query(
          `INSERT INTO consent_records (user_id, purpose, policy_version, granted)
           VALUES ($1, 'VOLUNTEER_APPLICATION', 'v1.0', true)`,
          [principal.userId]
        );
      }

      await client.query(
        `INSERT INTO volunteer_application_history (application_id, from_status, to_status, actor_user_id, reason)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          applicationId,
          existing?.status ?? null,
          targetStatus,
          principal.userId,
          dto.action === 'SUBMIT' ? 'Applicant submitted' : 'Applicant saved draft',
        ]
      );

      await this.audit.record(
        {
          correlationId: ctx.correlationId,
          actorUserId: principal.userId,
          channel: principal.channel,
          action: dto.action === 'SUBMIT' ? 'APPLICATION_SUBMITTED' : 'APPLICATION_DRAFT_SAVED',
          resourceType: 'volunteer_application',
          resourceId: applicationId,
          beforeState: existing ? { status: existing.status } : null,
          afterState: { status: targetStatus },
          ip: ctx.ip,
        },
        client
      );

      return { applicationId, status: targetStatus };
    });
  }

  async getMyApplication(principal: AuthenticatedPrincipal) {
    const appRes = await this.db.query(
      `SELECT id, event_id, preferred_team_ids, preferred_roles, skills,
              experience_summary, availability_notes, status, assigned_team_id,
              submitted_at, decided_at, created_at, updated_at
       FROM volunteer_applications
       WHERE event_id = $1 AND user_id = $2`,
      [principal.eventId, principal.userId]
    );
    if (appRes.rowCount === 0) {
      return { application: null, history: [] };
    }
    const app = appRes.rows[0];
    const histRes = await this.db.query(
      `SELECT from_status, to_status, reason, created_at
       FROM volunteer_application_history
       WHERE application_id = $1
       ORDER BY created_at ASC`,
      [app.id]
    );
    return { application: app, history: histRes.rows };
  }

  async listApplications(
    principal: AuthenticatedPrincipal,
    filters: { status?: string; teamId?: string; limit?: number; offset?: number }
  ) {
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    const offset = Math.max(filters.offset ?? 0, 0);
    const params: unknown[] = [principal.eventId];
    const where: string[] = ['va.event_id = $1'];

    if (!hasCrossTeamStaffAccess(principal.roles)) {
      const leadTeamIds = principal.roles
        .filter((r) => r.roleCode === 'TEAM_LEAD' && r.teamId)
        .map((r) => r.teamId as string);
      if (leadTeamIds.length === 0) {
        throw new ForbiddenException({
          title: 'Team Lead scope required',
          code: 'FORBIDDEN_TEAM_SCOPE',
        });
      }
      params.push(leadTeamIds);
      where.push(`(va.assigned_team_id = ANY($${params.length}) OR va.preferred_team_ids && $${params.length}::uuid[])`);
    }

    if (filters.status) {
      params.push(filters.status);
      where.push(`va.status = $${params.length}`);
    }
    if (filters.teamId) {
      params.push(filters.teamId);
      where.push(`(va.assigned_team_id = $${params.length} OR $${params.length}::uuid = ANY(va.preferred_team_ids))`);
    }

    params.push(limit, offset);
    const res = await this.db.query(
      `SELECT va.id, va.user_id, up.full_name, u.email, va.preferred_team_ids,
              va.preferred_roles, va.skills, va.status, va.assigned_team_id,
              t.name AS assigned_team_name, va.submitted_at, va.decided_at
       FROM volunteer_applications va
       JOIN users u ON u.id = va.user_id
       LEFT JOIN user_profiles up ON up.user_id = va.user_id
       LEFT JOIN teams t ON t.id = va.assigned_team_id
       WHERE ${where.join(' AND ')}
       ORDER BY va.submitted_at DESC NULLS LAST, va.created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    return { items: res.rows, limit, offset };
  }

  async transitionApplicationStatus(
    principal: AuthenticatedPrincipal,
    applicationId: string,
    dto: {
      status: 'UNDER_REVIEW' | 'ACCEPTED' | 'WAITLISTED' | 'REJECTED';
      assignedTeamId?: string;
      reason?: string;
    },
    ctx: { correlationId: string; ip?: string }
  ) {
    return this.db.withTransaction(async (client) => {
      const appRes = await client.query<{
        id: string;
        event_id: string;
        user_id: string;
        status: string;
        assigned_team_id: string | null;
      }>(
        `SELECT id, event_id, user_id, status, assigned_team_id
         FROM volunteer_applications
         WHERE id = $1 AND event_id = $2
         FOR UPDATE`,
        [applicationId, principal.eventId]
      );

      const app = appRes.rows[0];
      if (!app) {
        throw new NotFoundException({
          title: 'Application not found',
          code: 'APPLICATION_NOT_FOUND',
        });
      }

      const allowedNext = ALLOWED_REVIEW_TRANSITIONS[app.status] || [];
      if (!allowedNext.includes(dto.status)) {
        throw new ConflictException({
          title: 'Invalid application status transition',
          detail: `Cannot transition from ${app.status} to ${dto.status}.`,
          code: 'INVALID_STATUS_TRANSITION',
        });
      }

      const targetTeamId = dto.assignedTeamId ?? app.assigned_team_id;
      if (dto.status === 'ACCEPTED' && !targetTeamId) {
        throw new BadRequestException({
          title: 'assignedTeamId is required when accepting a volunteer',
          code: 'ASSIGNED_TEAM_REQUIRED',
        });
      }

      if (targetTeamId) {
        await this.organisation.assertTeamExists(targetTeamId, principal.eventId, client);
        if (!hasCrossTeamStaffAccess(principal.roles) && !canManageTeam(principal.roles, targetTeamId)) {
          throw new ForbiddenException({
            title: 'Cannot assign volunteer to another team',
            code: 'FORBIDDEN_TEAM_SCOPE',
          });
        }
      }

      await client.query(
        `UPDATE volunteer_applications
         SET status = $2,
             assigned_team_id = COALESCE($3, assigned_team_id),
             reviewed_by = $4,
             decided_at = CASE WHEN $2 IN ('ACCEPTED', 'WAITLISTED', 'REJECTED') THEN NOW() ELSE decided_at END,
             updated_at = NOW()
         WHERE id = $1`,
        [app.id, dto.status, targetTeamId ?? null, principal.userId]
      );

      await client.query(
        `INSERT INTO volunteer_application_history (application_id, from_status, to_status, actor_user_id, reason)
         VALUES ($1, $2, $3, $4, $5)`,
        [app.id, app.status, dto.status, principal.userId, dto.reason ?? null]
      );

      if (dto.status === 'ACCEPTED' && targetTeamId) {
        await client.query(
          `INSERT INTO team_members (team_id, user_id, status, assigned_by)
           VALUES ($1, $2, 'ACTIVE', $3)
           ON CONFLICT (team_id, user_id) DO UPDATE SET status = 'ACTIVE', assigned_by = $3`,
          [targetTeamId, app.user_id, principal.userId]
        );

        const volRoleRes = await client.query<{ id: string }>(
          `SELECT id FROM roles WHERE code = 'VOLUNTEER'`
        );
        if (volRoleRes.rowCount && volRoleRes.rowCount > 0) {
          await client.query(
            `INSERT INTO user_role_assignments (user_id, role_id, event_id, team_id, granted_by)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT DO NOTHING`,
            [app.user_id, volRoleRes.rows[0].id, principal.eventId, targetTeamId, principal.userId]
          );
        }

        const badgeCode = `SL27-V${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        await client.query(
          `INSERT INTO volunteer_profiles (user_id, event_id, badge_code)
           VALUES ($1, $2, $3)
           ON CONFLICT (user_id) DO NOTHING`,
          [app.user_id, principal.eventId, badgeCode]
        );

        // Initialize PENDING onboarding completions for global + team templates
        await client.query(
          `INSERT INTO onboarding_completions (user_id, task_id, status)
           SELECT $1, ot.id, 'PENDING'
           FROM onboarding_tasks ot
           JOIN onboarding_templates tpl ON tpl.id = ot.template_id
           WHERE tpl.event_id = $2
             AND tpl.is_active = true
             AND (tpl.team_id IS NULL OR tpl.team_id = $3)
           ON CONFLICT (user_id, task_id) DO NOTHING`,
          [app.user_id, principal.eventId, targetTeamId]
        );

        await client.query(
          `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, correlation_id, payload)
           VALUES ('VolunteerAccepted', 'volunteer_application', $1, $2, $3)`,
          [
            app.id,
            ctx.correlationId,
            JSON.stringify({
              applicationId: app.id,
              userId: app.user_id,
              teamId: targetTeamId,
              eventId: principal.eventId,
            }),
          ]
        );
      }

      await this.audit.record(
        {
          correlationId: ctx.correlationId,
          actorUserId: principal.userId,
          channel: principal.channel,
          action: `APPLICATION_${dto.status}`,
          resourceType: 'volunteer_application',
          resourceId: app.id,
          beforeState: { status: app.status, assignedTeamId: app.assigned_team_id },
          afterState: { status: dto.status, assignedTeamId: targetTeamId ?? null },
          reason: dto.reason,
          ip: ctx.ip,
        },
        client
      );

      return {
        applicationId: app.id,
        previousStatus: app.status,
        status: dto.status,
        assignedTeamId: targetTeamId ?? null,
      };
    });
  }

  async getMyProfile(principal: AuthenticatedPrincipal) {
    const res = await this.db.query(
      `SELECT u.id AS user_id, u.email, up.full_name, up.country, up.preferred_language,
              vp.badge_code, vp.onboarding_completed_at, vp.tshirt_size,
              va.status AS application_status, va.assigned_team_id,
              t.name AS team_name
       FROM users u
       LEFT JOIN user_profiles up ON up.user_id = u.id
       LEFT JOIN volunteer_profiles vp ON vp.user_id = u.id AND vp.event_id = $2
       LEFT JOIN volunteer_applications va ON va.user_id = u.id AND va.event_id = $2
       LEFT JOIN teams t ON t.id = va.assigned_team_id
       WHERE u.id = $1`,
      [principal.userId, principal.eventId]
    );

    const leadsRes = await this.db.query(
      `SELECT oa.name AS area_name, up.full_name AS lead_name, u.email AS lead_email
       FROM operational_areas oa
       JOIN volunteer_applications va ON va.assigned_team_id = oa.team_id
       LEFT JOIN users u ON u.id = oa.lead_user_id
       LEFT JOIN user_profiles up ON up.user_id = oa.lead_user_id
       WHERE va.user_id = $1 AND va.event_id = $2
       ORDER BY oa.name ASC
       LIMIT 3`,
      [principal.userId, principal.eventId]
    );

    return {
      profile: res.rows[0] ?? null,
      areaLeads: leadsRes.rows,
    };
  }
}
