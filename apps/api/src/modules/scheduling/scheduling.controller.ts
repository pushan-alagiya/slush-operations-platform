import { Body, Controller, Get, Header, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import {
  cancelShiftSchema,
  createShiftSchema,
  createShiftSwapSchema,
  overrideAssignShiftSchema,
  qrCheckInSchema,
  reviewShiftSwapSchema,
} from '@slush/validation';
import { RequireIdempotency, RequireScopes, Roles } from '../identity/decorators';
import type { AuthenticatedRequest } from '../identity/identity.types';
import { SchedulingService } from './scheduling.service';

@Controller('api/v1')
export class SchedulingController {
  constructor(
    @Inject(SchedulingService) private readonly schedulingService: SchedulingService
  ) {}

  @Post('shifts')
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD')
  @RequireIdempotency()
  async createShift(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const parsed = createShiftSchema.parse(body);
    return this.schedulingService.createShift(req.user!, parsed, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }

  @Get('shifts/available')
  @RequireScopes('slush:volunteer:read')
  async listAvailableShifts(
    @Req() req: AuthenticatedRequest,
    @Query('teamId') teamId?: string,
    @Query('areaId') areaId?: string,
    @Query('date') date?: string
  ) {
    return this.schedulingService.listAvailableShifts(req.user!, { teamId, areaId, date });
  }

  @Get('volunteers/me/shifts')
  @RequireScopes('slush:volunteer:read')
  async getMyShifts(@Req() req: AuthenticatedRequest) {
    return this.schedulingService.getMyShifts(req.user!);
  }

  @Post('shifts/:id/book')
  @RequireScopes('slush:volunteer:write')
  @RequireIdempotency()
  async bookShift(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.schedulingService.bookShift(req.user!, id, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }

  @Post('shifts/:id/cancel')
  @RequireScopes('slush:volunteer:write')
  @RequireIdempotency()
  async cancelShift(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest
  ) {
    const parsed = cancelShiftSchema.parse(body ?? {});
    return this.schedulingService.cancelShift(req.user!, id, parsed.reason, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }

  @Post('shifts/:id/override-assign')
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD', 'VOLUNTEER_LEAD')
  @RequireIdempotency()
  async overrideAssign(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest
  ) {
    const parsed = overrideAssignShiftSchema.parse(body);
    return this.schedulingService.overrideAssignShift(req.user!, id, parsed, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }

  @Get('volunteers/me/checkin-qr')
  @RequireScopes('slush:volunteer:read')
  async getCheckInQr(@Req() req: AuthenticatedRequest) {
    return this.schedulingService.generateCheckInQr(req.user!);
  }

  @Get('attendance/roster')
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD', 'VOLUNTEER_LEAD')
  async getAttendanceRoster(@Req() req: AuthenticatedRequest) {
    return this.schedulingService.getLeadAttendanceRoster(req.user!);
  }

  @Post('attendance/checkin')
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD', 'VOLUNTEER_LEAD')
  @RequireIdempotency()
  async checkIn(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const parsed = qrCheckInSchema.parse(body);
    return this.schedulingService.checkInVolunteer(req.user!, parsed, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }

  @Post('shifts/:id/waitlist')
  @RequireScopes('slush:volunteer:write')
  @RequireIdempotency()
  async joinWaitlist(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.schedulingService.joinShiftWaitlist(req.user!, id, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }

  @Post('shift-swaps')
  @RequireScopes('slush:volunteer:write')
  @RequireIdempotency()
  async requestSwap(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const parsed = createShiftSwapSchema.parse(body);
    return this.schedulingService.requestShiftSwap(req.user!, parsed, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }

  @Get('shift-swaps')
  async listSwaps(@Req() req: AuthenticatedRequest) {
    return this.schedulingService.listShiftSwaps(req.user!);
  }

  @Patch('shift-swaps/:id')
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD', 'VOLUNTEER_LEAD')
  @RequireIdempotency()
  async reviewSwap(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest
  ) {
    const parsed = reviewShiftSwapSchema.parse(body);
    return this.schedulingService.reviewShiftSwap(req.user!, id, parsed, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }

  @Get('volunteers/me/calendar.ics')
  @Header('Content-Type', 'text/calendar; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="slush-volunteer-schedule.ics"')
  async getCalendarIcs(@Req() req: AuthenticatedRequest): Promise<string> {
    return this.schedulingService.generateCalendarIcs(req.user!);
  }
}
