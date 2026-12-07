import type { AuthOtpChannel } from '@elvorance/contracts';
import { button, element, field, identityForm } from './dom.ts';
export type CredentialScreen = 'login' | 'register' | 'forgot';
export interface CredentialValues {
  channel: AuthOtpChannel;
  contact: string;
  displayName?: string;
  password?: string;
}
export function credentialScreen(
  mode: CredentialScreen,
  channel: AuthOtpChannel,
  submit: (value: CredentialValues) => void,
  navigate: (mode: CredentialScreen) => void,
): HTMLElement {
  const container = element('div');
  container.append(
    element(
      'p',
      'identity-method',
      channel === 'email'
        ? 'طريقة الدخول المعتمدة: البريد الإلكتروني'
        : 'طريقة الدخول المعتمدة: واتساب',
    ),
  );
  const form = identityForm(`identity-${mode}`);
  const name =
    mode === 'register'
      ? field(form, 'displayName', 'الاسم الكامل', {
          autocomplete: 'name',
          minLength: 2,
          maxLength: 150,
        })
      : undefined;
  const contact = field(form, 'contact', channel === 'email' ? 'البريد الإلكتروني' : 'رقم واتساب', {
    type: channel === 'email' ? 'email' : 'tel',
    autocomplete: channel === 'email' ? 'username' : 'tel',
    maxLength: channel === 'email' ? 254 : 16,
    dir: 'ltr',
    ...(channel === 'whatsapp' ? { hint: 'اكتب رمز الدولة مع الرقم، مثل ‎+966501234567' } : {}),
  });
  if (channel === 'whatsapp') contact.pattern = '\\+[1-9][0-9]{6,14}';
  const needsPassword = mode === 'register' || (mode === 'login' && channel === 'email');
  const password = needsPassword
    ? field(form, 'password', 'كلمة المرور', {
        type: 'password',
        autocomplete: mode === 'register' ? 'new-password' : 'current-password',
        maxLength: 128,
        ...(mode === 'register'
          ? { minLength: 14, hint: 'استخدم كلمة مرور من 14 إلى 128 حرفًا.' }
          : {}),
      })
    : undefined;
  const confirmation =
    mode === 'register'
      ? field(form, 'confirmation', 'تأكيد كلمة المرور', {
          type: 'password',
          autocomplete: 'new-password',
          minLength: 14,
          maxLength: 128,
        })
      : undefined;
  confirmation?.addEventListener('input', () => confirmation.setCustomValidity(''));
  form.append(
    button(
      mode === 'register'
        ? 'إنشاء حساب والتحقق'
        : mode === 'forgot'
          ? 'إرسال رمز الاستعادة'
          : 'متابعة',
    ),
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    confirmation?.setCustomValidity(
      confirmation.value === password?.value ? '' : 'كلمتا المرور غير متطابقتين.',
    );
    if (!form.reportValidity()) return;
    const values: CredentialValues = {
      channel,
      contact: contact.value.trim(),
      ...(name ? { displayName: name.value.trim() } : {}),
      ...(password ? { password: password.value } : {}),
    };
    if (password) password.value = '';
    if (confirmation) confirmation.value = '';
    submit(values);
  });
  container.append(form);
  const navigation = element('nav', 'identity-navigation');
  navigation.setAttribute('aria-label', 'خيارات الحساب');
  if (mode === 'login')
    navigation.append(
      button('إنشاء حساب جديد', () => navigate('register'), 'identity-link'),
      button('نسيت كلمة المرور؟', () => navigate('forgot'), 'identity-link'),
    );
  else
    navigation.append(button('العودة إلى تسجيل الدخول', () => navigate('login'), 'identity-link'));
  container.append(navigation);
  return container;
}
