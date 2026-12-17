import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { AppModule } from './app.module';
import { configureApp } from './config/configure-app';

const logDirectory = join(process.cwd(), 'logs');
let logQueue = Promise.resolve();

async function writeLog(entry: Record<string, unknown>) {
  await mkdir(logDirectory, { recursive: true });
  await appendFile(
    join(logDirectory, 'backend.jsonl'),
    `${JSON.stringify(entry)}\n`,
  );
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useLogger({
    log: (message, context) => recordLog('log', message, context),
    error: (message, trace, context) =>
      recordLog('error', message, context, trace),
    warn: (message, context) => recordLog('warn', message, context),
    debug: (message, context) => recordLog('debug', message, context),
    verbose: (message, context) => recordLog('verbose', message, context),
    fatal: (message, context, ...optionalParams: unknown[]) =>
      recordLog('fatal', message, context, ...optionalParams),
  });
  configureApp(app);
  app.enableShutdownHooks();
  const config = app.get(ConfigService);
  const port = config.getOrThrow<number>('PORT');
  await app.listen(port);
  const url = await app.getUrl();
  const startup = `Backend is running at ${url}\nSwagger documentation is available at ${url}/api/docs`;
  console.log(startup);
  await writeLog({
    timestamp: new Date().toISOString(),
    level: 'log',
    context: 'Bootstrap',
    message: startup,
  });
}

function recordLog(
  level: string,
  message: unknown,
  context?: unknown,
  ...details: unknown[]
) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    context: typeof context === 'string' ? context : undefined,
    message,
    details: details.length ? details : undefined,
  };
  const output =
    level === 'error' || level === 'fatal'
      ? console.error
      : level === 'warn'
        ? console.warn
        : console.log;
  output(message, ...details);
  logQueue = logQueue
    .then(() => writeLog(entry))
    .catch((error) => {
      console.error('Could not write backend JSONL log', error);
    });
}

void bootstrap();
