import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('products')
export class Product {
  @PrimaryGeneratedColumn('uuid')
  id!: string;
  @Column({ name: 'shop_id', type: 'uuid', nullable: false })
  shopId!: string;
  @Column({ name: 'category_id', type: 'uuid', nullable: false })
  categoryId!: string;
  @Column({ name: 'name', type: 'text', nullable: false })
  name!: string;
  @Column({ name: 'description', type: 'text', nullable: true })
  description!: string | null;
  @Column({ name: 'price_minor', type: 'integer', nullable: false })
  priceMinor!: number;
  @Column({ name: 'prep_time_minutes', type: 'integer', nullable: false })
  prepTimeMinutes!: number;
  @Column({ name: 'sort_order', type: 'integer', nullable: false })
  sortOrder!: number;
  @Column({ name: 'is_out_of_stock', type: 'boolean', nullable: false })
  isOutOfStock!: boolean;
  @Column({ name: 'is_active', type: 'boolean', nullable: false })
  isActive!: boolean;
  @DeleteDateColumn({ name: 'deleted_at', type: 'timestamptz' })
  deletedAt!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
