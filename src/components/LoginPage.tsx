import React, { useState } from 'react';
import { BookOpen, Eye, EyeOff, Loader2, LockKeyhole, UserRound } from 'lucide-react';

interface LoginPageProps {
  onLogin: (username: string, password: string) => Promise<void>;
  onSignup: (username: string, password: string) => Promise<void>;
}

export const LoginPage: React.FC<LoginPageProps> = ({ onLogin, onSignup }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (mode === 'signup' && password !== confirmPassword) {
        throw new Error('Passwords do not match.');
      }
      if (mode === 'signup') await onSignup(username, password);
      else await onLogin(username, password);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4 py-10">
      <section className="w-full max-w-sm border border-slate-200 bg-white shadow-xl shadow-slate-900/5">
        <div className="border-b border-slate-200 px-7 py-6">
          <div className="mb-7 flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-700 text-white"><BookOpen className="h-5 w-5" /></div>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-emerald-800">VTU Study AI</p>
              <p className="text-xs text-slate-500">Textbook-grounded study workspace</p>
            </div>
          </div>
          <h1 className="text-xl font-semibold text-slate-950">{mode === 'login' ? 'Sign in' : 'Create account'}</h1>
          <p className="mt-1 text-sm text-slate-600">{mode === 'login' ? 'Continue to your private study library.' : 'Create a local account for this workspace.'}</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 px-7 py-6">
          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-slate-700">Username</span>
            <span className="flex items-center gap-2 border border-slate-300 px-3 focus-within:border-emerald-700 focus-within:ring-2 focus-within:ring-emerald-100">
              <UserRound className="h-4 w-4 shrink-0 text-slate-400" />
              <input autoComplete="username" required value={username} onChange={(event) => setUsername(event.target.value)} className="h-11 w-full bg-transparent text-sm text-slate-950 outline-none placeholder:text-slate-400" placeholder="Your username" />
            </span>
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-slate-700">Password</span>
            <span className="flex items-center gap-2 border border-slate-300 px-3 focus-within:border-emerald-700 focus-within:ring-2 focus-within:ring-emerald-100">
              <LockKeyhole className="h-4 w-4 shrink-0 text-slate-400" />
              <input autoComplete="current-password" required type={showPassword ? 'text' : 'password'} value={password} onChange={(event) => setPassword(event.target.value)} className="h-11 w-full bg-transparent text-sm text-slate-950 outline-none placeholder:text-slate-400" placeholder="Your password" />
              <button type="button" onClick={() => setShowPassword((visible) => !visible)} className="rounded p-1 text-slate-500 hover:bg-slate-100" aria-label={showPassword ? 'Hide password' : 'Show password'}>
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </span>
          </label>

          {mode === 'signup' && (
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">Confirm password</span>
              <span className="flex items-center gap-2 border border-slate-300 px-3 focus-within:border-emerald-700 focus-within:ring-2 focus-within:ring-emerald-100">
                <LockKeyhole className="h-4 w-4 shrink-0 text-slate-400" />
                <input autoComplete="new-password" required type={showPassword ? 'text' : 'password'} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} className="h-11 w-full bg-transparent text-sm text-slate-950 outline-none placeholder:text-slate-400" placeholder="Repeat your password" />
              </span>
            </label>
          )}

          {error && <p role="alert" className="border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{error}</p>}

          <button type="submit" disabled={busy || !username || !password || (mode === 'signup' && password !== confirmPassword)} className="flex h-11 w-full items-center justify-center gap-2 bg-emerald-700 text-sm font-semibold text-white transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-55">
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {busy ? (mode === 'signup' ? 'Creating account...' : 'Signing in...') : (mode === 'signup' ? 'Create account' : 'Sign in')}
          </button>

          <button type="button" onClick={() => { setMode((current) => current === 'login' ? 'signup' : 'login'); setError(''); }} className="w-full text-center text-xs font-semibold text-emerald-800 hover:text-emerald-950">
            {mode === 'login' ? 'New here? Create an account' : 'Already registered? Sign in'}
          </button>
        </form>
      </section>
    </main>
  );
};