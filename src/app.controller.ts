import { Controller, Get } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
} from '@nestjs/swagger';
import { AppService } from './app.service';

@Controller('health')
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  @ApiOperation({ summary: 'Check database readiness (public)' })
  @ApiOkResponse({ description: 'Database is ready' })
  @ApiServiceUnavailableResponse({ description: 'Database is unavailable' })
  health() {
    return this.appService.health();
  }

  @Get('live')
  @ApiOperation({ summary: 'Check process liveness (public)' })
  @ApiOkResponse({ description: 'Process is running' })
  live() {
    return { status: 'ok' };
  }
}
