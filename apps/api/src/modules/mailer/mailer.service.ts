import { Injectable, Inject } from '@nestjs/common';
import type { AppLogger } from '@attendance/logging';
import { LOGGER_TOKEN } from '../logging/logging.module.js';

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/**
 * Modular transactional mailer (SaaS Phase 2).
 *
 * Two transports, selected by MAIL_TRANSPORT:
 *   - `dev`  (default): logs the message + any action link to the app logger.
 *     Needs no credentials, so the whole onboarding flow is testable offline.
 *   - `smtp`: delivers via SMTP using nodemailer, which is an OPTIONAL runtime
 *     dependency (`pnpm --filter api add nodemailer`). It is imported lazily, so
 *     the code builds and runs in `dev` mode without it installed.
 *
 * Link targets are built from APP_BASE_URL (the dashboard origin).
 */
@Injectable()
export class MailerService {
  private readonly transport: string;
  private readonly from: string;
  private readonly baseUrl: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private smtp: any = null;

  constructor(@Inject(LOGGER_TOKEN) private readonly logger: AppLogger) {
    this.transport = (process.env['MAIL_TRANSPORT'] || 'dev').toLowerCase();
    this.from = process.env['MAIL_FROM'] || 'Techive <no-reply@techive.local>';
    this.baseUrl = (process.env['APP_BASE_URL'] || 'http://localhost:3001').replace(/\/+$/, '');
  }

  /** Absolute dashboard URL for a path (e.g. `/verify-email?token=...`). */
  public url(path: string): string {
    return `${this.baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
  }

  public async send(message: MailMessage): Promise<{ delivered: boolean; transport: string }> {
    if (this.transport === 'smtp') {
      await this.sendSmtp(message);
      return { delivered: true, transport: 'smtp' };
    }
    // Dev transport: surface the message (and any link) in the logs.
    this.logger.info(
      { to: message.to, subject: message.subject, body: message.text },
      `[mail:dev] ${message.subject} → ${message.to}`,
    );
    return { delivered: true, transport: 'dev' };
  }

  private async sendSmtp(message: MailMessage): Promise<void> {
    if (!this.smtp) {
      let nodemailer: unknown;
      try {
        // Dynamic, non-literal specifier so the build does not require the
        // optional dependency to be installed.
        const mod = 'nodemailer';
        nodemailer = await import(/* @vite-ignore */ mod as string);
      } catch {
        throw new Error(
          'MAIL_TRANSPORT=smtp requires the "nodemailer" package. Install it with: pnpm --filter api add nodemailer',
        );
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const nm = (nodemailer as any).default ?? nodemailer;
      this.smtp = nm.createTransport({
        host: process.env['SMTP_HOST'],
        port: Number(process.env['SMTP_PORT'] || 587),
        secure: String(process.env['SMTP_SECURE'] || 'false') === 'true',
        auth: process.env['SMTP_USER']
          ? { user: process.env['SMTP_USER'], pass: process.env['SMTP_PASS'] }
          : undefined,
      });
    }
    await this.smtp.sendMail({
      from: this.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  }

  // ---------------------------------------------------------------------------
  // Templates
  // ---------------------------------------------------------------------------

  public buildVerification(name: string, link: string): MailMessage & { to: string } {
    const subject = 'Verify your Techive account';
    const text = `Hi ${name},\n\nConfirm your email to activate your Techive workspace:\n${link}\n\nThis link expires in 24 hours. If you did not sign up, ignore this email.`;
    return { to: '', subject, text, html: this.wrap(subject, name, text, 'Verify email', link) };
  }

  public buildPasswordReset(name: string, link: string): MailMessage & { to: string } {
    const subject = 'Reset your Techive password';
    const text = `Hi ${name},\n\nReset your password using the link below:\n${link}\n\nThis link expires in 1 hour. If you did not request this, you can safely ignore it.`;
    return { to: '', subject, text, html: this.wrap(subject, name, text, 'Reset password', link) };
  }

  public buildInvite(name: string, tenantName: string, link: string): MailMessage & { to: string } {
    const subject = `You've been invited to ${tenantName} on Techive`;
    const text = `Hi ${name},\n\nYou've been invited to administer "${tenantName}" on Techive. Set your password to get started:\n${link}\n\nThis link expires in 72 hours.`;
    return { to: '', subject, text, html: this.wrap(subject, name, text, 'Accept invite', link) };
  }

  private wrap(title: string, name: string, body: string, cta: string, link: string): string {
    const esc = (s: string) =>
      s.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c] ?? c);
    return `<!doctype html><html><body style="font-family:system-ui,Arial,sans-serif;background:#f6f7f9;padding:24px;color:#111">
  <div style="max-width:480px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:28px">
    <h1 style="font-size:18px;margin:0 0 12px">${esc(title)}</h1>
    <p style="font-size:14px;line-height:1.5;color:#374151">Hi ${esc(name)},</p>
    <p style="font-size:14px;line-height:1.5;color:#374151;white-space:pre-line">${esc(body.split('\n').slice(2).join('\n'))}</p>
    <p style="margin:24px 0"><a href="${esc(link)}" style="background:#4f46e5;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-size:14px;font-weight:600;display:inline-block">${esc(cta)}</a></p>
    <p style="font-size:12px;color:#9ca3af;word-break:break-all">${esc(link)}</p>
  </div></body></html>`;
  }
}
