#!/usr/bin/env node
/**
 * Food SaaS backend scaffolder.
 *
 * Generates the whole module structure using the Nest CLI, following the
 * scalable layout (common / config / core / modules / integrations).
 *
 * Usage (from project root):
 *   npm run generate:modules
 *   npm run generate:modules -- --dry-run          # print commands only
 *   npm run generate:modules -- --only=shop,order  # generate selected modules
 *   npm run generate:modules -- --spec             # also generate *.spec.ts files
 *
 * Safe to re-run: anything that already exists is skipped, never overwritten.
 */
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = process.cwd();
const SRC = path.join(ROOT, 'src');

// ---------------------------------------------------------------- CLI flags
const args = process.argv.slice(2);
const hasFlag = (n) => args.includes(`--${n}`);
const getOpt = (n) => {
  const a = args.find((x) => x.startsWith(`--${n}=`));
  return a ? a.slice(n.length + 3) : null;
};
const DRY_RUN = hasFlag('dry-run');
const WITH_SPEC = hasFlag('spec');
const ONLY = getOpt('only')
  ? getOpt('only').split(',').map((s) => s.trim()).filter(Boolean)
  : null;

// ------------------------------------------------------------------ Layout
/**
 * kind:
 *   resource -> nest g resource  (module, controller, service, dto, entity, CRUD)
 *   basic    -> module + controller + service (no CRUD, no entity)
 *   service  -> module + service
 *   gateway  -> module + websocket gateway
 * repo: true -> also creates <name>.repository.ts and wires it into the module
 * dirs: extra empty folders inside the module
 */
const CORE = [
  { name: 'database', kind: 'service', dirs: ['migrations'] },
  { name: 'cache', kind: 'service' },
  { name: 'logging', kind: 'service', dirs: ['interceptors'] },
  { name: 'mailer', kind: 'service', dirs: ['templates'] },
  { name: 'scheduler', kind: 'service', dirs: ['jobs'] },
  { name: 'storage', kind: 'service' }, // local disk now, S3 later
  { name: 'realtime', kind: 'gateway' }, // socket.io new-order events
];

const MODULES = [
  // Identity and access
  { name: 'auth', kind: 'basic', dirs: ['dto', 'strategies'] },
  { name: 'user', kind: 'resource', repo: true }, // super admin + shopkeepers
  { name: 'customer', kind: 'resource', repo: true },
  { name: 'otp', kind: 'basic', dirs: ['dto'] }, // sms (Twilio) or manual
  { name: 'blocked-number', kind: 'resource', repo: true },

  // Tenancy
  { name: 'shop', kind: 'resource', repo: true }, // approve, suspend, domain, otp method
  { name: 'platform-settings', kind: 'basic', dirs: ['dto', 'entities'] },
  { name: 'tone', kind: 'resource', repo: true }, // notification tones

  // Menu
  { name: 'category', kind: 'resource', repo: true },
  { name: 'product', kind: 'resource', repo: true }, // multi images, out of stock
  { name: 'product-import', kind: 'basic', dirs: ['dto'] }, // CSV + ZIP

  // Orders
  { name: 'order', kind: 'resource', repo: true }, // status, estimate, payment proof
  { name: 'receipt', kind: 'basic', dirs: ['dto'] }, // PDF + link

  // Reporting
  { name: 'stats', kind: 'basic' }, // super admin + shop dashboards
];

const INTEGRATIONS = [
  { name: 'twilio', kind: 'service' }, // OTP SMS
  { name: 'whatsapp', kind: 'service' }, // wa.me link + message builder
];

const COMMON_DIRS = [
  'decorators',
  'filters',
  'guards',
  'interceptors',
  'middleware',
  'pipes',
  'constants',
  'utils',
  'dto',
];

const CONFIG_FILES = {
  'app.config.ts': `export default () => ({
  port: parseInt(process.env.PORT ?? '3000', 10),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '7d',
});
`,
  'database.config.ts': `export default () => ({
  database: {
    url: process.env.DATABASE_URL,
  },
});
`,
  'cache.config.ts': `export default () => ({
  cache: {
    host: process.env.REDIS_HOST ?? 'localhost',
    port: parseInt(process.env.REDIS_PORT ?? '6379', 10),
  },
});
`,
  'storage.config.ts': `export default () => ({
  storage: {
    driver: process.env.STORAGE_DRIVER ?? 'disk', // 'disk' now, 's3' later
    diskRoot: process.env.STORAGE_DISK_ROOT ?? 'uploads',
    publicBaseUrl: process.env.STORAGE_PUBLIC_URL,
  },
});
`,
  'twilio.config.ts': `export default () => ({
  twilio: {
    accountSid: process.env.TWILIO_ACCOUNT_SID,
    authToken: process.env.TWILIO_AUTH_TOKEN,
    verifyServiceSid: process.env.TWILIO_VERIFY_SERVICE_SID,
  },
});
`,
};

// ----------------------------------------------------------------- Helpers
const rel = (p) => path.relative(ROOT, p) || '.';
const pascal = (s) =>
  s.split('-').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
const summary = { created: [], skipped: [], failed: [] };

function run(cmd) {
  console.log(`  $ ${cmd}`);
  if (DRY_RUN) return true;
  try {
    execSync(cmd, { stdio: 'inherit', cwd: ROOT });
    return true;
  } catch (e) {
    return false;
  }
}

function ensureDir(dir) {
  if (DRY_RUN) return;
  fs.mkdirSync(dir, { recursive: true });
}

