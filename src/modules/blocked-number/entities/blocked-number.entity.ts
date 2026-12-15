import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('blocked_numbers')
export class BlockedNumber {
  @PrimaryGeneratedColumn('uuid')
  id!: string;
  @Column({ name: 'shop_id', type: 'uuid', nullable: false })
  shopId!: string;
  @Column({ name: 'phone_e164', type: 'text', nullable: false })
  phoneE164!: string;
  @Column({ name: 'reason', type: 'text', nullable: false })
  reason!: string;
  @Column({ name: 'blocked_by_user_id', type: 'uuid', nullable: false })
  blockedByUserId!: string;
  @Column({ name: 'blocked_at', type: 'timestamptz', nullable: false })
  blockedAt!: Date;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
