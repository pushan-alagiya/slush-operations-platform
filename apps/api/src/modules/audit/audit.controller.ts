import { Controller, Get, Inject, Query } from '@nestjs/common';
import { Roles } from '../identity/decorators';
import { AuditService } from './audit.service';

@Controller('api/v1/audit-logs')
export class AuditController {
  constructor(@Inject(AuditService) private readonly auditService: AuditService) {}

  @Get()
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF', 'AUDITOR')
  async list(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('resourceType') resourceType?: string,
    @Query('action') action?: string,
    @Query('actorUserId') actorUserId?: string
  ) {
    return this.auditService.list({
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
      resourceType,
      action,
      actorUserId,
    });
  }
}
