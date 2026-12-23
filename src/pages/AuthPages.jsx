import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  Phone,
  RefreshCw,
  ShieldCheck,
  User,
} from 'lucide-react';
import { assets } from '../assets/images';
import { companyInfo } from '../data/siteData';
import { useLanguage } from '../i18n/LanguageProvider';
import { AppLink, useRouter } from '../router/RouterContext';
import { TurnstileWidget } from '../components/TurnstileWidget';
import {
  confirmPasswordReset,
  loginWithPassword,
  logoutUser,
  requestLoginOtp,
  requestPasswordResetOtp,
  requestSignupOtp,
  verifyLoginOtp,
  verifySignupOtp,
} from '../services/authApi';

function AuthSplitShell({ badge, titleLead, titleAccent, subtitle, children }) {
  const { t } = useLanguage();
  return (
    <section className="section page-hero-surface">
      <div className="container">
        <div className="auth-layout">
          <div className="auth-showcase">
            <span className="eyebrow-badge">
              <ShieldCheck size={15} aria-hidden="true" />
              {badge}
            </span>

            <h1 className="page-title">
              {titleLead} <span className="text-accent">{titleAccent}</span>
            </h1>

            <p className="section-subtitle">{subtitle}</p>

            <div className="auth-showcase__media">
              <img
                src={assets.heroDoctor}
                alt={t('hero.imgAlt')}
                className="auth-showcase__img"
              />
            </div>

            <div className="auth-trust-row">
              <span className="card-pill-tag">{t('auth.secureBadge')}</span>
              <span className="card-pill-tag">{t('auth.emailOtpBadge')}</span>
              <span className="card-pill-tag">
                {t('auth.supportBadge', { hours: companyInfo.supportHours })}
              </span>
            </div>
          </div>

          <div className="card auth-card">{children}</div>
        </div>
      </div>
    </section>
  );
}

function AuthStatusAlerts({ error, success }) {
  return (
    <>
      {error && (
        <div className="auth-error-box" role="alert">
          <AlertCircle size={17} aria-hidden="true" style={{ flexShrink: 0, marginTop: '2px' }} />
          <span>{error}</span>
        </div>
      )}
      {success && (
        <div className="auth-success-box" role="status">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
            <CheckCircle2 size={17} className="text-primary-brand" aria-hidden="true" />
            <span>{success}</span>
          </span>
        </div>
      )}
    </>
  );
}

/**
 * Shared 6-digit OTP verification step used by Sign Up, Email OTP Login,
 * and Password Reset flows.
 */
