/** Configuration port deliberately exposes no serialization or logging methods. */
export interface DeliveryValues {
  WHATSAPP_PROVIDER: 'meta' | 'greenapi';
  WHATSAPP_REQUEST_TIMEOUT_MS: number;
  WHATSAPP_ACCESS_TOKEN: string | undefined;
  WHATSAPP_PHONE_NUMBER_ID: string | undefined;
  WHATSAPP_GRAPH_API_VERSION: string | undefined;
  WHATSAPP_AUTH_TEMPLATE_NAME: string | undefined;
  WHATSAPP_AUTH_TEMPLATE_LANGUAGE: string | undefined;
  WHATSAPP_AUTH_TEMPLATE_APPROVED: boolean;
  GREEN_API_URL: string | undefined;
  GREEN_API_ID_INSTANCE: string | undefined;
  GREEN_API_TOKEN: string | undefined;
  GREEN_API_AUTH_TEMPLATE_ID: string | undefined;
}
export interface AuthDeliveryConfig {
  get<K extends keyof DeliveryValues>(key: K): DeliveryValues[K];
}
export function deliveryConfig(values: Partial<DeliveryValues>): AuthDeliveryConfig {
  const config: DeliveryValues = {
    WHATSAPP_PROVIDER: 'meta',
    WHATSAPP_REQUEST_TIMEOUT_MS: 5000,
    WHATSAPP_ACCESS_TOKEN: undefined,
    WHATSAPP_PHONE_NUMBER_ID: undefined,
    WHATSAPP_GRAPH_API_VERSION: undefined,
    WHATSAPP_AUTH_TEMPLATE_NAME: undefined,
    WHATSAPP_AUTH_TEMPLATE_LANGUAGE: undefined,
    WHATSAPP_AUTH_TEMPLATE_APPROVED: false,
    GREEN_API_URL: undefined,
    GREEN_API_ID_INSTANCE: undefined,
    GREEN_API_TOKEN: undefined,
    GREEN_API_AUTH_TEMPLATE_ID: undefined,
    ...values,
  };
  if (
    !['meta', 'greenapi'].includes(config.WHATSAPP_PROVIDER) ||
    !Number.isSafeInteger(config.WHATSAPP_REQUEST_TIMEOUT_MS) ||
    config.WHATSAPP_REQUEST_TIMEOUT_MS < 100 ||
    config.WHATSAPP_REQUEST_TIMEOUT_MS > 15_000
  )
    throw new Error('Invalid WhatsApp provider configuration.');
  if (
    config.WHATSAPP_GRAPH_API_VERSION &&
    !/^v[0-9]+\.[0-9]+$/u.test(config.WHATSAPP_GRAPH_API_VERSION)
  )
    throw new Error('Invalid Graph API version.');
  if (config.WHATSAPP_PHONE_NUMBER_ID && !/^[0-9]{1,32}$/u.test(config.WHATSAPP_PHONE_NUMBER_ID))
    throw new Error('Invalid WhatsApp phone number ID.');
  if (config.GREEN_API_ID_INSTANCE && !/^[0-9]{1,32}$/u.test(config.GREEN_API_ID_INSTANCE))
    throw new Error('Invalid Green API instance ID.');
  return { get: (key) => config[key] };
}
