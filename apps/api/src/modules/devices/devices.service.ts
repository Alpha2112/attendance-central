import { Injectable, Inject, NotFoundException, BadRequestException } from '@nestjs/common';
import {
  DatabaseClient,
  DeviceRepository,
  OrganizationRepository,
  type DeviceEntity,
} from '@attendance/database';
import { AppLogger } from '@attendance/logging';
import { HikvisionDeviceAdapter } from '@attendance/adapter-hikvision';
import { ZKTecoDeviceAdapter } from '@attendance/adapter-zkteco';
import { SupremaDeviceAdapter } from '@attendance/adapter-suprema';
import { type DeviceModel, DeviceStatus } from '@attendance/contracts';
import { CreateDeviceApiDto } from './dto/create-device.dto.js';
import { UpdateDeviceApiDto } from './dto/update-device.dto.js';
import { type TenantContext } from '../auth/auth.types.js';
import { assertTenantOwnership, resolveWriteTenantId, activeTenantScope } from '../auth/tenant-scope.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';

import { LOGGER_TOKEN } from '../logging/logging.module.js';

export interface DeviceProbeResult {
  success: boolean;
  latencyMs?: number;
  serialNumber?: string;
  firmwareVersion?: string;
  details?: Record<string, unknown>;
  error?: string;
  status: string;
}

