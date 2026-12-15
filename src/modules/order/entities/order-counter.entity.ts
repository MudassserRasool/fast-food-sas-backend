import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity('order_counters')
export class OrderCounter {
  @PrimaryColumn({ name: 'shop_id', type: 'uuid' })
  shopId!: string;

  @Column({ name: 'last_number', type: 'bigint' })
  lastNumber!: string;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
