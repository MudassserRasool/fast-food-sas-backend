import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('orders')
export class Order {
  @PrimaryGeneratedColumn('uuid')
  id!: string;
  @Column({ name: 'shop_id', type: 'uuid', nullable: false })
  shopId!: string;
  @Column({ name: 'order_number', type: 'text', nullable: false })
  orderNumber!: string;
  @Column({ name: 'customer_id', type: 'uuid', nullable: true })
  customerId!: string | null;
  @Column({ name: 'customer_name', type: 'text', nullable: false })
  customerName!: string;
  @Column({ name: 'customer_phone', type: 'text', nullable: false })
  customerPhone!: string;
  @Column({ name: 'address', type: 'text', nullable: true })
  address!: string | null;
  @Column({ name: 'fulfillment_mode', type: 'text', default: 'delivery' })
  fulfillmentMode!: 'delivery' | 'takeaway';
  @Column({ name: 'pickup_token', type: 'text', nullable: true })
  pickupToken!: string | null;
  @Column({ name: 'pickup_business_date', type: 'date', nullable: true })
  pickupBusinessDate!: string | null;
  @Column({ name: 'pickup_number', type: 'integer', nullable: true })
  pickupNumber!: number | null;
  @Column({ name: 'pickup_status', type: 'text', nullable: true })
  pickupStatus!: 'waiting' | 'ready' | 'collected' | 'cancelled' | null;
  @Column({ name: 'notes', type: 'text', nullable: true })
  notes!: string | null;
  @Column({ name: 'payment_method', type: 'text', nullable: false })
  paymentMethod!: string;
  @Column({ name: 'payment_status', type: 'text', nullable: false })
  paymentStatus!: string;
  @Column({ name: 'status', type: 'text', nullable: false })
  status!: string;
  @Column({ name: 'rejection_reason', type: 'text', nullable: true })
  rejectionReason!: string | null;
  @Column({ name: 'guest_token_hash', type: 'text', nullable: true })
  guestTokenHash!: string | null;
  @Column({
    name: 'guest_token_expires_at',
    type: 'timestamptz',
    nullable: true,
  })
  guestTokenExpiresAt!: Date | null;
  @Column({
    name: 'guest_token_revoked_at',
    type: 'timestamptz',
    nullable: true,
  })
  guestTokenRevokedAt!: Date | null;
  @Column({ name: 'subtotal_minor', type: 'integer', nullable: false })
  subtotalMinor!: number;
  @Column({ name: 'total_minor', type: 'integer', nullable: false })
  totalMinor!: number;
  @Column({ name: 'estimated_minutes_auto', type: 'integer', nullable: false })
  estimatedMinutesAuto!: number;
  @Column({
    name: 'estimated_minutes_effective',
    type: 'integer',
    nullable: false,
  })
  estimatedMinutesEffective!: number;
  @Column({ name: 'estimated_overridden', type: 'boolean', nullable: false })
  estimatedOverridden!: boolean;
  @Column({ name: 'revision', type: 'integer', nullable: false })
  revision!: number;
  @Column({ name: 'accepted_at', type: 'timestamptz', nullable: true })
  acceptedAt!: Date | null;
  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt!: Date | null;
  @Column({ name: 'rejected_at', type: 'timestamptz', nullable: true })
  rejectedAt!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
