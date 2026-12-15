# Backend progress

## Phase 0 · Foundation

NestJS registers the health and documentation endpoints. Strict TypeScript, typed startup configuration, TypeORM migration commands, non-mutating CI lint, unit coverage, and PostgreSQL test suites are configured.

Use the pinned Node and pnpm versions, then run `pnpm install --frozen-lockfile`. Start the development and test databases with `docker compose up -d` and export the URLs from `.example.env`. After `pnpm build`, run `pnpm migration:run` and `pnpm migration:revert` against the intended development connection. The migration integration test uses the dedicated `food_test` connection and exercises the sample migration in both directions.

Coverage applies to `AppService` and `DatabaseService`. The latter has no executable branches, so its branch threshold is exempt. Business modules remain out of the application graph until their phases.

Remote CI must pass on this phase's commit before Phase 1 starts.

Local verification passed with Node 25.3.0 and pnpm 10.26.1. Checks included frozen installation, lint, build, 11 unit tests with coverage, one migration integration test, four HTTP tests, and migration CLI run and revert from the production build. Database-backed checks used a separate `food_test` database in the running PostgreSQL 16 container.
