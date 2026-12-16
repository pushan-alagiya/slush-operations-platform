import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { canManageTeam, hasCrossTeamStaffAccess } from '@slush/permissions';
import { DatabaseService } from '../../common/database/database.module';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedPrincipal } from '../identity/identity.types';

@Injectable()
export class OnboardingService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  private async getAssignedTeamId(userId: string, eventId: string): Promise<string | null> {
    const res = await this.db.query<{ assigned_team_id: string | null }>(
      `SELECT assigned_team_id FROM volunteer_applications WHERE user_id = $1 AND event_id = $2`,
      [userId, eventId]
    );
    return res.rows[0]?.assigned_team_id ?? null;
  }

  async getMyOnboarding(principal: AuthenticatedPrincipal) {
    const assignedTeamId = await this.getAssignedTeamId(principal.userId, principal.eventId);

    const tasksRes = await this.db.query<{
      id: string;
      template_id: string;
      template_name: string;
      team_id: string | null;
      code: string;
      title: string;
      description: string | null;
      task_type: string;
      is_required: boolean;
      blocks_shift_booking: boolean;
      sort_order: number;
      document_id: string | null;
      document_title: string | null;
      current_version_id: string | null;
      version_number: number | null;
      content_markdown: string | null;
      completion_status: string | null;
      acknowledged_document_version_id: string | null;
      completed_at: string | null;
    }>(
      `SELECT ot.id, ot.template_id, tpl.name AS template_name, tpl.team_id,
              ot.code, ot.title, ot.description, ot.task_type,
              ot.is_required, ot.blocks_shift_booking, ot.sort_order,
              ot.document_id, d.title AS document_title, d.current_version_id,
              dv.version_number, dv.content_markdown,
              COALESCE(oc.status, 'PENDING') AS completion_status,
              oc.acknowledged_document_version_id, oc.completed_at
       FROM onboarding_tasks ot
       JOIN onboarding_templates tpl ON tpl.id = ot.template_id
       LEFT JOIN documents d ON d.id = ot.document_id
       LEFT JOIN document_versions dv ON dv.id = d.current_version_id
       LEFT JOIN onboarding_completions oc ON oc.task_id = ot.id AND oc.user_id = $1
       WHERE tpl.event_id = $2
         AND tpl.is_active = true
         AND (tpl.team_id IS NULL OR tpl.team_id = $3)
       ORDER BY ot.sort_order ASC, ot.title ASC`,
      [principal.userId, principal.eventId, assignedTeamId]
    );

    const tasks = tasksRes.rows;
    const requiredTasks = tasks.filter((t) => t.is_required);
    const completedRequired = requiredTasks.filter((t) => t.completion_status === 'COMPLETED');
    const completionPercent =
      requiredTasks.length === 0
        ? 100
        : Math.round((completedRequired.length / requiredTasks.length) * 100);

    return {
      assignedTeamId,
      completionPercent,
      allRequiredComplete: completedRequired.length === requiredTasks.length,
      tasks,
    };
  }

  async completeOnboardingTask(
    principal: AuthenticatedPrincipal,
    taskId: string,
    dto: { acknowledgedDocumentVersionId?: string },
    ctx: { correlationId: string; ip?: string }
  ) {
    const assignedTeamId = await this.getAssignedTeamId(principal.userId, principal.eventId);

    return this.db.withTransaction(async (client) => {
      const taskRes = await client.query<{
        id: string;
        code: string;
        task_type: string;
        document_id: string | null;
        current_version_id: string | null;
        team_id: string | null;
      }>(
        `SELECT ot.id, ot.code, ot.task_type, ot.document_id, d.current_version_id, tpl.team_id
         FROM onboarding_tasks ot
         JOIN onboarding_templates tpl ON tpl.id = ot.template_id
         LEFT JOIN documents d ON d.id = ot.document_id
         WHERE ot.id = $1 AND tpl.event_id = $2 AND tpl.is_active = true`,
        [taskId, principal.eventId]
      );

      const task = taskRes.rows[0];
      if (!task || (task.team_id !== null && task.team_id !== assignedTeamId)) {
        throw new NotFoundException({
          title: 'Onboarding task not found for your team scope',
          code: 'ONBOARDING_TASK_NOT_FOUND',
        });
      }

      let ackVersionId: string | null = dto.acknowledgedDocumentVersionId ?? null;
      if (task.document_id) {
        if (!ackVersionId) {
          throw new BadRequestException({
            title: 'Document version acknowledgement required',
            detail: `Pass acknowledgedDocumentVersionId (${task.current_version_id}) to complete this policy task.`,
            code: 'DOCUMENT_VERSION_REQUIRED',
          });
        }
        if (task.current_version_id && ackVersionId !== task.current_version_id) {
          throw new BadRequestException({
            title: 'Stale or mismatched document version',
            detail: `Expected current version ${task.current_version_id}.`,
            code: 'DOCUMENT_VERSION_MISMATCH',
          });
        }
      }

      await client.query(
        `INSERT INTO onboarding_completions (user_id, task_id, acknowledged_document_version_id, status, completed_at)
         VALUES ($1, $2, $3, 'COMPLETED', NOW())
         ON CONFLICT (user_id, task_id) DO UPDATE
         SET acknowledged_document_version_id = COALESCE($3, onboarding_completions.acknowledged_document_version_id),
             status = 'COMPLETED',
             completed_at = COALESCE(onboarding_completions.completed_at, NOW())`,
        [principal.userId, task.id, ackVersionId]
      );

      // Recompute required completion across global + assigned team templates
      const pendingRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM onboarding_tasks ot
         JOIN onboarding_templates tpl ON tpl.id = ot.template_id
         LEFT JOIN onboarding_completions oc ON oc.task_id = ot.id AND oc.user_id = $1
         WHERE tpl.event_id = $2
           AND tpl.is_active = true
           AND (tpl.team_id IS NULL OR tpl.team_id = $3)
           AND ot.is_required = true
           AND COALESCE(oc.status, 'PENDING') <> 'COMPLETED'`,
        [principal.userId, principal.eventId, assignedTeamId]
      );

      const allComplete = pendingRes.rows[0].cnt === 0;
      let promotedToOnboarded = false;

      if (allComplete) {
        await client.query(
          `UPDATE volunteer_profiles
           SET onboarding_completed_at = COALESCE(onboarding_completed_at, NOW()), updated_at = NOW()
           WHERE user_id = $1 AND event_id = $2`,
          [principal.userId, principal.eventId]
        );

        const appUpdate = await client.query<{ id: string; status: string }>(
          `UPDATE volunteer_applications
           SET status = 'ONBOARDED', updated_at = NOW()
           WHERE user_id = $1 AND event_id = $2 AND status = 'ACCEPTED'
           RETURNING id, status`,
          [principal.userId, principal.eventId]
        );

        if (appUpdate.rowCount && appUpdate.rowCount > 0) {
          promotedToOnboarded = true;
          await client.query(
            `INSERT INTO volunteer_application_history (application_id, from_status, to_status, actor_user_id, reason)
             VALUES ($1, 'ACCEPTED', 'ONBOARDED', $2, 'All required onboarding tasks completed')`,
            [appUpdate.rows[0].id, principal.userId]
          );
          await client.query(
            `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, correlation_id, payload)
             VALUES ('OnboardingCompleted', 'volunteer_application', $1, $2, $3)`,
            [
              appUpdate.rows[0].id,
              ctx.correlationId,
              JSON.stringify({ userId: principal.userId, eventId: principal.eventId }),
            ]
          );
        }
      }

      await this.audit.record(
        {
          correlationId: ctx.correlationId,
          actorUserId: principal.userId,
          channel: principal.channel,
          action: 'ONBOARDING_TASK_COMPLETED',
          resourceType: 'onboarding_task',
          resourceId: task.id,
          afterState: {
            code: task.code,
            acknowledgedDocumentVersionId: ackVersionId,
            allComplete,
            promotedToOnboarded,
          },
          ip: ctx.ip,
        },
        client
      );

      return {
        taskId: task.id,
        status: 'COMPLETED',
        allRequiredComplete: allComplete,
        promotedToOnboarded,
      };
    });
  }

  /**
   * Shift-booking gate consumed by SchedulingModule and /volunteers/me/eligibility.
   */
  async checkShiftBookingEligibility(
    userId: string,
    eventId: string,
    shiftTeamId?: string,
    requiresOnboarding = true
  ): Promise<{ eligible: boolean; reason?: string; incompleteTasks: { id: string; title: string }[] }> {
    const appRes = await this.db.query<{ status: string; assigned_team_id: string | null }>(
      `SELECT status, assigned_team_id FROM volunteer_applications WHERE user_id = $1 AND event_id = $2`,
      [userId, eventId]
    );
    const app = appRes.rows[0];
    if (!app || !['ACCEPTED', 'ONBOARDED'].includes(app.status)) {
      return {
        eligible: false,
        reason: `Application status must be ACCEPTED or ONBOARDED (current: ${app?.status ?? 'NONE'}).`,
        incompleteTasks: [],
      };
    }

    if (shiftTeamId && app.assigned_team_id !== shiftTeamId) {
      return {
        eligible: false,
        reason: 'Volunteer is not assigned to this shift team.',
        incompleteTasks: [],
      };
    }

    if (!requiresOnboarding) {
      return { eligible: true, incompleteTasks: [] };
    }

    const incompleteRes = await this.db.query<{ id: string; title: string }>(
      `SELECT ot.id, ot.title
       FROM onboarding_tasks ot
       JOIN onboarding_templates tpl ON tpl.id = ot.template_id
       LEFT JOIN onboarding_completions oc ON oc.task_id = ot.id AND oc.user_id = $1
       WHERE tpl.event_id = $2
         AND tpl.is_active = true
         AND (tpl.team_id IS NULL OR tpl.team_id = $3)
         AND ot.is_required = true
         AND ot.blocks_shift_booking = true
         AND COALESCE(oc.status, 'PENDING') <> 'COMPLETED'
       ORDER BY ot.sort_order ASC`,
      [userId, eventId, app.assigned_team_id]
    );

    if (incompleteRes.rows.length > 0) {
      return {
        eligible: false,
        reason: `Complete ${incompleteRes.rows.length} mandatory onboarding task(s) before booking shifts.`,
        incompleteTasks: incompleteRes.rows,
      };
    }

    return { eligible: true, incompleteTasks: [] };
  }

  async listTemplates(principal: AuthenticatedPrincipal, teamId?: string) {
    const params: unknown[] = [principal.eventId];
    let filter = '';
    if (teamId) {
      params.push(teamId);
      filter = `AND (tpl.team_id IS NULL OR tpl.team_id = $${params.length})`;
    }

    const res = await this.db.query(
      `SELECT tpl.id, tpl.name, tpl.team_id, t.name AS team_name, tpl.is_active,
              COALESCE(json_agg(
                json_build_object(
                  'id', ot.id, 'code', ot.code, 'title', ot.title,
                  'taskType', ot.task_type, 'isRequired', ot.is_required,
                  'blocksShiftBooking', ot.blocks_shift_booking, 'sortOrder', ot.sort_order
                ) ORDER BY ot.sort_order ASC
              ) FILTER (WHERE ot.id IS NOT NULL), '[]') AS tasks
       FROM onboarding_templates tpl
       LEFT JOIN teams t ON t.id = tpl.team_id
       LEFT JOIN onboarding_tasks ot ON ot.template_id = tpl.id
       WHERE tpl.event_id = $1 ${filter}
       GROUP BY tpl.id, t.name
       ORDER BY tpl.team_id NULLS FIRST, tpl.name ASC`,
      params
    );

    return { templates: res.rows };
  }

  async createOnboardingTask(
    principal: AuthenticatedPrincipal,
    templateId: string,
    dto: {
      code: string;
      title: string;
      description?: string;
      taskType: string;
      documentId?: string;
      isRequired: boolean;
      blocksShiftBooking: boolean;
      sortOrder: number;
    },
    ctx: { correlationId: string; ip?: string }
  ) {
    const tplRes = await this.db.query<{ id: string; team_id: string | null }>(
      'SELECT id, team_id FROM onboarding_templates WHERE id = $1 AND event_id = $2',
      [templateId, principal.eventId]
    );
    const tpl = tplRes.rows[0];
    if (!tpl) {
      throw new NotFoundException({ title: 'Onboarding template not found', code: 'TEMPLATE_NOT_FOUND' });
    }
    if (tpl.team_id === null && !hasCrossTeamStaffAccess(principal.roles)) {
      throw new ForbiddenException({
        title: 'Only Slush Staff can edit global onboarding templates',
        code: 'FORBIDDEN_GLOBAL_TEMPLATE',
      });
    }
    if (tpl.team_id && !hasCrossTeamStaffAccess(principal.roles) && !canManageTeam(principal.roles, tpl.team_id)) {
      throw new ForbiddenException({
        title: 'Cannot edit another team onboarding template',
        code: 'FORBIDDEN_TEAM_SCOPE',
      });
    }

    const ins = await this.db.query<{ id: string }>(
      `INSERT INTO onboarding_tasks (
         template_id, code, title, description, task_type, document_id,
         is_required, blocks_shift_booking, sort_order
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        templateId,
        dto.code,
        dto.title,
        dto.description ?? null,
        dto.taskType,
        dto.documentId ?? null,
        dto.isRequired,
        dto.blocksShiftBooking,
        dto.sortOrder,
      ]
    );

    await this.audit.record({
      correlationId: ctx.correlationId,
      actorUserId: principal.userId,
      channel: principal.channel,
      action: 'ONBOARDING_TASK_CREATED',
      resourceType: 'onboarding_task',
      resourceId: ins.rows[0].id,
      afterState: dto,
      ip: ctx.ip,
    });

    return { taskId: ins.rows[0].id, templateId, ...dto };
  }
}
