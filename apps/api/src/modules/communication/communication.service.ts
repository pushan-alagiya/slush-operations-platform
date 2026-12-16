import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { canManageTeam, hasCrossTeamStaffAccess } from '@slush/permissions';
import { DatabaseService } from '../../common/database/database.module';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedPrincipal } from '../identity/identity.types';

@Injectable()
export class CommunicationService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  async listMyAnnouncements(principal: AuthenticatedPrincipal) {
    const isStaff = hasCrossTeamStaffAccess(principal.roles);
    const isLead = principal.roles.some(
      (r) => r.roleCode === 'TEAM_LEAD' || r.roleCode === 'VOLUNTEER_LEAD'
    );

    const res = await this.db.query(
      `SELECT a.id, a.channel_type, a.target_team_id, t.name AS target_team_name,
              a.priority, a.requires_acknowledgement, a.title, a.body, a.published_at,
              ar.acknowledged_at, up.full_name AS author_name
       FROM announcements a
       LEFT JOIN teams t ON t.id = a.target_team_id
       LEFT JOIN user_profiles up ON up.user_id = a.published_by
       LEFT JOIN announcement_recipients ar ON ar.announcement_id = a.id AND ar.user_id = $1
       WHERE a.event_id = $2
         AND (a.expires_at IS NULL OR a.expires_at > NOW())
         AND (
              $3::boolean = true
           OR a.channel_type IN ('GLOBAL', 'EMERGENCY')
           OR (a.channel_type = 'LEAD' AND $4::boolean = true)
           OR (a.channel_type = 'TEAM' AND a.target_team_id IN (
                 SELECT team_id FROM team_members WHERE user_id = $1 AND status = 'ACTIVE'
                 UNION
                 SELECT team_id FROM user_role_assignments WHERE user_id = $1 AND team_id IS NOT NULL
              ))
           OR (a.channel_type = 'SHIFT' AND a.target_shift_id IN (
                 SELECT shift_id FROM shift_assignments WHERE user_id = $1 AND status IN ('BOOKED', 'CONFIRMED', 'CHECKED_IN')
              ))
           OR (a.channel_type = 'EVENT' AND a.target_event_id IN (
                 SELECT volunteer_event_id FROM event_registrations WHERE user_id = $1 AND status IN ('REGISTERED', 'CHECKED_IN')
              ))
         )
       ORDER BY a.priority = 'URGENT' DESC, a.published_at DESC
       LIMIT 50`,
      [principal.userId, principal.eventId, isStaff, isLead]
    );

    return { announcements: res.rows };
  }

  async publishAnnouncement(
    principal: AuthenticatedPrincipal,
    dto: {
      channelType: 'GLOBAL' | 'TEAM' | 'LEAD' | 'SHIFT' | 'EVENT' | 'EMERGENCY';
      targetTeamId?: string;
      targetShiftId?: string;
      targetEventId?: string;
      priority: 'NORMAL' | 'HIGH' | 'URGENT';
      requiresAcknowledgement: boolean;
      title: string;
      body: string;
    },
    ctx: { correlationId: string; ip?: string }
  ) {
    const isStaff = hasCrossTeamStaffAccess(principal.roles);
    if ((dto.channelType === 'GLOBAL' || dto.channelType === 'EMERGENCY') && !isStaff) {
      throw new ForbiddenException({
        title: 'Only Slush Staff can publish Global or Emergency announcements',
        code: 'FORBIDDEN_GLOBAL_ANNOUNCEMENT',
      });
    }
    if (
      dto.channelType === 'TEAM' &&
      dto.targetTeamId &&
      !isStaff &&
      !canManageTeam(principal.roles, dto.targetTeamId) &&
      !principal.roles.some((r) => r.roleCode === 'VOLUNTEER_LEAD' && r.teamId === dto.targetTeamId)
    ) {
      throw new ForbiddenException({
        title: 'Cannot publish announcement to another team',
        code: 'FORBIDDEN_TEAM_SCOPE',
      });
    }

    return this.db.withTransaction(async (client) => {
      const ins = await client.query<{ id: string; published_at: string }>(
        `INSERT INTO announcements (
           event_id, channel_type, target_team_id, target_shift_id, target_event_id,
           priority, requires_acknowledgement, title, body, published_by, published_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
         RETURNING id, published_at`,
        [
          principal.eventId,
          dto.channelType,
          dto.targetTeamId ?? null,
          dto.targetShiftId ?? null,
          dto.targetEventId ?? null,
          dto.priority,
          dto.requiresAcknowledgement,
          dto.title,
          dto.body,
          principal.userId,
        ]
      );
      const announcementId = ins.rows[0].id;

      await client.query(
        `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, correlation_id, payload)
         VALUES ('AnnouncementPublished', 'announcement', $1, $2, $3)`,
        [
          announcementId,
          ctx.correlationId,
          JSON.stringify({ announcementId, channelType: dto.channelType, priority: dto.priority }),
        ]
      );

      await this.audit.record(
        {
          correlationId: ctx.correlationId,
          actorUserId: principal.userId,
          channel: principal.channel,
          action: 'ANNOUNCEMENT_PUBLISHED',
          resourceType: 'announcement',
          resourceId: announcementId,
          afterState: { channelType: dto.channelType, priority: dto.priority, title: dto.title },
          ip: ctx.ip,
        },
        client
      );

      return {
        announcementId,
        publishedAt: ins.rows[0].published_at,
        ...dto,
      };
    });
  }

  async acknowledgeAnnouncement(
    principal: AuthenticatedPrincipal,
    announcementId: string,
    ctx: { correlationId: string; ip?: string }
  ) {
    const check = await this.db.query('SELECT id FROM announcements WHERE id = $1 AND event_id = $2', [
      announcementId,
      principal.eventId,
    ]);
    if (check.rowCount === 0) {
      throw new NotFoundException({ title: 'Announcement not found', code: 'ANNOUNCEMENT_NOT_FOUND' });
    }

    await this.db.query(
      `INSERT INTO announcement_recipients (announcement_id, user_id, delivered_at, read_at, acknowledged_at)
       VALUES ($1, $2, NOW(), NOW(), NOW())
       ON CONFLICT (announcement_id, user_id) DO UPDATE
       SET read_at = COALESCE(announcement_recipients.read_at, NOW()),
           acknowledged_at = COALESCE(announcement_recipients.acknowledged_at, NOW())`,
      [announcementId, principal.userId]
    );

    await this.audit.record({
      correlationId: ctx.correlationId,
      actorUserId: principal.userId,
      channel: principal.channel,
      action: 'ANNOUNCEMENT_ACKNOWLEDGED',
      resourceType: 'announcement',
      resourceId: announcementId,
      ip: ctx.ip,
    });

    return { announcementId, acknowledged: true };
  }
}
