import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import axios from 'axios';

const apiUrl = import.meta.env.VITE_API_URL || 'http://localhost:5000';
const inputStyle = 'w-full rounded-xl border border-gray-700 bg-dark-900 px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-brand-500';

export default function PasswordRecovery({ reset = false }) {
  const location = useLocation();
  const token = new URLSearchParams(location.hash.slice(1)).get('token');
  const [email, setEmail] = useState(location.state?.email || '');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    if (reset && password !== confirmation) {
      setError('The passwords don’t match.');
      return;
    }

    setSubmitting(true);
    const endpoint = reset ? 'reset-password' : 'forgot-password';
    try {
      const { data } = await axios.post(
        `${apiUrl}/api/auth/${endpoint}`,
        reset ? { token, password } : { email },
        { timeout: 15000 },
      );
      setMessage(data.message);
      setPassword('');
      setConfirmation('');
    } catch (requestError) {
      setError(requestError.response?.data?.error || 'Something went wrong. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-dark-900 px-4 py-8">
      <section className="w-full max-w-md space-y-6 rounded-2xl border border-gray-800 bg-dark-800 p-8 shadow-2xl">
        <h1 className="text-center text-3xl font-bold text-white">
          {reset ? 'Reset your password' : 'Forgot your password?'}
        </h1>
        {message ? (
          <p role="status" className="rounded-lg bg-green-500/10 p-3 text-sm text-green-400">{message}</p>
        ) : reset && !token ? (
          <p role="alert" className="text-sm text-red-400">Open the link from your reset email or request a new one.</p>
        ) : (
          <form className="space-y-4" onSubmit={handleSubmit}>
            {reset ? (
              <>
                <label className="block space-y-2 text-sm text-gray-300">
                  <span>New password</span>
                  <input className={inputStyle} type="password" autoComplete="new-password" minLength={8} required
                    value={password} onChange={event => setPassword(event.target.value)} />
                </label>
                <label className="block space-y-2 text-sm text-gray-300">
                  <span>Confirm new password</span>
                  <input className={inputStyle} type="password" autoComplete="new-password" required
                    value={confirmation} onChange={event => setConfirmation(event.target.value)} />
                </label>
              </>
            ) : (
              <label className="block space-y-2 text-sm text-gray-300">
                <span>Email address</span>
                <input className={inputStyle} type="email" autoComplete="email" maxLength={100} required
                  value={email} onChange={event => setEmail(event.target.value)} />
              </label>
            )}
            {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
            <button type="submit" disabled={submitting}
              className="w-full rounded-xl bg-brand-500 px-4 py-3 font-semibold text-white hover:bg-brand-600 disabled:opacity-50">
              {submitting ? 'Please wait…' : reset ? 'Update password' : 'Send reset link'}
            </button>
          </form>
        )}
        <div className="flex flex-wrap justify-between gap-3 text-sm text-gray-300">
          <Link to="/" className="hover:text-white hover:underline">Back to sign in</Link>
          {reset && !message && <Link to="/forgot-password" className="hover:text-white hover:underline">Request a new link</Link>}
        </div>
      </section>
    </div>
  );
}
