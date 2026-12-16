import { readFile } from 'node:fs/promises';

async function validateOpenApi() {
  const document = JSON.parse(await readFile('docs/openapi.json', 'utf8')) as {
    openapi?: string;
    paths?: Record<string, unknown>;
    components?: { securitySchemes?: Record<string, unknown> };
  };
  if (!document.openapi?.startsWith('3.') || !document.paths) {
    throw new Error('OpenAPI document must use OpenAPI 3 and define paths');
  }
  const root = document as unknown as Record<string, unknown>;
  const visit = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) return value.forEach(visit);
    for (const [key, child] of Object.entries(value)) {
      if (
        key === '$ref' &&
        typeof child === 'string' &&
        child.startsWith('#/')
      ) {
        const found = child
          .slice(2)
          .split('/')
          .reduce<unknown>((current, part) => {
            if (!current || typeof current !== 'object') return undefined;
            return (current as Record<string, unknown>)[
              part.replaceAll('~1', '/').replaceAll('~0', '~')
            ];
          }, root);
        if (found === undefined)
          throw new Error(`Unresolved OpenAPI reference: ${child}`);
      }
      visit(child);
    }
  };
  visit(document);
  if (!document.paths['/api/v1/health/live']) {
    throw new Error('OpenAPI document is missing the liveness endpoint');
  }
  if (!document.components?.securitySchemes?.bearer) {
    throw new Error(
      'OpenAPI document is missing the bearer authentication scheme',
    );
  }
  const operations = Object.values(document.paths).flatMap((path) =>
    path && typeof path === 'object'
      ? Object.values(path as Record<string, unknown>)
      : [],
  );
  if (
    !operations.some(
      (operation) =>
        operation &&
        typeof operation === 'object' &&
        Array.isArray((operation as { security?: unknown }).security) &&
        (operation as { security: unknown[] }).security.length > 0,
    )
  ) {
    throw new Error(
      'OpenAPI document does not mark any operation as authenticated',
    );
  }
  process.stdout.write(
    `OpenAPI ${document.openapi}: ${Object.keys(document.paths).length} paths validated\n`,
  );
}

void validateOpenApi().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : 'OpenAPI validation failed'}\n`,
  );
  process.exitCode = 1;
});
