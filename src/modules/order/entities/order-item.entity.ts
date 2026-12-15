import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('order_items')
export class OrderItem {
  @PrimaryGeneratedColumn('uuid')
  id!: string;
  @Column({ name: 'shop_id', type: 'uuid', nullable: false })
  shopId!: string;
  @Column({ name: 'order_id', type: 'uuid', nullable: false })
  orderId!: string;
  @Column({ name: 'product_id', type: 'uuid', nullable: true })
  productId!: string | null;
  @Column({ name: 'name', type: 'text', nullable: false })
  name!: string;
  @Column({ name: 'unit_price_minor', type: 'integer', nullable: false })
  unitPriceMinor!: number;
  @Column({ name: 'quantity', type: 'integer', nullable: false })
  quantity!: number;
  @Column({ name: 'prep_time_minutes', type: 'integer', nullable: false })
  prepTimeMinutes!: number;
  @Column({ name: 'line_total_minor', type: 'integer', nullable: false })
  lineTotalMinor!: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
