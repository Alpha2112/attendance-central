/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  Injectable,
  Inject,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import crypto from 'node:crypto';
import { DatabaseClient, runInTransaction, bindToConnection } from '@attendance/database';
import type { AppLogger } from '@attendance/logging';
import { LOGGER_TOKEN } from '../logging/logging.module.js';
import { AuditService } from '../audit/audit.service.js';
import { type AuthUser } from '../auth/auth.types.js';
import { toTenantContext } from '../auth/decorators.js';
import { resolveWriteTenantId, ownsTenantRow } from '../auth/tenant-scope.js';
import { isPurchasablePlan } from '../plans/plans.service.js';
import { assertTenantCanSelfServe, selfServiceActivationSql } from './tenant-activation.js';
import { PaymentProviderRegistry } from './providers/payment-provider.js';

export interface InitiatePaymentDto {
  planId?: number;
  billingCycle?: 'MONTHLY' | 'ANNUAL';
  provider?: string;
}

@Injectable()
export class PaymentsService {
  private readonly registry = new PaymentProviderRegistry();

  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(LOGGER_TOKEN) private readonly logger: AppLogger,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  public listProviders() {
    return this.registry.list();
  }

  private addMonths(from: Date, months: number): Date {
    const d = new Date(from);
    d.setMonth(d.getMonth() + months);
    return d;
  }

  /** Start a checkout for the caller's tenant. Returns the (simulated) checkout URL. */
  public async initiate(
    user: AuthUser,
    dto: InitiatePaymentDto,
    origin?: string,
  ): Promise<Record<string, unknown>> {
    // Charge the ACTIVE tenant: a platform admin on a tenant workspace host pays
    // for THAT workspace; a true tenant and an unconfined platform admin pay their own.
    const tenantId = resolveWriteTenantId(toTenantContext(user), user.tenantId);
    if (tenantId == null)
      throw new BadRequestException('No tenant is associated with your account.');
    if (!dto.planId) throw new BadRequestException('A plan is required.');
    await assertTenantCanSelfServe(this.db, tenantId);

    const planRows = (await this.db.query('SELECT * FROM plans WHERE id = ? LIMIT 1', [
      dto.planId,
    ])) as any[];
    const plan = planRows[0];
    // Self-service checkout only for public, active plans (same 404 as a missing
    // plan, so hidden plans aren't discoverable). Others are platform-assigned.
    if (!plan || !isPurchasablePlan(plan)) {
      throw new NotFoundException(`Plan ${dto.planId} not found`);
    }

    const cycle = dto.billingCycle === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY';
    const amount = Number(cycle === 'ANNUAL' ? plan.price_annual : plan.price_monthly);
    const currency = plan.currency || 'ETB';
    const provider = this.registry.get(dto.provider);
    const txRef = `TX-${Date.now()}-${crypto.randomBytes(5).toString('hex')}`;

    const tenantRows = (await this.db.query('SELECT name FROM tenants WHERE id = ? LIMIT 1', [
      tenantId,
    ])) as any[];
    // The simulated checkout + return pages must live on the SAME origin the user
    // is on (their workspace host), so the session cookie travels with them.
    // Prefer the browser's origin (forwarded by the dashboard proxy); fall back to
    // APP_BASE_URL for legacy/localhost or non-proxied callers.
    const appBase = (origin || process.env['APP_BASE_URL'] || 'http://localhost:3001').replace(
      /\/+$/,
      '',
    );
    const init = await provider.initialize({
      txRef,
      amount,
      currency,
      email: user.email,
      tenantName: tenantRows[0]?.name ?? 'Tenant',
      returnUrl: `${appBase}/payment/callback?txRef=${txRef}`,
      callbackUrl: `${(process.env['API_PUBLIC_URL'] || '').replace(/\/+$/, '')}/api/v1/payments/webhook/${provider.code.toLowerCase()}`,
    });

    await this.db.query(
      `INSERT INTO payments (tenant_id, plan_id, provider, tx_ref, amount, currency, billing_cycle, status, simulated, checkout_url, provider_ref, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)`,
      [
        tenantId,
        dto.planId,
        provider.code,
        txRef,
        amount,
        currency,
        cycle,
        init.simulated ? 1 : 0,
        init.checkoutUrl,
        init.providerRef ?? null,
        user.id,
      ],
    );
    this.audit.record({
      tenantId,
      actorType: 'USER',
      actorId: String(user.id),
      actorName: user.fullName,
      action: 'PAYMENT_INITIATED',
      module: 'Billing',
      description: `Initiated ${provider.label} payment for plan "${plan.code}" (${currency} ${amount}, ${cycle}).`,
      resourceType: 'payment',
      resourceId: txRef,
      status: 'SUCCESS',
    });

    return {
      txRef,
      checkoutUrl: init.checkoutUrl,
      simulated: init.simulated,
      provider: provider.code,
      amount,
      currency,
      planCode: plan.code,
    };
  }

