import {
  Injectable,
  Inject,
  Optional,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import {
  EntitlementsService,
  type EntitlementViolation,
} from '../entitlements/entitlements.service.js';
import { buildOverrideAuditEntry } from '../entitlements/override-audit.js';
import { AuditService } from '../audit/audit.service.js';
import { DatabaseClient } from '@attendance/database';
import { DeviceEmployeeMappingRepository } from '@attendance/database';
import { DeviceRepository } from '@attendance/database';
import { OrganizationRepository } from '@attendance/database';
import { type DeviceEmployeeMappingWithDevice } from '@attendance/database';
import { AppLogger } from '@attendance/logging';
import { LOGGER_TOKEN } from '../logging/logging.module.js';
import { CreateMappingApiDto } from './dto/create-mapping.dto.js';
import { UpdateMappingApiDto } from './dto/update-mapping.dto.js';
import { type TenantContext } from '../auth/auth.types.js';
import {
  ownsTenantRow,
  assertTenantOwnership,
  resolveWriteTenantId,
  activeTenantScope,
} from '../auth/tenant-scope.js';
import {
  type BulkMappingRowDto,
  type BulkDefaultsDto,
  type BulkValidateResult,
  type BulkImportResult,
  type ValidatedRow,
  type NormalizedRow,
  type RowIssue,
  type ImportRowResult,
} from './dto/bulk-mapping.dto.js';
import {
  type OrganizationEntity,
  type DeviceEntity,
  type DeviceEmployeeMappingWithDevice as _MappingRow,
} from '@attendance/database';

/** Pre-loaded lookup maps shared across all rows of one bulk operation. */
interface BulkContext {
  orgById: Map<number, OrganizationEntity>;
  orgByCode: Map<string, OrganizationEntity>;
  deviceById: Map<number, DeviceEntity>;
  deviceByOrgCode: Map<string, DeviceEntity>;
  deviceByCode: Map<string, DeviceEntity>;
  existingDeviceVendor: Set<string>;
  existingDeviceEmp: Set<string>;
}

@Injectable()
export class MappingsService {
  private readonly mappingRepo: DeviceEmployeeMappingRepository;
  private readonly deviceRepo: DeviceRepository;
  private readonly orgRepo: OrganizationRepository;

  constructor(
    @Inject(DatabaseClient) private readonly dbClient: DatabaseClient,
    @Inject(LOGGER_TOKEN) private readonly logger: AppLogger,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
    @Optional() @Inject(AuditService) private readonly audit?: AuditService,
  ) {
    this.mappingRepo = new DeviceEmployeeMappingRepository(this.dbClient);
    this.deviceRepo = new DeviceRepository(this.dbClient);
    this.orgRepo = new OrganizationRepository(this.dbClient);
  }

  public async findAll(
    orgIdOrCode?: string | number,
    tenant?: TenantContext,
  ): Promise<DeviceEmployeeMappingWithDevice[]> {
    let numericOrgId: number | undefined;
    if (orgIdOrCode) {
      if (typeof orgIdOrCode === 'number') {
        numericOrgId = orgIdOrCode;
      } else {
        const org = await this.orgRepo.findByCode(orgIdOrCode);
        if (org) numericOrgId = org.id;
      }
    }
    // Tenant isolation: confine to the caller's tenant IN SQL (the optional org
    // filter only narrows within it). Platform scope sees everything.
    if (!tenant || activeTenantScope(tenant).all) return this.mappingRepo.findAll(numericOrgId);
    const tenantId = activeTenantScope(tenant).tenantId;
    if (tenantId == null) return [];
    const rows = await this.mappingRepo.findAll(numericOrgId, tenantId);
    // Defence in depth: the SQL already scopes, this re-checks every row.
    return rows.filter((r) => ownsTenantRow(tenant, r.tenant_id));
  }

  public async findById(
    id: number,
    tenant?: TenantContext,
  ): Promise<DeviceEmployeeMappingWithDevice> {
    const mapping = await this.mappingRepo.findById(id);
    if (!mapping) {
      throw new NotFoundException(`Identity mapping with ID ${id} not found`);
    }
    if (tenant) {
      assertTenantOwnership(tenant, mapping.tenant_id, `Identity mapping with ID ${id} not found`);
    }
    return mapping;
  }

  /**
   * Resolve an organization reference (numeric id, numeric-string id, or org
   * CODE) to a concrete organization id, validating that it exists. Returns the
   * fallback when no reference is supplied.
   */
  private async resolveOrganizationId(
    organizationId: string | number | undefined,
    fallback: number,
    tenant?: TenantContext,
  ): Promise<number> {
    if (organizationId === undefined || organizationId === null || organizationId === '') {
      return fallback;
    }
    // A tenant-confined caller gets the SAME 404 for an unknown organization as
    // for another tenant's one, so organization ids can't be probed for
    // existence. Legacy / unconfined platform calls keep the descriptive 400.
    const confined = tenant != null && !activeTenantScope(tenant).all;
    const notFound = (msg: string) =>
      confined
        ? new NotFoundException('Target organization not found in your tenant')
        : new BadRequestException(msg);

    // Numeric id (number, or a string that is purely digits)
    const asNumber =
      typeof organizationId === 'number'
        ? organizationId
        : /^\d+$/.test(organizationId.trim())
          ? Number(organizationId.trim())
          : NaN;

    if (!Number.isNaN(asNumber)) {
      const org = await this.orgRepo.findById(asNumber);
      if (!org) throw notFound(`Organization ${asNumber} does not exist.`);
      return org.id;
    }

    // Otherwise treat it as an organization code
    const byCode = await this.orgRepo.findByCode(String(organizationId));
    if (!byCode) throw notFound(`Organization "${organizationId}" does not exist.`);
    return byCode.id;
  }

  /**
   * Error for a requested device code that doesn't resolve. A tenant-confined
   * caller gets the same 404 as for another tenant's device (no probing);
   * legacy / unconfined calls get a descriptive 400.
   */
  private unknownDevice(deviceCode: string, tenant?: TenantContext): Error {
    return tenant != null && !activeTenantScope(tenant).all
      ? new NotFoundException('Target device not found in your tenant')
      : new BadRequestException(`Unknown target terminal "${deviceCode}".`);
  }

  /** Rejects a mapping targeting a device outside the caller's tenant. */
  private async assertDeviceInTenant(
    deviceId: number | undefined,
    tenant?: TenantContext,
  ): Promise<void> {
    if (!deviceId || !tenant) return;
    const device = await this.deviceRepo.findById(deviceId);
    assertTenantOwnership(tenant, device?.tenant_id, 'Target device not found in your tenant');
  }

  public async create(
    dto: CreateMappingApiDto,
    tenant?: TenantContext,
  ): Promise<DeviceEmployeeMappingWithDevice> {
    // 1. Resolve organization. Workspace-confined callers default to their
    //    workspace org; any explicit org must belong to their tenant.
    const fallbackOrg = tenant && !activeTenantScope(tenant).all ? tenant.organizationId : 1;
    const orgId = await this.resolveOrganizationId(dto.organizationId, fallbackOrg, tenant);
    // Tenant isolation + stamping only in a tenant context; legacy calls unchanged.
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

    // Mapping writes need an active subscription (all plans — mapping is core).
    await this.enforceActive(tenant, 'mappings.create');

    // 2. Resolve target device
    let targetDeviceId = dto.deviceId;
    if (!targetDeviceId && dto.deviceCode) {
      const dev = await this.deviceRepo.findByOrgAndCode(orgId, dto.deviceCode);
      // An explicitly requested terminal that doesn't exist is an error — never
      // silently fall back to some other device in the organization.
      if (!dev) throw this.unknownDevice(dto.deviceCode, tenant);
      targetDeviceId = dev.id;
    }

    if (!targetDeviceId) {
      // Fallback: pick first active device in the organization if not explicitly provided
      const devices = await this.deviceRepo.listByOrg(orgId);
      if (devices.length > 0 && devices[0]) {
        targetDeviceId = devices[0].id;
      } else {
        throw new BadRequestException('No target device found for mapping');
      }
    }

    // A mapping may only target a device in the caller's tenant (an explicit
    // dto.deviceId bypasses the org-scoped resolution above, so check it here).
    await this.assertDeviceInTenant(targetDeviceId, tenant);

    // 3. Metadata packing
    const metadata: Record<string, unknown> = {};
    if (dto.employeeName) metadata['employeeName'] = dto.employeeName;
    if (dto.department) metadata['department'] = dto.department;
    if (dto.cardNo) metadata['cardNo'] = dto.cardNo;

    const mappingId = await this.mappingRepo.createOrUpdate({
      organizationId: orgId,
      tenantId: writeTenantId ?? undefined,
      deviceId: targetDeviceId,
      externalEmployeeId: dto.externalEmployeeId,
      vendorUserId: dto.vendorUserId,
      vendorEmployeeCode: dto.vendorEmployeeCode || dto.vendorUserId,
      status: dto.status || 'ACTIVE',
      metadata,
    });

    this.logger.info(
      {
        mappingId,
        externalEmployeeId: dto.externalEmployeeId,
        vendorUserId: dto.vendorUserId,
        deviceId: targetDeviceId,
      },
      'Created identity mapping',
    );

    return await this.findById(mappingId, tenant);
  }

  public async update(
    id: number,
    dto: UpdateMappingApiDto,
    tenant?: TenantContext,
  ): Promise<DeviceEmployeeMappingWithDevice> {
    const existing = await this.findById(id, tenant);
    await this.enforceActive(tenant, 'mappings.update');

    // Merge metadata
    const metadata: Record<string, unknown> = { ...(existing.metadata || {}) };
    if (dto.employeeName !== undefined) metadata['employeeName'] = dto.employeeName;
    if (dto.department !== undefined) metadata['department'] = dto.department;
    if (dto.cardNo !== undefined) metadata['cardNo'] = dto.cardNo;

    // Re-bind the organization when a new reference is supplied; otherwise keep
    // the mapping on its current organization.
    const newOrgId =
      dto.organizationId !== undefined && dto.organizationId !== ''
        ? await this.resolveOrganizationId(dto.organizationId, existing.organization_id, tenant)
        : undefined;
    // A re-bound organization must belong to the caller's tenant.
    if (newOrgId !== undefined && tenant) {
      const targetOrg = await this.orgRepo.findById(newOrgId);
      assertTenantOwnership(
        tenant,
        targetOrg?.tenant_id,
        'Target organization not found in your tenant',
      );
    }
    const effectiveOrgId = newOrgId ?? existing.organization_id;

    let targetDeviceId = dto.deviceId;
    if (!targetDeviceId && dto.deviceCode) {
      const dev = await this.deviceRepo.findByOrgAndCode(effectiveOrgId, dto.deviceCode);
      // Previously an unknown code was silently ignored (the edit "succeeded"
      // without re-binding the terminal). Reject it instead.
      if (!dev) throw this.unknownDevice(dto.deviceCode, tenant);
      targetDeviceId = dev.id;
    }
    // A re-bound device must belong to the caller's tenant.
    await this.assertDeviceInTenant(targetDeviceId, tenant);

    await this.mappingRepo.update(id, {
      externalEmployeeId: dto.externalEmployeeId,
      vendorUserId: dto.vendorUserId,
      vendorEmployeeCode: dto.vendorEmployeeCode,
      status: dto.status,
      deviceId: targetDeviceId,
      organizationId: newOrgId,
      metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
    });

    this.logger.info({ id }, 'Updated identity mapping');
    return await this.findById(id, tenant);
  }

  public async delete(id: number, tenant?: TenantContext): Promise<void> {
    await this.findById(id, tenant);
    await this.enforceActive(tenant, 'mappings.delete');
    await this.mappingRepo.delete(id);
    this.logger.info({ id }, 'Deleted identity mapping');
  }

  /**
   * Expired-subscription block for single mapping writes. Tenants get the 403;
   * a platform admin confined to a workspace is allowed and audited. Legacy
   * no-context calls, unconfined platform calls and grandfathered tenants (no
   * subscription) are unaffected. Bulk import is covered by FeatureGuard.
   */
  private async enforceActive(tenant: TenantContext | undefined, action: string): Promise<void> {
    if (!tenant) return;
    const active = activeTenantScope(tenant);
    if (active.all || active.tenantId == null) return;
    const violation: EntitlementViolation | null = await this.entitlements.activeViolation(
      active.tenantId,
    );
    if (!violation) return;
    if (tenant.scope !== 'PLATFORM') throw EntitlementsService.toForbidden(violation);
    this.audit?.record(
      buildOverrideAuditEntry({
        actor: { id: tenant.userId },
        tenantId: active.tenantId,
        resource: action,
        resourceType: 'limit',
        reason: violation.error,
        planCode: violation.planCode,
        details: violation.details,
      }),
    );
  }

  // ======================= Bulk import / validation =======================

  /**
   * Validate a batch of employee-mapping rows WITHOUT writing anything. Returns
   * every row normalized and classified as valid / warning / error, with
   * row-level issues and a summary, so the UI can preview and let the user fix
   * problems before importing.
   */
  public async validateBulk(
    rows: BulkMappingRowDto[],
    defaults?: BulkDefaultsDto,
    tenant?: TenantContext,
  ): Promise<BulkValidateResult> {
    const validated = await this.normalizeAndValidate(rows ?? [], defaults, tenant);

    const summary = {
      total: validated.length,
      valid: validated.filter((r) => r.level === 'valid').length,
      warnings: validated.filter((r) => r.level === 'warning').length,
      errors: validated.filter((r) => r.level === 'error').length,
      willCreate: validated.filter((r) => r.level !== 'error' && !r.willUpdate).length,
      willUpdate: validated.filter((r) => r.level !== 'error' && r.willUpdate).length,
    };

    return { summary, rows: validated };
  }

  /**
   * Import a batch of employee-mapping rows. Re-validates server-side (never
   * trusting the client), skips rows with hard errors, and upserts the rest via
   * the repository's idempotent create-or-update (so re-running the same import
   * does not create duplicates). Each row is isolated: one failure never aborts
   * the batch, and every outcome is reported.
   */
  public async importBulk(
    rows: BulkMappingRowDto[],
    defaults?: BulkDefaultsDto,
    tenant?: TenantContext,
  ): Promise<BulkImportResult> {
    const validated = await this.normalizeAndValidate(rows ?? [], defaults, tenant);
    const results: ImportRowResult[] = [];
    // Map org -> tenant so each upsert is stamped with the correct isolation
    // tenant_id (tenant callers always write into their own tenant).
    const orgTenant = new Map<number, number | null>();
    for (const o of await this.bulkOrgs(tenant)) orgTenant.set(o.id, o.tenant_id ?? null);

    for (const row of validated) {
      const n = row.normalized;
      if (row.level === 'error') {
        const firstError = row.issues.find((i) => i.level === 'error');
        results.push({
          rowId: row.rowId,
          externalEmployeeId: n.externalEmployeeId || '(missing)',
          status: 'skipped',
          message: firstError?.message ?? 'Row has validation errors',
        });
        continue;
      }

      try {
        const metadata: Record<string, unknown> = {};
        if (n.employeeName) metadata['employeeName'] = n.employeeName;
        if (n.organizationName) metadata['department'] = n.organizationName;
        if (n.cardNo) metadata['cardNo'] = n.cardNo;

        // Stamp the active tenant (workspace-confined caller → that workspace),
        // else the org's own tenant for an unconfined platform import.
        const writeTenantId = tenant
          ? resolveWriteTenantId(tenant, orgTenant.get(n.organizationId!) ?? null)
          : (orgTenant.get(n.organizationId!) ?? null);
        const mappingId = await this.mappingRepo.createOrUpdate({
          organizationId: n.organizationId!,
          tenantId: writeTenantId ?? undefined,
          deviceId: n.deviceId!,
          externalEmployeeId: n.externalEmployeeId,
          vendorUserId: n.vendorUserId,
          vendorEmployeeCode: n.vendorUserId,
          status: n.status,
          metadata,
        });

        results.push({
          rowId: row.rowId,
          externalEmployeeId: n.externalEmployeeId,
          status: row.willUpdate ? 'updated' : 'imported',
          message: row.willUpdate ? 'Updated existing mapping' : 'Imported',
          mappingId,
        });
      } catch (err) {
        results.push({
          rowId: row.rowId,
          externalEmployeeId: n.externalEmployeeId,
          status: 'failed',
          message: err instanceof Error ? err.message : 'Import failed',
        });
      }
    }

    const summary = {
      total: results.length,
      imported: results.filter((r) => r.status === 'imported').length,
      updated: results.filter((r) => r.status === 'updated').length,
      skipped: results.filter((r) => r.status === 'skipped').length,
      failed: results.filter((r) => r.status === 'failed').length,
    };

    this.logger.info({ summary }, 'Bulk mapping import completed');
    return { summary, results };
  }

  /** Build the shared lookup maps used to validate a whole batch in one pass. */
  /**
   * Organizations the caller may bulk-write into: its tenant's (queried by
   * tenant in SQL) inside a workspace, every organization when unconfined.
   */
  private async bulkOrgs(tenant?: TenantContext): Promise<OrganizationEntity[]> {
    const tenantId = this.bulkTenantId(tenant);
    if (tenantId === undefined) return this.orgRepo.list();
    return tenantId == null ? [] : this.orgRepo.listByTenant(tenantId);
  }

  /** undefined = unconfined (whole platform); null = confined but no tenant; else the tenant. */
  private bulkTenantId(tenant?: TenantContext): number | null | undefined {
    if (tenant == null) return undefined;
    const active = activeTenantScope(tenant);
    return active.all ? undefined : active.tenantId;
  }

  private async buildBulkContext(tenant?: TenantContext): Promise<BulkContext> {
    // Inside a workspace, load only that tenant's orgs, devices and mappings
    // (scoped in SQL) instead of the whole platform's tables.
    const tenantId = this.bulkTenantId(tenant);
    const [allOrgs, allDevices, allExisting] =
      tenantId === undefined
        ? await Promise.all([
            this.orgRepo.list(),
            this.deviceRepo.findAll(),
            this.mappingRepo.findAll(),
          ])
        : tenantId == null
          ? [[], [], []]
          : await Promise.all([
              this.orgRepo.listByTenant(tenantId),
              this.deviceRepo.listByTenant(tenantId),
              this.mappingRepo.findAll(undefined, tenantId),
            ]);

    // Tenant isolation: inside a workspace (a true tenant, or a platform admin
    // confined to a workspace host) validation/import runs only against that
    // tenant's orgs, devices and mappings, so a row referencing another tenant's
    // org/device simply fails to resolve (reported as an error) and no
    // cross-tenant write is possible. An unconfined platform admin sees everything.
    // The in-memory filter below re-checks the SQL scoping (defence in depth).
    const scoped = tenant != null && !activeTenantScope(tenant).all;
    const inTenant = (t: number | null | undefined): boolean => !scoped || ownsTenantRow(tenant, t);
    const orgs = allOrgs.filter((o) => inTenant(o.tenant_id));
    const devices = allDevices.filter((d) => inTenant(d.tenant_id));
    const existing = (allExisting as _MappingRow[]).filter((m) => inTenant(m.tenant_id));

    const orgById = new Map<number, OrganizationEntity>();
    const orgByCode = new Map<string, OrganizationEntity>();
    for (const o of orgs) {
      orgById.set(o.id, o);
      orgByCode.set(o.code.toLowerCase(), o);
    }

    const deviceById = new Map<number, DeviceEntity>();
    const deviceByOrgCode = new Map<string, DeviceEntity>();
    const deviceByCode = new Map<string, DeviceEntity>();
    for (const d of devices) {
      deviceById.set(d.id, d);
      deviceByOrgCode.set(`${d.organization_id}::${d.device_code.toLowerCase()}`, d);
      if (!deviceByCode.has(d.device_code.toLowerCase())) {
        deviceByCode.set(d.device_code.toLowerCase(), d);
      }
    }

    const existingDeviceVendor = new Set<string>();
    const existingDeviceEmp = new Set<string>();
    for (const m of existing as _MappingRow[]) {
      existingDeviceVendor.add(`${m.device_id}::${m.vendor_user_id}`);
      existingDeviceEmp.add(`${m.device_id}::${m.external_employee_id}`);
    }

    return {
      orgById,
      orgByCode,
      deviceById,
      deviceByOrgCode,
      deviceByCode,
      existingDeviceVendor,
      existingDeviceEmp,
    };
  }

  /** Normalize + validate every row against the shared context and each other. */
  private async normalizeAndValidate(
    rows: BulkMappingRowDto[],
    defaults?: BulkDefaultsDto,
    tenant?: TenantContext,
  ): Promise<ValidatedRow[]> {
    const ctx = await this.buildBulkContext(tenant);
    const seenDeviceVendor = new Map<string, number>(); // key -> first row index
    const seenDeviceEmp = new Map<string, number>();
    const out: ValidatedRow[] = [];

    rows.forEach((raw, index) => {
      const issues: RowIssue[] = [];
      const err = (field: string, message: string): void => {
        issues.push({ field, level: 'error', message });
      };
      const warn = (field: string, message: string): void => {
        issues.push({ field, level: 'warning', message });
      };

      const externalEmployeeId = str(raw.externalEmployeeId);
      const employeeName = str(raw.employeeName) || null;
      const vendorUserId = str(raw.vendorUserId);
      const cardNo = str(raw.cardNo) || null;

      // --- Status ---
      let status = (str(raw.status) || str(defaults?.status) || 'ACTIVE').toUpperCase();
      if (status !== 'ACTIVE' && status !== 'INACTIVE') {
        err('status', `Invalid status "${status}" (must be ACTIVE or INACTIVE).`);
        status = 'ACTIVE';
      }

      // --- Required identity fields ---
      if (!externalEmployeeId) err('externalEmployeeId', 'Employee ID is required.');
      if (!vendorUserId) err('vendorUserId', 'Biometric Vendor User ID is required.');

      // --- Organization resolution ---
      const orgRef = raw.organizationId ?? defaults?.organizationId;
      let org: OrganizationEntity | undefined;
      if (orgRef === undefined || orgRef === null || String(orgRef).trim() === '') {
        err('organizationId', 'Organization is required.');
      } else {
        const refStr = String(orgRef).trim();
        if (/^\d+$/.test(refStr)) {
          org = ctx.orgById.get(Number(refStr));
          if (!org) err('organizationId', `Unknown organization id "${refStr}".`);
        } else {
          org = ctx.orgByCode.get(refStr.toLowerCase());
          if (!org) err('organizationId', `Unknown organization "${refStr}".`);
        }
      }

      // --- Device / target terminal resolution ---
      let device: DeviceEntity | undefined;
      const deviceIdRef =
        raw.deviceId !== undefined && raw.deviceId !== null
          ? Number(raw.deviceId)
          : defaults?.deviceId !== undefined && defaults?.deviceId !== null
            ? Number(defaults.deviceId)
            : undefined;
      const deviceCodeRef = str(raw.deviceCode);

      if (deviceIdRef !== undefined && !Number.isNaN(deviceIdRef)) {
        device = ctx.deviceById.get(deviceIdRef);
        if (!device) err('deviceId', `Unknown target terminal id "${deviceIdRef}".`);
      } else if (deviceCodeRef) {
        // Prefer a device matching the resolved org, else fall back to any match.
        device =
          (org
            ? ctx.deviceByOrgCode.get(`${org.id}::${deviceCodeRef.toLowerCase()}`)
            : undefined) ?? ctx.deviceByCode.get(deviceCodeRef.toLowerCase());
        if (!device) err('deviceCode', `Unknown target terminal "${deviceCodeRef}".`);
      } else {
        err('deviceId', 'Target terminal is required.');
      }

      // --- Cross-row and cross-system duplicate detection ---
      let willUpdate = false;
      if (device && vendorUserId) {
        const key = `${device.id}::${vendorUserId}`;
        const firstIdx = seenDeviceVendor.get(key);
        if (firstIdx !== undefined) {
          err(
            'vendorUserId',
            `Duplicate: Vendor User ID "${vendorUserId}" is used on this terminal by row ${firstIdx + 1} in this file.`,
          );
        } else {
          seenDeviceVendor.set(key, index);
        }
        if (ctx.existingDeviceVendor.has(key)) willUpdate = true;
      }
      if (device && externalEmployeeId) {
        const key = `${device.id}::${externalEmployeeId}`;
        const firstIdx = seenDeviceEmp.get(key);
        if (firstIdx !== undefined) {
          err(
            'externalEmployeeId',
            `Duplicate: Employee "${externalEmployeeId}" is already mapped to this terminal by row ${firstIdx + 1} in this file.`,
          );
        } else {
          seenDeviceEmp.set(key, index);
        }
        if (ctx.existingDeviceEmp.has(key)) willUpdate = true;
      }
      if (willUpdate) {
        warn(
          'externalEmployeeId',
          'A mapping for this employee/terminal already exists — it will be updated.',
        );
      }

      const normalized: NormalizedRow = {
        rowId: raw.rowId,
        externalEmployeeId,
        employeeName,
        organizationId: org?.id ?? null,
        organizationCode: org?.code ?? null,
        organizationName: org?.name ?? null,
        vendorUserId,
        cardNo,
        deviceId: device?.id ?? null,
        deviceCode: device?.device_code ?? null,
        deviceName: device?.name ?? null,
        status,
      };

      const hasError = issues.some((i) => i.level === 'error');
      const hasWarning = issues.some((i) => i.level === 'warning');
      const level: ValidatedRow['level'] = hasError ? 'error' : hasWarning ? 'warning' : 'valid';

      out.push({ rowId: raw.rowId, level, willUpdate, normalized, issues });
    });

    return out;
  }
}

/** Trim a possibly-undefined scalar to a string ('' when absent). */
function str(v: unknown): string {
  if (v === undefined || v === null) return '';
  return String(v).trim();
}