function OtpVerificationStep({
  challenge,
  otp,
  onOtpChange,
  onSubmit,
  onResend,
  onBack,
  submitLabel,
  submitting,
  resending,
  resendAction,
  backLabel,
  descriptionKey = 'auth.otpDesc',
  extraFields = null,
  rememberMe,
  onRememberMeChange,
}) {
  const { t } = useLanguage();
  const [cooldown, setCooldown] = useState(challenge?.resendCooldownSeconds ?? 45);
  const [resendToken, setResendToken] = useState('');
  const [resendResetSignal, setResendResetSignal] = useState(0);

  useEffect(() => {
    setCooldown(challenge?.resendCooldownSeconds ?? 45);
    setResendToken('');
    setResendResetSignal((n) => n + 1);
  }, [challenge?.challengeId, challenge?.resendCooldownSeconds]);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setInterval(() => {
      setCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  const handleResendClick = async () => {
    if (cooldown > 0 || resending) return;
    await onResend(resendToken, () => {
      setResendToken('');
      setResendResetSignal((n) => n + 1);
    });
  };

  return (
    <form className="auth-form" onSubmit={onSubmit}>
      <div className="auth-otp-box">
        <div>
          <div className="tip-row-card__title">{t('auth.otpTitle')}</div>
          <p className="benefit-card__desc" style={{ marginTop: '4px' }}>
            {t(descriptionKey, {
              email: challenge?.maskedEmail || '',
              minutes: Math.round((challenge?.expiresInSeconds || 600) / 60),
            })}
          </p>
        </div>

        <label className="field-group">
          <span className="field-label">{t('auth.otpLabel')}</span>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            className="form-input auth-otp-input"
            placeholder="000000"
            value={otp}
            onChange={(e) => onOtpChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
            required
          />
        </label>

        {extraFields}

        {typeof rememberMe === 'boolean' && onRememberMeChange && (
          <label className="cookie-inline-toggle">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => onRememberMeChange(e.target.checked)}
            />
            <span>{t('auth.remember30')}</span>
          </label>
        )}

        <button
          type="submit"
          className="btn btn--primary"
          style={{ width: '100%' }}
          disabled={submitting || otp.length !== 6}
        >
          {submitting ? t('auth.verifyingOtp') : submitLabel}
          <ArrowRight size={17} aria-hidden="true" />
        </button>
      </div>

      {cooldown > 0 ? (
        <div className="auth-row-between">
          <button type="button" className="auth-link-btn" onClick={onBack}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              <ArrowLeft size={14} aria-hidden="true" />
              {backLabel}
            </span>
          </button>
          <span className="benefit-card__desc">{t('auth.resendIn', { seconds: cooldown })}</span>
        </div>
      ) : (
        <div className="auth-form" style={{ gap: 'var(--space-sm)' }}>
          <TurnstileWidget
            action={resendAction}
            resetSignal={resendResetSignal}
            onVerify={(token) => setResendToken(token)}
            onExpire={() => setResendToken('')}
            onError={() => setResendToken('')}
          />
          <div className="auth-row-between">
            <button type="button" className="auth-link-btn" onClick={onBack}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <ArrowLeft size={14} aria-hidden="true" />
                {backLabel}
              </span>
            </button>
            <button
              type="button"
              className="auth-link-btn"
              disabled={resending || !resendToken}
              onClick={handleResendClick}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                <RefreshCw size={14} aria-hidden="true" />
                {resending ? t('auth.sending') : t('auth.resendOtp')}
              </span>
            </button>
          </div>
        </div>
      )}
    </form>
  );
}

/**
 * Dedicated Login Page (/login)
 */
export function LoginPage({ currentUser, onAuthSuccess, onLogout }) {
  const { navigate } = useRouter();
  const { t } = useLanguage();
  const [mode, setMode] = useState('password'); // 'password' | 'otp' | 'reset'
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [otpEmail, setOtpEmail] = useState('');
  const [resetEmail, setResetEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);

  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [challenge, setChallenge] = useState(null);
  const [challengePurpose, setChallengePurpose] = useState('login');
  const [otp, setOtp] = useState('');

  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const resetSecurityToken = () => {
    setTurnstileToken('');
    setTurnstileReset((n) => n + 1);
  };

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setChallenge(null);
    setOtp('');
    setError('');
    setSuccess('');
    resetSecurityToken();
  };

  const completeAuth = (user) => {
    onAuthSuccess?.(user);
    navigate('/');
  };

  const handlePasswordLogin = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!turnstileToken) {
      setError(t('common.securityCheckRequired'));
      return;
    }

    setLoading(true);
    try {
      const res = await loginWithPassword({
        identifier,
        password,
        rememberMe,
        turnstileToken,
      });

      if (res.requiresOtp) {
        setChallenge(res);
        setChallengePurpose('login');
        setOtpEmail(identifier.includes('@') ? identifier : '');
        setOtp('');
        setSuccess(t('auth.otpSentTo', { email: res.maskedEmail }));
        return;
      }

      completeAuth(res.user);
    } catch (err) {
      setError(err.message);
      resetSecurityToken();
    } finally {
      setLoading(false);
    }
  };

  const handleRequestLoginOtp = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!turnstileToken) {
      setError(t('common.securityCheckRequired'));
      return;
    }

    setLoading(true);
    try {
      const res = await requestLoginOtp({ email: otpEmail, turnstileToken });
      setChallenge(res);
      setChallengePurpose('login');
      setOtp('');
      setSuccess(t('auth.loginOtpSentTo', { email: res.maskedEmail }));
    } catch (err) {
      setError(err.message);
      resetSecurityToken();
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyLoginOtp = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await verifyLoginOtp({
        challengeId: challenge.challengeId,
        otp,
        rememberMe,
      });
      completeAuth(res.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleResendLoginOtp = async (freshToken, resetResendWidget) => {
    setError('');
    setSuccess('');
    setResending(true);
    try {
      const targetEmail = otpEmail || identifier;
      const res = await requestLoginOtp({ email: targetEmail, turnstileToken: freshToken });
      setChallenge(res);
      setOtp('');
      setSuccess(t('auth.newOtpSentIfRegistered', { email: res.maskedEmail }));
    } catch (err) {
      setError(err.message);
      resetResendWidget();
    } finally {
      setResending(false);
    }
  };

  const handleRequestResetOtp = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!turnstileToken) {
      setError(t('common.securityCheckRequired'));
      return;
    }

    setLoading(true);
    try {
      const res = await requestPasswordResetOtp({ email: resetEmail, turnstileToken });
      setChallenge(res);
      setChallengePurpose('reset');
      setOtp('');
      setNewPassword('');
      setSuccess(t('auth.resetOtpSentTo', { email: res.maskedEmail }));
    } catch (err) {
      setError(err.message);
      resetSecurityToken();
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmReset = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await confirmPasswordReset({
        challengeId: challenge.challengeId,
        otp,
        newPassword,
      });
      completeAuth(res.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleResendResetOtp = async (freshToken, resetResendWidget) => {
    setError('');
    setSuccess('');
    setResending(true);
    try {
      const res = await requestPasswordResetOtp({
        email: resetEmail,
        turnstileToken: freshToken,
      });
      setChallenge(res);
      setOtp('');
      setSuccess(t('auth.newOtpSentIfRegistered', { email: res.maskedEmail }));
    } catch (err) {
      setError(err.message);
      resetResendWidget();
    } finally {
      setResending(false);
    }
  };

  const handleSignOutCurrent = async () => {
    try {
      await logoutUser();
    } finally {
      onLogout?.();
    }
  };

  return (
    <AuthSplitShell
      badge={t('auth.loginBadge')}
      titleLead={t('auth.loginTitleLead')}
      titleAccent={t('auth.loginTitleAccent')}
      subtitle={t('auth.loginSubtitle')}
    >
      <div className="auth-card__header">
        <h2 className="auth-card__title">{t('auth.accountLogin')}</h2>
        <p className="benefit-card__desc">
          {t('auth.newToMedicsys')}{' '}
          <AppLink to="/signup" className="text-primary-brand" style={{ fontWeight: 600 }}>
            {t('auth.createAccountLink')}
          </AppLink>
        </p>
      </div>

      {currentUser && (
        <div className="auth-success-box">
          <span>
            {t('auth.signedInAs', { name: currentUser.fullName, email: currentUser.email })}
          </span>
          <div style={{ display: 'flex', gap: 'var(--space-sm)' }}>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => navigate('/account')}
            >
              {t('auth.myAccount')}
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={handleSignOutCurrent}
            >
              {t('auth.signOut')}
            </button>
          </div>
        </div>
      )}

      {mode !== 'reset' && !challenge && (
        <div className="auth-mode-tabs" role="tablist" aria-label={t('auth.methodAria')}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'password'}
            className={`auth-mode-tab ${mode === 'password' ? 'auth-mode-tab--active' : ''}`}
            onClick={() => switchMode('password')}
          >
            <Lock size={15} aria-hidden="true" />
            <span>{t('auth.tabPassword')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'otp'}
            className={`auth-mode-tab ${mode === 'otp' ? 'auth-mode-tab--active' : ''}`}
            onClick={() => switchMode('otp')}
          >
            <KeyRound size={15} aria-hidden="true" />
            <span>{t('auth.tabEmailOtp')}</span>
          </button>
        </div>
      )}

      <AuthStatusAlerts error={error} success={success} />

      {challenge && challengePurpose === 'login' && (
        <OtpVerificationStep
          challenge={challenge}
          otp={otp}
          onOtpChange={setOtp}
          onSubmit={handleVerifyLoginOtp}
          onResend={handleResendLoginOtp}
          onBack={() => {
            setChallenge(null);
            setOtp('');
            setError('');
            setSuccess('');
            resetSecurityToken();
          }}
          submitLabel={t('auth.verifySignIn')}
          submitting={loading}
          resending={resending}
          resendAction="login_otp"
          backLabel={t('auth.backSignIn')}
          descriptionKey={mode === 'password' ? 'auth.otpDesc' : 'auth.otpDescIfRegistered'}
          rememberMe={rememberMe}
          onRememberMeChange={setRememberMe}
        />
      )}

      {challenge && challengePurpose === 'reset' && (
        <OtpVerificationStep
          challenge={challenge}
          otp={otp}
          onOtpChange={setOtp}
          onSubmit={handleConfirmReset}
          onResend={handleResendResetOtp}
          onBack={() => {
            setChallenge(null);
            setOtp('');
            setError('');
            setSuccess('');
            resetSecurityToken();
          }}
          submitLabel={t('auth.resetSignIn')}
          submitting={loading}
          resending={resending}
          resendAction="reset_password"
          backLabel={t('auth.changeEmail')}
          descriptionKey="auth.otpDescIfRegistered"
          extraFields={
            <label className="field-group">
              <span className="field-label">{t('auth.newPasswordLabel')}</span>
              <div className="input-with-icon">
                <Lock size={17} className="input-icon" aria-hidden="true" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  className="form-input form-input--with-icon form-input--with-end"
                  placeholder={t('auth.minPassword')}
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  required
                />
                <button
                  type="button"
                  className="input-end-btn"
                  aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                  onClick={() => setShowPassword((prev) => !prev)}
                >
                  {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
            </label>
          }
        />
      )}

      {!challenge && mode === 'password' && (
        <form className="auth-form" onSubmit={handlePasswordLogin}>
          <label className="field-group">
            <span className="field-label">{t('auth.identifierLabel')}</span>
            <div className="input-with-icon">
              <Mail size={17} className="input-icon" aria-hidden="true" />
              <input
                type="text"
                className="form-input form-input--with-icon"
                placeholder="name@example.com or +91 98XXXXXXXX"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                required
              />
            </div>
          </label>

          <label className="field-group">
            <span className="field-label">{t('auth.passwordLabel')}</span>
            <div className="input-with-icon">
              <Lock size={17} className="input-icon" aria-hidden="true" />
              <input
                type={showPassword ? 'text' : 'password'}
                className="form-input form-input--with-icon form-input--with-end"
                placeholder={t('auth.passwordPlaceholder')}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <button
                type="button"
                className="input-end-btn"
                aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                onClick={() => setShowPassword((prev) => !prev)}
              >
                {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
          </label>

          <div className="auth-row-between">
            <label className="cookie-inline-toggle">
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
              />
              <span>{t('auth.remember')}</span>
            </label>
            <button
              type="button"
              className="auth-link-btn"
              onClick={() => {
                setResetEmail(identifier.includes('@') ? identifier : '');
                switchMode('reset');
              }}
            >
              {t('auth.forgotPassword')}
            </button>
          </div>

          <TurnstileWidget
            action="login_password"
            resetSignal={turnstileReset}
            onVerify={(token) => setTurnstileToken(token)}
            onExpire={() => setTurnstileToken('')}
            onError={(msg) => {
              setTurnstileToken('');
              if (msg) setError(msg);
            }}
          />

          <button
            type="submit"
            className="btn btn--accent"
            style={{ width: '100%' }}
            disabled={loading || !turnstileToken}
          >
            {loading ? t('auth.signingIn') : t('auth.signIn')}
            <ArrowRight size={17} aria-hidden="true" />
          </button>
        </form>
      )}

      {!challenge && mode === 'otp' && (
        <form className="auth-form" onSubmit={handleRequestLoginOtp}>
          <label className="field-group">
            <span className="field-label">{t('auth.registeredEmail')}</span>
            <div className="input-with-icon">
              <Mail size={17} className="input-icon" aria-hidden="true" />
              <input
                type="email"
                className="form-input form-input--with-icon"
                placeholder="you@example.com"
                value={otpEmail}
                onChange={(e) => setOtpEmail(e.target.value)}
                required
              />
            </div>
          </label>

          <TurnstileWidget
            action="login_otp"
            resetSignal={turnstileReset}
            onVerify={(token) => setTurnstileToken(token)}
            onExpire={() => setTurnstileToken('')}
            onError={(msg) => {
              setTurnstileToken('');
              if (msg) setError(msg);
            }}
          />

          <button
            type="submit"
            className="btn btn--primary"
            style={{ width: '100%' }}
            disabled={loading || !turnstileToken}
          >
            {loading ? t('auth.sendingOtp') : t('auth.sendLoginOtp')}
            <ArrowRight size={17} aria-hidden="true" />
          </button>
        </form>
      )}

      {!challenge && mode === 'reset' && (
        <form className="auth-form" onSubmit={handleRequestResetOtp}>
          <div className="demo-notice">{t('auth.resetHint')}</div>

          <label className="field-group">
            <span className="field-label">{t('auth.registeredEmail')}</span>
            <div className="input-with-icon">
              <Mail size={17} className="input-icon" aria-hidden="true" />
              <input
                type="email"
                className="form-input form-input--with-icon"
                placeholder="you@example.com"
                value={resetEmail}
                onChange={(e) => setResetEmail(e.target.value)}
                required
              />
            </div>
          </label>

          <TurnstileWidget
            action="reset_password"
            resetSignal={turnstileReset}
            onVerify={(token) => setTurnstileToken(token)}
            onExpire={() => setTurnstileToken('')}
            onError={(msg) => {
              setTurnstileToken('');
              if (msg) setError(msg);
            }}
          />

          <button
            type="submit"
            className="btn btn--primary"
            style={{ width: '100%' }}
            disabled={loading || !turnstileToken}
          >
            {loading ? t('auth.sendingResetOtp') : t('auth.sendResetOtp')}
            <ArrowRight size={17} aria-hidden="true" />
          </button>

          <div>
            <button
              type="button"
              className="auth-link-btn"
              onClick={() => switchMode('password')}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <ArrowLeft size={14} aria-hidden="true" />
                {t('auth.backPasswordLogin')}
              </span>
            </button>
          </div>
        </form>
      )}

      <p className="auth-legal-note">
        {t('auth.legalLead')}{' '}
        <AppLink to="/terms-and-conditions" className="text-primary-brand">
          {t('footer.link.terms')}
        </AppLink>{' '}
        {t('cookie.andWord')}{' '}
        <AppLink to="/privacy-policy" className="text-primary-brand">
          {t('cookie.privacyPolicy')}
        </AppLink>
        .
      </p>
    </AuthSplitShell>
  );
}

/**
 * Dedicated Sign Up Page (/signup)
 */
export function SignupPage({ currentUser, onAuthSuccess, onLogout }) {
  const { navigate } = useRouter();
  const { t } = useLanguage();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [agreed, setAgreed] = useState(true);
  const [rememberMe, setRememberMe] = useState(true);

  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [challenge, setChallenge] = useState(null);
  const [otp, setOtp] = useState('');

  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const resetSecurityToken = () => {
    setTurnstileToken('');
    setTurnstileReset((n) => n + 1);
  };

  const handleRequestOtp = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!turnstileToken) {
      setError(t('common.securityCheckRequired'));
      return;
    }

    setLoading(true);
    try {
      const res = await requestSignupOtp({
        fullName,
        email,
        phone,
        password,
        acceptedPolicies: agreed,
        turnstileToken,
      });
      setChallenge(res);
      setOtp('');
      setSuccess(t('auth.otpSentTo', { email: res.maskedEmail }));
    } catch (err) {
      setError(err.message);
      resetSecurityToken();
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await verifySignupOtp({
        challengeId: challenge.challengeId,
        otp,
        rememberMe,
      });
      onAuthSuccess?.(res.user);
      navigate('/');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleResendOtp = async (freshToken, resetResendWidget) => {
    setError('');
    setSuccess('');
    setResending(true);
    try {
      const res = await requestSignupOtp({
        fullName,
        email,
        phone,
        password,
        acceptedPolicies: agreed,
        turnstileToken: freshToken,
      });
      setChallenge(res);
      setOtp('');
      setSuccess(t('auth.newOtpSentTo', { email: res.maskedEmail }));
    } catch (err) {
      setError(err.message);
      resetResendWidget();
    } finally {
      setResending(false);
    }
  };

  const handleSignOutCurrent = async () => {
    try {
      await logoutUser();
    } finally {
      onLogout?.();
    }
  };

  return (
    <AuthSplitShell
      badge={t('auth.signupBadge')}
      titleLead={t('auth.signupTitleLead')}
      titleAccent={t('auth.signupTitleAccent')}
      subtitle={t('auth.signupSubtitle')}
    >
      <div className="auth-card__header">
        <h2 className="auth-card__title">{t('auth.createAccountTitle')}</h2>
        <p className="benefit-card__desc">
          {t('auth.alreadyRegistered')}{' '}
          <AppLink to="/login" className="text-primary-brand" style={{ fontWeight: 600 }}>
            {t('auth.signInHere')}
          </AppLink>
        </p>
      </div>

      {currentUser && (
        <div className="auth-success-box">
          <span>
            {t('auth.signedInAs', { name: currentUser.fullName, email: currentUser.email })}
          </span>
          <div style={{ display: 'flex', gap: 'var(--space-sm)' }}>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => navigate('/account')}
            >
              {t('auth.myAccount')}
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={handleSignOutCurrent}
            >
              {t('auth.signOut')}
            </button>
          </div>
        </div>
      )}

      <AuthStatusAlerts error={error} success={success} />

      {challenge ? (
        <OtpVerificationStep
          challenge={challenge}
          otp={otp}
          onOtpChange={setOtp}
          onSubmit={handleVerifyOtp}
          onResend={handleResendOtp}
          onBack={() => {
            setChallenge(null);
            setOtp('');
            setError('');
            setSuccess('');
            resetSecurityToken();
          }}
          submitLabel={t('auth.verifyCreate')}
          submitting={loading}
          resending={resending}
          resendAction="signup"
          backLabel={t('auth.editRegDetails')}
          rememberMe={rememberMe}
          onRememberMeChange={setRememberMe}
        />
      ) : (
        <form className="auth-form" onSubmit={handleRequestOtp}>
          <label className="field-group">
            <span className="field-label">{t('common.fullName')}</span>
            <div className="input-with-icon">
              <User size={17} className="input-icon" aria-hidden="true" />
              <input
                type="text"
                className="form-input form-input--with-icon"
                placeholder={t('common.enterFullName')}
                minLength={2}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                required
              />
            </div>
          </label>

          <div className="auth-two-col">
            <label className="field-group">
              <span className="field-label">{t('auth.emailLabel')}</span>
              <div className="input-with-icon">
                <Mail size={17} className="input-icon" aria-hidden="true" />
                <input
                  type="email"
                  className="form-input form-input--with-icon"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>
            </label>

            <label className="field-group">
              <span className="field-label">{t('common.mobileNumber')}</span>
              <div className="input-with-icon">
                <Phone size={17} className="input-icon" aria-hidden="true" />
                <input
                  type="tel"
                  className="form-input form-input--with-icon"
                  placeholder="+91 98XXXXXXXX"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  required
                />
              </div>
            </label>
          </div>

          <label className="field-group">
            <span className="field-label">{t('auth.createPassword')}</span>
            <div className="input-with-icon">
              <Lock size={17} className="input-icon" aria-hidden="true" />
              <input
                type={showPassword ? 'text' : 'password'}
                className="form-input form-input--with-icon form-input--with-end"
                placeholder={t('auth.minPassword')}
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <button
                type="button"
                className="input-end-btn"
                aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                onClick={() => setShowPassword((prev) => !prev)}
              >
                {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
          </label>

          <label className="cookie-inline-toggle">
            <input
              type="checkbox"
              checked={agreed}
              onChange={(e) => setAgreed(e.target.checked)}
              required
            />
            <span>
              {t('auth.acceptLead')}{' '}
              <AppLink to="/terms-and-conditions" className="text-primary-brand">
                {t('footer.link.terms')}
              </AppLink>
              ,{' '}
              <AppLink to="/privacy-policy" className="text-primary-brand">
                {t('cookie.privacyPolicy')}
              </AppLink>
              , {t('cookie.andWord')}{' '}
              <AppLink to="/refund-policy" className="text-primary-brand">
                {t('about.refundPolicy')}
              </AppLink>
              .
            </span>
          </label>

          <TurnstileWidget
            action="signup"
            resetSignal={turnstileReset}
            onVerify={(token) => setTurnstileToken(token)}
            onExpire={() => setTurnstileToken('')}
            onError={(msg) => {
              setTurnstileToken('');
              if (msg) setError(msg);
            }}
          />

          <button
            type="submit"
            className="btn btn--primary"
            style={{ width: '100%' }}
            disabled={loading || !turnstileToken}
          >
            {loading ? t('auth.sendingVerifyOtp') : t('auth.sendVerifyOtp')}
            <ArrowRight size={17} aria-hidden="true" />
          </button>
        </form>
      )}
    </AuthSplitShell>
  );
}
