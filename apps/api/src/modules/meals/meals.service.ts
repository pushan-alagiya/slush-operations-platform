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
import { SchedulingService } from '../scheduling/scheduling.service';

@Injectable()
export class MealsService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(SchedulingService) private readonly scheduling: SchedulingService
  ) {}

  async listAvailableMealSlots(
    principal: AuthenticatedPrincipal,
    filters: { serviceDate?: string; mealType?: 'LUNCH' | 'DINNER' }
  ) {
    const params: unknown[] = [principal.eventId];
    const where: string[] = [`mp.event_id = $1`, `mp.status = 'OPEN'`];

    if (filters.serviceDate) {
      params.push(filters.serviceDate);
      where.push(`mp.service_date = $${params.length}::date`);
    }
    if (filters.mealType) {
      params.push(filters.mealType);
      where.push(`mp.meal_type = $${params.length}`);
    }

    const periodsRes = await this.db.query<{
      id: string;
      location_id: string;
      location_name: string;
      venue_zone: string;
      meal_type: 'LUNCH' | 'DINNER';
      service_date: string;
      starts_at: string;
      ends_at: string;
      capacity: number;
      booked_count: number;
      booking_deadline: string;
    }>(
      `SELECT mp.id, mp.location_id, ml.name AS location_name, ml.venue_zone,
              mp.meal_type, mp.service_date::text, mp.starts_at, mp.ends_at,
              mp.capacity, mp.booked_count, mp.booking_deadline
       FROM meal_periods mp
       JOIN meal_locations ml ON ml.id = mp.location_id
       WHERE ${where.join(' AND ')}
       ORDER BY mp.starts_at ASC, ml.name ASC
       LIMIT 60`,
      params
    );

    const existingRes = await this.db.query<{ service_date: string; meal_type: string }>(
      `SELECT mp.service_date::text, mp.meal_type
       FROM meal_reservations mr
       JOIN meal_periods mp ON mp.id = mr.meal_period_id
       WHERE mr.user_id = $1 AND mp.event_id = $2 AND mr.status IN ('CONFIRMED', 'CHECKED_IN')`,
      [principal.userId, principal.eventId]
    );
    const bookedKeys = new Set(existingRes.rows.map((r) => `${r.service_date}:${r.meal_type}`));

    const slots = await Promise.all(
      periodsRes.rows.map(async (p) => {
        const remainingCapacity = p.capacity - p.booked_count;
        const alreadyBookedType = bookedKeys.has(`${p.service_date}:${p.meal_type}`);
        const cov = await this.scheduling.checkCoverageAfterMealAbsence(
          this.db.pool,
          principal.userId,
          principal.eventId,
          p.starts_at,
          p.ends_at,
          false
        );

        let coverageStatus: 'SAFE' | 'BLOCKED_COVERAGE' | 'FULL' | 'ALREADY_BOOKED_TYPE' = 'SAFE';
        if (remainingCapacity <= 0) coverageStatus = 'FULL';
        else if (alreadyBookedType) coverageStatus = 'ALREADY_BOOKED_TYPE';
        else if (cov.hasConflict) coverageStatus = 'BLOCKED_COVERAGE';

        return {
          ...p,
          remainingCapacity,
          coverageStatus,
          coverageConflicts: cov.conflicts,
        };
      })
    );

    return { slots };
  }

  async getMyMeals(principal: AuthenticatedPrincipal) {
    const res = await this.db.query(
      `SELECT mr.id AS reservation_id, mr.status, mr.is_coverage_override, mr.reserved_at,
              mp.id AS meal_period_id, mp.meal_type, mp.service_date::text,
              mp.starts_at, mp.ends_at, ml.name AS location_name, ml.venue_zone
       FROM meal_reservations mr
       JOIN meal_periods mp ON mp.id = mr.meal_period_id
       JOIN meal_locations ml ON ml.id = mp.location_id
       WHERE mr.user_id = $1 AND mp.event_id = $2
       ORDER BY mp.starts_at ASC`,
      [principal.userId, principal.eventId]
    );

    const dietRes = await this.db.query(
      `SELECT diet_category, allergies, notes, updated_at
       FROM dietary_preferences
       WHERE user_id = $1`,
      [principal.userId]
    );

    return {
      reservations: res.rows,
      dietaryPreferences: dietRes.rows[0] ?? { diet_category: 'STANDARD', allergies: [], notes: null },
    };
  }

  async updateDietaryPreferences(
    principal: AuthenticatedPrincipal,
    dto: { dietCategory: string; allergies: string[]; notes?: string },
    ctx: { correlationId: string; ip?: string }
  ) {
    await this.db.query(
      `INSERT INTO dietary_preferences (user_id, diet_category, allergies, notes, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (user_id) DO UPDATE
       SET diet_category = $2, allergies = $3, notes = $4, updated_at = NOW()`,
      [principal.userId, dto.dietCategory, dto.allergies, dto.notes ?? null]
    );

    await this.audit.record({
      correlationId: ctx.correlationId,
      actorUserId: principal.userId,
      channel: principal.channel,
      action: 'DIETARY_PREFERENCES_UPDATED',
      resourceType: 'dietary_preference',
      resourceId: principal.userId,
      afterState: { dietCategory: dto.dietCategory, allergyCount: dto.allergies.length },
      ip: ctx.ip,
    });

    return {
      userId: principal.userId,
      dietCategory: dto.dietCategory,
      allergies: dto.allergies,
      notes: dto.notes ?? null,
    };
  }

  async reserveMeal(
    principal: AuthenticatedPrincipal,
    dto: { mealPeriodId: string; mealOptionId?: string; overrideReason?: string },
    ctx: { correlationId: string; ip?: string }
  ) {
    return this.db.withTransaction(async (client) => {
      // 1. Lock target meal period
      const periodRes = await client.query<{
        id: string;
        event_id: string;
        meal_type: 'LUNCH' | 'DINNER';
        service_date: string;
        starts_at: string;
        ends_at: string;
        capacity: number;
        booked_count: number;
        status: string;
      }>(
        `SELECT id, event_id, meal_type, service_date::text, starts_at, ends_at,
                capacity, booked_count, status
         FROM meal_periods
         WHERE id = $1 AND event_id = $2
         FOR UPDATE`,
        [dto.mealPeriodId, principal.eventId]
      );

      const period = periodRes.rows[0];
      if (!period) {
        throw new NotFoundException({ title: 'Meal period not found', code: 'MEAL_PERIOD_NOT_FOUND' });
      }
      if (period.status !== 'OPEN' || period.booked_count >= period.capacity) {
        throw new ConflictException({
          title: 'Meal slot is full or closed',
          detail: `Remaining capacity is ${period.capacity - period.booked_count}.`,
          code: 'MEAL_PERIOD_FULL',
        });
      }

      // 2. Check daily entitlement
      const entRes = await client.query<{ max_lunch_per_day: number; max_dinner_per_day: number }>(
        `SELECT max_lunch_per_day, max_dinner_per_day
         FROM meal_entitlements
         WHERE event_id = $1 AND role_code = 'VOLUNTEER' AND service_date = $2::date AND is_active = true`,
        [principal.eventId, period.service_date]
      );
      const maxForType =
        period.meal_type === 'LUNCH'
          ? entRes.rows[0]?.max_lunch_per_day ?? 1
          : entRes.rows[0]?.max_dinner_per_day ?? 1;

      const existingCountRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM meal_reservations mr
         JOIN meal_periods mp ON mp.id = mr.meal_period_id
         WHERE mr.user_id = $1
           AND mp.event_id = $2
           AND mp.service_date = $3::date
           AND mp.meal_type = $4
           AND mr.status IN ('CONFIRMED', 'CHECKED_IN')`,
        [principal.userId, principal.eventId, period.service_date, period.meal_type]
      );
      if ((existingCountRes.rows[0]?.cnt ?? 0) >= maxForType) {
        throw new ConflictException({
          title: 'Daily meal entitlement reached',
          detail: `You already have a ${period.meal_type.toLowerCase()} reservation for ${period.service_date}.`,
          code: 'MEAL_ENTITLEMENT_EXCEEDED',
        });
      }

      // 3. Enforce operational shift coverage guard (locks affected operational_areas in deterministic order)
      const cov = await this.scheduling.checkCoverageAfterMealAbsence(
        client,
        principal.userId,
        principal.eventId,
        period.starts_at,
        period.ends_at,
        true
      );

      let isOverride = false;
      if (cov.hasConflict) {
        const canOverride =
          Boolean(dto.overrideReason) &&
          (hasCrossTeamStaffAccess(principal.roles) ||
            principal.roles.some((r) => r.roleCode === 'TEAM_LEAD' || r.roleCode === 'VOLUNTEER_LEAD'));

        if (!canOverride) {
          const altsRes = await client.query(
            `SELECT id AS "mealPeriodId", starts_at AS "startsAt", ends_at AS "endsAt",
                    (capacity - booked_count) AS "remainingCapacity"
             FROM meal_periods
             WHERE event_id = $1
               AND service_date = $2::date
               AND meal_type = $3
               AND id <> $4
               AND status = 'OPEN'
               AND booked_count < capacity
             ORDER BY starts_at ASC
             LIMIT 3`,
            [principal.eventId, period.service_date, period.meal_type, period.id]
          );

          const c = cov.conflicts[0];
          throw new ConflictException({
            title: 'Operational shift coverage minimum would be breached',
            detail: `Reserving ${period.meal_type.toLowerCase()} leaves ${c.remainingAfterBooking} volunteers at ${c.operationalAreaName} (minimum required: ${c.minCoverage}).`,
            code: 'MEAL_COVERAGE_CONFLICT',
            alternatives: altsRes.rows,
          });
        }
        isOverride = true;
      }

      // 4. Persist reservation & update counter
      const insRes = await client.query<{ id: string; reserved_at: string }>(
        `INSERT INTO meal_reservations (
           meal_period_id, meal_option_id, user_id, status,
           is_coverage_override, override_by, override_reason
         ) VALUES ($1, $2, $3, 'CONFIRMED', $4, $5, $6)
         RETURNING id, reserved_at`,
        [
          period.id,
          dto.mealOptionId ?? null,
          principal.userId,
          isOverride,
          isOverride ? principal.userId : null,
          isOverride ? dto.overrideReason ?? null : null,
        ]
      );
      const reservationId = insRes.rows[0].id;

      await client.query(`UPDATE meal_periods SET booked_count = booked_count + 1 WHERE id = $1`, [
        period.id,
      ]);

      await client.query(
        `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, correlation_id, payload)
         VALUES ('MealBooked', 'meal_reservation', $1, $2, $3)`,
        [
          reservationId,
          ctx.correlationId,
          JSON.stringify({ reservationId, mealPeriodId: period.id, userId: principal.userId }),
        ]
      );

      await this.audit.record(
        {
          correlationId: ctx.correlationId,
          actorUserId: principal.userId,
          channel: principal.channel,
          action: isOverride ? 'MEAL_BOOKED_OVERRIDE' : 'MEAL_BOOKED',
          resourceType: 'meal_reservation',
          resourceId: reservationId,
          afterState: { mealPeriodId: period.id, isCoverageOverride: isOverride },
          reason: dto.overrideReason,
          ip: ctx.ip,
        },
        client
      );

      return {
        reservationId,
        mealPeriodId: period.id,
        mealType: period.meal_type,
        serviceDate: period.service_date,
        startsAt: period.starts_at,
        endsAt: period.ends_at,
        status: 'CONFIRMED',
        isCoverageOverride: isOverride,
        reservedAt: insRes.rows[0].reserved_at,
      };
    });
  }

  async cancelMealReservation(
    principal: AuthenticatedPrincipal,
    reservationId: string,
    ctx: { correlationId: string; ip?: string }
  ) {
    return this.db.withTransaction(async (client) => {
      const res = await client.query<{
        id: string;
        meal_period_id: string;
        user_id: string;
        status: string;
        starts_at: string;
        meal_cancel_cutoff_hours: number;
      }>(
        `SELECT mr.id, mr.meal_period_id, mr.user_id, mr.status, mp.starts_at, e.meal_cancel_cutoff_hours
         FROM meal_reservations mr
         JOIN meal_periods mp ON mp.id = mr.meal_period_id
         JOIN events e ON e.id = mp.event_id
         WHERE mr.id = $1 AND mp.event_id = $2
         FOR UPDATE OF mr`,
        [reservationId, principal.eventId]
      );
      const row = res.rows[0];
      if (!row || row.user_id !== principal.userId) {
        throw new NotFoundException({ title: 'Meal reservation not found', code: 'RESERVATION_NOT_FOUND' });
      }
      if (row.status !== 'CONFIRMED') {
        throw new ConflictException({ title: 'Reservation is not active', code: 'RESERVATION_NOT_ACTIVE' });
      }

      const cutoffMs = row.meal_cancel_cutoff_hours * 3600 * 1000;
      if (new Date(row.starts_at).getTime() - Date.now() < cutoffMs) {
        throw new ConflictException({
          title: 'Meal cancellation window closed',
          code: 'MEAL_CANCELLATION_CLOSED',
        });
      }

      await client.query('SELECT id FROM meal_periods WHERE id = $1 FOR UPDATE', [row.meal_period_id]);
      await client.query(
        `UPDATE meal_reservations SET status = 'CANCELLED', cancelled_at = NOW() WHERE id = $1`,
        [row.id]
      );
      await client.query(
        `UPDATE meal_periods SET booked_count = GREATEST(booked_count - 1, 0) WHERE id = $1`,
        [row.meal_period_id]
      );

      await client.query(
        `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, correlation_id, payload)
         VALUES ('MealCancelled', 'meal_reservation', $1, $2, $3)`,
        [row.id, ctx.correlationId, JSON.stringify({ reservationId: row.id, mealPeriodId: row.meal_period_id })]
      );

      await this.audit.record(
        {
          correlationId: ctx.correlationId,
          actorUserId: principal.userId,
          channel: principal.channel,
          action: 'MEAL_CANCELLED',
          resourceType: 'meal_reservation',
          resourceId: row.id,
          beforeState: { status: row.status },
          afterState: { status: 'CANCELLED' },
          ip: ctx.ip,
        },
        client
      );

      return { reservationId: row.id, status: 'CANCELLED' };
    });
  }

  /**
   * Restricted to SUPER_ADMIN and SLUSH_STAFF. Returns aggregated counts only (zero individual PII).
   */
  async getCateringSummary(principal: AuthenticatedPrincipal, serviceDate?: string) {
    if (!hasCrossTeamStaffAccess(principal.roles)) {
      throw new ForbiddenException({
        title: 'Catering summary restricted to Slush Staff',
        code: 'FORBIDDEN_CATERING_ACCESS',
      });
    }

    const params: unknown[] = [principal.eventId];
    let dateFilter = '';
    if (serviceDate) {
      params.push(serviceDate);
      dateFilter = `AND mp.service_date = $${params.length}::date`;
    }

    const periodsRes = await this.db.query(
      `SELECT mp.id, mp.service_date::text, mp.meal_type, mp.starts_at, mp.ends_at,
              ml.name AS location_name, mp.capacity, mp.booked_count
       FROM meal_periods mp
       JOIN meal_locations ml ON ml.id = mp.location_id
       WHERE mp.event_id = $1 ${dateFilter}
       ORDER BY mp.starts_at ASC, ml.name ASC`,
      params
    );

    const dietaryAggRes = await this.db.query(
      `SELECT COALESCE(dp.diet_category, 'STANDARD') AS diet_category,
              COUNT(DISTINCT mr.user_id)::int AS reserved_volunteers
       FROM meal_reservations mr
       JOIN meal_periods mp ON mp.id = mr.meal_period_id
       LEFT JOIN dietary_preferences dp ON dp.user_id = mr.user_id
       WHERE mp.event_id = $1
         AND mr.status IN ('CONFIRMED', 'CHECKED_IN')
         ${dateFilter}
       GROUP BY COALESCE(dp.diet_category, 'STANDARD')
       ORDER BY reserved_volunteers DESC`,
      params
    );

    return {
      periods: periodsRes.rows,
      aggregatedDietaryCounts: dietaryAggRes.rows,
    };
  }

  async exportCateringCsv(principal: AuthenticatedPrincipal, serviceDate?: string): Promise<string> {
    const summary = await this.getCateringSummary(principal, serviceDate);
    const lines = ['service_date,meal_type,location,starts_at,ends_at,capacity,booked_count'];
    for (const p of summary.periods as {
      service_date: string;
      meal_type: string;
      location_name: string;
      starts_at: string;
      ends_at: string;
      capacity: number;
      booked_count: number;
    }[]) {
      lines.push(
        `${p.service_date},${p.meal_type},"${p.location_name}",${p.starts_at},${p.ends_at},${p.capacity},${p.booked_count}`
      );
    }
    lines.push('', 'diet_category,reserved_volunteers');
    for (const d of summary.aggregatedDietaryCounts as { diet_category: string; reserved_volunteers: number }[]) {
      lines.push(`${d.diet_category},${d.reserved_volunteers}`);
    }
    return lines.join('\n') + '\n';
  }
}
