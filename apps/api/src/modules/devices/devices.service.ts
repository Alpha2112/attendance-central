import {
  Injectable,
  Inject,
  Optional,
  NotFoundException,
  BadRequestException,
  OnApplicationBootstrap,
} from '@nestjs/common';
import {
  DatabaseClient,
  DeviceRepository,
  OrganizationRepository,
  runInTransaction,
  bindToConnection,
  type DeviceEntity,
} from '@attendance/database';
import { AppLogger } from '@attendance/logging';
import { HikvisionDeviceAdapter } from '@attendance/adapter-hikvision';
import { ZKTecoDeviceAdapter } from '@attendance/adapter-zkteco';
import { AnvizDeviceAdapter } from '@attendance/adapter-anviz';
import { SupremaDeviceAdapter } from '@attendance/adapter-suprema';
import { type DeviceModel, DeviceStatus, checkTerminalZone } from '@attendance/contracts';
import { CreateDeviceApiDto } from './dto/create-device.dto.js';
import { UpdateDeviceApiDto } from './dto/update-device.dto.js';
import { generatePushToken, PUSH_PATH_PREFIX, pushBaseUrls } from './device-push-token.js';
import {
  countUndecryptable,
  openDeviceMetadata,
  sealDeviceMetadata,
} from './device-credentials.js';
import { collectionModeForVendor } from './device-collection-mode.js';
import { type TenantContext } from '../auth/auth.types.js';
import {
  assertTenantOwnership,
  resolveWriteTenantId,
  activeTenantScope,
} from '../auth/tenant-scope.js';
import {
  EntitlementsService,
  type EntitlementViolation,
} from '../entitlements/entitlements.service.js';
import { buildOverrideAuditEntry } from '../entitlements/override-audit.js';
import { AuditService } from '../audit/audit.service.js';

import { LOGGER_TOKEN } from '../logging/logging.module.js';

/** Device statuses a tenant may still set on an EXPIRED subscription (halting only). */
const HALT_STATUSES = new Set(['STOPPED']);

/**
 * Whose plan governs a device write, and whether the caller is a platform admin
 * acting inside that tenant's workspace (allowed past the plan, but audited).
 */
