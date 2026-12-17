import { randomUUID } from 'node:crypto';
import {
  ArgumentsHost,
  CallHandler,
  Catch,
  ExceptionFilter,
  ExecutionContext,
  HttpException,
  INestApplication,
  Logger,
  NestInterceptor,
  ValidationPipe,
} from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { map, finalize } from 'rxjs';
import { PrismaClient } from '@prisma/client';

type RequestWithId = Request & { requestId: string };
const logger = new Logger('HTTP');

export interface ErrorTrackingHook {
  capture(
    exception: unknown,
    context: { requestId: string; method: string; route: string },
  ): void;
}

export class StructuredErrorTrackingHook implements ErrorTrackingHook {
  capture(
    exception: unknown,
    context: { requestId: string; method: string; route: string },
  ) {
    logger.error({
      ...context,
      errorType: exception instanceof Error ? exception.name : 'UnknownError',
    });
  }
}

@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  constructor(
    private readonly errorTracking: ErrorTrackingHook = new StructuredErrorTrackingHook(),
  ) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const request = http.getRequest<RequestWithId>();
    const response = http.getResponse<Response>();
    const status =
      exception instanceof HttpException ? exception.getStatus() : 500;
    const code =
      (
        {
          400: 'BAD_REQUEST',
          401: 'UNAUTHORIZED',
          403: 'FORBIDDEN',
          404: 'NOT_FOUND',
          409: 'CONFLICT',
          413: 'PAYLOAD_TOO_LARGE',
          429: 'RATE_LIMITED',
          503: 'SERVICE_UNAVAILABLE',
        } as Record<number, string>
      )[status] ?? 'HTTP_ERROR';
    const message =
      exception instanceof HttpException && status < 500
        ? exception.message
        : status === 503
          ? 'Database is unavailable'
          : 'An internal error occurred';
    if (status >= 500) {
      const routePath = (request as unknown as { route?: { path?: unknown } })
        .route?.path;
      this.errorTracking.capture(exception, {
        requestId: request.requestId,
        method: request.method,
        route: typeof routePath === 'string' ? routePath : 'unmatched',
      });
    }

    const payload =
      exception instanceof HttpException ? exception.getResponse() : null;
    const safe =
      typeof payload === 'object' && payload !== null
        ? (payload as { code?: string; message?: string; details?: unknown })
        : {};
    response.status(status).json({
      success: false,
      data: null,
      error: {
        code: safe.code ?? code,
        message: safe.message ?? message,
        requestId: request.requestId,
        ...(safe.details === undefined ? {} : { details: safe.details }),
      },
    });
  }
}

export class ResponseInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const response = context.switchToHttp().getResponse<Response>();
    return next.handle().pipe(
      map((data: unknown) => {
        const contentType = response.getHeader('Content-Type');
        return contentType && !String(contentType).includes('json')
          ? data
          : { success: true, data };
      }),
    );
  }
}

export class RequestLoggingInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const request = context.switchToHttp().getRequest<RequestWithId>();
    const start = Date.now();
    return next.handle().pipe(
      finalize(() => {
        logger.log({
          requestId: request.requestId,
          method: request.method,
          durationMs: Date.now() - start,
        });
      }),
    );
  }
}

export const requestValidation = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

export function createOpenApiDocument(app: INestApplication) {
  return SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('FoodSaaS')
      .setVersion('1')
      .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' })
      .build(),
  );
}

export function configureApp(
  app: INestApplication,
  errorTracking: ErrorTrackingHook = new StructuredErrorTrackingHook(),
) {
  app.use(helmet({ contentSecurityPolicy: false }));
  const database = app.get(PrismaClient);
  const configuredOrigins = new Set(
    (process.env.CORS_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
  let connectedDomainsCache:
    { domains: Set<string>; expiresAt: number } | undefined;
  let connectedDomainsRefresh: Promise<Set<string>> | undefined;
  const getConnectedDomains = () => {
    if (connectedDomainsCache && connectedDomainsCache.expiresAt > Date.now()) {
      return Promise.resolve(connectedDomainsCache.domains);
    }
    if (!connectedDomainsRefresh) {
      connectedDomainsRefresh = database.shops
        .findMany({
          where: {
            customDomain: { not: null },
            domainStatus: 'connected',
            deletedAt: null,
          },
          select: { customDomain: true },
        })
        .then((rows) => {
          const domains = new Set(rows.map((row) => row.customDomain!));
          connectedDomainsCache = {
            domains,
            expiresAt: Date.now() + 30_000,
          };
          return domains;
        })
        .finally(() => {
          connectedDomainsRefresh = undefined;
        });
    }
    return connectedDomainsRefresh;
  };
  app.enableCors({
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Authorization',
      'Content-Type',
      'Idempotency-Key',
      'X-Guest-Order-Token',
    ],
    origin: (
      origin: string | undefined,
      callback: (error: Error | null, allowed?: boolean) => void,
    ) => {
      if (!origin) return callback(null, true);
      if (configuredOrigins.has(origin)) return callback(null, true);
      let hostname: string;
      try {
        const parsed = new URL(origin);
        if (parsed.protocol !== 'https:' || parsed.origin !== origin)
          return callback(null, false);
        hostname = parsed.hostname.toLowerCase();
      } catch {
        return callback(null, false);
      }
      void getConnectedDomains()
        .then((domains) => callback(null, domains.has(hostname)))
        .catch(() => callback(new Error('Origin verification is unavailable')));
    },
  });
  app.use((request: RequestWithId, response: Response, next: NextFunction) => {
    request.requestId = randomUUID();
    response.setHeader('X-Request-Id', request.requestId);
    next();
  });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(requestValidation);
  app.useGlobalFilters(new HttpErrorFilter(errorTracking));
  app.useGlobalInterceptors(
    new RequestLoggingInterceptor(),
    new ResponseInterceptor(),
  );
  SwaggerModule.setup('api/docs', app, () => createOpenApiDocument(app));
}
