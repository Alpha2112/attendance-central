import {
  Controller,
  Get,
  Post,
  Query,
  Body,
  Res,
  Inject,
  UseGuards,
  HttpStatus,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { ApiTags, ApiOperation, ApiResponse, ApiExcludeController } from '@nestjs/swagger';
import { PunchesService } from './punches.service.js';
import { Public } from '../auth/decorators.js';
import { RateLimit, RateLimitGuard } from '../common/rate-limit.guard.js';

/**
 * ZKTeco ADMS ("Cloud Server") receiver. The paths are fixed by the terminal
 * firmware — a terminal is configured with only this server's host and port —
 * so they live at the root, outside /api/v1. Unauthenticated by JWT: a request
 * is accepted only for a push-enabled ZKTeco device with that serial number
 * (see PunchesService.findAdmsDevice); anything else is a plain-text 404.
 * Replies are plain text, as the firmware expects.
 */
@ApiTags('Attendance & Punch Logs')
@ApiExcludeController()
@Controller('iclock')
@UseGuards(RateLimitGuard)
export class ZktecoAdmsController {
  constructor(@Inject(PunchesService) private readonly punches: PunchesService) {}

  private static send(reply: FastifyReply, status: number, text: string | null): void {
    void reply
      .status(text === null ? HttpStatus.NOT_FOUND : status)
      .header('Content-Type', 'text/plain; charset=utf-8')
      .send(text === null ? 'Unknown terminal' : text);
  }

  @Get(['cdata', 'cdata.aspx'])
  @Public()
  // Each terminal polls every ~10 s; this allows dozens behind one NAT address.
  @RateLimit(600, 60_000)
  @ApiOperation({ summary: 'ZKTeco ADMS handshake' })
  @ApiResponse({ status: 200, description: 'Options for the terminal' })
  public async handshake(
    @Query() query: Record<string, unknown>,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    ZktecoAdmsController.send(reply, 200, await this.punches.admsHandshake(query));
  }

  @Post(['cdata', 'cdata.aspx'])
  @Public()
  @RateLimit(600, 60_000)
  @ApiOperation({ summary: 'ZKTeco ADMS upload (ATTLOG rows)' })
  public async upload(
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const result = await this.punches.admsUpload(query, body);
    ZktecoAdmsController.send(reply, result?.status ?? 404, result?.text ?? null);
  }

  @Get(['getrequest', 'getrequest.aspx'])
  @Public()
  @RateLimit(600, 60_000)
  @ApiOperation({ summary: 'ZKTeco ADMS command poll (heartbeat)' })
  public async poll(
    @Query() query: Record<string, unknown>,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    ZktecoAdmsController.send(reply, 200, await this.punches.admsPoll(query));
  }

  @Post(['devicecmd', 'devicecmd.aspx'])
  @Public()
  @RateLimit(600, 60_000)
  @ApiOperation({ summary: 'ZKTeco ADMS command result' })
  public async commandResult(
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    ZktecoAdmsController.send(reply, 200, await this.punches.admsCommandResult(query, body));
  }
}
