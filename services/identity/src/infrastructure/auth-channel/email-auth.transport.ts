import nodemailer, { type Transporter } from 'nodemailer';
import { contactIdentity } from '../../modules/iam/authentication/helpers/contact-identity.ts';
import { assertOtpCode } from '../../modules/iam/authentication/helpers/otp-codec.ts';
export interface EmailConfiguration {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
  from: string;
  /** Explicitly restricted to isolated development/test loopback mailboxes. */
  allowInsecureLocal?: boolean;
}
export interface EmailAuthTransport {
  isConfigured(): boolean;
  sendCode(destination: string, code: string): Promise<void>;
  close?(): void;
}
export class EmailDeliveryError extends Error {
  constructor(readonly code: 'EAUTH' | 'ECONNECTION') {
    super('Email authentication delivery failed');
    this.name = 'EmailDeliveryError';
  }
}
export class SmtpEmailAuthTransport implements EmailAuthTransport {
  private readonly transporter: Transporter | undefined;
  private readonly sender: string | undefined;
  constructor(configuration: EmailConfiguration | undefined, environment: string) {
    if (!configuration) return;
    const local =
      configuration.allowInsecureLocal === true &&
      ['development', 'test'].includes(environment) &&
      ['localhost', '127.0.0.1', '::1'].includes(configuration.host);
    if (configuration.allowInsecureLocal && !local)
      throw new Error('Unencrypted SMTP is limited to isolated local test mailboxes.');
    if (
      !configuration.host ||
      /[\s/@?#]/u.test(configuration.host) ||
      !Number.isSafeInteger(configuration.port) ||
      configuration.port < 1 ||
      configuration.port > 65535
    )
      throw new Error('Invalid SMTP endpoint.');
    if (!local && (!configuration.username || !configuration.password))
      throw new Error('Production SMTP requires authentication.');
    this.sender = contactIdentity('email', configuration.from).destination;
    this.transporter = nodemailer.createTransport({
      host: configuration.host,
      port: configuration.port,
      secure: configuration.secure,
      requireTLS: !local && !configuration.secure,
      ignoreTLS: local,
      ...(configuration.username
        ? { auth: { user: configuration.username, pass: configuration.password } }
        : {}),
      tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 7000,
      logger: false,
      debug: false,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }
  isConfigured(): boolean {
    return Boolean(this.transporter && this.sender);
  }
  async sendCode(destination: string, code: string): Promise<void> {
    const contact = contactIdentity('email', destination);
    assertOtpCode(code);
    if (!this.transporter || !this.sender) throw new EmailDeliveryError('EAUTH');
    try {
      const result = await this.transporter.sendMail({
        from: { name: 'إلفورانس | Elvorance', address: this.sender },
        to: { name: '', address: contact.destination },
        subject: 'رمز التحقق الخاص بك — إلفورانس',
        text: `إلفورانس | Elvorance\nرمز التحقق / Verification code: ${code}\nينتهي هذا الرمز خلال خمس دقائق. لا تشاركه مع أي شخص.\nThis code expires within five minutes. Do not share it.`,
        html: `<div lang="ar" dir="rtl" style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:32px;background:#17221b;color:#ffffff;border-radius:20px"><h1 style="color:#d9f99d">إلفورانس</h1><p>رمز التحقق الخاص بك</p><p dir="ltr" style="font-size:36px;font-weight:bold;letter-spacing:8px;color:#d9f99d">${code}</p><p>ينتهي الرمز خلال خمس دقائق. لا تشاركه مع أي شخص.</p><p lang="en" dir="ltr">Your verification code expires within five minutes. Do not share it.</p></div>`,
        disableFileAccess: true,
        disableUrlAccess: true,
      });
      if (!Array.isArray(result.accepted) || !result.accepted.length)
        throw new EmailDeliveryError('ECONNECTION');
    } catch {
      throw new EmailDeliveryError('ECONNECTION');
    }
  }
  close(): void {
    this.transporter?.close();
  }
}
