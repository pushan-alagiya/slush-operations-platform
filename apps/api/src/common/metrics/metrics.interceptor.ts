import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';

export const metricsRegistry = {
  totalRequests: 0,
  errorRequests: 0,
  latencySumMs: 0,
  byRoute: new Map<string, { count: number; errors: number }>(),
};

@Injectable()
export class MetricsInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const start = performance.now();
    const routeKey = `${req.method} ${req.route?.path || req.path}`;

    return next.handle().pipe(
      tap({
        next: () => this.record(routeKey, res.statusCode, performance.now() - start),
        error: () => this.record(routeKey, 500, performance.now() - start),
      })
    );
  }

  private record(routeKey: string, statusCode: number, durationMs: number): void {
    metricsRegistry.totalRequests += 1;
    metricsRegistry.latencySumMs += durationMs;
    const entry = metricsRegistry.byRoute.get(routeKey) || { count: 0, errors: 0 };
    entry.count += 1;
    if (statusCode >= 400) {
      metricsRegistry.errorRequests += 1;
      entry.errors += 1;
    }
    metricsRegistry.byRoute.set(routeKey, entry);
  }
}
