import {
  certificateRequestEligible,
  resolveRoutingTargetAddresses,
  verifyDomain,
  verifyDomainOwnership,
  verifyDomainRouting,
  type DomainChecks,
} from './domain-verifier';

describe('verifyDomainOwnership', () => {
  it('accepts the stored token split across TXT chunks', async () => {
    const resolve = jest.fn().mockResolvedValue([['foodsaas-', 'token']]);
    await expect(
      verifyDomainOwnership('shop.example.com', 'foodsaas-token', resolve),
    ).resolves.toBeUndefined();
    expect(resolve).toHaveBeenCalledWith('_foodsaas-verify.shop.example.com');
  });

  it('returns an actionable error when the TXT record is missing or incorrect', async () => {
    await expect(
      verifyDomainOwnership('shop.example.com', 'expected', () =>
        Promise.resolve([['wrong']]),
      ),
    ).rejects.toThrow('Add the TXT record _foodsaas-verify.shop.example.com');
  });

  it('bounds a stalled DNS lookup', async () => {
    await expect(
      verifyDomainOwnership(
        'shop.example.com',
        'token',
        () => new Promise(() => undefined),
        5,
      ),
    ).rejects.toThrow('DNS lookup timed out');
  });

  const checks = (patch: Partial<DomainChecks> = {}): DomainChecks => ({
    txt: () => Promise.resolve([['token']]),
    cname: () => Promise.resolve(['edge.example.net.']),
    ipv4: () => Promise.resolve([]),
    ipv6: () => Promise.resolve([]),
    https: () => Promise.resolve(true),
    ...patch,
  });

  it('rejects a routing target mismatch', async () => {
    await expect(
      verifyDomain(
        'shop.example.com',
        'token',
        'edge.example.net',
        checks({ cname: () => Promise.resolve(['wrong.example.net']) }),
      ),
    ).rejects.toThrow('Point shop.example.com to edge.example.net');
  });

  it('accepts an apex A record matching the configured application host', async () => {
    const checksForApex = checks({
      cname: () => Promise.resolve([]),
      ipv4: () => Promise.resolve(['192.0.2.10']),
    });
    await expect(
      verifyDomainRouting(
        'example.test',
        'token',
        'edge.example.net',
        checksForApex,
      ),
    ).resolves.toBeUndefined();
  });

  it('accepts an apex AAAA record when the application host has an IPv6 address', async () => {
    const checksForApex = checks({
      cname: () => Promise.resolve([]),
      ipv6: () => Promise.resolve(['2001:db8::10']),
    });
    await expect(
      verifyDomainRouting(
        'example.test',
        'token',
        'edge.example.net',
        checksForApex,
      ),
    ).resolves.toBeUndefined();
  });

  it('returns exact resolved A and AAAA values for apex setup instructions', async () => {
    await expect(
      resolveRoutingTargetAddresses('edge.example.net', {
        ipv4: () => Promise.resolve(['192.0.2.10', '192.0.2.11']),
        ipv6: () => Promise.resolve(['2001:db8::10']),
      }),
    ).resolves.toEqual({
      ipv4: ['192.0.2.10', '192.0.2.11'],
      ipv6: ['2001:db8::10'],
    });
  });

  it('rejects flattened apex addresses that do not match the configured target', async () => {
    const checksForApex = checks({
      cname: () => Promise.resolve([]),
      ipv4: (name) =>
        Promise.resolve(
          name === 'edge.example.net' ? ['192.0.2.10'] : ['192.0.2.11'],
        ),
    });
    await expect(
      verifyDomainRouting(
        'example.test',
        'token',
        'edge.example.net',
        checksForApex,
      ),
    ).rejects.toThrow('matching A/AAAA record');
  });

  it('rejects an HTTPS timeout or certificate failure', async () => {
    await expect(
      verifyDomain(
        'shop.example.com',
        'token',
        'edge.example.net',
        checks({
          https: () => Promise.reject(new Error('certificate timeout')),
        }),
      ),
    ).rejects.toThrow('certificate timeout');
  });

  it('bounds routing DNS lookup timeouts', async () => {
    await expect(
      verifyDomain(
        'shop.example.com',
        'token',
        'edge.example.net',
        checks({ cname: () => new Promise(() => undefined) }),
      ),
    ).rejects.toThrow('DNS routing lookup timed out');
  });

  it('rejects an HTTPS response that is not successful', async () => {
    await expect(
      verifyDomain(
        'shop.example.com',
        'token',
        'edge.example.net',
        checks({ https: () => Promise.resolve(false) }),
      ),
    ).rejects.toThrow('HTTPS did not return a successful storefront response');
  });

  it('accepts ownership, routing, and HTTPS success', async () => {
    await expect(
      verifyDomain('shop.example.com', 'token', 'edge.example.net', checks()),
    ).resolves.toBeUndefined();
  });

  it('approves only fresh certificate-pending records', () => {
    const recent = new Date(100_000);
    expect(
      certificateRequestEligible(
        { state: 'pending', routing_verified_at: recent },
        100_001,
      ),
    ).toBe(false);
    expect(
      certificateRequestEligible(
        { state: 'revoked', routing_verified_at: recent },
        100_001,
      ),
    ).toBe(false);
    expect(
      certificateRequestEligible(
        { state: 'certificate_pending', routing_verified_at: recent },
        100_001,
      ),
    ).toBe(true);
    expect(
      certificateRequestEligible(
        { state: 'certificate_pending', routing_verified_at: recent },
        100_000 + 600_001,
      ),
    ).toBe(false);
  });

  it('allows Caddy renewals for recently verified active and redirect domains', () => {
    const recent = new Date(1_000_000);
    expect(
      certificateRequestEligible(
        {
          state: 'active',
          routing_verified_at: null,
          verified_at: recent,
          consecutive_failures: 0,
        },
        1_000_001,
      ),
    ).toBe(true);
    expect(
      certificateRequestEligible(
        {
          state: 'redirect',
          routing_verified_at: null,
          verified_at: recent,
          consecutive_failures: 0,
        },
        1_000_001,
      ),
    ).toBe(true);
  });

  it('blocks renewals for stale, failing, or revoked records', () => {
    const recent = new Date(1_000_000);
    expect(
      certificateRequestEligible(
        {
          state: 'active',
          routing_verified_at: null,
          verified_at: recent,
          consecutive_failures: 1,
        },
        1_000_001,
      ),
    ).toBe(false);
    expect(
      certificateRequestEligible(
        {
          state: 'active',
          routing_verified_at: null,
          verified_at: recent,
          consecutive_failures: 0,
        },
        1_000_000 + 86_400_001,
      ),
    ).toBe(false);
    expect(
      certificateRequestEligible(
        {
          state: 'revoked',
          routing_verified_at: null,
          verified_at: recent,
          consecutive_failures: 0,
        },
        1_000_001,
      ),
    ).toBe(false);
  });
});
