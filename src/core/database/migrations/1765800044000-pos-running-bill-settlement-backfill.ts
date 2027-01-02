import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PosRunningBillSettlementBackfill1765800044000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE sales s
      SET settled_at = events.last_settlement_at
      FROM (
        SELECT shop_id,sale_id,max(created_at) AS last_settlement_at
        FROM sale_tenders
        WHERE kind IN ('payment','credit','credit_adjustment','exchange_credit')
        GROUP BY shop_id,sale_id
      ) events
      WHERE events.shop_id=s.shop_id AND events.sale_id=s.id
        AND s.status IN ('completed','partially_returned','returned')
        AND s.settled_at IS NULL
    `);
  }

  async down(_queryRunner: QueryRunner): Promise<void> {
    // Preserve settlement timestamps once assigned; a rollback must not erase audit data.
  }
}
