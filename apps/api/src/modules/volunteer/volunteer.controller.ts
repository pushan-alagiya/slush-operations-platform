import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  completeOnboardingTaskSchema,
  createOnboardingTaskSchema,
  reviewApplicationStatusSchema,
  submitApplicationSchema,
} from '@slush/validation';
import { RequireIdempotency, RequireScopes, Roles } from '../identity/decorators';
import type { AuthenticatedRequest } from '../identity/identity.types';
import { OnboardingService } from './onboarding.service';
import { VolunteerService } from './volunteer.service';

@Controller('api/v1')
export class VolunteerController {
  constructor(
    @Inject(VolunteerService) private readonly volunteerService: VolunteerService,
    @Inject(OnboardingService) private readonly onboardingService: OnboardingService
  ) {}

  @Post('volunteers/applications')
  @RequireIdempotency()
  async submitApplication(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const parsed = submitApplicationSchema.parse(body);
    return this.volunteerService.submitOrSaveApplication(req.user!, parsed, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }

  @Get('volunteers/applications/me')
  async getMyApplication(@Req() req: AuthenticatedRequest) {
    return this.volunteerService.getMyApplication(req.user!);
  }

  @Get('volunteers/applications')
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD')
  async listApplications(
    @Req() req: AuthenticatedRequest,
    @Query('status') status?: string,
    @Query('teamId') teamId?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string
  ) {
    return this.volunteerService.listApplications(req.user!, {
      status,
      teamId,
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
  }

  @Patch('volunteers/applications/:id/status')
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD')
  @RequireIdempotency()
  async reviewApplicationStatus(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest
  ) {
    const parsed = reviewApplicationStatusSchema.parse(body);
    return this.volunteerService.transitionApplicationStatus(req.user!, id, parsed, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }

  @Get('volunteers/me')
  @RequireScopes('slush:volunteer:read')
  async getMyProfile(@Req() req: AuthenticatedRequest) {
    return this.volunteerService.getMyProfile(req.user!);
  }

  @Get('volunteers/me/onboarding')
  @RequireScopes('slush:volunteer:read')
  async getMyOnboarding(@Req() req: AuthenticatedRequest) {
    return this.onboardingService.getMyOnboarding(req.user!);
  }

  @Post('volunteers/me/onboarding/tasks/:taskId/complete')
  @RequireScopes('slush:volunteer:write')
  @RequireIdempotency()
  async completeOnboardingTask(
    @Param('taskId') taskId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest
  ) {
    const parsed = completeOnboardingTaskSchema.parse(body ?? {});
    return this.onboardingService.completeOnboardingTask(req.user!, taskId, parsed, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }

  @Get('volunteers/me/eligibility')
  @RequireScopes('slush:volunteer:read')
  async checkMyEligibility(
    @Req() req: AuthenticatedRequest,
    @Query('teamId') teamId?: string
  ) {
    return this.onboardingService.checkShiftBookingEligibility(
      req.user!.userId,
      req.user!.eventId,
      teamId,
      true
    );
  }

  @Get('onboarding/templates')
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD')
  async listTemplates(@Req() req: AuthenticatedRequest, @Query('teamId') teamId?: string) {
    return this.onboardingService.listTemplates(req.user!, teamId);
  }

  @Post('onboarding/templates/:templateId/tasks')
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD')
  @RequireIdempotency()
  async createOnboardingTask(
    @Param('templateId') templateId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest
  ) {
    const parsed = createOnboardingTaskSchema.parse(body);
    return this.onboardingService.createOnboardingTask(req.user!, templateId, parsed, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }
}
