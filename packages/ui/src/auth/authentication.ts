import type {
  AuthChannelConfiguration,
  AuthenticationApi,
  AuthIdentity,
  OtpChallengeResponse,
} from '@elvorance/contracts';
import { authLayout } from './auth-layout.ts';
import {
  credentialScreen,
  type CredentialScreen,
  type CredentialValues,
} from './credential-screens.ts';
import { button, element, errorText } from './dom.ts';
import { otpScreen, type OtpView } from './otp-screen.ts';
export interface AuthenticationOptions {
  api: AuthenticationApi;
  onAuthenticated: () => void;
  now?: () => number;
}
/** Presentation only. An authenticated OIDC interaction adapter must implement the API. */
export function mountAuthentication(root: HTMLElement, options: AuthenticationOptions): () => void {
  const layout = authLayout();
  root.replaceChildren(layout.shell);
  const now = options.now ?? Date.now;
  let disposed = false;
  let sequence = 0;
  let pending: AbortController | undefined;
  let config: AuthChannelConfiguration | undefined;
  let mode: CredentialScreen = 'login';
  let challenge: OtpChallengeResponse | undefined;
  let otp: OtpView | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let busy = false;
  function clearTimer(): void {
    if (timer) clearInterval(timer);
    timer = undefined;
    otp = undefined;
  }
  function setBusy(value: boolean): void {
    busy = value;
    layout.content.setAttribute('aria-busy', String(value));
    layout.content
      .querySelectorAll<HTMLInputElement | HTMLButtonElement>('input,button')
      .forEach((node) => {
        node.disabled = value;
      });
    otp?.refresh(now(), value);
  }
  async function perform<T>(
    action: (signal: AbortSignal) => Promise<T>,
    success: (value: T) => void,
  ): Promise<void> {
    if (disposed || busy) return;
    const id = ++sequence;
    pending = new AbortController();
    layout.status.textContent = '';
    setBusy(true);
    try {
      const result = await action(pending.signal);
      if (!disposed && id === sequence) success(result);
    } catch (error) {
      if (!disposed && id === sequence && !pending?.signal.aborted)
        layout.status.textContent = errorText(error);
    } finally {
      if (!disposed && id === sequence) {
        pending = undefined;
        setBusy(false);
      }
    }
  }
  function renderCredentials(next: CredentialScreen): void {
    clearTimer();
    mode = next;
    challenge = undefined;
    layout.heading.textContent =
      next === 'login'
        ? 'تسجيل الدخول'
        : next === 'register'
          ? 'إنشاء حساب جديد'
          : 'استعادة كلمة المرور';
    layout.status.textContent = '';
    if (!config) return;
    layout.content.replaceChildren(
      credentialScreen(next, config.otpChannel, request, renderCredentials),
    );
    layout.heading.focus();
  }
  function identity(value: CredentialValues): AuthIdentity {
    return value.channel === 'email'
      ? { channel: 'email', email: value.contact }
      : { channel: 'whatsapp', phoneNumber: value.contact };
  }
  function request(value: CredentialValues): void {
    const target = identity(value);
    void perform(
      (signal) =>
        mode === 'register'
          ? options.api.register(
              { ...target, displayName: value.displayName ?? '', password: value.password ?? '' },
              signal,
            )
          : mode === 'forgot'
            ? options.api.forgotPassword(target, signal)
            : options.api.login(
                {
                  ...target,
                  ...(value.password !== undefined ? { password: value.password } : {}),
                },
                signal,
              ),
      showChallenge,
    );
  }
  function showChallenge(value: OtpChallengeResponse): void {
    clearTimer();
    challenge = value;
    layout.heading.textContent = mode === 'forgot' ? 'التحقق وتغيير كلمة المرور' : 'تأكيد هويتك';
    const recovery = mode === 'forgot';
    otp = otpScreen(
      value,
      now(),
      recovery,
      (code, password) => {
        if (!challenge) return;
        const input = { challengeId: challenge.challengeId, code };
        if (recovery)
          void perform(
            (signal) => options.api.resetPassword({ ...input, password: password ?? '' }, signal),
            () => {
              renderCredentials('login');
              layout.status.textContent =
                'تم تغيير كلمة المرور. سجّل الدخول باستخدام بياناتك الجديدة.';
            },
          );
        else
          void perform(
            (signal) => options.api.verifyOtp(input, signal),
            () => {
              clearTimer();
              layout.content.replaceChildren(element('p', '', 'تم التحقق من الحساب.'));
              options.onAuthenticated();
            },
          );
      },
      () => {
        const currentChallenge = challenge;
        if (currentChallenge)
          void perform(
            (signal) => options.api.resendOtp(currentChallenge.challengeId, signal),
            showChallenge,
          );
      },
      () => {
        config = undefined;
        void load();
      },
    );
    layout.content.replaceChildren(otp.node);
    otp.refresh(now(), busy);
    otp.focus();
    timer = setInterval(() => otp?.refresh(now(), busy), 1000);
  }
  function configurationFailure(): void {
    layout.content.replaceChildren(
      button(
        'إعادة المحاولة',
        () => {
          void load();
        },
        'identity-secondary',
      ),
    );
  }
  async function load(): Promise<void> {
    clearTimer();
    await perform(
      (signal) => options.api.configuration(signal),
      (value) => {
        config = value;
        const available =
          value.otpChannel === 'email' ? value.emailAvailable : value.whatsappAvailable;
        if (!available) {
          layout.status.textContent = 'قناة الدخول التي اختارها المسؤول غير متاحة حاليًا.';
          configurationFailure();
        } else renderCredentials('login');
      },
    );
    if (!config && !disposed) configurationFailure();
  }
  void load();
  return () => {
    disposed = true;
    sequence++;
    pending?.abort();
    clearTimer();
    root.replaceChildren();
  };
}
