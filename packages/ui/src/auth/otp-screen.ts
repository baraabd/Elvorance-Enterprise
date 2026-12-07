import type { OtpChallengeResponse } from '@elvorance/contracts';
import { button, element, field, identityForm } from './dom.ts';
export function normalizeOtp(value: string): string {
  return value
    .replace(/[٠-٩]/gu, (digit) => String(digit.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/gu, (digit) => String(digit.charCodeAt(0) - 0x6f0))
    .replace(/\s/gu, '');
}
export interface OtpView {
  node: HTMLElement;
  refresh(now: number, busy: boolean): void;
  focus(): void;
}
export function otpScreen(
  challenge: OtpChallengeResponse,
  issuedAt: number,
  recovery: boolean,
  submit: (code: string, password?: string) => void,
  resend: () => void,
  back: () => void,
): OtpView {
  const container = element('div');
  const destination = element('bdi', '', challenge.maskedDestination);
  destination.dir = 'ltr';
  const explanation = element('p', '', 'أدخل الرمز المرسل إلى ');
  explanation.append(destination);
  container.append(explanation);
  const form = identityForm('identity-otp');
  const code = field(form, 'code', 'رمز التحقق', {
    autocomplete: 'one-time-code',
    dir: 'ltr',
    maxLength: 12,
  });
  code.inputMode = 'numeric';
  code.pattern = '[0-9]{6}';
  code.addEventListener('input', () => {
    code.value = normalizeOtp(code.value);
  });
  code.addEventListener('paste', (event) => {
    const value = event.clipboardData?.getData('text');
    if (value === undefined) return;
    event.preventDefault();
    code.value = normalizeOtp(value).slice(0, 6);
    code.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const password = recovery
    ? field(form, 'password', 'كلمة المرور الجديدة', {
        type: 'password',
        autocomplete: 'new-password',
        minLength: 14,
        maxLength: 128,
      })
    : undefined;
  const confirmation = recovery
    ? field(form, 'confirmation', 'تأكيد كلمة المرور الجديدة', {
        type: 'password',
        autocomplete: 'new-password',
        minLength: 14,
        maxLength: 128,
      })
    : undefined;
  confirmation?.addEventListener('input', () => confirmation.setCustomValidity(''));
  const verify = button(recovery ? 'تغيير كلمة المرور' : 'تأكيد الرمز');
  form.append(verify);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    code.value = normalizeOtp(code.value);
    confirmation?.setCustomValidity(
      confirmation.value === password?.value ? '' : 'كلمتا المرور غير متطابقتين.',
    );
    if (!form.reportValidity()) return;
    const entered = code.value;
    const secret = password?.value;
    code.value = '';
    if (password) password.value = '';
    if (confirmation) confirmation.value = '';
    submit(entered, secret);
  });
  const expiry = element('p', 'identity-countdown');
  const repeat = button('إعادة إرسال الرمز', resend, 'identity-secondary');
  container.append(form, expiry, repeat, button('العودة إلى البداية', back, 'identity-link'));
  return {
    node: container,
    focus: () => code.focus(),
    refresh(now, busy) {
      const remaining = Math.max(
        0,
        Math.ceil(challenge.expiresInSeconds - (now - issuedAt) / 1000),
      );
      const cooldown = Math.max(
        0,
        Math.ceil(challenge.resendAfterSeconds - (now - issuedAt) / 1000),
      );
      expiry.textContent = remaining
        ? `صلاحية الرمز: ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`
        : 'انتهت صلاحية الرمز. ابدأ طلبًا جديدًا.';
      repeat.textContent = cooldown ? `إعادة الإرسال بعد ${cooldown} ثانية` : 'إعادة إرسال الرمز';
      repeat.disabled = busy || cooldown > 0 || remaining === 0;
      verify.disabled = busy || remaining === 0;
    },
  };
}
