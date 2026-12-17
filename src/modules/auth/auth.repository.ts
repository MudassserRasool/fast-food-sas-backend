import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { User } from '../user/entities/user.entity';
import { Shop } from '../shop/entities/shop.entity';

export interface PanelSession {
  id: string;
  user_id: string;
  family_id: string;
  token_hash: string;
  expires_at: Date;
  consumed_at: Date | null;
  revoked_at: Date | null;
}

@Injectable()
export class AuthRepository {
  constructor(private readonly database: DataSource) {}

  findUserByEmail(email: string) {
    return this.database.getRepository(User).findOneBy({ email });
  }

  findUser(id: string) {
    return this.database.getRepository(User).findOneBy({ id });
  }

  findShop(id: string) {
    return this.database.getRepository(Shop).findOneBy({ id });
  }

  async updateShopName(shopId: string, name: string): Promise<void> {
    await this.database.getRepository(Shop).update({ id: shopId }, { name });
  }

  async createPasswordReset(
    userId: string,
    tokenHash: string,
    setupAdminId: string | null = null,
  ): Promise<boolean> {
    return this.database.transaction(async (manager) => {
      const user = await manager.getRepository(User).findOne({
        where: { id: userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!user || user.passwordSetupAdminId !== setupAdminId) return false;
      await manager.query(
        'UPDATE password_resets SET used_at = now(), updated_at = now() WHERE user_id = $1 AND used_at IS NULL',
        [userId],
      );
      await manager.query(
        "INSERT INTO password_resets (user_id,token_hash,expires_at) VALUES ($1,$2,now() + interval '30 minutes')",
        [userId, tokenHash],
      );
      return true;
    });
  }

  async consumePasswordReset(
    tokenHash: string,
    passwordHash: string,
  ): Promise<boolean> {
    return this.database.transaction(async (manager) => {
      const [owner] = await manager.query<{ id: string }[]>(
        'SELECT u.id FROM users u JOIN password_resets r ON r.user_id = u.id WHERE r.token_hash = $1 FOR UPDATE OF u',
        [tokenHash],
      );
      if (!owner) return false;
      const rows: { id: string; user_id: string }[] = await manager.query(
        'SELECT id,user_id FROM password_resets WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() FOR UPDATE',
        [tokenHash],
      );
      const reset = rows[0];
      if (!reset) return false;
      await manager.query(
        'UPDATE users SET password_hash = $1, password_setup_admin_id = NULL, updated_at = now() WHERE id = $2',
        [passwordHash, reset.user_id],
      );
      await manager.query(
        'UPDATE password_resets SET used_at = now(), updated_at = now() WHERE user_id = $1 AND used_at IS NULL',
        [reset.user_id],
      );
      await manager.query(
        'UPDATE refresh_sessions SET revoked_at = now(), updated_at = now() WHERE user_id = $1',
        [reset.user_id],
      );
      return true;
    });
  }

  async createSession(
    userId: string,
    familyId: string,
    tokenHash: string,
    expiresAt?: Date,
  ): Promise<PanelSession> {
    const rows: PanelSession[] = await this.database.query(
      `INSERT INTO refresh_sessions (user_id, family_id, token_hash, expires_at)
       VALUES ($1, $2, $3, COALESCE($4::timestamptz, now() + interval '90 months'))
       RETURNING *`,
      [userId, familyId, tokenHash, expiresAt ?? null],
    );
    return rows[0];
  }

  async findSession(id: string): Promise<PanelSession | undefined> {
    const rows: PanelSession[] = await this.database.query(
      'SELECT * FROM refresh_sessions WHERE id = $1',
      [id],
    );
    return rows[0];
  }

  async revokeUser(userId: string): Promise<void> {
    await this.database.query(
      'UPDATE refresh_sessions SET revoked_at = now(), updated_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
      [userId],
    );
  }

  async revokeSession(id: string): Promise<void> {
    await this.database.query(
      'UPDATE refresh_sessions SET revoked_at = now(), updated_at = now() WHERE id = $1',
      [id],
    );
  }

  async rotate(
    tokenHash: string,
    nextHash: string,
  ): Promise<{ session?: PanelSession; replay: boolean }> {
    return this.database.transaction(async (manager) => {
      const rows: PanelSession[] = await manager.query(
        'SELECT * FROM refresh_sessions WHERE token_hash = $1 FOR UPDATE',
        [tokenHash],
      );
      const previous = rows[0];
      if (!previous || previous.revoked_at || previous.expires_at <= new Date())
        return { replay: false };
      if (previous.consumed_at) {
        await manager.query(
          'UPDATE refresh_sessions SET revoked_at = now(), updated_at = now() WHERE family_id = $1',
          [previous.family_id],
        );
        return { replay: true };
      }
      await manager.query(
        'UPDATE refresh_sessions SET consumed_at = now(), updated_at = now() WHERE id = $1',
        [previous.id],
      );
      const next: PanelSession[] = await manager.query(
        'INSERT INTO refresh_sessions (user_id,family_id,token_hash,expires_at) VALUES ($1,$2,$3,$4) RETURNING *',
        [previous.user_id, previous.family_id, nextHash, previous.expires_at],
      );
      return { session: next[0], replay: false };
    });
  }
}
