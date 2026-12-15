# Repository Guidelines

## Project Structure & Module Organization

`src/main.ts` starts the NestJS server. Register modules in `src/app.module.ts`. Keep each feature’s controller, service, module, and DTOs together under `src/modules/<feature>/`. See `src/modules/auth/` for an example.

- Use `src/common/` for shared guards, decorators, pipes, and utilities.
- Keep infrastructure such as database access and caching in `src/core/` and configuration in `src/config/`.
- Put external service adapters in `src/integrations/`, alongside Twilio and WhatsApp.

## Build, Test, and Development Commands

Run commands from the repository root using pnpm.

- `pnpm install` installs dependencies using `pnpm-lock.yaml`.
- `pnpm start:dev` starts the server in watch mode. Set `PORT` to override the default of 3000.
- `pnpm build` compiles the application into `dist/`.
- `pnpm generate:modules:dry` previews scaffolding commands before generating files.
- `pnpm lint` runs ESLint with automatic fixes. `pnpm format` rewrites TypeScript files under `src/` and `test/` with Prettier. Review the diff after either command.

## Coding Style & Naming Conventions

Use two-space indentation, single quotes, and trailing commas where supported. Use kebab-case for feature directories and filenames, PascalCase for classes, and camelCase for methods and variables. Match NestJS file suffixes to class roles, for example `product-import.service.ts` exports `ProductImportService`.

## Testing Guidelines

Run `pnpm test` for Jest unit tests. Place `*.spec.ts` beside the code under test in `src/`. Use `pnpm test:watch` during development. For HTTP behavior, add `*.e2e-spec.ts` files under `test/` and run `pnpm test:e2e`. Run `pnpm test:cov` to generate reports in `coverage/`. Jest has no configured minimum coverage threshold.

## Commit & Pull Request Guidelines

The initial commit uses a `feat:` prefix. Follow that pattern with a short, imperative summary, such as `feat: validate order quantities`. In pull requests, describe the behavior change, link related issues, and list checks run. Include a sample request and response for API changes. Document new environment variables in `.example.env` using placeholders and keep credentials out of Git.
