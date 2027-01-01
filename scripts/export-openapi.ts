import { writeFile } from 'node:fs/promises';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';
import {
  createOpenApiDocument,
  configureApp,
} from '../src/config/configure-app';

async function exportOpenApi() {
  // Build the application with an inert database so exporting the contract
  // cannot trigger schedulers or connect to a developer's existing database.
  const testingModule = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PrismaClient)
    .useValue({
      shop_domains: { findMany: () => Promise.resolve([]) },
      $disconnect: () => Promise.resolve(),
    })
    .compile();
  const app = testingModule.createNestApplication({ logger: false });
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
