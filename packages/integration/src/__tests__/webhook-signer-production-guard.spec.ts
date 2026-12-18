import { describe, it, expect, afterEach } from 'vitest';
import { WebhookSigner, INSECURE_WEBHOOK_MASTER_KEY_DEFAULT } from '../webhook/webhook-signer.js';

/**
 * Fail-closed enforcement for the webhook signing master key (audit P0). In
 * production the signer must refuse to initialize with the public dev default,
 * so real deliveries can never be signed with a forgeable key.
 */
describe('WebhookSigner production fail-closed', () => {
  const prevEnv = process.env['NODE_ENV'];
  const prevKey = process.env['WEBHOOK_SIGNING_MASTER_KEY'];

  afterEach(() => {
    if (prevEnv === undefined) delete process.env['NODE_ENV'];
    else process.env['NODE_ENV'] = prevEnv;
    if (prevKey === undefined) delete process.env['WEBHOOK_SIGNING_MASTER_KEY'];
    else process.env['WEBHOOK_SIGNING_MASTER_KEY'] = prevKey;
  });

  it('THROWS in production when the master key is the insecure default (env unset)', () => {
    process.env['NODE_ENV'] = 'production';
    delete process.env['WEBHOOK_SIGNING_MASTER_KEY'];
    expect(() => new WebhookSigner()).toThrow(/WEBHOOK_SIGNING_MASTER_KEY/);
  });

  it('THROWS in production when the master key is explicitly the default', () => {
    process.env['NODE_ENV'] = 'production';
    expect(() => new WebhookSigner(INSECURE_WEBHOOK_MASTER_KEY_DEFAULT)).toThrow(
      /WEBHOOK_SIGNING_MASTER_KEY/,
    );
  });

  it('SUCCEEDS in production with a strong master key', () => {
    process.env['NODE_ENV'] = 'production';
    expect(() => new WebhookSigner('a-strong-unique-production-master-key')).not.toThrow();
  });

  it('allows the dev default in non-production', () => {
    process.env['NODE_ENV'] = 'development';
    delete process.env['WEBHOOK_SIGNING_MASTER_KEY'];
    expect(() => new WebhookSigner()).not.toThrow();
  });
});
