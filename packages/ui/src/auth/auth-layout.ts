import { element } from './dom.ts';
export interface AuthLayout {
  shell: HTMLElement;
  content: HTMLElement;
  status: HTMLElement;
  heading: HTMLHeadingElement;
}
export function authLayout(): AuthLayout {
  const shell = element('section', 'elvorance-identity');
  shell.dir = 'rtl';
  shell.lang = 'ar';
  shell.setAttribute('aria-label', 'حساب إلفورانس');
  const card = element('div', 'identity-card');
  const brand = element('div', 'identity-brand');
  const mark = element('span', 'identity-mark');
  mark.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 3; i++) mark.append(element('i'));
  const brandText = element('div');
  brandText.append(element('strong', '', 'إلفورانس'), element('small', '', 'ELVORANCE'));
  brand.append(mark, brandText);
  card.append(brand);
  const heading = element('h1', '', 'تسجيل الدخول');
  heading.tabIndex = -1;
  const status = element('p', 'identity-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const content = element('div', 'identity-content');
  card.append(heading, status, content);
  card.append(element('p', 'identity-note', 'لا تشارك كلمة المرور أو رمز التحقق مع أي شخص.'));
  shell.append(card);
  return { shell, content, status, heading };
}
