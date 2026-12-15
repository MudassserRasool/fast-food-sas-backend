import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('product_images')
export class ProductImage {
  @PrimaryGeneratedColumn('uuid')
  id!: string;
  @Column({ name: 'shop_id', type: 'uuid', nullable: false })
  shopId!: string;
  @Column({ name: 'product_id', type: 'uuid', nullable: false })
  productId!: string;
  @Column({ name: 'file_path', type: 'text', nullable: false })
  filePath!: string;
  @Column({ name: 'position', type: 'integer', nullable: false })
  position!: number;
  @Column({ name: 'is_main', type: 'boolean', nullable: false })
  isMain!: boolean;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