  private async paymentByRef(txRef: string): Promise<any> {
    const rows = (await this.db.query('SELECT * FROM payments WHERE tx_ref = ? LIMIT 1', [
      txRef,
    ])) as any[];
    if (!rows[0]) throw new NotFoundException('Payment not found');
    return rows[0];
  }

  /** Payment status for the caller (must own the payment's tenant, unless platform). */
  public async status(user: AuthUser, txRef: string): Promise<Record<string, unknown>> {
    const p = await this.paymentByRef(txRef);
    // Ownership: confines a true tenant AND a workspace-confined platform admin;
    // only an unconfined platform admin may read any tenant's payment.
    if (!ownsTenantRow(toTenantContext(user), Number(p.tenant_id))) {
      throw new NotFoundException('Payment not found');
    }
    return {
      txRef: p.tx_ref,
      status: p.status,
      amount: Number(p.amount),
      currency: p.currency,
      provider: p.provider,
      simulated: Number(p.simulated) === 1,
      planId: p.plan_id,
    };
  }

  /**
   * Completes a SIMULATED payment (success or failure). Only valid while the
   * gateway is mocked; real providers are driven by verify/webhook instead.
   */
  public async confirmSimulated(
    user: AuthUser,
    txRef: string,
    outcome: 'success' | 'fail',
  ): Promise<Record<string, unknown>> {
    const p = await this.paymentByRef(txRef);
    if (!ownsTenantRow(toTenantContext(user), Number(p.tenant_id))) {
      throw new NotFoundException('Payment not found');
    }
    if (Number(p.simulated) !== 1) {
      throw new ForbiddenException('This payment uses a live gateway and cannot be simulated.');
    }
    // Only a PENDING checkout can be completed. A SUCCESS one is an idempotent
    // no-op; a FAILED/expired one can never be flipped to paid afterwards.
    if (p.status === 'SUCCESS') return { txRef, status: 'SUCCESS' };
    if (p.status !== 'PENDING') {
      throw new BadRequestException(
        `This payment is ${String(p.status).toLowerCase()} and can no longer be completed. Start a new checkout.`,
      );
    }
    if (outcome === 'fail') {
      await this.db.query(
        "UPDATE payments SET status = 'FAILED' WHERE id = ? AND status = 'PENDING'",
        [p.id],
      );
      return { txRef, status: 'FAILED' };
    }
    await this.fulfill(p, user.id);
    return { txRef, status: 'SUCCESS' };
  }

