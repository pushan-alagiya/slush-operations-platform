import {
  BadRequestException,
  CallHandler,
  ConflictException,
  ExecutionContext,
  Inject,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import crypto from 'node:crypto';
import type { Response } from 'express';
import { catchError, from, Observable, of, switchMap, tap, throwError } from 'rxjs';
import { DatabaseService } from '../../common/database/database.module';
import { REQUIRE_IDEMPOTENCY_KEY } from '../identity/decorators';
import type { AuthenticatedRequest } from '../identity/identity.types';

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(DatabaseService) private readonly db: DatabaseService
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const required = this.reflector.getAllAndOverride<boolean>(REQUIRE_IDEMPOTENCY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required) {
      return next.handle();
    }

    const http = context.switchToHttp();
    const req = http.getRequest<AuthenticatedRequest>();
    const res = http.getResponse<Response>();

    const key = req.header('idempotency-key');
    if (!key || key.trim().length < 4 || key.length > 128) {
      throw new BadRequestException({
        title: 'Idempotency-Key header is required',
        detail: 'Provide a unique Idempotency-Key header (4-128 chars) for this mutation.',
        code: 'IDEMPOTENCY_KEY_REQUIRED',
      });
    }

    const actorUserId = req.user?.userId;
    if (!actorUserId) {
      throw new BadRequestException({
        title: 'Authenticated actor required for idempotency',
        code: 'ACTOR_REQUIRED',
      });
    }

    const endpoint = `${req.method} ${req.baseUrl}${req.path}`;
    const requestHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(req.body ?? {}))
      .digest('hex');

    return from(this.claimOrFetch(actorUserId, endpoint, key.trim(), requestHash)).pipe(
      switchMap((claim) => {
        if (claim.replay) {
          res.setHeader('Idempotency-Replayed', 'true');
          res.status(claim.responseStatus ?? 200);
          return of(claim.responseBody);
        }

        return next.handle().pipe(
          tap((body) => {
            void this.markCompleted(
              actorUserId,
              endpoint,
              key.trim(),
              res.statusCode || 200,
              body
            );
          }),
          catchError((err) => {
            void this.releaseInProgress(actorUserId, endpoint, key.trim());
            return throwError(() => err);
          })
        );
      })
    );
  }

  private async claimOrFetch(
    actorUserId: string,
    endpoint: string,
    key: string,
    requestHash: string
  ): Promise<{ replay: boolean; responseStatus?: number | null; responseBody?: unknown }> {
    const insertRes = await this.db.query(
      `INSERT INTO idempotency_records (actor_user_id, endpoint, idempotency_key, request_hash, status, expires_at)
       VALUES ($1, $2, $3, $4, 'IN_PROGRESS', NOW() + interval '24 hours')
       ON CONFLICT (actor_user_id, endpoint, idempotency_key) DO NOTHING
       RETURNING id`,
      [actorUserId, endpoint, key, requestHash]
    );

    if (insertRes.rowCount && insertRes.rowCount > 0) {
      return { replay: false };
    }

    const existingRes = await this.db.query<{
      request_hash: string;
      status: string;
      response_status: number | null;
      response_body: unknown;
    }>(
      `SELECT request_hash, status, response_status, response_body
       FROM idempotency_records
       WHERE actor_user_id = $1 AND endpoint = $2 AND idempotency_key = $3`,
      [actorUserId, endpoint, key]
    );

    const existing = existingRes.rows[0];
    if (!existing) {
      return { replay: false };
    }

    if (existing.request_hash !== requestHash) {
      throw new ConflictException({
        title: 'Idempotency key reused with different payload',
        detail: 'The same Idempotency-Key cannot be used with a different request body.',
        code: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
      });
    }

    if (existing.status === 'IN_PROGRESS') {
      throw new ConflictException({
        title: 'Concurrent request in progress',
        detail: 'A request with this Idempotency-Key is currently being processed.',
        code: 'IDEMPOTENCY_IN_PROGRESS',
      });
    }

    return {
      replay: true,
      responseStatus: existing.response_status,
      responseBody: existing.response_body,
    };
  }

  private async markCompleted(
    actorUserId: string,
    endpoint: string,
    key: string,
    responseStatus: number,
    responseBody: unknown
  ): Promise<void> {
    await this.db.query(
      `UPDATE idempotency_records
       SET status = 'COMPLETED', response_status = $4, response_body = $5
       WHERE actor_user_id = $1 AND endpoint = $2 AND idempotency_key = $3`,
      [actorUserId, endpoint, key, responseStatus, JSON.stringify(responseBody ?? null)]
    );
  }

  private async releaseInProgress(
    actorUserId: string,
    endpoint: string,
    key: string
  ): Promise<void> {
    await this.db.query(
      `DELETE FROM idempotency_records
       WHERE actor_user_id = $1 AND endpoint = $2 AND idempotency_key = $3 AND status = 'IN_PROGRESS'`,
      [actorUserId, endpoint, key]
    );
  }
}
