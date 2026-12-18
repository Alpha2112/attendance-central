import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  ParseIntPipe,
  Inject,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { DevicesService, type DeviceProbeResult } from './devices.service.js';
import { CreateDeviceApiDto } from './dto/create-device.dto.js';
import { UpdateDeviceApiDto } from './dto/update-device.dto.js';
import { CreateDeviceSchema, UpdateDeviceSchema, ProbeDeviceSchema } from './dto/device.schema.js';
import { zodBody } from '../common/zod-validation.pipe.js';
import { RequirePermissions, CurrentTenant } from '../auth/decorators.js';
import { type TenantContext } from '../auth/auth.types.js';
// Responses never carry a terminal's password (only metadata.hasPassword).
import { toPublicDevice, type PublicDevice } from './device-credentials.js';

@ApiTags('Device Fleet Management')
@Controller(['devices', 'api/v1/devices'])
export class DevicesController {
  constructor(@Inject(DevicesService) private readonly devicesService: DevicesService) {}

  @Get()
  @RequirePermissions('devices.view')
  @ApiOperation({ summary: 'List all registered hardware devices' })
  @ApiResponse({ status: 200, description: 'List of devices in fleet' })
  async findAll(@CurrentTenant() tenant: TenantContext): Promise<PublicDevice[]> {
    return (await this.devicesService.findAll(tenant)).map(toPublicDevice);
  }

  @Get(':id')
  @RequirePermissions('devices.view')
  @ApiOperation({ summary: 'Get device by ID' })
  @ApiResponse({ status: 200, description: 'Device details' })
  @ApiResponse({ status: 404, description: 'Device not found' })
  async findOne(
    @Param('id', ParseIntPipe) id: number,
    @CurrentTenant() tenant: TenantContext,
  ): Promise<PublicDevice> {
    return toPublicDevice(await this.devicesService.findById(id, tenant));
  }

  @Post()
  @RequirePermissions('devices.create')
  @ApiOperation({ summary: 'Register a new hardware biometric device' })
  @ApiResponse({ status: 201, description: 'Device successfully registered' })
  async create(
    @Body(zodBody(CreateDeviceSchema)) dto: CreateDeviceApiDto,
    @CurrentTenant() tenant: TenantContext,
  ): Promise<PublicDevice> {
    return toPublicDevice(await this.devicesService.create(dto, tenant));
  }

  @Patch(':id')
  @RequirePermissions('devices.edit')
  @ApiOperation({ summary: 'Update device parameters or credentials' })
  @ApiResponse({ status: 200, description: 'Device updated successfully' })
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(UpdateDeviceSchema)) dto: UpdateDeviceApiDto,
    @CurrentTenant() tenant: TenantContext,
  ): Promise<PublicDevice> {
    return toPublicDevice(await this.devicesService.update(id, dto, tenant));
  }

  @Post(':id/push-token')
  @RequirePermissions('devices.edit')
  @ApiOperation({
    summary: "Create or rotate a Hikvision terminal's push URL (token shown once)",
  })
  @ApiResponse({ status: 201, description: 'New push URL path (old one stops working)' })
  async createPushToken(
    @Param('id', ParseIntPipe) id: number,
    @CurrentTenant() tenant: TenantContext,
  ): Promise<{ token: string; path: string; baseUrls: string[]; createdAt: string }> {
    return this.devicesService.createPushToken(id, tenant);
  }

  @Delete(':id/push-token')
  @RequirePermissions('devices.edit')
  @ApiOperation({ summary: "Revoke a terminal's push URL" })
  async revokePushToken(
    @Param('id', ParseIntPipe) id: number,
    @CurrentTenant() tenant: TenantContext,
  ): Promise<{ success: boolean }> {
    return this.devicesService.revokePushToken(id, tenant);
  }

  @Delete(':id')
  @RequirePermissions('devices.delete')
  @ApiOperation({ summary: 'Deregister/remove a device' })
  @ApiResponse({ status: 200, description: 'Device deleted' })
  async delete(
    @Param('id', ParseIntPipe) id: number,
    @CurrentTenant() tenant: TenantContext,
  ): Promise<{ success: boolean }> {
    await this.devicesService.delete(id, tenant);
    return { success: true };
  }

  @Post('probe')
  @RequirePermissions('devices.test')
  @ApiOperation({ summary: 'Live connection probe test with dynamic credentials' })
  @ApiResponse({ status: 200, description: 'Probe result' })
  async probeDynamic(
    @Body(zodBody(ProbeDeviceSchema)) dto: CreateDeviceApiDto,
  ): Promise<DeviceProbeResult> {
    return this.devicesService.probeDevice(dto);
  }

  // Edit form "Test Connection": tests the EDITED settings of a registered
  // terminal. A blank password means "use the stored one" — the password never
  // has to travel back to the browser. Tenant-scoped (foreign device → 404).
  @Post(':id/probe-settings')
  @RequirePermissions('devices.test')
  @ApiOperation({
    summary: 'Probe edited settings of a registered device (stored password if blank)',
  })
  @ApiResponse({ status: 200, description: 'Probe result (device status unchanged)' })
  async probeEditedSettings(
    @Param('id', ParseIntPipe) id: number,
    @Body(zodBody(ProbeDeviceSchema)) dto: CreateDeviceApiDto,
    @CurrentTenant() tenant: TenantContext,
  ): Promise<DeviceProbeResult> {
    return this.devicesService.probeEditedSettings(id, dto, tenant);
  }

  @Post(':id/probe')
  @RequirePermissions('devices.test')
  @ApiOperation({ summary: 'Live connection probe test for a registered device' })
  @ApiResponse({ status: 200, description: 'Probe result and updated status' })
  async probeRegistered(
    @Param('id', ParseIntPipe) id: number,
    @CurrentTenant() tenant: TenantContext,
  ): Promise<DeviceProbeResult> {
    return this.devicesService.probeDevice(id, tenant);
  }
}
