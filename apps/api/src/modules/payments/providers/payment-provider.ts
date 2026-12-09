/**
 * Payment provider abstraction (SaaS Phase 5).
 *
 * The real Chapa / Telebirr gateway calls are deferred until credentials are
 * available; for now every provider uses a SIMULATED checkout (a page in the
 * dashboard where the payment can be completed or failed by hand). The shape is
 * production-ready: when keys arrive, only `initialize` / `verify` / `verifyWebhook`
 * need real bodies — nothing else changes.
 */

export interface PaymentInitParams {
  txRef: string;
  amount: number;
  currency: string;
  email: string;
  tenantName: string;
  /** Frontend page the customer returns to after checkout. */
  returnUrl: string;
  /** Server webhook the provider should notify (real providers). */
  callbackUrl: string;
}

export interface PaymentInitResult {
  checkoutUrl: string;
  providerRef?: string;
  /** true when this is the simulated checkout rather than a real gateway. */
  simulated: boolean;
}

export type ProviderPaymentStatus = 'SUCCESS' | 'PENDING' | 'FAILED';

export interface PaymentVerifyResult {
  status: ProviderPaymentStatus;
  amount?: number;
  raw?: unknown;
}

export interface PaymentProvider {
  readonly code: string; // MOCK | CHAPA | TELEBIRR
  readonly label: string;
  /** true once real API credentials are configured via env. */
  readonly configured: boolean;
  initialize(p: PaymentInitParams): Promise<PaymentInitResult>;
  verify(txRef: string): Promise<PaymentVerifyResult>;
  verifyWebhook(headers: Record<string, string | undefined>, rawBody: string): boolean;
}

/** Dashboard origin used to build the simulated checkout URL. */
function appBaseUrl(): string {
  return (process.env['APP_BASE_URL'] || 'http://localhost:3001').replace(/\/+$/, '');
}

/**
 * Base provider implementing the SIMULATED checkout. Chapa / Telebirr extend it
 * and, once configured, override `initialize` / `verify` with real API calls.
 */
abstract class SimulatedProvider implements PaymentProvider {
  abstract readonly code: string;
  abstract readonly label: string;
  get configured(): boolean {
    return false;
  }

  async initialize(p: PaymentInitParams): Promise<PaymentInitResult> {
    // TODO(real gateway): when `configured`, call the provider's initialize API
    // here and return its hosted checkout URL instead of the simulated page.
    // The simulated checkout lives on the SAME origin the customer returns to
    // (their workspace host), so their session cookie travels with them. We
    // derive it from returnUrl; appBaseUrl() is only a last-resort fallback.
    let base = appBaseUrl();
    try {
      base = new URL(p.returnUrl).origin;
    } catch {
      /* keep the fallback */
    }
    const url = `${base}/payment/checkout?txRef=${encodeURIComponent(p.txRef)}`;
    return { checkoutUrl: url, simulated: true };
  }

  async verify(_txRef: string): Promise<PaymentVerifyResult> {
    // Simulated: the authoritative status lives in our own `payments` row, set
    // by the simulated confirm action. Real providers query the gateway here.
    return { status: 'PENDING' };
  }

  verifyWebhook(_headers: Record<string, string | undefined>, _rawBody: string): boolean {
    // No real webhooks while simulated. Real providers verify the signature here.
    return false;
  }
}

export class MockProvider extends SimulatedProvider {
  readonly code = 'MOCK';
  readonly label = 'Test (simulated)';
}

export class ChapaProvider extends SimulatedProvider {
  readonly code = 'CHAPA';
  readonly label = 'Chapa';
  override get configured(): boolean {
    return !!process.env['CHAPA_SECRET_KEY'];
  }
}

export class TelebirrProvider extends SimulatedProvider {
  readonly code = 'TELEBIRR';
  readonly label = 'telebirr';
  override get configured(): boolean {
    return !!process.env['TELEBIRR_APP_SECRET'] && !!process.env['TELEBIRR_MERCHANT_APP_ID'];
  }
}

/** Resolves providers by code and lists the methods offered in the UI. */
export class PaymentProviderRegistry {
  private readonly providers: Record<string, PaymentProvider>;
  constructor() {
    const list = [new ChapaProvider(), new TelebirrProvider(), new MockProvider()];
    this.providers = Object.fromEntries(list.map((p) => [p.code, p]));
  }
  get(code: string | undefined): PaymentProvider {
    return this.providers[(code || 'CHAPA').toUpperCase()] ?? this.providers['MOCK']!;
  }
  list(): Array<{ code: string; label: string; configured: boolean; simulated: boolean }> {
    return Object.values(this.providers).map((p) => ({
      code: p.code,
      label: p.label,
      configured: p.configured,
      simulated: !p.configured,
    }));
  }
}
