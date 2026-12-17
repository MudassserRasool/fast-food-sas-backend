import { Role, UserStatus } from '../../../common/constants/access';
import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id!: string;
  @Column({ name: 'email', type: 'text', nullable: false })
  email!: string;
  @Column({ name: 'password_hash', type: 'text', nullable: false })
  passwordHash!: string;
  @Column({ name: 'password_setup_admin_id', type: 'uuid', nullable: true })
  passwordSetupAdminId!: string | null;
  @Column({ name: 'role', type: 'text', nullable: false })
  role!: Role;
  @Column({ name: 'shop_id', type: 'uuid', nullable: true })
  shopId!: string | null;
  @Column({ name: 'status', type: 'text', nullable: false })
  status!: UserStatus;
  @Column({ name: 'last_login_at', type: 'timestamptz', nullable: true })
  lastLoginAt!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
