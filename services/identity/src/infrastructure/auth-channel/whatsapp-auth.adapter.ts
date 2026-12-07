import type { AuthDeliveryConfig } from './delivery-config.ts';
import { GreenApiWhatsAppAuthTransport } from './green-api-whatsapp-auth.transport.ts';
import { MetaWhatsAppAuthTransport } from './meta-whatsapp-auth.transport.ts';
import {
  WhatsAppDeliveryError,
  type WhatsAppAuthTransport,
  type WhatsAppProviderAcceptance,
} from './whatsapp-auth.transport.ts';
export { WhatsAppDeliveryError } from './whatsapp-auth.transport.ts';
export class WhatsAppAuthAdapter {
  private readonly transport: WhatsAppAuthTransport | undefined;
  constructor(
    private readonly config: AuthDeliveryConfig,
    fetcher: typeof fetch = fetch,
  ) {
    const provider = config.get('WHATSAPP_PROVIDER');
    if (provider === 'meta') this.transport = new MetaWhatsAppAuthTransport(config, fetcher);
    if (provider === 'greenapi')
      this.transport = new GreenApiWhatsAppAuthTransport(config, fetcher);
  }
  isConfigured(): boolean {
    return this.transport?.isConfigured() ?? false;
  }
  async sendCode(destination: string, code: string): Promise<WhatsAppProviderAcceptance> {
    if (!this.transport || !this.isConfigured()) throw new WhatsAppDeliveryError('EAUTH');
    if (!/^\+[1-9][0-9]{6,14}$/u.test(destination) || !/^[0-9]{6}$/u.test(code))
      throw new WhatsAppDeliveryError('EENVELOPE');
    return this.transport.sendCode(
      destination,
      code,
      AbortSignal.timeout(this.config.get('WHATSAPP_REQUEST_TIMEOUT_MS')),
    );
  }
}
