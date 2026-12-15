import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('receipts')
export class Receipt {
  @PrimaryGeneratedColumn('uuid')
  id!: string;
  @Column({ name: 'shop_id', type: 'uuid', nullable: false })
  shopId!: string;
  @Column({ name: 'order_id', type: 'uuid', nullable: false })
  orderId!: string;
  @Column({ name: 'file_path', type: 'text', nullable: false })
  filePath!: string;
  @Column({ name: 'share_token_hash', type: 'text', nullable: false })
  shareTokenHash!: string;
  @Column({ name: 'expires_at', type: 'timestamptz', nullable: false })
  expiresAt!: Date;
  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;
  @Column({ name: 'order_revision', type: 'integer', nullable: false })
  orderRevision!: number;
  @Column({ name: 'generated_at', type: 'timestamptz', nullable: false })
  generatedAt!: Date;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
