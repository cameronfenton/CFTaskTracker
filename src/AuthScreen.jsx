import { useState } from 'react';

export default function AuthScreen({ onAuthenticate, apiRequest, inviteToken = '', resetToken = '', theme = 'light' }) {
  const [mode, setMode] = useState(resetToken ? 'reset' : 'login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const registering = mode === 'register';
  const resetting = mode === 'reset';
  const forgot = mode === 'forgot';

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setError('');
    setNotice('');
    setPassword('');
    setConfirmPassword('');
  };

  const submit = async (event) => {
    event.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      if (forgot) {
        await apiRequest('/api/auth/forgot-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        });
        setNotice('If an account exists for that email, a password reset link is on its way. Check your inbox.');
        return;
      }
      if (resetting) {
        if (password !== confirmPassword) {
          setError('Passwords do not match.');
          return;
        }
        const result = await apiRequest('/api/auth/reset-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: resetToken, password }),
        });
        try { window.history.replaceState({}, '', window.location.pathname); } catch { /* History may be unavailable. */ }
        setNotice(result?.message || 'Password updated. Sign in with your new password.');
        setMode('login');
        setPassword('');
        setConfirmPassword('');
        return;
      }
      let payload = await apiRequest(`/api/auth/${registering ? 'register' : 'login'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, password, ...(inviteToken ? { inviteToken } : {}) }),
      });
      if (inviteToken && !registering) {
        payload = await apiRequest('/api/invitations/accept', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ inviteToken }),
        });
      }
      onAuthenticate(payload);
    } catch (requestError) {
      setError(requestError.message || (forgot ? 'Could not start the reset. Try again.' : resetting ? 'Could not reset the password. The link may be invalid or expired.' : 'Could not sign in. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  const heading = resetting
    ? { eyebrow: 'ACCOUNT RECOVERY', title: 'Choose a new password', text: 'Set a new password for your account. Your other sessions will be signed out.' }
    : forgot
      ? { eyebrow: 'ACCOUNT RECOVERY', title: 'Reset your password', text: 'Enter your email and we’ll send you a link to choose a new password.' }
      : { eyebrow: inviteToken ? 'WORKSPACE INVITATION' : 'YOUR WORKSPACE, IN SYNC', title: registering ? 'Create your account' : 'Welcome back', text: inviteToken ? 'Create an account to join your teammate’s workspace.' : registering ? 'Start a workspace and bring your projects together.' : 'Sign in to continue to your projects.' };

  return (
    <main className={`auth-page ${theme === 'dark' ? 'theme-dark' : ''}`}>
      <section className="auth-card">
        <a className="brand auth-brand" href="/" aria-label="CFTaskTracker home"><span className="brand-mark" aria-hidden="true">CF</span><span><strong>CFTaskTracker</strong><small>Work, in good flow.</small></span></a>
        <div className="auth-heading"><p className="eyebrow">{heading.eyebrow}</p><h1>{heading.title}</h1><p>{heading.text}</p></div>
        <form className="auth-form" onSubmit={submit} data-testid="auth-form">
          {registering && <label>Your name<input required autoComplete="name" minLength="2" maxLength="80" value={name} onChange={(event) => setName(event.target.value)} placeholder="Jane Smith" /></label>}
          {(registering || forgot || (!resetting && mode === 'login')) && <label>Email address<input required type="email" autoComplete="email" maxLength="254" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" data-testid="auth-email" /></label>}
          {resetting && <label>New password<input required type="password" autoComplete="new-password" minLength="12" maxLength="128" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 12 characters" data-testid="reset-password" /></label>}
          {resetting && <label>Confirm new password<input required type="password" autoComplete="new-password" minLength="12" maxLength="128" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} placeholder="Repeat the new password" data-testid="reset-password-confirm" /></label>}
          {!resetting && <label>Password<input required type="password" autoComplete={registering ? 'new-password' : 'current-password'} minLength={registering ? 12 : 1} maxLength="128" value={password} onChange={(event) => setPassword(event.target.value)} placeholder={registering ? 'At least 12 characters' : 'Your password'} data-testid="auth-password" /></label>}
          {!registering && !forgot && !resetting && <div className="auth-forgot-row"><button type="button" className="auth-forgot-link" data-testid="forgot-password-link" onClick={() => switchMode('forgot')}>Forgot password?</button></div>}
          {error && <p className="auth-error" role="alert" data-testid="auth-error">{error}</p>}
          {notice && <p className="auth-notice" role="status" data-testid="auth-notice">{notice}</p>}
          <button className="button button-primary auth-submit" type="submit" disabled={busy} data-testid="auth-submit">{busy ? 'Please wait…' : resetting ? 'Update password' : forgot ? 'Send reset link' : registering ? 'Create account' : 'Sign in'}</button>
        </form>
        <p className="auth-switch">
          {resetting ? 'Remembered it?' : forgot ? 'Already asked for a link?' : registering ? 'Already have an account?' : 'New to CFTaskTracker?'}{' '}
          <button type="button" data-testid="auth-switch" onClick={() => { if (resetting) { try { window.history.replaceState({}, '', window.location.pathname); } catch { /* History may be unavailable. */ } } switchMode(resetting || forgot ? 'login' : registering ? 'login' : 'register'); }}>{resetting || forgot ? 'Sign in' : registering ? 'Sign in' : 'Create an account'}</button>
        </p>
      </section>
    </main>
  );
}