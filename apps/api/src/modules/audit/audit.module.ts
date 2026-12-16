import { Global, Module } from '@nestjs/common';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';
import { IdempotencyInterceptor } from './idempotency.interceptor';

@Global()
@Module({
  controllers: [AuditController],
  providers: [AuditService, IdempotencyInterceptor],
  exports: [AuditService, IdempotencyInterceptor],
})
export class AuditModule {}
