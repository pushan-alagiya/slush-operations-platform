import { Inject, Injectable } from '@nestjs/common';
import crypto from 'node:crypto';
import type pg from 'pg';
import { DatabaseService } from '../../common/database/database.module';

export interface AuditRecordInput {
  correlationId: string;
  actorUserId?: string | null;
  channel: 'WEB' | 'MCP' | 'AI' | 'WORKER' | 'SYSTEM';
  action: string;
  resourceType: string;
  resourceId: string;
  beforeState?: Record<string, unknown> | null;
  afterState?: Record<string, unknown> | null;
  reason?: string | null;
  ip?: string | null;
}

@Injectable()
export class AuditService {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  async record(input: AuditRecordInput, client?: pg.PoolClient): Promise<void> {
    const runner = client ?? this.db.pool;
    const ipHash = input.ip
      ? crypto.createHash('sha256').update(input.ip).digest('hex').slice(0, 16)
      : null;

    await runner.query(
      `INSERT INTO audit_logs (
         correlation_id, actor_user_id, channel, action,
         resource_type, resource_id, before_state, after_state, reason, ip_hash
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        input.correlationId,
        input.actorUserId ?? null,
        input.channel,
        input.action,
        input.resourceType,
        input.resourceId,
        input.beforeState ? JSON.stringify(input.beforeState) : null,
        input.afterState ? JSON.stringify(input.afterState) : null,
        input.reason ?? null,
        ipHash,
      ]
    );
  }

  async list(params: {
    limit?: number;
    offset?: number;
    resourceType?: string;
    action?: string;
    actorUserId?: string;
  }) {
    const limit = Math.min(Math.max(params.limit ?? 50, 1), 200);
    const offset = Math.max(params.offset ?? 0, 0);

    const conditions: string[] = [];
    const values: unknown[] = [];

    if (params.resourceType) {
      values.push(params.resourceType);
      conditions.push(`resource_type = $${values.length}`);
    }
    if (params.action) {
      values.push(params.action);
      conditions.push(`action = $${values.length}`);
    }
    if (params.actorUserId) {
      values.push(params.actorUserId);
      conditions.push(`actor_user_id = $${values.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    values.push(limit, offset);

    const res = await this.db.query(
      `SELECT id, correlation_id, actor_user_id, channel, action,
              resource_type, resource_id, before_state, after_state, reason, created_at
       FROM audit_logs
       ${whereClause}
       ORDER BY id DESC
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values
    );

    return { items: res.rows, limit, offset };
  }
}
