import {
  resolve4,
  resolve6,
  resolveCname,
  resolveTxt,
} from 'node:dns/promises';

export type TxtResolver = (name: string) => Promise<string[][]>;
export type DomainChecks = {
  txt: TxtResolver;
  cname(name: string): Promise<string[]>;
  ipv4(name: string): Promise<string[]>;
  ipv6(name: string): Promise<string[]>;
  https(hostname: string): Promise<boolean>;
};

export function certificateRequestEligible(
  record: {
    state: string;
    routing_verified_at: Date | null;
    verified_at?: Date | null;
    consecutive_failures?: number;
  },
  now = Date.now(),
) {
  if (record.state === 'certificate_pending') {
    const age = record.routing_verified_at
      ? now - record.routing_verified_at.getTime()
      : Infinity;
    return age >= 0 && age <= 10 * 60 * 1000;
  }
  if (record.state === 'active' || record.state === 'redirect') {
    const age = record.verified_at
      ? now - record.verified_at.getTime()
      : Infinity;
    return (
      (record.consecutive_failures ?? 0) === 0 &&
      age >= 0 &&
      age <= 24 * 60 * 60 * 1000
    );
  }
  return false;
}

async function bounded<T>(
  promise: Promise<T>,
  label: string,
  timeoutMs = 3000,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out; retry shortly`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const defaultChecks: DomainChecks = {
  txt: resolveTxt,
  cname: resolveCname,
  ipv4: resolve4,
  ipv6: resolve6,
  https: async (hostname) => {
    const response = await fetch(`https://${hostname}/`, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(4000),
    });
    return response.status >= 200 && response.status < 400;
  },
};

export async function resolveRoutingTargetAddresses(
  hostname: string,
  resolvers: Pick<DomainChecks, 'ipv4' | 'ipv6'> = defaultChecks,
) {
  if (!hostname) return { ipv4: [], ipv6: [] };
  const lookup = async (resolve: (name: string) => Promise<string[]>) => {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        resolve(hostname).catch(() => []),
        new Promise<string[]>((done) => {
          timer = setTimeout(() => done([]), 1500);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const [ipv4, ipv6] = await Promise.all([
    lookup(resolvers.ipv4),
    lookup(resolvers.ipv6),
  ]);
  return { ipv4, ipv6 };
}

export async function verifyDomain(
  hostname: string,
  token: string,
  expectedTarget: string,
  checks: DomainChecks = defaultChecks,
): Promise<void> {
  await verifyDomainRouting(hostname, token, expectedTarget, checks);
  await verifyDomainHttps(hostname, checks);
}

export async function verifyDomainRouting(
  hostname: string,
  token: string,
  expectedTarget: string,
  checks: DomainChecks = defaultChecks,
): Promise<void> {
  if (!expectedTarget)
    throw new Error('STOREFRONT_PUBLIC_HOST is not configured');
  await verifyDomainOwnership(hostname, token, checks.txt);
  const [cnames, targetAddresses4, addresses4, targetAddresses6, addresses6] =
    await bounded(
      Promise.all([
        checks.cname(hostname).catch((): string[] => []),
        checks.ipv4(expectedTarget).catch((): string[] => []),
        checks.ipv4(hostname).catch((): string[] => []),
        checks.ipv6(expectedTarget).catch((): string[] => []),
        checks.ipv6(hostname).catch((): string[] => []),
      ]),
      'DNS routing lookup',
    );
  const routed =
    cnames.some(
      (name) =>
        name.replace(/\.$/, '').toLowerCase() ===
        expectedTarget.replace(/\.$/, '').toLowerCase(),
    ) ||
    (targetAddresses4.length > 0 &&
      targetAddresses4.some((address) => addresses4.includes(address))) ||
    (targetAddresses6.length > 0 &&
      targetAddresses6.some((address) => addresses6.includes(address)));
  if (!routed)
    throw new Error(
      `Point ${hostname} to ${expectedTarget} with a CNAME or matching A/AAAA record.`,
    );
}

export async function verifyDomainHttps(
  hostname: string,
  checks: DomainChecks = defaultChecks,
) {
  if (!(await checks.https(hostname)))
    throw new Error(
      'HTTPS did not return a successful storefront response; check the certificate and proxy route.',
    );
}

export async function verifyDomainOwnership(
  hostname: string,
  token: string,
  resolver: TxtResolver = resolveTxt,
  timeoutMs = 3000,
): Promise<void> {
  const recordName = `_foodsaas-verify.${hostname}`;
  let timer: NodeJS.Timeout | undefined;
  try {
    const records = await Promise.race([
      resolver(recordName),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('DNS lookup timed out; retry shortly')),
          timeoutMs,
        );
        timer.unref();
      }),
    ]);
    if (!records.some((chunks) => chunks.join('') === token))
      throw new Error(
        `Add the TXT record ${recordName} with the exact verification value shown here.`,
      );
  } finally {
    if (timer) clearTimeout(timer);
  }
}