@Injectable()
export class DevicesService {
  private readonly deviceRepo: DeviceRepository;
  private readonly orgRepo: OrganizationRepository;
  private readonly hikvisionAdapter: HikvisionDeviceAdapter;
  private readonly zktecoAdapter: ZKTecoDeviceAdapter;
  private readonly supremaAdapter: SupremaDeviceAdapter;

  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(LOGGER_TOKEN) private readonly logger: AppLogger,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
  ) {
    this.deviceRepo = new DeviceRepository(this.db);
    this.orgRepo = new OrganizationRepository(this.db);
    this.hikvisionAdapter = new HikvisionDeviceAdapter(this.logger);
    this.zktecoAdapter = new ZKTecoDeviceAdapter(this.logger);
    this.supremaAdapter = new SupremaDeviceAdapter(this.logger);
  }

  public async findAll(tenant?: TenantContext): Promise<DeviceEntity[]> {
    // No context or an unconfined platform view → full fleet; otherwise confine
    // to the active workspace tenant. tenant_id was backfilled by migration 014.
    if (!tenant) return this.deviceRepo.findAll();
    const active = activeTenantScope(tenant);
    if (active.all) return this.deviceRepo.findAll();
    if (active.tenantId == null) return [];
    return this.db.query<DeviceEntity[]>(
      'SELECT * FROM devices WHERE tenant_id = ? ORDER BY id DESC',
      [active.tenantId],
    );
  }

  public async findById(id: number, tenant?: TenantContext): Promise<DeviceEntity> {
    const device = await this.deviceRepo.findById(id);
    if (!device) {
      throw new NotFoundException(`Device with ID ${id} not found`);
    }
    if (tenant) {
      assertTenantOwnership(tenant, device.tenant_id, `Device with ID ${id} not found`);
    }
    return device;
  }

  public async create(dto: CreateDeviceApiDto, tenant?: TenantContext): Promise<DeviceEntity> {
    // Resolve organization numeric ID. Callers default to their active
    // organization (their workspace's org); an explicit organization must belong
    // to their tenant. Legacy/no-context calls fall back to org 1.
    let orgId = tenant ? tenant.organizationId : 1;
    if (dto.organizationId) {
      if (typeof dto.organizationId === 'number') {
        orgId = dto.organizationId;
      } else {
        const org = await this.orgRepo.findByCode(dto.organizationId);
        if (org) {
          orgId = org.id;
        }
      }
    }

    // Enforce tenant isolation only in a tenant context: the target org must be
    // owned by the caller's tenant (super admin bypasses) and the resolved
    // tenant_id is stamped on the device. Legacy/no-context calls are unchanged.
    let writeTenantId: number | null = null;
    if (tenant) {
      const targetOrg = await this.orgRepo.findById(orgId);
      assertTenantOwnership(
        tenant,
        targetOrg?.tenant_id,
        'Target organization not found in your tenant',
      );
      writeTenantId = resolveWriteTenantId(tenant, targetOrg?.tenant_id ?? null);
    }

    // Prepare metadata with credentials if provided
    const metadata: Record<string, unknown> = {};
    if (dto.username) metadata['username'] = dto.username;
    if (dto.password) metadata['password'] = dto.password;
    if (dto.useHttps !== undefined) metadata['useHttps'] = dto.useHttps;

    const existing = await this.deviceRepo.findByOrgAndCode(orgId, dto.deviceCode);
    if (existing) {
      return await this.update(existing.id, dto, tenant);
    }

    const vendorUpper = dto.vendor.toUpperCase();

    // Subscription enforcement (Phase 3): registering a NEW device must respect
    // the tenant's device count + device-model limits. Platform/no-subscription
    // tenants bypass. Only applies to tenant-scoped callers.
    if (tenant && tenant.scope === 'TENANT' && tenant.tenantId != null) {
      await this.entitlements.assertCanAddDevice(tenant.tenantId);
      await this.entitlements.assertDeviceModelAllowed(tenant.tenantId, vendorUpper, dto.model);
    }

    const defaultProtocol =
      vendorUpper === 'HIKVISION' ? 'ISAPI' : vendorUpper === 'SUPREMA' ? 'GSDK' : 'STANDALONE_SDK';
    const defaultPort = vendorUpper === 'HIKVISION' ? 80 : vendorUpper === 'SUPREMA' ? 51211 : 4370;

    try {
      const newId = await this.deviceRepo.create({
        organizationId: orgId,
        tenantId: writeTenantId ?? undefined,
        deviceCode: dto.deviceCode,
        name: dto.name,
        vendor: vendorUpper,
        model: dto.model,
        protocol: dto.protocol || defaultProtocol,
        connectionMode: dto.connectionMode || 'PUSH',
        host: dto.host,
        port: dto.port || defaultPort,
        timezone: dto.timezone || 'UTC',
        status: dto.status || 'ONLINE',
        metadata,
      });

      return await this.findById(newId);
    } catch (err: unknown) {
      const errorObj = err as { code?: string };
      if (errorObj?.code === 'ER_DUP_ENTRY') {
        throw new BadRequestException(
          `Device code [${dto.deviceCode}] already exists for this organization`,
        );
      }
      throw err;
    }
  }

  public async update(
    id: number,
    dto: UpdateDeviceApiDto,
    tenant?: TenantContext,
  ): Promise<DeviceEntity> {
    const existing = await this.findById(id, tenant);
    const metadata: Record<string, unknown> = { ...(existing.metadata || {}) };

    if (dto.username) metadata['username'] = dto.username;
    if (dto.password) metadata['password'] = dto.password;
    if (dto.useHttps !== undefined) metadata['useHttps'] = dto.useHttps;

    await this.deviceRepo.update(id, {
      name: dto.name,
      deviceCode: dto.deviceCode,
      vendor: dto.vendor?.toUpperCase(),
      model: dto.model,
      host: dto.host,
      port: dto.port,
      protocol: dto.protocol,
      connectionMode: dto.connectionMode,
      status: dto.status,
      metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
    });

    return this.findById(id);
  }

  public async delete(id: number, tenant?: TenantContext): Promise<void> {
    await this.findById(id, tenant);
    await this.deviceRepo.delete(id);
  }

  /**
   * Runs a live probe test against a registered device or dynamic parameters.
   */
  public async probeDevice(
    idOrDevice: number | CreateDeviceApiDto,
    tenant?: TenantContext,
  ): Promise<DeviceProbeResult> {
    let device: DeviceModel;
    let deviceId: number | null = null;

    if (typeof idOrDevice === 'number') {
      const entity = await this.findById(idOrDevice, tenant);
      deviceId = entity.id;
      device = {
        id: String(entity.id),
        name: entity.name,
        deviceCode: entity.device_code,
        organizationId: String(entity.organization_id),
        vendor: entity.vendor,
        status: (entity.status as DeviceStatus) || DeviceStatus.ONLINE,
        connectionMode: (entity.connection_mode as 'PUSH' | 'PULL' | 'HYBRID') || 'PUSH',
        timezone: entity.timezone || 'UTC',
        host: entity.host || undefined,
        port: entity.port || undefined,
        serialNumber: entity.serial_number || undefined,
        firmwareVersion: entity.firmware_version || undefined,
        metadata: (entity.metadata as Record<string, unknown>) || {},
        createdAt: entity.created_at
          ? new Date(entity.created_at).toISOString()
          : new Date().toISOString(),
        updatedAt: entity.updated_at
          ? new Date(entity.updated_at).toISOString()
          : new Date().toISOString(),
      };
    } else {
      const meta: Record<string, unknown> = {};
      if (idOrDevice.username) meta['username'] = idOrDevice.username;
      if (idOrDevice.password) meta['password'] = idOrDevice.password;
      if (idOrDevice.useHttps !== undefined) meta['useHttps'] = idOrDevice.useHttps;

      device = {
        id: '0',
        name: idOrDevice.name || 'Probe Terminal',
        deviceCode: idOrDevice.deviceCode || 'TEMP-PROBE',
        organizationId: 'ORG-TECHIVE',
        vendor: idOrDevice.vendor?.toUpperCase() || 'HIKVISION',
        status: DeviceStatus.ONLINE,
        connectionMode: idOrDevice.connectionMode || 'PUSH',
        timezone: idOrDevice.timezone || 'UTC',
        host: idOrDevice.host,
        port: idOrDevice.port,
        metadata: meta,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }

    try {
      let testResult;
      const vendor = String(device.vendor).toUpperCase();

      if (vendor === 'HIKVISION') {
        testResult = await this.hikvisionAdapter.testConnection(device);
      } else if (vendor === 'ZKTECO') {
        testResult = await this.zktecoAdapter.testConnection(device);
      } else if (vendor === 'SUPREMA') {
        testResult = await this.supremaAdapter.testConnection(device);
      } else {
        testResult = await this.hikvisionAdapter.testConnection(device);
      }

      const status = testResult.success ? 'ONLINE' : 'OFFLINE';

      // If probing an existing registered device, update status in DB
      if (deviceId) {
        await this.deviceRepo.updateStatus(deviceId, status, new Date());
        if (testResult.serialNumber || testResult.firmwareVersion) {
          await this.deviceRepo.update(deviceId, {
            serialNumber: testResult.serialNumber,
            firmwareVersion: testResult.firmwareVersion,
          });
        }
      }

      return {
        success: testResult.success,
        latencyMs: testResult.latencyMs || 25,
        serialNumber: testResult.serialNumber,
        firmwareVersion: testResult.firmwareVersion,
        details: testResult.details,
        error: testResult.error,
        status,
      };
    } catch (err: unknown) {
      if (deviceId) {
        await this.deviceRepo.updateStatus(deviceId, 'OFFLINE', new Date());
      }
      const errorMsg =
        err instanceof Error ? err.message : 'Connection timeout or device unreachable';
      return {
        success: false,
        status: 'OFFLINE',
        error: errorMsg,
      };
    }
  }
}
