export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
export function field(
  form: HTMLFormElement,
  name: string,
  label: string,
  options: {
    type?: string;
    autocomplete?: string;
    required?: boolean;
    minLength?: number;
    maxLength?: number;
    dir?: string;
    hint?: string;
  } = {},
): HTMLInputElement {
  const wrapper = element('label', 'identity-field');
  wrapper.append(element('span', '', label));
  const input = element('input');
  input.name = name;
  input.type = options.type ?? 'text';
  input.required = options.required ?? true;
  input.autocomplete = (options.autocomplete as AutoFill) ?? '';
  if (options.minLength !== undefined) input.minLength = options.minLength;
  if (options.maxLength !== undefined) input.maxLength = options.maxLength;
  if (options.dir) input.dir = options.dir;
  wrapper.append(input);
  if (options.hint) {
    const hint = element('small', '', options.hint);
    hint.id = `${form.id}-${name}-hint`;
    input.setAttribute('aria-describedby', hint.id);
    wrapper.append(hint);
  }
  form.append(wrapper);
  return input;
}
export function button(text: string, action?: () => void, variant = ''): HTMLButtonElement {
  const node = element('button', `identity-button ${variant}`, text);
  node.type = action ? 'button' : 'submit';
  if (action) node.addEventListener('click', action);
  return node;
}
export function identityForm(id: string): HTMLFormElement {
  const form = element('form', 'identity-form');
  form.id = id;
  return form;
}
export function errorText(error: unknown): string {
  const code = error !== null && typeof error === 'object' && 'code' in error ? error.code : '';
  switch (code) {
    case 'AUTH_INVALID_CREDENTIALS':
      return 'تعذّر تسجيل الدخول. تحقق من بياناتك وحاول مجددًا.';
    case 'AUTH_OTP_INVALID':
      return 'رمز التحقق غير صحيح أو منتهي الصلاحية.';
    case 'RATE_LIMITED':
      return 'تجاوزت عدد المحاولات المسموح. حاول مرة أخرى لاحقًا.';
    case 'AUTH_CHANNEL_CHANGED':
      return 'غيّر المسؤول طريقة الدخول. ارجع إلى البداية لتحديث الإعدادات.';
    case 'CONTACT_VERIFICATION_REQUIRED':
      return 'وثّق وسيلة التواصل الخاصة بك قبل تغيير قناة الدخول.';
    case 'VERSION_CONFLICT':
      return 'تغيّرت الإعدادات. أعد تحميلها قبل الحفظ.';
    case 'DEPENDENCY_UNAVAILABLE':
      return 'خدمة التحقق غير متاحة حاليًا. حاول لاحقًا.';
    default:
      return 'تعذّر إتمام الطلب. تحقق من الاتصال وحاول مجددًا.';
  }
}