function ensureKeep(dir) {
  ensureDir(dir);
  if (DRY_RUN) return;
  const files = fs.readdirSync(dir);
  if (files.length === 0) fs.writeFileSync(path.join(dir, '.gitkeep'), '');
}

function writeIfMissing(file, content) {
  if (fs.existsSync(file)) return false;
  console.log(`  + ${rel(file)}`);
  if (!DRY_RUN) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return true;
}

function nestGenerate(schematic, target, { spec = true, extra = '' } = {}) {
  const specFlag = spec && !WITH_SPEC ? ' --no-spec' : '';
  return run(`npx nest g ${schematic} ${target}${extra ? ' ' + extra : ''}${specFlag}`);
}

function addRepository(dir, name) {
  const Name = pascal(name);
  const repoFile = path.join(dir, `${name}.repository.ts`);
  writeIfMissing(
    repoFile,
    `import { Injectable } from '@nestjs/common';

@Injectable()
export class ${Name}Repository {
  // Data access for ${name}. Wire your ORM (TypeORM, Prisma, Mongoose) here.
}
`,
  );

  const moduleFile = path.join(dir, `${name}.module.ts`);
  if (DRY_RUN || !fs.existsSync(moduleFile)) return;
  let src = fs.readFileSync(moduleFile, 'utf8');
  if (src.includes(`${Name}Repository`)) return;

  src = src.replace(
    '@Module(',
    `import { ${Name}Repository } from './${name}.repository';\n\n@Module(`,
  );
  if (/providers:\s*\[([^\]]*)\]/.test(src)) {
    src = src.replace(
      /providers:\s*\[([^\]]*)\]/,
      (_, inner) => `providers: [${inner.trim()}, ${Name}Repository]`,
    );
  }
  if (!/exports:\s*\[/.test(src)) {
    src = src.replace(
      /providers:\s*\[([^\]]*)\],?/,
      (m) => `${m.replace(/,?$/, ',')}\n  exports: [${Name}Service, ${Name}Repository],`,
    );
  }
  fs.writeFileSync(moduleFile, src);
  console.log(`  ~ wired ${Name}Repository into ${rel(moduleFile)}`);
}

function generateUnit(baseDir, unit) {
  const { name, kind, repo, dirs = [] } = unit;
  const target = `${baseDir}/${name}`; // relative to src, e.g. modules/shop
  const absDir = path.join(SRC, target);

  if (fs.existsSync(path.join(absDir, `${name}.module.ts`))) {
    console.log(`- ${target}: already exists, skipped`);
    summary.skipped.push(target);
    return;
  }

  console.log(`\n> ${target} (${kind})`);
  let ok = true;

  if (kind === 'resource') {
    ok = nestGenerate('resource', target, { extra: '--type rest --crud' });
  } else if (kind === 'basic') {
    ok =
      nestGenerate('module', target, { spec: false }) &&
      nestGenerate('controller', target) &&
      nestGenerate('service', target);
  } else if (kind === 'service') {
    ok = nestGenerate('module', target, { spec: false }) && nestGenerate('service', target);
  } else if (kind === 'gateway') {
    ok = nestGenerate('module', target, { spec: false }) && nestGenerate('gateway', target);
  }

  if (!ok) {
    console.error(`  ! failed: ${target}`);
    summary.failed.push(target);
    return;
  }

  dirs.forEach((d) => ensureKeep(path.join(absDir, d)));
  if (repo) addRepository(absDir, name);
  summary.created.push(target);
}

function selected(unit) {
  return !ONLY || ONLY.includes(unit.name);
}

// -------------------------------------------------------------------- Main
function main() {
  if (!fs.existsSync(path.join(ROOT, 'nest-cli.json')) || !fs.existsSync(SRC)) {
    console.error('Run this from the root of a NestJS project (nest-cli.json and src/ not found).');
    process.exit(1);
  }

  console.log(`Scaffolding ${DRY_RUN ? '(dry run) ' : ''}in ${ROOT}`);
  if (ONLY) console.log(`Only: ${ONLY.join(', ')}`);

  // Folders and config stubs only on a full run
  if (!ONLY) {
    console.log('\n> common/ and config/');
    COMMON_DIRS.forEach((d) => ensureKeep(path.join(SRC, 'common', d)));
    Object.entries(CONFIG_FILES).forEach(([file, content]) =>
      writeIfMissing(path.join(SRC, 'config', file), content),
    );
    ensureKeep(path.join(SRC, 'core', 'database', 'migrations'));
  }

  CORE.filter(selected).forEach((u) => generateUnit('core', u));
  MODULES.filter(selected).forEach((u) => generateUnit('modules', u));
  INTEGRATIONS.filter(selected).forEach((u) => generateUnit('integrations', u));

  console.log('\n================ Summary ================');
  console.log(`Created : ${summary.created.length}${summary.created.length ? '  ' + summary.created.join(', ') : ''}`);
  console.log(`Skipped : ${summary.skipped.length}${summary.skipped.length ? '  ' + summary.skipped.join(', ') : ''}`);
  console.log(`Failed  : ${summary.failed.length}${summary.failed.length ? '  ' + summary.failed.join(', ') : ''}`);
  console.log('\nNext: install the packages you need, e.g.');
  console.log('  npm i @nestjs/config @nestjs/websockets @nestjs/platform-socket.io class-validator class-transformer');
  if (summary.failed.length) process.exit(1);
}

main();
