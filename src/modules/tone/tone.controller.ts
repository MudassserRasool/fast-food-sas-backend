import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import type { Response } from 'express';
import { ToneService } from './tone.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/constants/access';

class ToneNameDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;
}

@ApiTags('Tones')
@Controller('tones')
export class ToneController {
  constructor(private readonly tones: ToneService) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List notification tones (panel users)' })
  list() {
    return this.tones.list();
  }

  @Get(':id/audio')
  @ApiOperation({ summary: 'Read a public notification tone' })
  async audio(
    @Param('id', ParseUUIDPipe) id: string,
    @Res() response: Response,
  ) {
    const audio = await this.tones.read(id);
    response.type(audio.mime).send(audio.bytes);
  }

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    }),
  )
  @ApiBearerAuth()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload a notification tone (super admin)' })
  upload(
    @Body() input: ToneNameDto,
    @UploadedFile() file?: { buffer: Buffer; mimetype: string },
  ) {
    if (!file) throw new BadRequestException('An audio file is required');
    return this.tones.upload(input.name, file.buffer, file.mimetype);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Rename a notification tone (super admin)' })
  rename(@Param('id', ParseUUIDPipe) id: string, @Body() input: ToneNameDto) {
    return this.tones.rename(id, input.name);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Delete a tone with an optional replacement (super admin)',
  })
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('replacementId') replacementId?: string,
  ) {
    return this.tones.remove(id, replacementId);
  }
}
