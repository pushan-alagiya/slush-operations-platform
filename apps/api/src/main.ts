import 'reflect-metadata';
import { Controller, Get, Header, Inject, MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import express from 'express';
import { CorrelationMiddleware } from './common/correlation/correlation.middleware';
import { DatabaseModule, DatabaseService } from './common/database/database.module';
import { ProblemDetailsFilter } from './common/filters/problem-details.filter';
import { MetricsInterceptor, metricsRegistry } from './common/metrics/metrics.interceptor';
import { AiGatewayModule } from './modules/ai-gateway/ai-gateway.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { AuditModule } from './modules/audit/audit.module';
import { IdempotencyInterceptor } from './modules/audit/idempotency.interceptor';
import { CommunicationModule } from './modules/communication/communication.module';
import { EventsModule } from './modules/events/events.module';
import { Public } from './modules/identity/decorators';
import { IdentityModule } from './modules/identity/identity.module';
import { JwtAuthGuard } from './modules/identity/jwt-auth.guard';
import { RbacGuard } from './modules/identity/rbac.guard';
import { KnowledgeModule } from './modules/knowledge/knowledge.module';
import { MealsModule } from './modules/meals/meals.module';
import { OperationsModule } from './modules/operations/operations.module';
import { OrganisationModule } from './modules/organisation/organisation.module';
import { SchedulingModule } from './modules/scheduling/scheduling.module';
import { VolunteerModule } from './modules/volunteer/volunteer.module';

@Controller()
class HealthController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Get('api/v1/health')
  @Public()
  async health() {
    try {
      await this.db.query('SELECT 1');
      return {
        status: 'ok',
        service: 'slush-api',
        db: 'connected',
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      return {
        status: 'degraded',
        service: 'slush-api',
        db: 'disconnected',
        error: err instanceof Error ? err.message : 'unknown',
      };
    }
  }

  @Get('metrics')
  @Public()
  @Header('Content-Type', 'text/plain; version=0.0.4')
  metrics(): string {
    const lines = [
      '# HELP slush_api_up Service up indicator',
      '# TYPE slush_api_up gauge',
      'slush_api_up 1',
      '# HELP slush_api_http_requests_total Total HTTP requests handled',
      '# TYPE slush_api_http_requests_total counter',
      `slush_api_http_requests_total ${metricsRegistry.totalRequests}`,
      '# HELP slush_api_http_errors_total Total HTTP >=400 responses',
      '# TYPE slush_api_http_errors_total counter',
      `slush_api_http_errors_total ${metricsRegistry.errorRequests}`,
      '# HELP slush_api_http_duration_ms_sum Cumulative HTTP request duration in ms',
      '# TYPE slush_api_http_duration_ms_sum counter',
      `slush_api_http_duration_ms_sum ${metricsRegistry.latencySumMs.toFixed(2)}`,
    ];
    return lines.join('\n') + '\n';
  }
}

@Module({
  imports: [
    DatabaseModule,
    AuditModule,
    IdentityModule,
    OrganisationModule,
    VolunteerModule,
    SchedulingModule,
    MealsModule,
    EventsModule,
    CommunicationModule,
    OperationsModule,
    AnalyticsModule,
    KnowledgeModule,
    AiGatewayModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RbacGuard },
    { provide: APP_INTERCEPTOR, useClass: MetricsInterceptor },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationMiddleware).forRoutes('*');
  }
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.use(cookieParser());
  app.use(express.urlencoded({ extended: true }));
  app.enableCors({ origin: true, credentials: true });
  const port = Number(process.env.API_PORT || 4200);
  await app.listen(port, '0.0.0.0');
  console.log(`[api] NestJS Operations API listening on :${port}`);
}

if (require.main === module) {
  void bootstrap();
}
