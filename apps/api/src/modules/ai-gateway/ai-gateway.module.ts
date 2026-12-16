import { Body, Controller, HttpException, HttpStatus, Inject, Module, Post, Req } from '@nestjs/common';
import { hasCrossTeamStaffAccess } from '@slush/permissions';
import { aiChatSchema } from '@slush/validation';
import { DatabaseService } from '../../common/database/database.module';
import type { AuthenticatedRequest } from '../identity/identity.types';

@Controller('api/v1/ai')
export class AiGatewayController {
  private readonly rateBuckets = new Map<string, { count: number; resetAt: number }>();

  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  private checkTier3RateLimit(userId: string): void {
    const now = Date.now();
    const bucket = this.rateBuckets.get(userId);
    if (!bucket || now > bucket.resetAt) {
      this.rateBuckets.set(userId, { count: 1, resetAt: now + 60_000 });
      return;
    }
    if (bucket.count >= 20) {
      throw new HttpException(
        {
          title: 'AI rate limit exceeded',
          detail: 'Tier 3 AI assistant limit is 20 requests/minute to protect live venue operations.',
          code: 'AI_RATE_LIMITED',
        },
        HttpStatus.TOO_MANY_REQUESTS
      );
    }
    bucket.count += 1;
  }

  @Post('chat')
  async chat(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const principal = req.user!;
    this.checkTier3RateLimit(principal.userId);
    const dto = aiChatSchema.parse(body);

    const isStaff = hasCrossTeamStaffAccess(principal.roles);
    const isLead = principal.roles.some(
      (r) => r.roleCode === 'TEAM_LEAD' || r.roleCode === 'VOLUNTEER_LEAD'
    );
    const isVolunteer =
      isStaff || isLead || principal.roles.some((r) => r.roleCode === 'VOLUNTEER');

    const profileType = isStaff
      ? 'STAFF'
      : isLead
        ? 'LEAD'
        : isVolunteer
          ? 'VOLUNTEER'
          : 'ATTENDEE';

    const userTeamIds = principal.roles
      .map((r) => r.teamId)
      .filter((x): x is string => Boolean(x));
    const leadTeamIds = principal.roles
      .filter((r) => r.roleCode === 'TEAM_LEAD' || r.roleCode === 'VOLUNTEER_LEAD')
      .map((r) => r.teamId)
      .filter((x): x is string => Boolean(x));

    const aiServiceUrl = process.env.AI_SERVICE_URL || 'http://localhost:8100';
    const start = Date.now();

    try {
      const upstream = await fetch(`${aiServiceUrl}/v1/chat`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: req.header('authorization') || '',
          'x-correlation-id': req.correlationId,
        },
        body: JSON.stringify({
          message: dto.message,
          conversationId: dto.conversationId,
          confirmed: dto.confirmed,
          pendingAction: dto.pendingAction,
          aclContext: {
            userId: principal.userId,
            eventId: principal.eventId,
            profileType,
            isVolunteer,
            isLead,
            isStaff,
            userTeamIds,
            leadTeamIds,
          },
        }),
        signal: AbortSignal.timeout(8000),
      });

      const durationMs = Date.now() - start;
      const result = (await upstream.json()) as Record<string, unknown>;

      await this.db.query(
        `INSERT INTO ai_tool_executions (user_id, channel, tool_name, correlation_id, duration_ms, outcome)
         VALUES ($1, 'WEB_AI', $2, $3, $4, $5)`,
        [
          principal.userId,
          String(result.intent || 'ai_chat'),
          req.correlationId,
          durationMs,
          upstream.ok ? 'SUCCESS' : 'ERROR',
        ]
      );

      return result;
    } catch {
      return {
        status: 'degraded',
        profileType,
        answer:
          'The AI assistant is temporarily unavailable. All core Operations Hub features (shifts, meals, QR check-in) remain fully operational.',
        citations: [],
        requiresConfirmation: false,
      };
    }
  }
}

@Module({
  controllers: [AiGatewayController],
})
export class AiGatewayModule {}
