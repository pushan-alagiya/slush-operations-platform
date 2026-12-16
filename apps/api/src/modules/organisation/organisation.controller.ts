import { Controller, Get, Inject, Param, Query, Req } from '@nestjs/common';
import { Roles, ScopeParams } from '../identity/decorators';
import type { AuthenticatedRequest } from '../identity/identity.types';
import { OrganisationService } from './organisation.service';

@Controller('api/v1/teams')
export class OrganisationController {
  constructor(
    @Inject(OrganisationService) private readonly organisationService: OrganisationService
  ) {}

  @Get()
  async listTeams(@Req() req: AuthenticatedRequest) {
    return this.organisationService.listTeams(req.user!.eventId);
  }

  @Get('areas')
  async listAllAreas(@Req() req: AuthenticatedRequest, @Query('teamId') teamId?: string) {
    return this.organisationService.listOperationalAreas(req.user!.eventId, teamId);
  }

  @Get(':teamId/areas')
  async listTeamAreas(@Req() req: AuthenticatedRequest, @Param('teamId') teamId: string) {
    return this.organisationService.listOperationalAreas(req.user!.eventId, teamId);
  }

  @Get(':teamId/volunteers')
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD', 'VOLUNTEER_LEAD')
  @ScopeParams({ teamIdParam: 'teamId' })
  async listTeamVolunteers(@Param('teamId') teamId: string) {
    return this.organisationService.listTeamVolunteers(teamId);
  }
}
