import { ShopStatus } from '../../../common/constants/access';
import { StoreTheme } from '../../../common/constants/shop-state';
import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('shops')
export class Shop {
  @PrimaryGeneratedColumn('uuid')
  id!: string;
  @Column({ name: 'slug', type: 'text', nullable: false })
  slug!: string;
  @Column({ name: 'name', type: 'text', nullable: false })
  name!: string;
  @Column({ name: 'owner_name', type: 'text', nullable: false })
  ownerName!: string;
  @Column({ name: 'phone', type: 'text', nullable: true })
  phone!: string | null;
  @Column({ name: 'whatsapp_number', type: 'text', nullable: true })
  whatsappNumber!: string | null;
  @Column({ name: 'email', type: 'text', nullable: true })
  email!: string | null;
  @Column({ name: 'address', type: 'text', nullable: true })
  address!: string | null;
  @Column({ name: 'logo_path', type: 'text', nullable: true })
  logoPath!: string | null;
  @Column({ name: 'accent_color', type: 'text', nullable: true })
  accentColor!: string | null;
  @Column({ name: 'store_theme', type: 'text', default: StoreTheme.Restaurant })
  storeTheme!: StoreTheme;
  @Column({ name: 'status', type: 'text', nullable: false })
  status!: ShopStatus;
  @Column({ name: 'suspension_reason', type: 'text', nullable: true })
  suspensionReason!: string | null;
  @Column({ name: 'suspended_at', type: 'timestamptz', nullable: true })
  suspendedAt!: Date | null;
  @Column({ name: 'suspension_mode_override', type: 'text', nullable: true })
  suspensionModeOverride!: string | null;
  @Column({ name: 'otp_method', type: 'text', nullable: false })
  otpMethod!: string;
  @Column({ name: 'custom_domain', type: 'text', nullable: true })
  customDomain!: string | null;
  @Column({ name: 'domain_status', type: 'text', nullable: false })
  domainStatus!: string;
  @Column({ name: 'notification_tone_id', type: 'uuid', nullable: true })
  notificationToneId!: string | null;
  @Column({ name: 'payment_instructions', type: 'text', nullable: true })
  paymentInstructions!: string | null;
  @DeleteDateColumn({ name: 'deleted_at', type: 'timestamptz' })
  deletedAt!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
