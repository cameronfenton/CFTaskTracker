import { useState } from 'react';

export default function AuthScreen({ onAuthenticate, apiRequest, inviteToken = '', theme = 'light' }) {
  const [mode, setMode] = useState('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const registering = mode === 'register';

  const submit = async (event) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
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
      setError(requestError.message || 'Could not sign in. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className={`auth-page ${theme === 'dark' ? 'theme-dark' : ''}`}>
      <section className="auth-card">
        <a className="brand auth-brand" href="/" aria-label="CFTaskTracker home"><span className="brand-mark" aria-hidden="true">CF</span><span><strong>CFTaskTracker</strong><small>Work, in good flow.</small></span></a>
        <div className="auth-heading"><p className="eyebrow">{inviteToken ? 'WORKSPACE INVITATION' : 'YOUR WORKSPACE, IN SYNC'}</p><h1>{registering ? 'Create your account' : 'Welcome back'}</h1><p>{inviteToken ? 'Create an account to join your teammate’s workspace.' : registering ? 'Start a workspace and bring your projects together.' : 'Sign in to continue to your projects.'}</p></div>
        <form className="auth-form" onSubmit={submit}>
          {registering && <label>Your name<input required autoComplete="name" minLength="2" maxLength="80" value={name} onChange={(event) => setName(event.target.value)} placeholder="Jane Smith" /></label>}
          <label>Email address<input required type="email" autoComplete="email" maxLength="254" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" /></label>
          <label>Password<input required type="password" autoComplete={registering ? 'new-password' : 'current-password'} minLength={registering ? 12 : 1} maxLength="128" value={password} onChange={(event) => setPassword(event.target.value)} placeholder={registering ? 'At least 12 characters' : 'Your password'} /></label>
          {error && <p className="auth-error" role="alert">{error}</p>}
          <button className="button button-primary auth-submit" type="submit" disabled={busy}>{busy ? 'Please wait…' : registering ? 'Create account' : 'Sign in'}</button>
        </form>
        <p className="auth-switch">{registering ? 'Already have an account?' : 'New to CFTaskTracker?'} <button type="button" onClick={() => { setMode(registering ? 'login' : 'register'); setError(''); }}>{registering ? 'Sign in' : 'Create an account'}</button></p>
      </section>
    </main>
  );
}
