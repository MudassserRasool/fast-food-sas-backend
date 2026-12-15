import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('audit_logs')
export class AuditLog {
  @PrimaryGeneratedColumn('uuid')
  id!: string;
  @Column({ name: 'shop_id', type: 'uuid', nullable: true })
  shopId!: string | null;
  @Column({ name: 'actor_type', type: 'text', nullable: false })
  actorType!: string;
  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId!: string | null;
  @Column({ name: 'action', type: 'text', nullable: false })
  action!: string;
  @Column({ name: 'entity_type', type: 'text', nullable: false })
  entityType!: string;
  @Column({ name: 'entity_id', type: 'uuid', nullable: false })
  entityId!: string;
  @Column({ name: 'before', type: 'jsonb', nullable: true })
  before!: Record<string, unknown> | null;
  @Column({ name: 'after', type: 'jsonb', nullable: true })
  after!: Record<string, unknown> | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
