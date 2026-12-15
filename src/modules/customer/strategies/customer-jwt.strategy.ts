import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { CustomerService } from '../customer.service';

@Injectable()
export class CustomerJwtStrategy extends PassportStrategy(
  Strategy,
  'customer-jwt',
) {
  constructor(
    config: ConfigService,
    private readonly customers: CustomerService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: config.getOrThrow<string>('JWT_SECRET'),
      issuer: 'food-saas',
      audience: 'food-saas-customer',
      algorithms: ['HS256'],
    });
  }

  validate(payload: { sub: string; sid: string; shopId: string }) {
    return this.customers.authenticate(
      payload.sub,
      payload.sid,
      payload.shopId,
    );
  }
}
