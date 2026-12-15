import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('tones')
export class Tone {
  @PrimaryGeneratedColumn('uuid')
  id!: string;
  @Column({ name: 'name', type: 'text', nullable: false })
  name!: string;
  @Column({ name: 'file_path', type: 'text', nullable: false })
  filePath!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
