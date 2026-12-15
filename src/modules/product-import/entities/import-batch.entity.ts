import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { ImportRow } from '../import-parser';

@Entity('import_batches')
export class ImportBatch {
  @PrimaryGeneratedColumn('uuid')
  id!: string;
  @Column({ name: 'shop_id', type: 'uuid' })
  shopId!: string;
  @Column({ name: 'csv_path', type: 'text', nullable: true })
  csvPath!: string | null;
  @Column({ name: 'zip_path', type: 'text', nullable: true })
  zipPath!: string | null;
  @Column({ name: 'source_hash', type: 'text', nullable: true })
  sourceHash!: string | null;
  @Column({ name: 'validation_report', type: 'jsonb', nullable: true })
  validationReport!: ImportRow[] | null;
  @Column({ name: 'validated_rows', type: 'jsonb', nullable: true })
  validatedRows!: ImportRow[] | null;
  @Column({ type: 'text' })
  status!: 'uploaded' | 'validated' | 'committed';
  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;
  @Column({ name: 'committed_at', type: 'timestamptz', nullable: true })
  committedAt!: Date | null;
  @Column({ type: 'jsonb', nullable: true })
  result!: Record<string, unknown> | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
