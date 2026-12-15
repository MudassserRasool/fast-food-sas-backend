import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Customer } from './entities/customer.entity';
import {
  runWithTransaction,
  type TransactionContext,
} from '../../core/database/transaction-context';

export interface CustomerSessionRecord {
  id: string;
  shop_id: string;
  customer_id: string;
  expires_at: Date;
  revoked_at: Date | null;
}

export interface CustomerOrderRecord {
  id: string;
  shop_id: string;
  name: string;
  phone_e164: string;
}

@Injectable()
export class CustomerRepository {
  constructor(private readonly database: DataSource) {}

  list(shopId: string, page: number, limit: number, search?: string) {
    const query = this.database
      .getRepository(Customer)
      .createQueryBuilder('customer')
      .where('customer.shop_id = :shopId', { shopId });
    if (search)
      query.andWhere(
        '(customer.name ILIKE :search OR customer.phone_e164 ILIKE :search)',
        { search: '%' + search + '%' },
      );
    return query
      .orderBy('customer.created_at', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
  }

  find(shopId: string, id: string) {
    return this.database.getRepository(Customer).findOneBy({ id, shopId });
  }

  async verifiedCustomer(
    shopId: string,
    phone: string,
    name: string,
    context: TransactionContext,
  ) {
    const rows: Customer[] = await context.manager.query(
      'INSERT INTO customers (shop_id,phone_e164,name) VALUES ($1,$2,$3) ON CONFLICT (shop_id,phone_e164) DO UPDATE SET deleted_at = NULL, updated_at = now() RETURNING id',
      [shopId, phone, name],
    );
    return rows[0].id;
  }

  async recordOrderCustomer(
    shopId: string,
    phone: string,
    name: string,
    context: TransactionContext,
  ) {
    const rows = await context.manager.query<{ id: string }[]>(
      'INSERT INTO customers (shop_id,phone_e164,name) VALUES ($1,$2,$3) ON CONFLICT (shop_id,phone_e164) DO UPDATE SET updated_at=now() RETURNING id',
      [shopId, phone, name],
    );
    return rows[0].id;
  }

  async customerForOrder(
    shopId: string,
    customerId: string,
    context: TransactionContext,
  ) {
    const rows = await context.manager.query<CustomerOrderRecord[]>(
      'SELECT id,shop_id,name,phone_e164 FROM customers WHERE id=$1 AND shop_id=$2 AND deleted_at IS NULL FOR SHARE',
      [customerId, shopId],
    );
    return rows[0];
  }

  async createSession(
    shopId: string,
    customerId: string,
    context: TransactionContext,
  ): Promise<CustomerSessionRecord> {
    const rows: CustomerSessionRecord[] = await context.manager.query(
      "INSERT INTO customer_sessions (shop_id,customer_id,expires_at) VALUES ($1,$2,now() + interval '24 hours') RETURNING *",
      [shopId, customerId],
    );
    return rows[0];
  }

  async session(id: string): Promise<CustomerSessionRecord | undefined> {
    const rows: CustomerSessionRecord[] = await this.database.query(
      'SELECT * FROM customer_sessions WHERE id = $1',
      [id],
    );
    return rows[0];
  }

  async revoke(shopId: string, id: string) {
    await this.database.query(
      'UPDATE customer_sessions SET revoked_at = now(), updated_at = now() WHERE shop_id = $1 AND id = $2',
      [shopId, id],
    );
  }

  async transaction<T>(work: (context: TransactionContext) => Promise<T>) {
    return runWithTransaction(this.database, work);
  }
}
