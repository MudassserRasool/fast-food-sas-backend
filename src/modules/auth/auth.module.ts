import { MailerModule } from '../../core/mailer/mailer.module';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { DatabaseModule } from '../../core/database/database.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuthRepository } from './auth.repository';
import { PanelJwtStrategy } from './strategies/panel-jwt.strategy';
import { RealtimeModule } from '../../core/realtime/realtime.module';

@Module({
  imports: [
    DatabaseModule,
    RealtimeModule,
    MailerModule,
    PassportModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: validatedJwtSecret(config),
        signOptions: {
          expiresIn: 900,
          issuer: 'food-saas',
          audience: 'food-saas-panel',
          algorithm: 'HS256',
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, AuthRepository, PanelJwtStrategy],
  exports: [AuthService, JwtModule],
})
export class AuthModule {}

function validatedJwtSecret(config: ConfigService): string {
  const secret = config.getOrThrow<string>('JWT_SECRET');
  if (secret.length < 32)
    throw new Error('JWT_SECRET must contain at least 32 characters');
  return secret;
}
