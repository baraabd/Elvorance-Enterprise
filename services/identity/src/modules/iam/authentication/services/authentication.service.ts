import { rejectAuthentication, unwrapAuthentication } from '../helpers/rejection.ts';
import { randomInt, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { AppError, type Repository, type Transaction } from '@elvorance/service-kit';
import type { OtpChallengeResponse, Principal, RepresentativeProfile } from '@elvorance/contracts';
import { AuthAccountRepository } from '../../../../infrastructure/persistence/iam/auth-account.repository.ts';
import { AuthenticationRepository } from '../../../../infrastructure/persistence/authentication.repository.ts';
import { AuthChannelService } from '../../../../infrastructure/auth-channel/auth-channel.service.ts';
import { OtpDeliveryService } from '../../../../infrastructure/auth-channel/otp-delivery.service.ts';
import {
  accountSubject,
  parseAccountSubject,
  type AuthAccount,
  type AuthenticationContext,
  type AuthenticationFlow,
  type AuthenticationIntent,
} from '../account.ts';
import { contactIdentity, type ContactIdentity } from '../helpers/contact-identity.ts';
import { inputObject, inputContact, displayName } from '../helpers/input.ts';
import { assertOtpChallengeId, assertOtpCode } from '../helpers/otp-codec.ts';
import type { IssuedOtp, OtpPurpose, VerificationToken, VerifiedContact } from '../types.ts';
import { PasswordService } from './password.service.ts';
import { OtpService } from './otp.service.ts';
import { LoginAttemptService } from './login-attempt.service.ts';
const invalid = () =>
  new AppError(400, 'AUTH_OTP_INVALID', 'The verification code is invalid or expired.');
const credentials = () =>
  new AppError(401, 'AUTH_INVALID_CREDENTIALS', 'The sign-in information is invalid.');
const purposes: readonly OtpPurpose[] = [
  'REGISTRATION_OTP',
  'LOGIN_OTP',
  'PASSWORD_RESET_OTP',
  'PHONE_VERIFICATION_OTP',
  'EMAIL_CONTACT_OTP',
];
export class AuthenticationService {
  private readonly accounts = new AuthAccountRepository();
  private readonly tokens = new AuthenticationRepository();
  constructor(
    private readonly repository: Repository,
    private readonly passwords: PasswordService,
    private readonly otp: OtpService,
    private readonly channels: AuthChannelService,
    private readonly delivery: OtpDeliveryService,
    private readonly attempts: LoginAttemptService,
    private readonly now: () => number = Date.now,
    private readonly minimumResponseMs = 300,
  ) {}
  private async padded<T>(action: () => Promise<T>): Promise<T> {
    const started = Date.now();
    try {
      return await action();
    } finally {
      if (this.minimumResponseMs > 0)
        await delay(Math.max(0, this.minimumResponseMs + randomInt(30) - (Date.now() - started)));
    }
  }
  private unlocked(account: AuthAccount): boolean {
    return account.lockedUntil === null || account.lockedUntil <= this.now();
  }
  private owns(account: AuthAccount, contact: ContactIdentity): boolean {
    return contact.channel === 'email'
      ? account.email === contact.destination
      : account.phoneNumber === contact.destination;
  }
  private verified(account: AuthAccount, contact: ContactIdentity): boolean {
    return (
      this.owns(account, contact) &&
      (contact.channel === 'email'
        ? account.emailVerifiedAt !== null
        : account.phoneVerifiedAt !== null)
    );
  }
  private initialPhoneSignup(account: AuthAccount, contact: ContactIdentity): boolean {
    return (
      contact.channel === 'whatsapp' &&
      account.publicSignup &&
      account.status === 'pending' &&
      account.roles.length === 1 &&
      account.roles[0] === 'client' &&
      account.email === null &&
      account.emailVerifiedAt === null &&
      account.phoneVerifiedAt === null &&
      this.owns(account, contact) &&
      this.unlocked(account)
    );
  }
  private canRecover(
    account: AuthAccount,
    contact: ContactIdentity,
    context: AuthenticationContext,
  ): boolean {
    if (!account.roles.some((role) => context.allowedRoles.includes(role))) return false;
    if (account.status === 'active') return this.verified(account, contact);
    // An unverified public email signup must not reserve someone else's mailbox.
    // Only its owner may replace the password, after redeeming a bound recovery OTP.
    // Do not extend this path to invitations, privileged accounts or linked contacts.
    // Like active-account recovery, this remains available during a login lockout.
    return (
      contact.channel === 'email' &&
      context.allowRegistration &&
      context.allowedRoles.length === 1 &&
      context.allowedRoles[0] === 'client' &&
      account.status === 'pending' &&
      account.publicSignup &&
      !account.initialEmailInvitation &&
      account.roles.length === 1 &&
      account.roles[0] === 'client' &&
      account.clientId !== null &&
      account.repId === null &&
      account.emailVerifiedAt === null &&
      account.phoneNumber === null &&
      account.phoneVerifiedAt === null &&
      this.owns(account, contact)
    );
  }
  private async selected(tx: Transaction, contact: ContactIdentity): Promise<void> {
    if ((await this.channels.getChannel(tx)) !== contact.channel)
      throw new AppError(
        409,
        'AUTH_CHANNEL_CHANGED',
        'The administrator changed the authentication method. Reload this page.',
      );
  }
  private async flow(tx: Transaction, context: AuthenticationContext): Promise<AuthenticationFlow> {
    if (
      context.tenantId !== tx.tenantId ||
      context.expiresAt <= this.now() ||
      context.expiresAt > this.now() + 16 * 60_000 ||
      !/^[a-f0-9]{64}$/u.test(context.binding)
    )
      throw new AppError(
        400,
        'AUTH_FLOW_EXPIRED',
        'This sign-in request has expired. Start again from the application.',
      );
    const old = await this.accounts.flow(tx, context.binding);
    if (old) {
      if (old.status !== 'pending')
        throw new AppError(
          409,
          'AUTH_FLOW_FINISHED',
          'This sign-in request has already finished or expired.',
        );
      if (old.expiresAt <= this.now())
        return tx.replace<AuthenticationFlow>(
          'auth_flows',
          { ...old, expiresAt: context.expiresAt },
          old.version,
        );
      return old;
    }
    return tx.insert<AuthenticationFlow>('auth_flows', {
      id: context.binding,
      binding: context.binding,
      expiresAt: context.expiresAt,
      status: 'pending',
      accountId: null,
      sessionVersion: null,
      methods: [],
      authenticatedAt: null,
    });
  }
  private async issue(
    tx: Transaction,
    context: AuthenticationContext,
    contact: ContactIdentity,
    purpose: OtpPurpose,
    account: AuthAccount | undefined,
    eligible: boolean,
    publicLogin = false,
  ): Promise<OtpChallengeResponse> {
    await this.flow(tx, context);
    const subject = account
      ? accountSubject(tx.tenantId, account.id)
      : `anonymous:${this.attempts.digest(`${contact.channel}:${contact.destination}`)}`;
    const issued = await this.otp.issue(tx, {
      subject,
      purpose,
      channel: contact.channel,
      destination: contact.destination,
      binding: context.binding,
      publicLogin,
    });
    await tx.insert<AuthenticationIntent>('auth_intents', {
      id: issued.challengeId,
      purpose,
      binding: context.binding,
      accountId: account?.id ?? null,
      accountVersion: account?.sessionVersion ?? null,
      registration: null,
      eligible,
    });
    if (eligible && account) await this.enqueue(tx, issued, subject, purpose, 0);
    await tx.insert('auth_audit_log', {
      resourceId: issued.challengeId,
      action: 'otp_requested',
      purpose,
      channel: contact.channel,
      accountId: eligible ? (account?.id ?? null) : null,
      requestId: context.requestId,
    });
    return this.otp.publicChallenge(issued);
  }
  private async enqueue(
    tx: Transaction,
    issued: IssuedOtp,
    subject: string,
    purpose: OtpPurpose,
    generation: number,
  ): Promise<void> {
    await this.delivery.enqueue({ ...issued, subject, purpose, generation }, tx);
  }
  async register(input: unknown, context: AuthenticationContext): Promise<OtpChallengeResponse> {
    return this.padded(async () => {
      if (
        !context.allowRegistration ||
        context.allowedRoles.length !== 1 ||
        context.allowedRoles[0] !== 'client'
      )
        throw new AppError(
          403,
          'REGISTRATION_CLOSED',
          'Self-registration is not available for this application.',
        );
      const body = inputObject(input, [
        'channel',
        'email',
        'phoneNumber',
        'displayName',
        'password',
      ]);
      const contact = inputContact(body);
      const name = displayName(body.displayName);
      this.passwords.assertNew(body.password);
      await this.attempts.admit(
        context.tenantId,
        context.address,
        `${contact.channel}:${contact.destination}`,
        'issue',
      );
      const passwordHash = await this.passwords.hash(body.password);
      return this.repository.transaction(context.tenantId, async (tx) => {
        await this.selected(tx, contact);
        let account = await this.accounts.byContact(tx, contact);
        let eligible = false;
        // Perform the same password work for known and unknown registration targets.
        const proof = await this.passwords.verify(account?.passwordHash, body.password);
        if (account) {
          eligible = proof && this.initialPhoneSignup(account, contact);
        } else {
          account = await this.accounts.insert(tx, {
            id: randomUUID(),
            displayName: name,
            status: 'pending',
            email: contact.channel === 'email' ? contact.destination : null,
            emailVerifiedAt: null,
            phoneNumber: contact.channel === 'whatsapp' ? contact.destination : null,
            phoneVerifiedAt: null,
            passwordHash,
            roles: ['client'],
            clientId: randomUUID(),
            repId: null,
            sessionVersion: 1,
            failedLoginAttempts: 0,
            lockedUntil: null,
            initialEmailInvitation: false,
            publicSignup: true,
          });
          eligible = true;
        }
        return this.issue(
          tx,
          context,
          contact,
          'REGISTRATION_OTP',
          eligible ? account : undefined,
          eligible,
        );
      });
    });
  }
  async login(input: unknown, context: AuthenticationContext): Promise<OtpChallengeResponse> {
    return this.padded(async () => {
      const body = inputObject(input, ['channel', 'email', 'phoneNumber', 'password']);
      const contact = inputContact(body);
      if (contact.channel === 'whatsapp' && body.password !== undefined)
        throw new AppError(400, 'VALIDATION_ERROR', 'WhatsApp sign-in uses a verification code.');
      await this.attempts.admit(
        context.tenantId,
        context.address,
        `${contact.channel}:${contact.destination}`,
        'issue',
      );
      const outcome = await this.repository.transaction(context.tenantId, async (tx) => {
        await this.selected(tx, contact);
        let account = await this.accounts.byContact(tx, contact);
        const allowed = account?.roles.some((role) => context.allowedRoles.includes(role)) ?? false;
        if (contact.channel === 'email') {
          const proof = await this.passwords.verify(account?.passwordHash, body.password);
          if (!account || !allowed || account.status === 'disabled' || !this.unlocked(account))
            return rejectAuthentication(credentials());
          if (!proof) {
            const failures = account.failedLoginAttempts + 1;
            await this.accounts.save(tx, {
              ...account,
              failedLoginAttempts: failures,
              lockedUntil: failures >= 5 ? this.now() + 15 * 60_000 : account.lockedUntil,
            });
            await tx.insert('auth_audit_log', {
              resourceId: account.id,
              action: 'password_rejected',
              requestId: context.requestId,
            });
            return rejectAuthentication(credentials());
          }
          if (account.status === 'active' && !this.verified(account, contact))
            return rejectAuthentication(credentials());
          if (
            account.status === 'pending' &&
            !account.publicSignup &&
            !account.initialEmailInvitation
          )
            return rejectAuthentication(credentials());
          account = await this.accounts.save(tx, {
            ...account,
            failedLoginAttempts: 0,
            lockedUntil: null,
          });
          return this.issue(
            tx,
            context,
            contact,
            account.status === 'pending' ? 'REGISTRATION_OTP' : 'LOGIN_OTP',
            account,
            true,
          );
        }
        const pending = Boolean(account && this.initialPhoneSignup(account, contact));
        const eligible = Boolean(
          account &&
            allowed &&
            this.unlocked(account) &&
            (pending || (account.status === 'active' && this.verified(account, contact))),
        );
        return this.issue(
          tx,
          context,
          contact,
          pending && eligible ? 'REGISTRATION_OTP' : 'LOGIN_OTP',
          eligible ? account : undefined,
          eligible,
          true,
        );
      });
      return unwrapAuthentication(outcome);
    });
  }
  async forgotPassword(
    input: unknown,
    context: AuthenticationContext,
  ): Promise<OtpChallengeResponse> {
    return this.padded(async () => {
      const body = inputObject(input, ['channel', 'email', 'phoneNumber']);
      const contact = inputContact(body);
      await this.attempts.admit(
        context.tenantId,
        context.address,
        `${contact.channel}:${contact.destination}`,
        'issue',
      );
      return this.repository.transaction(context.tenantId, async (tx) => {
        await this.selected(tx, contact);
        const account = await this.accounts.byContact(tx, contact);
        const eligible = Boolean(account && this.canRecover(account, contact, context));
        return this.issue(
          tx,
          context,
          contact,
          'PASSWORD_RESET_OTP',
          eligible ? account : undefined,
          eligible,
        );
      });
    });
  }
  private async intentAccount(
    tx: Transaction,
    token: VerificationToken,
    binding: string,
  ): Promise<AuthAccount | undefined> {
    const intent = await this.accounts.intent(tx, token.id);
    if (
      !intent ||
      !intent.eligible ||
      intent.binding !== binding ||
      intent.purpose !== token.purpose ||
      !intent.accountId
    )
      return undefined;
    const account = await this.accounts.get(tx, intent.accountId);
    if (
      !account ||
      account.status === 'disabled' ||
      account.sessionVersion !== intent.accountVersion
    )
      return undefined;
    if (
      !['PHONE_VERIFICATION_OTP', 'EMAIL_CONTACT_OTP'].includes(token.purpose) &&
      !this.owns(account, { channel: token.deliveryChannel, destination: token.deliveryTarget })
    )
      return undefined;
    return account;
  }
  private async markVerified(
    tx: Transaction,
    account: AuthAccount,
    contact: ContactIdentity,
  ): Promise<void> {
    const subject = accountSubject(tx.tenantId, account.id);
    const id = `${account.id}:${contact.channel}`;
    const old = await tx.get<VerifiedContact>('auth_verified_contacts', id);
    const content = {
      subject,
      channel: contact.channel,
      destination: contact.destination,
      verifiedAt: this.now(),
    };
    if (old) await tx.replace('auth_verified_contacts', { ...old, ...content }, old.version);
    else await tx.insert('auth_verified_contacts', { id, ...content });
  }
  async verifyOtp(
    input: unknown,
    context: AuthenticationContext,
  ): Promise<{ authenticated: true }> {
    const body = inputObject(input, ['challengeId', 'code']);
    assertOtpChallengeId(body.challengeId);
    assertOtpCode(body.code);
    const { challengeId, code } = body;
    await this.attempts.admit(context.tenantId, context.address, challengeId, 'verify');
    const result = await this.repository.transaction(context.tenantId, async (tx) => {
      const flow = await this.flow(tx, context);
      const verdict = await this.otp.verify(tx, challengeId, code, context.binding, [
        'REGISTRATION_OTP',
        'LOGIN_OTP',
      ]);
      if ('rejection' in verdict) return verdict;
      const token = verdict.consumed;
      let account = await this.intentAccount(tx, token, context.binding);
      if (
        !account ||
        !this.unlocked(account) ||
        !account.roles.some((role) => context.allowedRoles.includes(role))
      )
        return rejectAuthentication(invalid());
      const contact = contactIdentity(token.deliveryChannel, token.deliveryTarget);
      if (token.purpose === 'REGISTRATION_OTP') {
        if (
          account.status !== 'pending' ||
          (!account.publicSignup &&
            !(account.initialEmailInvitation && contact.channel === 'email'))
        )
          return rejectAuthentication(invalid());
        account = await this.accounts.save(tx, {
          ...account,
          status: 'active',
          initialEmailInvitation: false,
          failedLoginAttempts: 0,
          lockedUntil: null,
          ...(contact.channel === 'email'
            ? { emailVerifiedAt: this.now() }
            : { phoneVerifiedAt: this.now() }),
        });
        await this.markVerified(tx, account, contact);
        const subject = accountSubject(tx.tenantId, account.id);
        const profiles = await tx.list<RepresentativeProfile>('user_profiles', { subject });
        if (!profiles.length)
          await tx.insert<RepresentativeProfile>('user_profiles', {
            subject,
            displayName: account.displayName,
            phone: account.phoneNumber ?? '',
            locale: 'ar',
            timeZone: 'UTC',
          });
        // Remains pending until an explicitly reviewed CRM handoff is installed.
        if (account.roles.includes('client') && account.clientId)
          await tx.insert('auth_provisioning_requests', {
            id: account.clientId,
            state: 'pending',
            clientId: account.clientId,
            displayName: account.displayName,
            email: account.emailVerifiedAt ? account.email : null,
            phone: account.phoneVerifiedAt ? account.phoneNumber : null,
            subject,
          });
      }
      if (account.status !== 'active' || !this.verified(account, contact))
        return rejectAuthentication(invalid());
      if (account.failedLoginAttempts || account.lockedUntil)
        account = await this.accounts.save(tx, {
          ...account,
          failedLoginAttempts: 0,
          lockedUntil: null,
        });
      await tx.replace<AuthenticationFlow>(
        'auth_flows',
        {
          ...flow,
          status: 'authenticated',
          accountId: account.id,
          sessionVersion: account.sessionVersion,
          methods: contact.channel === 'email' ? ['pwd', 'otp'] : ['otp'],
          authenticatedAt: this.now(),
        },
        flow.version,
      );
      await tx.insert('auth_audit_log', {
        resourceId: account.id,
        action: 'otp_verified',
        purpose: token.purpose,
        channel: contact.channel,
        requestId: context.requestId,
      });
      return { authenticated: true as const };
    });
    return unwrapAuthentication(result);
  }
  async resendOtp(
    challengeId: unknown,
    context: AuthenticationContext,
  ): Promise<OtpChallengeResponse> {
    return this.padded(async () => {
      assertOtpChallengeId(challengeId);
      await this.attempts.admit(context.tenantId, context.address, challengeId, 'resend');
      const result = await this.repository.transaction(context.tenantId, async (tx) => {
        await this.flow(tx, context);
        const before = await this.tokens.findChallenge(tx, challengeId);
        if (!before || before.binding !== context.binding) return rejectAuthentication(invalid());
        const account = await this.intentAccount(tx, before, context.binding);
        const intent = await this.accounts.intent(tx, challengeId);
        // A neutral challenge rotates without sending, preserving the public response policy.
        if (
          intent?.eligible &&
          (!account || (before.purpose !== 'PASSWORD_RESET_OTP' && !this.unlocked(account)))
        )
          return rejectAuthentication(invalid());
        const issued = await this.otp.resend(tx, challengeId, context.binding);
        if ('rejection' in issued) return issued;
        if (account && intent?.eligible)
          await this.enqueue(tx, issued, before.subject, before.purpose, before.resends + 1);
        return this.otp.publicChallenge(issued);
      });
      return unwrapAuthentication(result);
    });
  }
  private async invalidateAccount(tx: Transaction, account: AuthAccount): Promise<void> {
    for (const purpose of purposes)
      await this.tokens.invalidateOutstanding(
        tx,
        accountSubject(tx.tenantId, account.id),
        purpose,
        this.now(),
      );
  }
  async resetPassword(input: unknown, context: AuthenticationContext): Promise<{ success: true }> {
    const body = inputObject(input, ['challengeId', 'code', 'password']);
    assertOtpChallengeId(body.challengeId);
    assertOtpCode(body.code);
    const { challengeId, code } = body;
    await this.attempts.admit(context.tenantId, context.address, challengeId, 'verify');
    const passwordHash = await this.passwords.hash(body.password);
    const result = await this.repository.transaction(context.tenantId, async (tx) => {
      await this.flow(tx, context);
      const verdict = await this.otp.verify(tx, challengeId, code, context.binding, [
        'PASSWORD_RESET_OTP',
      ]);
      if ('rejection' in verdict) return verdict;
      const account = await this.intentAccount(tx, verdict.consumed, context.binding);
      if (
        !account ||
        !this.canRecover(
          account,
          {
            channel: verdict.consumed.deliveryChannel,
            destination: verdict.consumed.deliveryTarget,
          },
          context,
        )
      )
        return rejectAuthentication(invalid());
      const changed = await this.accounts.save(tx, {
        ...account,
        passwordHash,
        sessionVersion: account.sessionVersion + 1,
        failedLoginAttempts: 0,
        lockedUntil: null,
      });
      await this.invalidateAccount(tx, changed);
      await tx.insert('auth_audit_log', {
        resourceId: account.id,
        action: 'password_reset',
        requestId: context.requestId,
      });
      // No authenticated flow or session is created by a recovery code.
      // A recovered pending signup still needs the normal login + registration OTP.
      return { success: true as const };
    });
    return unwrapAuthentication(result);
  }
  async requestContact(
    input: unknown,
    principal: Principal,
    context: AuthenticationContext,
  ): Promise<OtpChallengeResponse> {
    const body = inputObject(input, ['channel', 'email', 'phoneNumber', 'password']);
    const contact = inputContact(body);
    const identity = parseAccountSubject(principal.sub);
    if (identity.tenantId !== context.tenantId || principal.tenantId !== context.tenantId)
      throw credentials();
    await this.attempts.admit(
      context.tenantId,
      context.address,
      `${contact.channel}:${contact.destination}`,
      'issue',
    );
    const result = await this.repository.transaction(context.tenantId, async (tx) => {
      const account = await this.accounts.get(tx, identity.id);
      const proof = await this.passwords.verify(account?.passwordHash, body.password);
      if (!account || account.status !== 'active' || !this.unlocked(account))
        return rejectAuthentication(credentials());
      if (!proof) {
        const failures = account.failedLoginAttempts + 1;
        await this.accounts.save(tx, {
          ...account,
          failedLoginAttempts: failures,
          lockedUntil: failures >= 5 ? this.now() + 15 * 60_000 : account.lockedUntil,
        });
        return rejectAuthentication(credentials());
      }
      const owner = await this.accounts.byContact(tx, contact);
      const eligible = !owner || owner.id === account.id;
      return this.issue(
        tx,
        context,
        contact,
        contact.channel === 'email' ? 'EMAIL_CONTACT_OTP' : 'PHONE_VERIFICATION_OTP',
        eligible ? account : undefined,
        eligible,
      );
    });
    return unwrapAuthentication(result);
  }
  async verifyContact(
    input: unknown,
    principal: Principal,
    context: AuthenticationContext,
  ): Promise<{ success: true }> {
    const body = inputObject(input, ['challengeId', 'code']);
    assertOtpChallengeId(body.challengeId);
    assertOtpCode(body.code);
    const { challengeId, code } = body;
    await this.attempts.admit(context.tenantId, context.address, challengeId, 'verify');
    const result = await this.repository.transaction(context.tenantId, async (tx) => {
      await this.flow(tx, context);
      const verdict = await this.otp.verify(tx, challengeId, code, context.binding, [
        'PHONE_VERIFICATION_OTP',
        'EMAIL_CONTACT_OTP',
      ]);
      if ('rejection' in verdict) return verdict;
      const token = verdict.consumed;
      const account = await this.intentAccount(tx, token, context.binding);
      if (
        !account ||
        account.status !== 'active' ||
        accountSubject(tx.tenantId, account.id) !== principal.sub ||
        principal.tenantId !== tx.tenantId
      )
        return rejectAuthentication(invalid());
      const contact = contactIdentity(token.deliveryChannel, token.deliveryTarget);
      const owner = await this.accounts.byContact(tx, contact);
      if (owner && owner.id !== account.id) return rejectAuthentication(invalid());
      const changed = await this.accounts.save(tx, {
        ...account,
        failedLoginAttempts: 0,
        lockedUntil: null,
        ...(contact.channel === 'email'
          ? { email: contact.destination, emailVerifiedAt: this.now() }
          : { phoneNumber: contact.destination, phoneVerifiedAt: this.now() }),
      });
      await this.markVerified(tx, changed, contact);
      await this.invalidateAccount(tx, changed);
      await tx.insert('auth_audit_log', {
        resourceId: account.id,
        action: 'contact_verified',
        channel: contact.channel,
        requestId: context.requestId,
      });
      return { success: true as const };
    });
    return unwrapAuthentication(result);
  }
  async completed(
    context: AuthenticationContext,
  ): Promise<{ subject: string; version: number; methods: string[]; authenticatedAt: number }> {
    return this.repository.transaction(context.tenantId, async (tx) => {
      const flow = await this.accounts.flow(tx, context.binding);
      if (
        !flow ||
        flow.expiresAt <= this.now() ||
        flow.status !== 'authenticated' ||
        !flow.accountId ||
        flow.authenticatedAt === null
      )
        throw invalid();
      const account = await this.accounts.get(tx, flow.accountId);
      if (
        !account ||
        account.status !== 'active' ||
        account.sessionVersion !== flow.sessionVersion ||
        !account.roles.some((role) => context.allowedRoles.includes(role))
      )
        throw invalid();
      return {
        subject: accountSubject(tx.tenantId, account.id),
        version: account.sessionVersion,
        methods: flow.methods,
        authenticatedAt: flow.authenticatedAt,
      };
    });
  }
}
