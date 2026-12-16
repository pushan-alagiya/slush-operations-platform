import { Injectable, NestMiddleware } from '@nestjs/common';
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RequestWithContext extends Request {
  correlationId: string;
}

@Injectable()
export class CorrelationMiddleware implements NestMiddleware {
  use(req: RequestWithContext, res: Response, next: NextFunction): void {
    const incoming = req.header('x-correlation-id');
    const correlationId = incoming && UUID_RE.test(incoming) ? incoming : crypto.randomUUID();
    req.correlationId = correlationId;
    res.setHeader('x-correlation-id', correlationId);

    // Propagate W3C traceparent or mint a valid traceparent header for downstream spans
    const incomingTrace = req.header('traceparent');
    const traceparent =
      incomingTrace && /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/i.test(incomingTrace)
        ? incomingTrace
        : `00-${crypto.randomBytes(16).toString('hex')}-${crypto.randomBytes(8).toString('hex')}-01`;
    res.setHeader('traceparent', traceparent);
    next();
  }
}
