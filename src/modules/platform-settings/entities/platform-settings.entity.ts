import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('platform_settings')
export class PlatformSettings {
  @PrimaryGeneratedColumn('uuid')
  id!: string;
  @Column({ name: 'singleton', type: 'boolean', nullable: false })
  singleton!: boolean;
  @Column({ name: 'default_suspension_mode', type: 'text', nullable: false })
  defaultSuspensionMode!: string;
  @Column({ name: 'twilio_ready', type: 'boolean', nullable: false })
  twilioReady!: boolean;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
