import { serializable } from '../../core/database/transaction-context';
import { Injectable } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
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
  constructor(private readonly database: PrismaClient) {}

  findUserByEmail(email: string) {
    return this.database.users.findUnique({
      where: { email },
    }) as Promise<User | null>;
  }

  findUser(id: string) {
    return this.database.users.findUnique({
      where: { id },
    }) as Promise<User | null>;
  }

  findShop(id: string) {
    return this.database.shops.findFirst({
      where: { id, deletedAt: null },
    }) as Promise<Shop | null>;
  }

  async updateShopName(shopId: string, name: string): Promise<void> {
    await this.database.shops.update({
      where: { id: shopId, deletedAt: null },
      data: { name },
    });
  }

  async createPasswordReset(
    userId: string,
    tokenHash: string,
    setupAdminId: string | null = null,
  ): Promise<boolean> {
    return this.database.$transaction(async (tx) => {
      const owner = await tx.users.updateMany({
        where: { id: userId, passwordSetupAdminId: setupAdminId },
        data: { updatedAt: new Date() },
      });
      if (!owner.count) return false;
      await tx.password_resets.updateMany({
        where: { user_id: userId, used_at: null },
        data: { used_at: new Date() },
      });
      await tx.password_resets.create({
        data: {
          user_id: userId,
          token_hash: tokenHash,
          expires_at: new Date(Date.now() + 1800000),
        },
      });
      return true;
    });
  }

  async consumePasswordReset(
    tokenHash: string,
    passwordHash: string,
  ): Promise<boolean> {
    return serializable(this.database, async (tx) => {
      const reset = await tx.password_resets.findFirst({
        where: {
          token_hash: tokenHash,
          used_at: null,
          expires_at: { gt: new Date() },
        },
      });
      if (!reset) return false;
      const user_id = reset.user_id;
      await tx.users.update({
        where: { id: user_id },
        data: { passwordHash, passwordSetupAdminId: null },
      });
      await tx.password_resets.updateMany({
        where: { user_id, used_at: null },
        data: { used_at: new Date() },
      });
      await tx.refresh_sessions.updateMany({
        where: { user_id },
        data: { revoked_at: new Date() },
      });
      return true;
    });
  }

  async createSession(
    userId: string,
    familyId: string,
    tokenHash: string,
    expiresAt?: Date,
  ): Promise<PanelSession> {
    if (!expiresAt) {
      expiresAt = new Date();
      const day = expiresAt.getUTCDate();
      expiresAt.setUTCMonth(expiresAt.getUTCMonth() + 91, 0);
      expiresAt.setUTCDate(Math.min(day, expiresAt.getUTCDate()));
    }
    return this.database.refresh_sessions.create({
      data: {
        user_id: userId,
        family_id: familyId,
        token_hash: tokenHash,
        expires_at: expiresAt,
      },
    });
  }

  async findSession(id: string): Promise<PanelSession | undefined> {
    return (
      (await this.database.refresh_sessions.findUnique({ where: { id } })) ??
      undefined
    );
  }

  async revokeUser(userId: string): Promise<void> {
    await this.database.refresh_sessions.updateMany({
      where: { user_id: userId, revoked_at: null },
      data: { revoked_at: new Date() },
    });
  }

  async revokeSession(id: string): Promise<void> {
    await this.database.refresh_sessions.updateMany({
      where: { id },
      data: { revoked_at: new Date() },
    });
  }

  async rotate(
    tokenHash: string,
    nextHash: string,
  ): Promise<{ session?: PanelSession; replay: boolean }> {
    return serializable(this.database, async (tx) => {
      const sessions = tx.refresh_sessions;
      const previous = await sessions.findUnique({
        where: { token_hash: tokenHash },
      });
      if (!previous || previous.revoked_at || previous.expires_at <= new Date())
        return { replay: false };
      const { user_id, family_id, expires_at } = previous;
      if (previous.consumed_at) {
        await sessions.updateMany({
          where: { family_id },
          data: { revoked_at: new Date() },
        });
        return { replay: true };
      }
      await sessions.update({
        where: { id: previous.id },
        data: { consumed_at: new Date() },
      });
      const session = await sessions.create({
        data: { user_id, family_id, expires_at, token_hash: nextHash },
      });
      return { session, replay: false };
    });
  }
}
