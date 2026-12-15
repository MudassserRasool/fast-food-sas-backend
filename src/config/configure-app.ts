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
import { map, finalize } from 'rxjs';

type RequestWithId = Request & { requestId: string };
const logger = new Logger('HTTP');

@Catch()
export class HttpErrorFilter implements ExceptionFilter {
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

export function configureApp(app: INestApplication) {
  app.use((request: RequestWithId, response: Response, next: NextFunction) => {
    request.requestId = randomUUID();
    response.setHeader('X-Request-Id', request.requestId);
    next();
  });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(requestValidation);
  app.useGlobalFilters(new HttpErrorFilter());
  app.useGlobalInterceptors(
    new RequestLoggingInterceptor(),
    new ResponseInterceptor(),
  );
  SwaggerModule.setup('api/docs', app, () =>
    SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('FoodSaaS').setVersion('1').build(),
    ),
  );
}
