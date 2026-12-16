import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
import type { RequestWithContext } from '../correlation/correlation.middleware';

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<RequestWithContext>();
    const correlationId = req?.correlationId || 'unknown';

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let title = 'Internal Server Error';
    let detail = 'An unexpected error occurred.';
    let code = 'INTERNAL_ERROR';
    let extra: Record<string, unknown> = {};

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        title = body;
        detail = body;
      } else if (typeof body === 'object' && body !== null) {
        const obj = body as Record<string, unknown>;
        title = (obj.title as string) || (obj.error as string) || exception.message;
        detail = Array.isArray(obj.message)
          ? obj.message.join('; ')
          : (obj.detail as string) || (obj.message as string) || title;
        code = (obj.code as string) || `HTTP_${status}`;
        if (obj.alternatives) {
          extra = { alternatives: obj.alternatives };
        }
      }
    } else if (exception instanceof Error) {
      detail = process.env.NODE_ENV === 'production' ? detail : exception.message;
    }

    res.status(status).type('application/problem+json').json({
      type: `https://slush.internal/errors/${code.toLowerCase().replace(/_/g, '-')}`,
      title,
      status,
      detail,
      correlationId,
      code,
      ...extra,
    });
  }
}
