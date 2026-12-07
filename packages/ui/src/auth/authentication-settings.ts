import type {
  AuthenticationSettings,
  AuthenticationSettingsApi,
  AuthOtpChannel,
  OtpChallengeResponse,
} from '@elvorance/contracts';
import { button, element, errorText, field, identityForm } from './dom.ts';
import { otpScreen, type OtpView } from './otp-screen.ts';
/** Requires authenticated administrative endpoints. No bearer tokens or provider credentials enter this component. */
export function mountAuthenticationSettings(
  root: HTMLElement,
  api: AuthenticationSettingsApi,
): () => void {
  const shell = element('section', 'elvorance-identity');
  shell.dir = 'rtl';
  shell.lang = 'ar';
  const card = element('div', 'identity-card');
  card.append(element('h2', '', 'إعدادات تسجيل الدخول'));
  const status = element('p', 'identity-status');
  status.setAttribute('role', 'status');
  const content = element('div');
  card.append(status, content);
  shell.append(card);
  root.replaceChildren(shell);
  let settings: AuthenticationSettings | undefined;
  let controller: AbortController | undefined;
  let busy = false;
  let disposed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let otp: OtpView | undefined;
  function clear(): void {
    if (timer) clearInterval(timer);
    timer = undefined;
    otp = undefined;
  }
  function lock(value: boolean): void {
    busy = value;
    content.setAttribute('aria-busy', String(value));
    content
      .querySelectorAll<
        HTMLInputElement | HTMLSelectElement | HTMLButtonElement
      >('input,select,button')
      .forEach((input) => {
        input.disabled = value;
      });
    otp?.refresh(Date.now(), value);
  }
  async function run<T>(
    action: (signal: AbortSignal) => Promise<T>,
    done: (value: T) => void,
  ): Promise<void> {
    if (busy || disposed) return;
    lock(true);
    status.textContent = '';
    controller = new AbortController();
    try {
      const result = await action(controller.signal);
      if (!disposed) done(result);
    } catch (error) {
      if (!disposed && !controller.signal.aborted) status.textContent = errorText(error);
    } finally {
      if (!disposed) lock(false);
    }
  }
  function draw(value: AuthenticationSettings): void {
    clear();
    settings = value;
    content.replaceChildren();
    const form = identityForm('identity-settings');
    const label = element('label', 'identity-field');
    label.append(element('span', '', 'قناة الدخول المعتمدة'));
    const select = element('select');
    select.name = 'channel';
    for (const [channel, title] of [
      ['email', 'البريد الإلكتروني'],
      ['whatsapp', 'واتساب'],
    ] as const) {
      const option = element('option', '', title);
      option.value = channel;
      select.append(option);
    }
    select.value = value.otpChannel;
    label.append(select);
    form.append(label);
    form.append(
      element(
        'p',
        'identity-note',
        'تُفعّل قناة واحدة للدخول الجديد. يجب توثيق وسيلة التواصل الخاصة بك قبل التبديل. الرموز الصادرة تحتفظ بقناتها الأصلية.',
      ),
    );
    form.append(
      element(
        'p',
        '',
        `إعداد البريد: ${value.emailAvailable ? 'متاح' : 'غير متاح'} • إعداد واتساب: ${value.whatsappAvailable ? 'متاح' : 'غير متاح'}`,
      ),
    );
    form.append(button('حفظ قناة الدخول'));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const channel = select.value;
      const currentSettings = settings;
      if ((channel !== 'email' && channel !== 'whatsapp') || !currentSettings) return;
      void run(
        (signal) => api.select(channel, currentSettings.version, signal),
        (saved) => {
          draw(saved);
          status.textContent = 'تم تحديث قناة تسجيل الدخول.';
        },
      );
    });
    content.append(
      form,
      button('توثيق البريد الإلكتروني', () => contact('email'), 'identity-secondary'),
      button('توثيق رقم واتساب', () => contact('whatsapp'), 'identity-link'),
      button('تحديث الإعدادات', load, 'identity-link'),
    );
  }
  function contact(channel: AuthOtpChannel): void {
    clear();
    status.textContent = '';
    content.replaceChildren();
    const form = identityForm('identity-contact');
    const destination = field(
      form,
      'contact',
      channel === 'email' ? 'البريد الإلكتروني الخاص بك' : 'رقم واتساب الخاص بك',
      {
        type: channel === 'email' ? 'email' : 'tel',
        autocomplete: channel === 'email' ? 'email' : 'tel',
        dir: 'ltr',
        maxLength: 254,
      },
    );
    if (channel === 'whatsapp') destination.pattern = '\\+[1-9][0-9]{6,14}';
    const password = field(form, 'password', 'كلمة المرور الحالية', {
      type: 'password',
      autocomplete: 'current-password',
      maxLength: 128,
    });
    form.append(button('إرسال رمز التوثيق'));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!form.reportValidity()) return;
      const secret = password.value;
      password.value = '';
      const identity =
        channel === 'email'
          ? ({ channel, email: destination.value.trim() } as const)
          : ({ channel, phoneNumber: destination.value.trim() } as const);
      void run(
        (signal) => api.requestContact({ ...identity, password: secret }, signal),
        challenge,
      );
    });
    content.append(form, button('العودة إلى الإعدادات', load, 'identity-link'));
  }
  function challenge(value: OtpChallengeResponse): void {
    clear();
    otp = otpScreen(
      value,
      Date.now(),
      false,
      (code) => {
        void run(
          (signal) => api.verifyContact({ challengeId: value.challengeId, code }, signal),
          () => {
            if (settings) draw(settings);
            status.textContent = 'تم توثيق وسيلة التواصل. يمكنك الآن اختيار القناة وحفظها.';
          },
        );
      },
      () => {
        void run((signal) => api.resendContact(value.challengeId, signal), challenge);
      },
      load,
    );
    content.replaceChildren(otp.node);
    otp.refresh(Date.now(), busy);
    otp.focus();
    timer = setInterval(() => otp?.refresh(Date.now(), busy), 1000);
  }
  function load(): void {
    clear();
    if (!settings)
      content.replaceChildren(button('إعادة تحميل الإعدادات', load, 'identity-secondary'));
    void run((signal) => api.configuration(signal), draw);
  }
  load();
  return () => {
    disposed = true;
    controller?.abort();
    clear();
    root.replaceChildren();
  };
}
