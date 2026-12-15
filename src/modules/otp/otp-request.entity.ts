import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('otp_requests')
export class OtpRequestEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'shop_id', type: 'uuid' })
  shopId!: string;

  @Column({ name: 'phone_e164', type: 'text' })
  phoneE164!: string;

  @Column({ name: 'method', type: 'text' })
  method!: 'manual' | 'sms';

  @Column({ name: 'code_ciphertext', type: 'text', nullable: true })
  codeCiphertext!: string | null;

  @Column({ name: 'provider_reference', type: 'text', nullable: true })
  providerReference!: string | null;

  @Column({ name: 'status', type: 'text' })
  status!: 'pending' | 'used' | 'expired' | 'locked' | 'failed';

  @Column({ name: 'attempts', type: 'integer' })
  attempts!: number;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'requested_ip_hash', type: 'text' })
  requestedIpHash!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
