import { Injectable, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PlatformSettingsRepository } from './platform-settings.repository';
import { UpdatePlatformSettingsDto } from './dto/update-platform-settings.dto';

@Injectable()
export class PlatformSettingsService {
  constructor(
    private readonly repository: PlatformSettingsRepository,
    private readonly config: ConfigService,
  ) {}

  get() {
    return this.repository.get();
  }

  update(input: UpdatePlatformSettingsDto, actorId: string) {
    if (
      input.twilioReady &&
      ![
        'TWILIO_ACCOUNT_SID',
        'TWILIO_AUTH_TOKEN',
        'TWILIO_VERIFY_SERVICE_SID',
      ].every((key) => this.config.get<string>(key))
    ) {
      throw new BadRequestException(
        'Configure Twilio credentials before enabling SMS readiness',
      );
    }
    return this.repository.update(input, actorId);
  }
}
