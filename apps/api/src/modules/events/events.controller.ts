import { Body, Controller, Get, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { createMeetingRequestSchema } from '@slush/validation';
import { Public, RequireIdempotency, RequireScopes } from '../identity/decorators';
import type { AuthenticatedRequest } from '../identity/identity.types';
import { EventsService } from './events.service';

@Controller('api/v1')
export class EventsController {
  constructor(@Inject(EventsService) private readonly eventsService: EventsService) {}

  @Get('events')
  @RequireScopes('slush:volunteer:read')
  async listVolunteerEvents(@Req() req: AuthenticatedRequest) {
    return this.eventsService.listVolunteerEvents(req.user!);
  }

  @Get('volunteers/me/events')
  @RequireScopes('slush:volunteer:read')
  async getMyEvents(@Req() req: AuthenticatedRequest) {
    return this.eventsService.getMyVolunteerEvents(req.user!);
  }

  @Post('events/:id/register')
  @RequireScopes('slush:volunteer:write')
  @RequireIdempotency()
  async registerForEvent(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.eventsService.registerForVolunteerEvent(req.user!, id, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }

  @Get('public/sessions')
  @Public()
  async publicSessions(@Query('q') q?: string, @Query('track') track?: string) {
    return this.eventsService.searchPublicSessions(q, track);
  }

  @Get('public/speakers')
  @Public()
  async publicSpeakers(@Query('q') q?: string) {
    return this.eventsService.searchSpeakers(q);
  }

  @Get('public/companies')
  @Public()
  async publicCompanies(@Query('q') q?: string) {
    return this.eventsService.searchCompanies(q);
  }

  @Get('public/venue')
  @Public()
  async publicVenue() {
    return this.eventsService.getVenueInfo();
  }

  @Get('attendee/agenda')
  @RequireScopes('slush:attendee:read')
  async getAttendeeAgenda(@Req() req: AuthenticatedRequest) {
    return this.eventsService.getAttendeeAgenda(req.user!);
  }

  @Post('attendee/meetings')
  @RequireScopes('slush:attendee:write')
  @RequireIdempotency()
  async requestMeeting(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const parsed = createMeetingRequestSchema.parse(body);
    return this.eventsService.requestMeeting(req.user!, parsed, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }
}
