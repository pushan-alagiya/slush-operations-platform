import { Body, Controller, Get, Inject, Param, Post, Req } from '@nestjs/common';
import { publishAnnouncementSchema } from '@slush/validation';
import { RequireIdempotency, Roles } from '../identity/decorators';
import type { AuthenticatedRequest } from '../identity/identity.types';
import { CommunicationService } from './communication.service';

@Controller('api/v1/announcements')
export class CommunicationController {
  constructor(
    @Inject(CommunicationService) private readonly communicationService: CommunicationService
  ) {}

  @Get()
  async list(@Req() req: AuthenticatedRequest) {
    return this.communicationService.listMyAnnouncements(req.user!);
  }

  @Post()
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'TEAM_LEAD', 'VOLUNTEER_LEAD')
  @RequireIdempotency()
  async publish(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const parsed = publishAnnouncementSchema.parse(body);
    return this.communicationService.publishAnnouncement(req.user!, parsed, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }

  @Post(':id/acknowledge')
  @RequireIdempotency()
  async acknowledge(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.communicationService.acknowledgeAnnouncement(req.user!, id, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }
}