interface PlanContext {
  tenantId: number;
  override: boolean;
  actorId: number;
}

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
export class DevicesService implements OnApplicationBootstrap {
  private readonly deviceRepo: DeviceRepository;
  private readonly orgRepo: OrganizationRepository;
  private readonly hikvisionAdapter: HikvisionDeviceAdapter;
  private readonly zktecoAdapter: ZKTecoDeviceAdapter;
  private readonly supremaAdapter: SupremaDeviceAdapter;
  private readonly anvizAdapter: AnvizDeviceAdapter;

  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(LOGGER_TOKEN) private readonly logger: AppLogger,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
    @Optional() @Inject(AuditService) private readonly audit?: AuditService,
  ) {
    this.deviceRepo = new DeviceRepository(this.db);
    this.orgRepo = new OrganizationRepository(this.db);
    this.hikvisionAdapter = new HikvisionDeviceAdapter(this.logger);
    this.zktecoAdapter = new ZKTecoDeviceAdapter(this.logger);
    this.supremaAdapter = new SupremaDeviceAdapter(this.logger);
    this.anvizAdapter = new AnvizDeviceAdapter(this.logger);
  }

  /**
   * Boot self-check: warn (never block) when stored terminal passwords can't be
   * decrypted with the current DEVICE_CREDENTIALS_KEY — usually a changed key.
   * Those terminals are skipped by sync until their password is re-entered.
   */
  public async onApplicationBootstrap(): Promise<void> {
    try {
      const n = await this.checkCredentialKey();
      if (n > 0) {
        this.logger.warn(
          { undecryptable: n },
          `${n} terminal password(s) cannot be decrypted with the current DEVICE_CREDENTIALS_KEY — was the key changed? Re-enter those passwords or restore the key.`,
        );
      }
    } catch {
      // A failing self-check must never stop the API.
    }
  }

  /**
   * Creates (or rotates) a terminal's push URL token. The plain token is
   * returned ONCE; only its hash is stored, and rotating invalidates the old
   * URL immediately. Hikvision only (the only push receiver). Blocked on an
   * expired subscription like other device edits (platform override audited).
   */
  public async createPushToken(
    id: number,
    tenant?: TenantContext,
  ): Promise<{ token: string; path: string; baseUrls: string[]; createdAt: string }> {
    const device = await this.findById(id, tenant);
    const vendor = String(device.vendor).toUpperCase();
    if (vendor !== 'HIKVISION' && vendor !== 'ZKTECO') {
      throw new BadRequestException('Push is only available for Hikvision and ZKTeco terminals.');
    }
    if (vendor === 'ZKTECO') await this.assertZktecoPushSerial(device);
    const ctx = this.planContext(tenant, device.tenant_id ?? null);
    if (ctx) {
      this.enforce(
        await this.entitlements.activeViolation(ctx.tenantId),
        ctx,
        'devices.push_token',
      );
    }
    const { token, hash } = generatePushToken();
    await this.db.query(
      'UPDATE devices SET push_token_hash = ?, push_token_created_at = NOW(6) WHERE id = ?',
      [hash, id],
    );
    return {
      // ZKTeco firmware calls the fixed /iclock paths and names itself by serial
      // number, so its "URL" is just this server's address — no token in it.
      token: vendor === 'ZKTECO' ? '' : token,
      path: vendor === 'ZKTECO' ? '/iclock/cdata' : PUSH_PATH_PREFIX + token,
      // Where a terminal can reach this API (configured, else LAN suggestions).
      baseUrls: pushBaseUrls(),
      createdAt: new Date().toISOString(),
    };
  }

  /**
   * A ZKTeco terminal in ADMS mode names itself only by its serial number, so
   * push needs a serial that identifies exactly one push-enabled terminal. The
   * refusal is deliberately generic: it never reveals whether (or where) another
   * workspace uses that serial.
   */
  private async assertZktecoPushSerial(device: DeviceEntity): Promise<void> {
    const serial = String(device.serial_number ?? '').trim();
    if (!/^[A-Za-z0-9_-]{3,64}$/.test(serial)) {
      throw new BadRequestException(
        "Enter the terminal's serial number first (on the terminal: Menu → System Info → Device Info). ZKTeco push identifies the terminal by it.",
      );
    }
    const rows = await this.db.query<DeviceEntity[]>(
      `SELECT id FROM devices
        WHERE serial_number = ? AND UPPER(vendor) = 'ZKTECO'
          AND push_token_hash IS NOT NULL AND id <> ?
        LIMIT 1`,
      [serial, device.id],
    );
    if (Array.isArray(rows) && rows.length > 0) {
      throw new BadRequestException(
        "Push can't be turned on for this serial number. Check that it matches the terminal exactly.",
      );
    }
  }

  /** Revokes a terminal's push URL (allowed even on an expired plan — it removes access). */
  public async revokePushToken(id: number, tenant?: TenantContext): Promise<{ success: boolean }> {
    await this.findById(id, tenant);
    await this.db.query(
      'UPDATE devices SET push_token_hash = NULL, push_token_created_at = NULL WHERE id = ?',
      [id],
    );
    return { success: true };
  }

  /** How many stored terminal passwords the current key cannot decrypt. */
  public async checkCredentialKey(): Promise<number> {
    const rows = await this.db.query<DeviceEntity[]>(
      `SELECT metadata FROM devices WHERE JSON_EXTRACT(metadata, '$.password') IS NOT NULL`,
    );
    return countUndecryptable(rows.map((r) => r.metadata));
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

    const defaultProtocol =
      vendorUpper === 'HIKVISION' ? 'ISAPI' : vendorUpper === 'SUPREMA' ? 'GSDK' : 'STANDALONE_SDK';
    const defaultPort = vendorUpper === 'HIKVISION' ? 80 : vendorUpper === 'SUPREMA' ? 51211 : 4370;

    const insert = (repo: DeviceRepository = this.deviceRepo) =>
      repo.create({
        organizationId: orgId,
        tenantId: writeTenantId ?? undefined,
        deviceCode: dto.deviceCode,
        name: dto.name,
        vendor: vendorUpper,
        model: dto.model,
        protocol: dto.protocol || defaultProtocol,
        // System-decided from the vendor; a client-supplied mode is ignored.
        connectionMode: collectionModeForVendor(vendorUpper),
        host: dto.host,
        port: dto.port || defaultPort,
        timezone: dto.timezone || 'UTC',
        serialNumber: dto.serialNumber || undefined,
        status: dto.status || 'ONLINE',
        // Terminal password encrypted at rest (device-credentials.ts).
        metadata: sealDeviceMetadata(metadata),
      });

    // Subscription enforcement: a NEW device must respect the governing tenant's
    // device count, vendor allow-list and device-model cap, and an active
    // subscription. The count→check→insert runs under a per-tenant row lock
    // (SELECT … FOR UPDATE on tenants) so two parallel registrations can't both
    // pass the check and overshoot the cap. Grandfathered (no subscription) and
    // unconfined platform/legacy calls skip it.
    // The lock, the checks and the insert ALL run on the transaction's one
    // connection (`tx`), so a request never holds the lock while waiting for a
    // second pool connection — many concurrent registrations can't starve the
    // pool. The insert also commits atomically with the lock release.
    const ctx = this.planContext(tenant, writeTenantId);
    try {
      const newId = ctx
        ? await runInTransaction(this.db, async (conn) => {
            const tx = bindToConnection(conn);
            await tx.query('SELECT id FROM tenants WHERE id = ? FOR UPDATE', [ctx.tenantId]);
            const addV = await this.entitlements.deviceAddViolation(ctx.tenantId, tx);
            this.enforce(addV, ctx, 'devices.create');
            const modelV = await this.entitlements.deviceModelViolation(
              ctx.tenantId,
              vendorUpper,
              dto.model,
              undefined,
              tx,
            );
            // An expired subscription surfaces from both checks; audit it once.
            if (!addV || modelV?.error !== addV.error) this.enforce(modelV, ctx, 'devices.create');
            return insert(new DeviceRepository(tx));
          })
        : await insert();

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

    // Subscription enforcement on edits. On an expired subscription only halting
    // the device (status → STOPPED, nothing else) is allowed. Changing the vendor
    // or model re-runs the allow-list + model-cap check (this device excluded from
    // the count) — otherwise registering an allowed model and editing it would
    // bypass the plan. Existing devices over a downgraded cap keep working.
    const ctx = this.planContext(tenant, existing.tenant_id ?? null);
    if (ctx && !DevicesService.isHaltOnly(dto)) {
      const currentVendor = (existing.vendor || '').toUpperCase();
      const nextVendor = dto.vendor !== undefined ? dto.vendor.toUpperCase() : currentVendor;
      const nextModel = dto.model !== undefined ? dto.model : existing.model;
      const modelChanged =
        nextVendor !== currentVendor || (nextModel ?? '') !== (existing.model ?? '');
      const violation = modelChanged
        ? await this.entitlements.deviceModelViolation(ctx.tenantId, nextVendor, nextModel, id)
        : await this.entitlements.activeViolation(ctx.tenantId);
      this.enforce(violation, ctx, 'devices.update');
    }

    // A push-enabled ZKTeco terminal is found by its serial number: a new serial
    // must still identify exactly one push-enabled terminal.
    if (
      dto.serialNumber !== undefined &&
      (dto.serialNumber || null) !== (existing.serial_number || null) &&
      String(dto.vendor ?? existing.vendor).toUpperCase() === 'ZKTECO' &&
      typeof existing.push_token_hash === 'string' &&
      existing.push_token_hash !== ''
    ) {
      await this.assertZktecoPushSerial({ ...existing, serial_number: dto.serialNumber });
    }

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
      timezone: dto.timezone || undefined,
      // '' clears it; undefined leaves it unchanged.
      serialNumber: dto.serialNumber !== undefined ? dto.serialNumber || null : undefined,
      // Follows the vendor (only re-derived when the vendor changes).
      connectionMode: dto.vendor ? collectionModeForVendor(dto.vendor) : undefined,
      status: dto.status,
      // Encrypts a new password; also seals a legacy plaintext one on any update.
      metadata: Object.keys(metadata).length > 0 ? sealDeviceMetadata(metadata) : undefined,
    });

    return this.findById(id);
  }

  public async delete(id: number, tenant?: TenantContext): Promise<void> {
    const existing = await this.findById(id, tenant);
    const ctx = this.planContext(tenant, existing.tenant_id ?? null);
    if (ctx) {
      this.enforce(await this.entitlements.activeViolation(ctx.tenantId), ctx, 'devices.delete');
    }
    await this.deviceRepo.delete(id);
  }

  /**
   * Whose plan governs a device write. Null (no enforcement) for legacy
   * no-context calls and an unconfined platform view. A platform admin confined
   * to a tenant workspace is enforced as an audited override, never blocked.
   */
  private planContext(
    tenant: TenantContext | undefined,
    deviceTenantId: number | null,
  ): PlanContext | null {
    if (!tenant) return null;
    const active = activeTenantScope(tenant);
    if (active.all) return null;
    const tenantId = deviceTenantId ?? active.tenantId;
    if (tenantId == null) return null;
    return { tenantId, override: tenant.scope === 'PLATFORM', actorId: tenant.userId };
  }

  /** Tenants get the 403; a platform-admin override is allowed and audited. */
  private enforce(violation: EntitlementViolation | null, ctx: PlanContext, action: string): void {
    if (!violation) return;
    if (!ctx.override) throw EntitlementsService.toForbidden(violation);
    this.audit?.record(
      buildOverrideAuditEntry({
        actor: { id: ctx.actorId },
        tenantId: ctx.tenantId,
        resource: action,
        resourceType: 'limit',
        reason: violation.error,
        planCode: violation.planCode,
        details: violation.details,
      }),
    );
  }

  /** True when the update only halts the device (allowed on an expired plan). */
  private static isHaltOnly(dto: UpdateDeviceApiDto): boolean {
    const fields = Object.entries(dto).filter(([, v]) => v !== undefined);
    return (
      fields.length === 1 &&
      fields[0]![0] === 'status' &&
      HALT_STATUSES.has(String(fields[0]![1]).toUpperCase())
    );
  }

  /**
   * Runs a live probe test against a registered device or dynamic parameters.
   */
  /**
   * Probe a registered terminal with EDITED settings, filling a blank password
   * (and any omitted field) from what is stored. Uses the dynamic probe path, so
   * the device's stored status is not changed by a what-if test.
   */
  public async probeEditedSettings(
    id: number,
    dto: CreateDeviceApiDto,
    tenant?: TenantContext,
  ): Promise<DeviceProbeResult> {
    const existing = await this.findById(id, tenant);
    const stored = openDeviceMetadata(existing.metadata as Record<string, unknown> | null);
    const pick = <T>(v: T | undefined | null | '', fallback: T): T =>
      v === undefined || v === null || v === '' ? fallback : v;
    return this.probeDevice({
      ...dto,
      deviceCode: pick(dto.deviceCode, existing.device_code),
      name: pick(dto.name, existing.name),
      vendor: pick(dto.vendor, existing.vendor),
      host: pick(dto.host, existing.host ?? ''),
      port: pick(dto.port, existing.port ?? undefined),
      timezone: pick(dto.timezone, existing.timezone ?? undefined),
      username: pick(dto.username, (stored['username'] as string | undefined) ?? undefined),
      password: pick(dto.password, (stored['password'] as string | undefined) ?? undefined),
      useHttps:
        dto.useHttps !== undefined ? dto.useHttps : (stored['useHttps'] as boolean | undefined),
    } as CreateDeviceApiDto);
  }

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
        // Decrypted in memory only, to talk to the terminal.
        metadata: openDeviceMetadata(entity.metadata as Record<string, unknown> | null),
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
        connectionMode: 'HYBRID', // probe only; mode is irrelevant to a connection test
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
      } else if (vendor === 'ANVIZ') {
        // A real TCP reach test — never Hikvision ISAPI against an Anviz terminal.
        testResult = await this.anvizAdapter.testConnection(device);
        // Anviz records carry only the terminal's local time: check the zone
        // the punches will be read in against the terminal clock just read.
        const wall = testResult.details?.['terminalTime'];
        if (testResult.success && typeof wall === 'string') {
          const check = checkTerminalZone(wall, device.timezone);
          if (check) testResult.details = { ...testResult.details, timezoneCheck: check };
        }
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