  /**
   * Idempotent, ATOMIC fulfilment: payment PENDING→SUCCESS, subscription, tenant
   * verification and invoice commit together or not at all (a crash midway used
   * to leave a paid payment with no plan, and the idempotency guard then made it
   * unrecoverable). Only a PENDING payment is fulfilled; a suspended/archived
   * workspace is refused and the whole transaction rolls back.
   */
  private async fulfill(payment: any, actorUserId?: number): Promise<void> {
    const tenantId = Number(payment.tenant_id);
    const planId = payment.plan_id ? Number(payment.plan_id) : null;
    const cycle = payment.billing_cycle === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY';
    const now = new Date();
    const periodEnd = this.addMonths(now, cycle === 'ANNUAL' ? 12 : 1);

    const number = await runInTransaction(this.db, async (conn) => {
      const tx = bindToConnection(conn);
      const res = (await tx.query(
        "UPDATE payments SET status = 'SUCCESS', verified_at = NOW(6) WHERE id = ? AND status = 'PENDING'",
        [payment.id],
      )) as any;
      if (!res?.affectedRows) return null; // already fulfilled (or not pending) — idempotent

      // Locked read: a concurrent platform suspension can't slip past the check.
      await assertTenantCanSelfServe(tx, tenantId, true);

      if (planId) {
        await tx.query(
          `INSERT INTO subscriptions (tenant_id, plan_id, status, billing_cycle, current_period_start, current_period_end)
           VALUES (?, ?, 'ACTIVE', ?, ?, ?)
           ON DUPLICATE KEY UPDATE plan_id = VALUES(plan_id), status = 'ACTIVE', billing_cycle = VALUES(billing_cycle),
             current_period_start = VALUES(current_period_start), current_period_end = VALUES(current_period_end),
             grace_until = NULL, canceled_at = NULL`,
          [tenantId, planId, cycle, now, periodEnd],
        );
      }

      // Verify (PENDING → ACTIVE only; never lifts a platform suspension).
      await tx.query(selfServiceActivationSql('PAYMENT'), [tenantId]);

      const planRows = planId
        ? ((await tx.query('SELECT code FROM plans WHERE id = ? LIMIT 1', [planId])) as any[])
        : [];
      const invoiceNo = `INV-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}-${crypto
        .randomBytes(4)
        .toString('hex')
        .toUpperCase()}`;
      await tx.query(
        `INSERT INTO invoices (tenant_id, payment_id, number, plan_code, amount, currency, billing_cycle, status, period_start, period_end, paid_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'PAID', ?, ?, NOW(6))`,
        [
          tenantId,
          payment.id,
          invoiceNo,
          planRows[0]?.code ?? null,
          Number(payment.amount),
          payment.currency,
          cycle,
          now,
          periodEnd,
        ],
      );
      return invoiceNo;
    });
    if (!number) return;

    this.audit.record({
      tenantId,
      actorType: actorUserId ? 'USER' : 'SYSTEM',
      actorId: actorUserId ? String(actorUserId) : 'system',
      action: 'PAYMENT_SUCCEEDED',
      module: 'Billing',
      description: `Payment ${payment.tx_ref} succeeded; plan applied, invoice ${number} issued.`,
      resourceType: 'payment',
      resourceId: payment.tx_ref,
      status: 'SUCCESS',
    });
    this.logger.info({ txRef: payment.tx_ref, tenantId }, 'Payment fulfilled');
  }

  /** The caller's own billing history (payments + invoices). */
  public async myHistory(user: AuthUser): Promise<Record<string, unknown>> {
    // The ACTIVE tenant's history (workspace host wins for a confined platform admin).
    const tenantId = resolveWriteTenantId(toTenantContext(user), user.tenantId);
    if (tenantId == null) return { payments: [], invoices: [] };
    return this.historyForTenant(tenantId);
  }

  public async tenantHistory(user: AuthUser, tenantId: number): Promise<Record<string, unknown>> {
    // Platform-administration endpoint: explicit cross-tenant oversight by tenant
    // id, authorized by PLATFORM scope (not workspace-confined — that is what lets
    // Tenant Management read any tenant's billing from the admin console).
    if (user.scope !== 'PLATFORM') throw new ForbiddenException('Platform administrators only.');
    return this.historyForTenant(tenantId);
  }

  private async historyForTenant(tenantId: number): Promise<Record<string, unknown>> {
    const [payments, invoices] = await Promise.all([
      this.db.query(
        `SELECT tx_ref, provider, amount, currency, billing_cycle, status, simulated, created_at
         FROM payments WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100`,
        [tenantId],
      ),
      this.db.query(
        `SELECT number, plan_code, amount, currency, billing_cycle, status, period_start, period_end, paid_at
         FROM invoices WHERE tenant_id = ? ORDER BY issued_at DESC LIMIT 100`,
        [tenantId],
      ),
    ]);
    return { payments, invoices };
  }

  /** Real-gateway webhook entry point (no-op while simulated). */
  public async handleWebhook(
    providerCode: string,
    headers: Record<string, string | undefined>,
    rawBody: string,
  ): Promise<{ ok: boolean }> {
    const provider = this.registry.get(providerCode);
    if (!provider.configured) return { ok: true }; // nothing to do while simulated
    if (!provider.verifyWebhook(headers, rawBody)) {
      throw new ForbiddenException('Invalid webhook signature.');
    }
    // TODO(real gateway): parse tx_ref from the payload, call provider.verify,
    // and on SUCCESS call fulfill(payment). Left for when credentials are added.
    return { ok: true };
  }
}
