import type { Prisma } from '@prisma/client';

export interface PickupTokenIdentity {
  token: string;
  businessDate: string;
  number: number;
}

export async function allocatePickupToken(
  tx: Prisma.TransactionClient,
  shopId: string,
  at?: Date,
): Promise<PickupTokenIdentity> {
  const rows = await tx.$queryRaw<
    Array<{ business_date: string; last_number: number }>
  >`
    INSERT INTO pickup_token_counters(shop_id,business_date,last_number)
    SELECT s.id,
      ((COALESCE(${at ?? null}::timestamptz,CURRENT_TIMESTAMP) AT TIME ZONE 'Asia/Karachi') -
        (GREATEST(0,LEAST(1439,COALESCE(s.cutoff_minutes,m.cutoff_minutes,0))) * interval '1 minute'))::date,
      1
    FROM shops s LEFT JOIN shop_models m ON m.id=s.business_model_id
    WHERE s.id=${shopId}::uuid
    ON CONFLICT(shop_id,business_date) DO UPDATE
      SET last_number=pickup_token_counters.last_number+1,updated_at=now()
    RETURNING to_char(business_date,'YYYY-MM-DD') AS business_date,last_number
  `;
  const counter = rows[0];
  if (!counter) throw new Error('Pickup token counter could not be allocated');
  const compactDate = counter.business_date.slice(2).replaceAll('-', '');
  return {
    token: `P${compactDate}-${String(counter.last_number).padStart(4, '0')}`,
    businessDate: counter.business_date,
    number: Number(counter.last_number),
  };
}
