import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  mountAuthentication,
  mountAuthenticationSettings,
  normalizeOtp,
} from '../../packages/ui/src/auth/index.ts';
import type {
  AuthenticationApi,
  AuthenticationSettingsApi,
  OtpChallengeResponse,
  AuthenticationSettings,
} from '@elvorance/contracts';
const challenge: OtpChallengeResponse = {
  otpRequired: true,
  challengeId: 'testChallenge0123456789',
  expiresInSeconds: 300,
  codeLength: 6,
  channel: 'email',
  maskedDestination: 'p***@e***.test',
  resendAfterSeconds: 60,
};
async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
}
function dom() {
  const page = new JSDOM('<div id="root"></div>', { url: 'https://identity.example.test' });
  const names = [
    'window',
    'document',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLButtonElement',
    'Event',
    'CustomEvent',
  ] as const;
  const old = names.map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  );
  for (const name of names)
    Object.defineProperty(globalThis, name, {
      value: page.window[name],
      configurable: true,
      writable: true,
    });
  const root = page.window.document.querySelector<HTMLElement>('#root');
  assert.ok(root, 'Expected test root');
  return {
    root,
    page,
    close() {
      page.window.close();
      for (const [name, descriptor] of old) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    },
  };
}
function api(channel: 'email' | 'whatsapp' = 'email') {
  const calls: { name: string; input?: unknown }[] = [];
  const service: AuthenticationApi = {
    configuration: async () => ({
      otpChannel: channel,
      emailAvailable: true,
      whatsappAvailable: true,
    }),
    login: async (input) => {
      calls.push({ name: 'login', input });
      return { ...challenge, channel };
    },
    register: async (input) => {
      calls.push({ name: 'register', input });
      return { ...challenge, channel };
    },
    forgotPassword: async (input) => {
      calls.push({ name: 'forgot', input });
      return { ...challenge, channel };
    },
    verifyOtp: async (input) => {
      calls.push({ name: 'verify', input });
      return { authenticated: true };
    },
    resetPassword: async (input) => {
      calls.push({ name: 'reset', input });
      return { success: true };
    },
    resendOtp: async (input) => {
      calls.push({ name: 'resend', input });
      return { ...challenge, channel };
    },
  };
  return { service, calls };
}
function input(root: HTMLElement, name: string, value: string) {
  const field = root.querySelector<HTMLInputElement>(`input[name="${name}"]`);
  assert.ok(field, name);
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  return field;
}
function submit(root: HTMLElement) {
  const form = root.querySelector('form');
  assert.ok(form, 'Expected form');
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}
function click(root: HTMLElement, text: string) {
  const button = [...root.querySelectorAll('button')].find((button) => button.textContent === text);
  assert.ok(button, text);
  button.click();
}
test('email login renders Elvorance RTL, accessible labels, password proof then an OTP panel', async () => {
  const d = dom();
  const f = api();
  let authenticated = 0;
  const dispose = mountAuthentication(d.root, {
    api: f.service,
    onAuthenticated: () => {
      authenticated++;
    },
  });
  try {
    await flush();
    const section = d.root.querySelector('section');
    assert.ok(section, 'Expected authentication section');
    assert.equal(section.dir, 'rtl');
    assert.match(d.root.textContent, /إلفورانس/);
    const password = d.root.querySelector<HTMLInputElement>('input[name=password]');
    assert.ok(password, 'Expected password field for email');
    assert.equal(password.autocomplete, 'current-password');
    assert.ok([...d.root.querySelectorAll('input')].every((node) => node.closest('label')));
    input(d.root, 'contact', 'person@example.test');
    input(d.root, 'password', 'a sufficiently long password');
    submit(d.root);
    await flush();
    assert.equal(f.calls[0]?.name, 'login');
    assert.equal(d.root.querySelector('input[name=password]'), null);
    assert.equal(authenticated, 0);
    const code = input(d.root, 'code', '٠١٢٣٤٥');
    assert.equal(code.value, '012345');
    assert.equal(code.dir, 'ltr');
    assert.equal(code.autocomplete, 'one-time-code');
    submit(d.root);
    await flush();
    assert.equal(authenticated, 1);
    assert.equal(d.page.window.localStorage.length, 0);
    assert.equal(d.page.window.sessionStorage.length, 0);
  } finally {
    dispose();
    d.close();
  }
});
test('WhatsApp selected channel removes the login password and submits only phone identity', async () => {
  const d = dom();
  const f = api('whatsapp');
  const dispose = mountAuthentication(d.root, { api: f.service, onAuthenticated() {} });
  try {
    await flush();
    assert.equal(d.root.querySelector('input[name=password]'), null);
    input(d.root, 'contact', '+966501234567');
    submit(d.root);
    await flush();
    assert.deepEqual(f.calls[0]?.input, { channel: 'whatsapp', phoneNumber: '+966501234567' });
  } finally {
    dispose();
    d.close();
  }
});
test('registration checks matching passwords and never submits a privileged role', async () => {
  const d = dom();
  const f = api();
  const dispose = mountAuthentication(d.root, { api: f.service, onAuthenticated() {} });
  try {
    await flush();
    click(d.root, 'إنشاء حساب جديد');
    input(d.root, 'displayName', 'حساب جديد');
    input(d.root, 'contact', 'new@example.test');
    input(d.root, 'password', 'long registration password');
    input(d.root, 'confirmation', 'mismatching password');
    submit(d.root);
    await flush();
    assert.equal(f.calls.length, 0);
    input(d.root, 'confirmation', 'long registration password');
    submit(d.root);
    await flush();
    assert.deepEqual(f.calls[0]?.input, {
      channel: 'email',
      email: 'new@example.test',
      displayName: 'حساب جديد',
      password: 'long registration password',
    });
  } finally {
    dispose();
    d.close();
  }
});
test('recovery requires code plus new password and returns to login without authentication callback', async () => {
  const d = dom();
  const f = api();
  let authenticated = 0;
  const dispose = mountAuthentication(d.root, {
    api: f.service,
    onAuthenticated: () => {
      authenticated++;
    },
  });
  try {
    await flush();
    click(d.root, 'نسيت كلمة المرور؟');
    input(d.root, 'contact', 'person@example.test');
    submit(d.root);
    await flush();
    input(d.root, 'code', '123456');
    input(d.root, 'password', 'new sufficiently long password');
    input(d.root, 'confirmation', 'new sufficiently long password');
    submit(d.root);
    await flush();
    assert.equal(f.calls.at(-1)?.name, 'reset');
    assert.equal(authenticated, 0);
    assert.match(d.root.textContent, /تم تغيير كلمة المرور/);
    const heading = d.root.querySelector('h1');
    assert.ok(heading, 'Expected login heading after recovery');
    assert.equal(heading.textContent, 'تسجيل الدخول');
  } finally {
    dispose();
    d.close();
  }
});
test('provider errors are not rendered and disposal aborts pending requests without a late callback', async () => {
  const d = dom();
  const f = api();
  let signal: AbortSignal | undefined;
  let release: (() => void) | undefined;
  f.service.configuration = (current) => {
    signal = current;
    return new Promise((resolve) => {
      release = () =>
        resolve({ otpChannel: 'email', emailAvailable: true, whatsappAvailable: true });
    });
  };
  const dispose = mountAuthentication(d.root, {
    api: f.service,
    onAuthenticated() {
      assert.fail('Unexpected callback');
    },
  });
  dispose();
  assert.ok(release, 'Expected pending request resolver');
  release();
  await flush();
  assert.equal(signal?.aborted, true);
  assert.equal(d.root.children.length, 0);
  f.service.configuration = async () => {
    throw new Error('private-provider-token-and-recipient');
  };
  const disposeAgain = mountAuthentication(d.root, { api: f.service, onAuthenticated() {} });
  try {
    await flush();
    assert.equal(d.root.textContent.includes('private-provider'), false);
    assert.ok(d.root.querySelector('button'));
  } finally {
    disposeAgain();
    d.close();
  }
});
test('unavailable selected provider does not expose a silent fallback and OTP digits normalize both scripts', async () => {
  const d = dom();
  const f = api();
  f.service.configuration = async () => ({
    otpChannel: 'whatsapp',
    emailAvailable: true,
    whatsappAvailable: false,
  });
  const dispose = mountAuthentication(d.root, { api: f.service, onAuthenticated() {} });
  try {
    await flush();
    assert.equal(d.root.querySelector('form'), null);
    assert.match(d.root.textContent, /غير متاحة/);
    assert.equal(normalizeOtp('۰۱٢ ٣٤۵'), '012345');
  } finally {
    dispose();
    d.close();
  }
});
test('admin channel changes send the displayed version and surface a verified-contact prerequisite', async () => {
  const d = dom();
  const calls: unknown[] = [];
  const settings: AuthenticationSettings = {
    otpChannel: 'email',
    emailAvailable: true,
    whatsappAvailable: true,
    version: 7,
  };
  const service: AuthenticationSettingsApi = {
    configuration: async () => settings,
    select: async (channel, version) => {
      calls.push({ channel, version });
      throw { code: 'CONTACT_VERIFICATION_REQUIRED' };
    },
    requestContact: async () => challenge,
    verifyContact: async () => ({ success: true }),
    resendContact: async () => challenge,
  };
  const dispose = mountAuthenticationSettings(d.root, service);
  try {
    await flush();
    const select = d.root.querySelector('select');
    assert.ok(select, 'Expected channel selector');
    assert.equal(select.options.length, 2);
    select.value = 'whatsapp';
    submit(d.root);
    await flush();
    assert.deepEqual(calls, [{ channel: 'whatsapp', version: 7 }]);
    assert.match(d.root.textContent, /وثّق وسيلة التواصل/);
  } finally {
    dispose();
    d.close();
  }
});
