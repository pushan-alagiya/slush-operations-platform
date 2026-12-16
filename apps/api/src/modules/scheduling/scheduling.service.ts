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
import type pg from 'pg';
import { DatabaseService } from '../../common/database/database.module';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedPrincipal } from '../identity/identity.types';
import { OnboardingService } from '../volunteer/onboarding.service';

export interface CoverageConflictDetail {
  operationalAreaId: string;
  operationalAreaName: string;
  activeOnShift: number;
  alreadyOnMeal: number;
  remainingAfterBooking: number;
  minCoverage: number;
}

@Injectable()
export class SchedulingService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OnboardingService) private readonly onboarding: OnboardingService
  ) {}

  private getQrSecret(): string {
    return process.env.QR_SIGNING_SECRET || 'dev-only-qr-signing-secret-change-in-prod';
  }

  async createShift(
    principal: AuthenticatedPrincipal,
    dto: {
      operationalAreaId: string;
      title: string;
      locationDetail: string;
      startsAt: string;
      endsAt: string;
      capacity: number;
      requiresOnboarding: boolean;
    },
    ctx: { correlationId: string; ip?: string }
  ) {
    if (new Date(dto.endsAt) <= new Date(dto.startsAt)) {
      throw new BadRequestException({
        title: 'Invalid shift time range',
        detail: 'endsAt must be after startsAt.',
        code: 'INVALID_TIME_RANGE',
      });
    }

    const areaRes = await this.db.query<{ id: string; team_id: string; lead_user_id: string | null }>(
      'SELECT id, team_id, lead_user_id FROM operational_areas WHERE id = $1 AND event_id = $2',
      [dto.operationalAreaId, principal.eventId]
    );
    const area = areaRes.rows[0];
    if (!area) {
      throw new NotFoundException({ title: 'Operational area not found', code: 'AREA_NOT_FOUND' });
    }

    if (!hasCrossTeamStaffAccess(principal.roles) && !canManageTeam(principal.roles, area.team_id)) {
      throw new ForbiddenException({
        title: 'Cannot create shift for another team',
        code: 'FORBIDDEN_TEAM_SCOPE',
      });
    }

    const ins = await this.db.query<{ id: string }>(
      `INSERT INTO shifts (
         event_id, team_id, operational_area_id, lead_user_id,
         title, location_detail, starts_at, ends_at, capacity, requires_onboarding, status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'OPEN')
       RETURNING id`,
      [
        principal.eventId,
        area.team_id,
        area.id,
        area.lead_user_id,
        dto.title,
        dto.locationDetail,
        dto.startsAt,
        dto.endsAt,
        dto.capacity,
        dto.requiresOnboarding,
      ]
    );

    await this.audit.record({
      correlationId: ctx.correlationId,
      actorUserId: principal.userId,
      channel: principal.channel,
      action: 'SHIFT_CREATED',
      resourceType: 'shift',
      resourceId: ins.rows[0].id,
      afterState: dto,
      ip: ctx.ip,
    });

    return { shiftId: ins.rows[0].id, teamId: area.team_id, ...dto, status: 'OPEN' };
  }

  async listAvailableShifts(
    principal: AuthenticatedPrincipal,
    filters: { teamId?: string; areaId?: string; date?: string }
  ) {
    const params: unknown[] = [principal.eventId];
    const where: string[] = [`s.event_id = $1`, `s.status IN ('OPEN', 'FULL')`];

    if (filters.teamId) {
      params.push(filters.teamId);
      where.push(`s.team_id = $${params.length}`);
    }
    if (filters.areaId) {
      params.push(filters.areaId);
      where.push(`s.operational_area_id = $${params.length}`);
    }
    if (filters.date) {
      params.push(filters.date);
      where.push(`(s.starts_at AT TIME ZONE 'Europe/Helsinki')::date = $${params.length}::date`);
    }

    const shiftsRes = await this.db.query<{
      id: string;
      team_id: string;
      team_name: string;
      operational_area_id: string;
      area_name: string;
      title: string;
      location_detail: string;
      starts_at: string;
      ends_at: string;
      capacity: number;
      booked_count: number;
      requires_onboarding: boolean;
      status: string;
    }>(
      `SELECT s.id, s.team_id, t.name AS team_name, s.operational_area_id, oa.name AS area_name,
              s.title, s.location_detail, s.starts_at, s.ends_at, s.capacity, s.booked_count,
              s.requires_onboarding, s.status
       FROM shifts s
       JOIN teams t ON t.id = s.team_id
       JOIN operational_areas oa ON oa.id = s.operational_area_id
       WHERE ${where.join(' AND ')}
       ORDER BY s.starts_at ASC
       LIMIT 100`,
      params
    );

    const elig = await this.onboarding.checkShiftBookingEligibility(
      principal.userId,
      principal.eventId,
      undefined,
      true
    );

    const myShiftsRes = await this.db.query<{ shift_id: string; starts_at: string; ends_at: string }>(
      `SELECT sa.shift_id, s.starts_at, s.ends_at
       FROM shift_assignments sa
       JOIN shifts s ON s.id = sa.shift_id
       WHERE sa.user_id = $1 AND sa.status IN ('BOOKED', 'CONFIRMED', 'CHECKED_IN')`,
      [principal.userId]
    );
    const myBookedIds = new Set(myShiftsRes.rows.map((r) => r.shift_id));

    return {
      shifts: shiftsRes.rows.map((s) => {
        const remaining = s.capacity - s.booked_count;
        let eligible = true;
        let ineligibleReason: string | null = null;

        if (myBookedIds.has(s.id)) {
          eligible = false;
          ineligibleReason = 'Already booked on this shift.';
        } else if (remaining <= 0 || s.status === 'FULL') {
          eligible = false;
          ineligibleReason = 'Shift is full.';
        } else if (!elig.eligible && s.requires_onboarding) {
          eligible = false;
          ineligibleReason = elig.reason ?? 'Onboarding incomplete.';
        }

        return {
          ...s,
          remainingCapacity: remaining,
          eligible,
          ineligibleReason,
        };
      }),
    };
  }

  async getMyShifts(principal: AuthenticatedPrincipal) {
    const res = await this.db.query(
      `SELECT sa.id AS assignment_id, sa.status AS assignment_status, sa.booked_at, sa.confirmed_at,
              s.id AS shift_id, s.title, s.location_detail, s.starts_at, s.ends_at,
              t.name AS team_name, oa.name AS area_name, oa.min_coverage,
              up.full_name AS lead_name, u.email AS lead_email
       FROM shift_assignments sa
       JOIN shifts s ON s.id = sa.shift_id
       JOIN teams t ON t.id = s.team_id
       JOIN operational_areas oa ON oa.id = s.operational_area_id
       LEFT JOIN users u ON u.id = s.lead_user_id
       LEFT JOIN user_profiles up ON up.user_id = s.lead_user_id
       WHERE sa.user_id = $1 AND s.event_id = $2
       ORDER BY s.starts_at ASC`,
      [principal.userId, principal.eventId]
    );
    return { assignments: res.rows };
  }

  async bookShift(
    principal: AuthenticatedPrincipal,
    shiftId: string,
    ctx: { correlationId: string; ip?: string }
  ) {
    return this.db.withTransaction(async (client) => {
      // 1. Lock target shift row
      const shiftRes = await client.query<{
        id: string;
        event_id: string;
        team_id: string;
        starts_at: string;
        ends_at: string;
        capacity: number;
        booked_count: number;
        requires_onboarding: boolean;
        status: string;
      }>(
        `SELECT id, event_id, team_id, starts_at, ends_at, capacity, booked_count,
                requires_onboarding, status
         FROM shifts
         WHERE id = $1 AND event_id = $2
         FOR UPDATE`,
        [shiftId, principal.eventId]
      );

      const shift = shiftRes.rows[0];
      if (!shift) {
        throw new NotFoundException({ title: 'Shift not found', code: 'SHIFT_NOT_FOUND' });
      }
      if (shift.status !== 'OPEN' || shift.booked_count >= shift.capacity) {
        throw new ConflictException({
          title: 'Shift is full or closed',
          detail: `Shift status is ${shift.status} (${shift.booked_count}/${shift.capacity}).`,
          code: 'SHIFT_FULL',
        });
      }

      // 2. Enforce volunteer eligibility & mandatory onboarding gate
      const elig = await this.onboarding.checkShiftBookingEligibility(
        principal.userId,
        principal.eventId,
        shift.team_id,
        shift.requires_onboarding
      );
      if (!elig.eligible) {
        throw new ForbiddenException({
          title: 'Not eligible to book this shift',
          detail: elig.reason || 'Onboarding or team eligibility not satisfied.',
          code: 'SHIFT_ELIGIBILITY_FAILED',
        });
      }

      // 3. Check duplicate active assignment or time overlap + rest interval
      const eventRes = await client.query<{ min_shift_rest_minutes: number }>(
        'SELECT min_shift_rest_minutes FROM events WHERE id = $1',
        [principal.eventId]
      );
      const restMs = (eventRes.rows[0]?.min_shift_rest_minutes ?? 30) * 60 * 1000;

      const existingRes = await client.query<{
        id: string;
        shift_id: string;
        starts_at: string;
        ends_at: string;
      }>(
        `SELECT sa.id, sa.shift_id, s.starts_at, s.ends_at
         FROM shift_assignments sa
         JOIN shifts s ON s.id = sa.shift_id
         WHERE sa.user_id = $1
           AND sa.status IN ('BOOKED', 'CONFIRMED', 'CHECKED_IN')
         FOR UPDATE OF sa`,
        [principal.userId]
      );

      const newStart = new Date(shift.starts_at).getTime();
      const newEnd = new Date(shift.ends_at).getTime();

      for (const ex of existingRes.rows) {
        if (ex.shift_id === shift.id) {
          throw new ConflictException({
            title: 'Already booked on this shift',
            code: 'SHIFT_ALREADY_BOOKED',
          });
        }
        const exStart = new Date(ex.starts_at).getTime();
        const exEnd = new Date(ex.ends_at).getTime();
        if (newStart < exEnd + restMs && newEnd + restMs > exStart) {
          throw new ConflictException({
            title: 'Shift overlap or minimum rest interval violation',
            detail: `Requires at least ${restMs / 60000} minutes rest between shifts.`,
            code: 'SHIFT_OVERLAP_CONFLICT',
          });
        }
      }

      // 4. Insert assignment & update shift counter
      const assignRes = await client.query<{ id: string; booked_at: string }>(
        `INSERT INTO shift_assignments (shift_id, user_id, status)
         VALUES ($1, $2, 'BOOKED')
         RETURNING id, booked_at`,
        [shift.id, principal.userId]
      );
      const assignmentId = assignRes.rows[0].id;

      await client.query(
        `UPDATE shifts
         SET booked_count = booked_count + 1,
             status = CASE WHEN booked_count + 1 >= capacity THEN 'FULL' ELSE status END,
             updated_at = NOW()
         WHERE id = $1`,
        [shift.id]
      );

      await client.query(
        `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, correlation_id, payload)
         VALUES ('ShiftBooked', 'shift_assignment', $1, $2, $3)`,
        [
          assignmentId,
          ctx.correlationId,
          JSON.stringify({ assignmentId, shiftId: shift.id, userId: principal.userId }),
        ]
      );

      await this.audit.record(
        {
          correlationId: ctx.correlationId,
          actorUserId: principal.userId,
          channel: principal.channel,
          action: 'SHIFT_BOOKED',
          resourceType: 'shift_assignment',
          resourceId: assignmentId,
          afterState: { shiftId: shift.id, status: 'BOOKED' },
          ip: ctx.ip,
        },
        client
      );

      return {
        assignmentId,
        shiftId: shift.id,
        status: 'BOOKED',
        bookedAt: assignRes.rows[0].booked_at,
      };
    });
  }

  async cancelShift(
    principal: AuthenticatedPrincipal,
    shiftId: string,
    reason: string | undefined,
    ctx: { correlationId: string; ip?: string }
  ) {
    return this.db.withTransaction(async (client) => {
      const shiftRes = await client.query<{
        id: string;
        starts_at: string;
        status: string;
        shift_cancel_cutoff_hours: number;
      }>(
        `SELECT s.id, s.starts_at, s.status, e.shift_cancel_cutoff_hours
         FROM shifts s
         JOIN events e ON e.id = s.event_id
         WHERE s.id = $1 AND s.event_id = $2
         FOR UPDATE OF s`,
        [shiftId, principal.eventId]
      );
      const shift = shiftRes.rows[0];
      if (!shift) {
        throw new NotFoundException({ title: 'Shift not found', code: 'SHIFT_NOT_FOUND' });
      }

      const assignRes = await client.query<{ id: string; status: string }>(
        `SELECT id, status
         FROM shift_assignments
         WHERE shift_id = $1 AND user_id = $2 AND status IN ('BOOKED', 'CONFIRMED')
         FOR UPDATE`,
        [shiftId, principal.userId]
      );
      const assignment = assignRes.rows[0];
      if (!assignment) {
        throw new NotFoundException({
          title: 'Active shift assignment not found',
          code: 'ASSIGNMENT_NOT_FOUND',
        });
      }

      const cutoffMs = shift.shift_cancel_cutoff_hours * 3600 * 1000;
      if (new Date(shift.starts_at).getTime() - Date.now() < cutoffMs) {
        throw new ConflictException({
          title: 'Cancellation window closed',
          detail: `Shifts cannot be self-cancelled within ${shift.shift_cancel_cutoff_hours}h of start. Contact your Volunteer Lead.`,
          code: 'CANCELLATION_WINDOW_CLOSED',
        });
      }

      await client.query(
        `UPDATE shift_assignments
         SET status = 'CANCELLED', cancelled_at = NOW(), cancellation_reason = $2
         WHERE id = $1`,
        [assignment.id, reason ?? null]
      );

      await client.query(
        `UPDATE shifts
         SET booked_count = GREATEST(booked_count - 1, 0),
             status = CASE WHEN status = 'FULL' THEN 'OPEN' ELSE status END,
             updated_at = NOW()
         WHERE id = $1`,
        [shift.id]
      );

      // P1: FIFO waitlist automatic promotion
      let promotedUserId: string | null = null;
      const waitRes = await client.query<{ id: string; user_id: string }>(
        `SELECT id, user_id
         FROM shift_waitlists
         WHERE shift_id = $1 AND status = 'WAITING'
         ORDER BY position_seq ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED`,
        [shift.id]
      );
      if (waitRes.rowCount && waitRes.rowCount > 0) {
        const waiter = waitRes.rows[0];
        promotedUserId = waiter.user_id;
        await client.query(
          `UPDATE shift_waitlists SET status = 'PROMOTED', promoted_at = NOW() WHERE id = $1`,
          [waiter.id]
        );
        const promoAssign = await client.query<{ id: string }>(
          `INSERT INTO shift_assignments (shift_id, user_id, status)
           VALUES ($1, $2, 'BOOKED') RETURNING id`,
          [shift.id, waiter.user_id]
        );
        await client.query(
          `UPDATE shifts
           SET booked_count = booked_count + 1,
               status = CASE WHEN booked_count + 1 >= capacity THEN 'FULL' ELSE status END,
               updated_at = NOW()
           WHERE id = $1`,
          [shift.id]
        );
        await client.query(
          `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, correlation_id, payload)
           VALUES ('ShiftWaitlistPromoted', 'shift_assignment', $1, $2, $3)`,
          [
            promoAssign.rows[0].id,
            ctx.correlationId,
            JSON.stringify({ shiftId: shift.id, userId: waiter.user_id, assignmentId: promoAssign.rows[0].id }),
          ]
        );
      }

      await client.query(
        `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, correlation_id, payload)
         VALUES ('ShiftCancelled', 'shift_assignment', $1, $2, $3)`,
        [
          assignment.id,
          ctx.correlationId,
          JSON.stringify({ assignmentId: assignment.id, shiftId: shift.id, userId: principal.userId }),
        ]
      );

      await this.audit.record(
        {
          correlationId: ctx.correlationId,
          actorUserId: principal.userId,
          channel: principal.channel,
          action: 'SHIFT_CANCELLED',
          resourceType: 'shift_assignment',
          resourceId: assignment.id,
          beforeState: { status: assignment.status },
          afterState: { status: 'CANCELLED', promotedUserId },
          reason,
          ip: ctx.ip,
        },
        client
      );

      return { assignmentId: assignment.id, shiftId: shift.id, status: 'CANCELLED', promotedUserId };
    });
  }

  async overrideAssignShift(
    principal: AuthenticatedPrincipal,
    shiftId: string,
    dto: { userId: string; reason: string },
    ctx: { correlationId: string; ip?: string }
  ) {
    return this.db.withTransaction(async (client) => {
      const shiftRes = await client.query<{
        id: string;
        team_id: string;
        operational_area_id: string;
        capacity: number;
        booked_count: number;
      }>(
        `SELECT id, team_id, operational_area_id, capacity, booked_count
         FROM shifts WHERE id = $1 AND event_id = $2 FOR UPDATE`,
        [shiftId, principal.eventId]
      );
      const shift = shiftRes.rows[0];
      if (!shift) {
        throw new NotFoundException({ title: 'Shift not found', code: 'SHIFT_NOT_FOUND' });
      }

      const authorized =
        hasCrossTeamStaffAccess(principal.roles) ||
        canManageTeam(principal.roles, shift.team_id) ||
        principal.roles.some(
          (r) => r.roleCode === 'VOLUNTEER_LEAD' && r.operationalAreaId === shift.operational_area_id
        );
      if (!authorized) {
        throw new ForbiddenException({
          title: 'Insufficient scope for shift override',
          code: 'FORBIDDEN_AREA_SCOPE',
        });
      }

      if (shift.booked_count >= shift.capacity) {
        throw new ConflictException({ title: 'Shift is at capacity', code: 'SHIFT_FULL' });
      }

      const assignRes = await client.query<{ id: string }>(
        `INSERT INTO shift_assignments (shift_id, user_id, status, assigned_by, is_override, override_reason, confirmed_at)
         VALUES ($1, $2, 'CONFIRMED', $3, true, $4, NOW())
         RETURNING id`,
        [shift.id, dto.userId, principal.userId, dto.reason]
      );

      await client.query(
        `UPDATE shifts
         SET booked_count = booked_count + 1,
             status = CASE WHEN booked_count + 1 >= capacity THEN 'FULL' ELSE status END,
             updated_at = NOW()
         WHERE id = $1`,
        [shift.id]
      );

      await this.audit.record(
        {
          correlationId: ctx.correlationId,
          actorUserId: principal.userId,
          channel: principal.channel,
          action: 'SHIFT_OVERRIDE_ASSIGNED',
          resourceType: 'shift_assignment',
          resourceId: assignRes.rows[0].id,
          afterState: { shiftId: shift.id, targetUserId: dto.userId },
          reason: dto.reason,
          ip: ctx.ip,
        },
        client
      );

      return { assignmentId: assignRes.rows[0].id, shiftId: shift.id, status: 'CONFIRMED', isOverride: true };
    });
  }

  /**
   * Generates a short-lived (5-minute) signed opaque QR token containing ZERO PII.
   */
  async generateCheckInQr(principal: AuthenticatedPrincipal) {
    const jti = crypto.randomUUID();
    const ttlMs = 5 * 60 * 1000;
    const exp = Date.now() + ttlMs;

    await this.db.query(
      `INSERT INTO checkin_tokens (jti, user_id, event_id, expires_at)
       VALUES ($1, $2, $3, to_timestamp($4 / 1000.0))`,
      [jti, principal.userId, principal.eventId, exp]
    );

    const payloadB64 = Buffer.from(JSON.stringify({ jti, exp }), 'utf8').toString('base64url');
    const sigB64 = crypto
      .createHmac('sha256', this.getQrSecret())
      .update(payloadB64)
      .digest('base64url');

    return {
      token: `${payloadB64}.${sigB64}`,
      expiresAt: new Date(exp).toISOString(),
    };
  }

  async checkInVolunteer(
    principal: AuthenticatedPrincipal,
    dto: { token?: string; assignmentId?: string; method: 'QR' | 'MANUAL_LIST'; notes?: string },
    ctx: { correlationId: string; ip?: string }
  ) {
    return this.db.withTransaction(async (client) => {
      let targetUserId: string | null = null;

      if (dto.method === 'QR') {
        if (!dto.token || !dto.token.includes('.')) {
          throw new BadRequestException({ title: 'Invalid QR token format', code: 'INVALID_QR_TOKEN' });
        }
        const [payloadB64, sigB64] = dto.token.split('.');
        const expectedSig = crypto
          .createHmac('sha256', this.getQrSecret())
          .update(payloadB64)
          .digest('base64url');

        const sigBuf = Buffer.from(sigB64);
        const expBuf = Buffer.from(expectedSig);
        if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
          throw new BadRequestException({ title: 'QR signature invalid', code: 'INVALID_QR_SIGNATURE' });
        }

        const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
          jti: string;
          exp: number;
        };
        if (Date.now() > decoded.exp) {
          throw new ConflictException({
            title: 'QR code expired',
            detail: 'Ask the volunteer to refresh their QR pass.',
            code: 'QR_TOKEN_EXPIRED',
          });
        }

        const tokRes = await client.query<{
          jti: string;
          user_id: string;
          consumed_at: string | null;
          expires_at: string;
        }>(
          `SELECT jti, user_id, consumed_at, expires_at
           FROM checkin_tokens
           WHERE jti = $1 AND event_id = $2
           FOR UPDATE`,
          [decoded.jti, principal.eventId]
        );
        const tok = tokRes.rows[0];
        if (!tok || tok.consumed_at !== null || new Date(tok.expires_at).getTime() < Date.now()) {
          throw new ConflictException({
            title: 'QR code already used or expired',
            code: 'QR_TOKEN_INVALID',
          });
        }

        await client.query('UPDATE checkin_tokens SET consumed_at = NOW() WHERE jti = $1', [tok.jti]);
        targetUserId = tok.user_id;
      }

      // Locate target assignment
      const assignRes = dto.assignmentId
        ? await client.query<{
            id: string;
            shift_id: string;
            user_id: string;
            status: string;
            team_id: string;
            operational_area_id: string;
          }>(
            `SELECT sa.id, sa.shift_id, sa.user_id, sa.status, s.team_id, s.operational_area_id
             FROM shift_assignments sa
             JOIN shifts s ON s.id = sa.shift_id
             WHERE sa.id = $1 AND s.event_id = $2
             FOR UPDATE OF sa`,
            [dto.assignmentId, principal.eventId]
          )
        : await client.query<{
            id: string;
            shift_id: string;
            user_id: string;
            status: string;
            team_id: string;
            operational_area_id: string;
          }>(
            `SELECT sa.id, sa.shift_id, sa.user_id, sa.status, s.team_id, s.operational_area_id
             FROM shift_assignments sa
             JOIN shifts s ON s.id = sa.shift_id
             WHERE sa.user_id = $1
               AND s.event_id = $2
               AND sa.status IN ('BOOKED', 'CONFIRMED')
             ORDER BY s.starts_at ASC
             LIMIT 1
             FOR UPDATE OF sa`,
            [targetUserId, principal.eventId]
          );

      const assignment = assignRes.rows[0];
      if (!assignment) {
        throw new NotFoundException({
          title: 'No check-in eligible shift assignment found',
          code: 'ASSIGNMENT_NOT_FOUND',
        });
      }

      const authorized =
        hasCrossTeamStaffAccess(principal.roles) ||
        canManageTeam(principal.roles, assignment.team_id) ||
        principal.roles.some(
          (r) =>
            r.roleCode === 'VOLUNTEER_LEAD' &&
            r.operationalAreaId === assignment.operational_area_id
        );
      if (!authorized) {
        throw new ForbiddenException({
          title: 'Cannot check in volunteer outside your assigned area',
          code: 'FORBIDDEN_AREA_SCOPE',
        });
      }

      if (!['BOOKED', 'CONFIRMED'].includes(assignment.status)) {
        throw new ConflictException({
          title: 'Assignment cannot be checked in',
          detail: `Current status is ${assignment.status}.`,
          code: 'INVALID_ASSIGNMENT_STATUS',
        });
      }

      await client.query(`UPDATE shift_assignments SET status = 'CHECKED_IN' WHERE id = $1`, [
        assignment.id,
      ]);

      await client.query(
        `INSERT INTO shift_attendance (assignment_id, shift_id, user_id, checked_in_at, checked_in_by, method, notes)
         VALUES ($1, $2, $3, NOW(), $4, $5, $6)
         ON CONFLICT (assignment_id) DO UPDATE
         SET checked_in_at = NOW(), checked_in_by = $4, method = $5, notes = COALESCE($6, shift_attendance.notes)`,
        [
          assignment.id,
          assignment.shift_id,
          assignment.user_id,
          principal.userId,
          dto.method,
          dto.notes ?? null,
        ]
      );

      await client.query(
        `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, correlation_id, payload)
         VALUES ('ShiftCheckedIn', 'shift_assignment', $1, $2, $3)`,
        [
          assignment.id,
          ctx.correlationId,
          JSON.stringify({
            assignmentId: assignment.id,
            shiftId: assignment.shift_id,
            userId: assignment.user_id,
          }),
        ]
      );

      await this.audit.record(
        {
          correlationId: ctx.correlationId,
          actorUserId: principal.userId,
          channel: principal.channel,
          action: 'SHIFT_CHECKED_IN',
          resourceType: 'shift_assignment',
          resourceId: assignment.id,
          beforeState: { status: assignment.status },
          afterState: { status: 'CHECKED_IN', method: dto.method },
          ip: ctx.ip,
        },
        client
      );

      return {
        assignmentId: assignment.id,
        shiftId: assignment.shift_id,
        userId: assignment.user_id,
        status: 'CHECKED_IN',
        method: dto.method,
      };
    });
  }

  /**
   * Core operational coverage check consumed by MealsModule inside an active transaction
   * (or pool read for previewing available meal slots).
   *
   * Acquires operational_areas row locks in deterministic ID order when inside a write transaction
   * to prevent concurrent meal-booking race conditions and deadlocks.
   */
  async checkCoverageAfterMealAbsence(
    runner: pg.PoolClient | pg.Pool,
    userId: string,
    eventId: string,
    mealStartsAt: string | Date,
    mealEndsAt: string | Date,
    lockAreas = false
  ): Promise<{ hasConflict: boolean; conflicts: CoverageConflictDetail[] }> {
    const activeAreasRes = await runner.query<{ operational_area_id: string }>(
      `SELECT DISTINCT s.operational_area_id
       FROM shift_assignments sa
       JOIN shifts s ON s.id = sa.shift_id
       WHERE sa.user_id = $1
         AND s.event_id = $2
         AND sa.status IN ('BOOKED', 'CONFIRMED', 'CHECKED_IN')
         AND s.starts_at < $4::timestamptz
         AND s.ends_at > $3::timestamptz
       ORDER BY s.operational_area_id ASC`,
      [userId, eventId, mealStartsAt, mealEndsAt]
    );

    if (activeAreasRes.rowCount === 0) {
      return { hasConflict: false, conflicts: [] };
    }

    const areaIds = activeAreasRes.rows.map((r) => r.operational_area_id);
    const lockClause = lockAreas ? 'FOR UPDATE' : '';

    const areasRes = await runner.query<{
      id: string;
      name: string;
      min_coverage: number;
    }>(
      `SELECT id, name, min_coverage
       FROM operational_areas
       WHERE id = ANY($1::uuid[])
       ORDER BY id ASC
       ${lockClause}`,
      [areaIds]
    );

    const conflicts: CoverageConflictDetail[] = [];

    for (const area of areasRes.rows) {
      // Count distinct volunteers scheduled at this area during the meal window
      const activeRes = await runner.query<{ cnt: number }>(
        `SELECT COUNT(DISTINCT sa.user_id)::int AS cnt
         FROM shift_assignments sa
         JOIN shifts s ON s.id = sa.shift_id
         WHERE s.operational_area_id = $1
           AND s.event_id = $2
           AND sa.status IN ('BOOKED', 'CONFIRMED', 'CHECKED_IN')
           AND s.starts_at < $4::timestamptz
           AND s.ends_at > $3::timestamptz`,
        [area.id, eventId, mealStartsAt, mealEndsAt]
      );
      const activeOnShift = activeRes.rows[0]?.cnt ?? 0;

      // Count how many of those active volunteers already have an overlapping meal reservation
      const awayRes = await runner.query<{ cnt: number }>(
        `SELECT COUNT(DISTINCT mr.user_id)::int AS cnt
         FROM meal_reservations mr
         JOIN meal_periods mp ON mp.id = mr.meal_period_id
         WHERE mr.status IN ('CONFIRMED', 'CHECKED_IN')
           AND mr.user_id <> $1
           AND mp.starts_at < $4::timestamptz
           AND mp.ends_at > $3::timestamptz
           AND mr.user_id IN (
             SELECT sa.user_id
             FROM shift_assignments sa
             JOIN shifts s ON s.id = sa.shift_id
             WHERE s.operational_area_id = $2
               AND s.event_id = $5
               AND sa.status IN ('BOOKED', 'CONFIRMED', 'CHECKED_IN')
               AND s.starts_at < $4::timestamptz
               AND s.ends_at > $3::timestamptz
           )`,
        [userId, area.id, mealStartsAt, mealEndsAt, eventId]
      );
      const alreadyOnMeal = awayRes.rows[0]?.cnt ?? 0;
      const remainingAfterBooking = activeOnShift - alreadyOnMeal - 1;

      if (remainingAfterBooking < area.min_coverage) {
        conflicts.push({
          operationalAreaId: area.id,
          operationalAreaName: area.name,
          activeOnShift,
          alreadyOnMeal,
          remainingAfterBooking,
          minCoverage: area.min_coverage,
        });
      }
    }

    return { hasConflict: conflicts.length > 0, conflicts };
  }

  async joinShiftWaitlist(
    principal: AuthenticatedPrincipal,
    shiftId: string,
    ctx: { correlationId: string; ip?: string }
  ) {
    const shiftRes = await this.db.query<{
      id: string;
      team_id: string;
      status: string;
      booked_count: number;
      capacity: number;
      requires_onboarding: boolean;
    }>(
      'SELECT id, team_id, status, booked_count, capacity, requires_onboarding FROM shifts WHERE id = $1 AND event_id = $2',
      [shiftId, principal.eventId]
    );
    const shift = shiftRes.rows[0];
    if (!shift) {
      throw new NotFoundException({ title: 'Shift not found', code: 'SHIFT_NOT_FOUND' });
    }
    if (shift.status !== 'FULL' && shift.booked_count < shift.capacity) {
      throw new ConflictException({
        title: 'Shift has open slots; book directly instead of joining waitlist',
        code: 'SHIFT_NOT_FULL',
      });
    }

    const elig = await this.onboarding.checkShiftBookingEligibility(
      principal.userId,
      principal.eventId,
      shift.team_id,
      shift.requires_onboarding
    );
    if (!elig.eligible) {
      throw new ForbiddenException({
        title: 'Not eligible for this shift waitlist',
        detail: elig.reason,
        code: 'SHIFT_ELIGIBILITY_FAILED',
      });
    }

    const ins = await this.db.query<{ id: string; position_seq: string }>(
      `INSERT INTO shift_waitlists (shift_id, user_id, status)
       VALUES ($1, $2, 'WAITING')
       ON CONFLICT (shift_id, user_id) DO UPDATE SET status = 'WAITING'
       RETURNING id, position_seq::text`,
      [shift.id, principal.userId]
    );

    await this.audit.record({
      correlationId: ctx.correlationId,
      actorUserId: principal.userId,
      channel: principal.channel,
      action: 'SHIFT_WAITLIST_JOINED',
      resourceType: 'shift_waitlist',
      resourceId: ins.rows[0].id,
      afterState: { shiftId: shift.id },
      ip: ctx.ip,
    });

    return { waitlistId: ins.rows[0].id, shiftId: shift.id, status: 'WAITING', position: Number(ins.rows[0].position_seq) };
  }

  async requestShiftSwap(
    principal: AuthenticatedPrincipal,
    dto: { assignmentId: string; targetUserId?: string; reason: string },
    ctx: { correlationId: string; ip?: string }
  ) {
    const assignRes = await this.db.query<{ id: string; user_id: string; status: string }>(
      'SELECT id, user_id, status FROM shift_assignments WHERE id = $1',
      [dto.assignmentId]
    );
    const assign = assignRes.rows[0];
    if (!assign || assign.user_id !== principal.userId) {
      throw new NotFoundException({ title: 'Shift assignment not found', code: 'ASSIGNMENT_NOT_FOUND' });
    }
    if (!['BOOKED', 'CONFIRMED'].includes(assign.status)) {
      throw new ConflictException({ title: 'Assignment cannot be swapped', code: 'INVALID_ASSIGNMENT_STATUS' });
    }

    const ins = await this.db.query<{ id: string; created_at: string }>(
      `INSERT INTO shift_swap_requests (assignment_id, requester_user_id, target_user_id, reason, status)
       VALUES ($1, $2, $3, $4, 'PENDING') RETURNING id, created_at`,
      [assign.id, principal.userId, dto.targetUserId ?? null, dto.reason]
    );

    await this.audit.record({
      correlationId: ctx.correlationId,
      actorUserId: principal.userId,
      channel: principal.channel,
      action: 'SHIFT_SWAP_REQUESTED',
      resourceType: 'shift_swap_request',
      resourceId: ins.rows[0].id,
      afterState: dto,
      ip: ctx.ip,
    });

    return { swapId: ins.rows[0].id, status: 'PENDING', createdAt: ins.rows[0].created_at };
  }

  async listShiftSwaps(principal: AuthenticatedPrincipal) {
    const isStaff = hasCrossTeamStaffAccess(principal.roles);
    const isLead = principal.roles.some(
      (r) => r.roleCode === 'TEAM_LEAD' || r.roleCode === 'VOLUNTEER_LEAD'
    );
    const leadTeamIds = principal.roles
      .map((r) => r.teamId)
      .filter((x): x is string => Boolean(x));

    const res = await this.db.query(
      `SELECT ssr.id, ssr.assignment_id, ssr.requester_user_id, up.full_name AS requester_name,
              ssr.target_user_id, ssr.reason, ssr.status, ssr.created_at, ssr.reviewed_at,
              s.id AS shift_id, s.title AS shift_title, s.starts_at, s.ends_at, oa.name AS area_name
       FROM shift_swap_requests ssr
       JOIN shift_assignments sa ON sa.id = ssr.assignment_id
       JOIN shifts s ON s.id = sa.shift_id
       JOIN operational_areas oa ON oa.id = s.operational_area_id
       LEFT JOIN user_profiles up ON up.user_id = ssr.requester_user_id
       WHERE s.event_id = $1
         AND (
              $2::boolean = true
           OR ($3::boolean = true AND s.team_id = ANY($4::uuid[]))
           OR ssr.requester_user_id = $5
         )
       ORDER BY ssr.status = 'PENDING' DESC, ssr.created_at DESC
       LIMIT 50`,
      [principal.eventId, isStaff, isLead, leadTeamIds, principal.userId]
    );
    return { swaps: res.rows };
  }

  async reviewShiftSwap(
    principal: AuthenticatedPrincipal,
    swapId: string,
    dto: { decision: 'APPROVED' | 'REJECTED'; targetUserId?: string },
    ctx: { correlationId: string; ip?: string }
  ) {
    return this.db.withTransaction(async (client) => {
      const swapRes = await client.query<{
        id: string;
        assignment_id: string;
        requester_user_id: string;
        target_user_id: string | null;
        status: string;
        shift_id: string;
        team_id: string;
        operational_area_id: string;
      }>(
        `SELECT ssr.id, ssr.assignment_id, ssr.requester_user_id, ssr.target_user_id, ssr.status,
                sa.shift_id, s.team_id, s.operational_area_id
         FROM shift_swap_requests ssr
         JOIN shift_assignments sa ON sa.id = ssr.assignment_id
         JOIN shifts s ON s.id = sa.shift_id
         WHERE ssr.id = $1 AND s.event_id = $2
         FOR UPDATE OF ssr`,
        [swapId, principal.eventId]
      );
      const swap = swapRes.rows[0];
      if (!swap) {
        throw new NotFoundException({ title: 'Shift swap request not found', code: 'SWAP_NOT_FOUND' });
      }
      if (swap.status !== 'PENDING') {
        throw new ConflictException({ title: 'Swap already reviewed', code: 'SWAP_ALREADY_REVIEWED' });
      }

      const authorized =
        hasCrossTeamStaffAccess(principal.roles) ||
        canManageTeam(principal.roles, swap.team_id) ||
        principal.roles.some(
          (r) => r.roleCode === 'VOLUNTEER_LEAD' && r.operationalAreaId === swap.operational_area_id
        );
      if (!authorized) {
        throw new ForbiddenException({ title: 'Insufficient scope to review swap', code: 'FORBIDDEN_AREA_SCOPE' });
      }

      await client.query(
        `UPDATE shift_swap_requests
         SET status = $2, reviewed_by = $3, reviewed_at = NOW(),
             target_user_id = COALESCE($4, target_user_id)
         WHERE id = $1`,
        [swap.id, dto.decision, principal.userId, dto.targetUserId ?? null]
      );

      const finalTarget = dto.targetUserId ?? swap.target_user_id;
      if (dto.decision === 'APPROVED') {
        await client.query('SELECT id FROM shifts WHERE id = $1 FOR UPDATE', [swap.shift_id]);
        if (finalTarget) {
          await client.query(
            `UPDATE shift_assignments SET status = 'REASSIGNED' WHERE id = $1`,
            [swap.assignment_id]
          );
          await client.query(
            `INSERT INTO shift_assignments (shift_id, user_id, status, assigned_by, confirmed_at)
             VALUES ($1, $2, 'CONFIRMED', $3, NOW())`,
            [swap.shift_id, finalTarget, principal.userId]
          );
        } else {
          await client.query(
            `UPDATE shift_assignments SET status = 'CANCELLED', cancelled_at = NOW(), cancellation_reason = 'Swap approved' WHERE id = $1`,
            [swap.assignment_id]
          );
          await client.query(
            `UPDATE shifts SET booked_count = GREATEST(booked_count - 1, 0), status = CASE WHEN status = 'FULL' THEN 'OPEN' ELSE status END WHERE id = $1`,
            [swap.shift_id]
          );
        }
      }

      await client.query(
        `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, correlation_id, payload)
         VALUES ('ShiftSwapReviewed', 'shift_swap_request', $1, $2, $3)`,
        [swap.id, ctx.correlationId, JSON.stringify({ swapId: swap.id, decision: dto.decision })]
      );

      await this.audit.record(
        {
          correlationId: ctx.correlationId,
          actorUserId: principal.userId,
          channel: principal.channel,
          action: `SHIFT_SWAP_${dto.decision}`,
          resourceType: 'shift_swap_request',
          resourceId: swap.id,
          afterState: { decision: dto.decision, targetUserId: finalTarget },
          ip: ctx.ip,
        },
        client
      );

      return { swapId: swap.id, status: dto.decision, reassignedTo: finalTarget ?? null };
    });
  }

  async generateCalendarIcs(principal: AuthenticatedPrincipal): Promise<string> {
    const [shiftsRes, mealsRes, eventsRes] = await Promise.all([
      this.db.query<{ id: string; title: string; location_detail: string; starts_at: string; ends_at: string }>(
        `SELECT s.id, s.title, s.location_detail, s.starts_at, s.ends_at
         FROM shift_assignments sa JOIN shifts s ON s.id = sa.shift_id
         WHERE sa.user_id = $1 AND s.event_id = $2 AND sa.status IN ('BOOKED', 'CONFIRMED', 'CHECKED_IN')`,
        [principal.userId, principal.eventId]
      ),
      this.db.query<{ id: string; meal_type: string; name: string; starts_at: string; ends_at: string }>(
        `SELECT mr.id, mp.meal_type, ml.name, mp.starts_at, mp.ends_at
         FROM meal_reservations mr
         JOIN meal_periods mp ON mp.id = mr.meal_period_id
         JOIN meal_locations ml ON ml.id = mp.location_id
         WHERE mr.user_id = $1 AND mp.event_id = $2 AND mr.status IN ('CONFIRMED', 'CHECKED_IN')`,
        [principal.userId, principal.eventId]
      ),
      this.db.query<{ id: string; title: string; location: string; starts_at: string; ends_at: string }>(
        `SELECT er.id, ve.title, ve.location, ve.starts_at, ve.ends_at
         FROM event_registrations er JOIN volunteer_events ve ON ve.id = er.volunteer_event_id
         WHERE er.user_id = $1 AND ve.event_id = $2 AND er.status IN ('REGISTERED', 'CHECKED_IN')`,
        [principal.userId, principal.eventId]
      ),
    ]);

    const fmt = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Slush Operations Hub//Volunteer Schedule//EN',
      'CALSCALE:GREGORIAN',
    ];

    for (const s of shiftsRes.rows) {
      lines.push('BEGIN:VEVENT', `UID:shift-${s.id}@slush.internal`, `DTSTART:${fmt(s.starts_at)}`, `DTEND:${fmt(s.ends_at)}`, `SUMMARY:[Shift] ${s.title}`, `LOCATION:${s.location_detail}`, 'END:VEVENT');
    }
    for (const m of mealsRes.rows) {
      lines.push('BEGIN:VEVENT', `UID:meal-${m.id}@slush.internal`, `DTSTART:${fmt(m.starts_at)}`, `DTEND:${fmt(m.ends_at)}`, `SUMMARY:[Meal] ${m.meal_type}`, `LOCATION:${m.name}`, 'END:VEVENT');
    }
    for (const ev of eventsRes.rows) {
      lines.push('BEGIN:VEVENT', `UID:event-${ev.id}@slush.internal`, `DTSTART:${fmt(ev.starts_at)}`, `DTEND:${fmt(ev.ends_at)}`, `SUMMARY:[Event] ${ev.title}`, `LOCATION:${ev.location}`, 'END:VEVENT');
    }

    lines.push('END:VCALENDAR');
    return lines.join('\r\n') + '\r\n';
  }

  async getLeadAttendanceRoster(principal: AuthenticatedPrincipal) {
    const isStaff = hasCrossTeamStaffAccess(principal.roles);
    const teamIds = principal.roles.map((r) => r.teamId).filter((x): x is string => Boolean(x));
    const areaIds = principal.roles
      .map((r) => r.operationalAreaId)
      .filter((x): x is string => Boolean(x));

    const res = await this.db.query(
      `SELECT sa.id AS assignment_id, sa.status AS assignment_status,
              u.id AS user_id, up.full_name, vp.badge_code,
              s.id AS shift_id, s.title AS shift_title, s.starts_at, s.ends_at,
              oa.name AS area_name, t.name AS team_name
       FROM shift_assignments sa
       JOIN shifts s ON s.id = sa.shift_id
       JOIN operational_areas oa ON oa.id = s.operational_area_id
       JOIN teams t ON t.id = s.team_id
       JOIN users u ON u.id = sa.user_id
       LEFT JOIN user_profiles up ON up.user_id = u.id
       LEFT JOIN volunteer_profiles vp ON vp.user_id = u.id AND vp.event_id = s.event_id
       WHERE s.event_id = $1
         AND sa.status IN ('BOOKED', 'CONFIRMED', 'CHECKED_IN')
         AND (
              $2::boolean = true
           OR s.operational_area_id = ANY($3::uuid[])
           OR s.team_id = ANY($4::uuid[])
         )
       ORDER BY s.starts_at ASC, up.full_name ASC
       LIMIT 100`,
      [principal.eventId, isStaff, areaIds, teamIds]
    );
    return { roster: res.rows };
  }
}
