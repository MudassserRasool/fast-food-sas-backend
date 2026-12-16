import { writeFile } from 'node:fs/promises';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import {
  createOpenApiDocument,
  configureApp,
} from '../src/config/configure-app';

async function exportOpenApi() {
  const app = await NestFactory.create(AppModule, { logger: false });
  try {
    configureApp(app);
    await app.init();
    const document = createOpenApiDocument(app);
    await writeFile(
      'docs/openapi.json',
      `${JSON.stringify(document, null, 2)}\n`,
    );
  } finally {
    await app.close();
  }
}

void exportOpenApi().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : 'OpenAPI export failed'}\n`,
  );
  process.exitCode = 1;
});
