import { Appearance, Brand } from '../components/Cockpit';
import { useState } from 'react';
import { signInWithEmailAndPassword, createUserWithEmailAndPassword } from 'firebase/auth';
import { auth } from '../firebase/config';

export default function AuthPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isSignUp, setIsSignUp] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      if (isSignUp) {
        await createUserWithEmailAndPassword(auth, email, password);
      } else {
        await signInWithEmailAndPassword(auth, email, password);
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="auth">
      <header className="masthead"><Brand /><Appearance /></header>
      <div className="auth-sheet">
        <section className="auth-art" aria-hidden="true">
          <div className="eyebrow">PALO　/　DRIVE LOG</div>
          <svg viewBox="0 0 440 320" fill="none" stroke="currentColor" strokeLinecap="round">
            {Array.from({ length: 21 }, (_, i) => <path key={i} opacity={0.15}
              transform={`translate(0 ${i * 11 - 110})`}
              d="M-50 240C70 82 106 301 212 148S342 143 490 2"/>)}
            <path strokeWidth="4" d="M41 243 110 174Q131 153 150 170L174 191Q190 205 211 184L338 57C363 32 395 68 372 90L307 155Q296 166 304 180L340 242"/>
            <circle cx="41" cy="243" r="8" fill="var(--panel)" strokeWidth="4"/>
            <circle cx="340" cy="242" r="14" strokeWidth="2"/><circle cx="340" cy="242" r="7" fill="currentColor"/>
          </svg>
          <strong>走った道を、<br/>愛車と振り返る。</strong>
        </section>
        <section className="auth-form">
        <h1>{isSignUp ? 'アカウント作成' : 'ログイン'}</h1>
        <form onSubmit={handleSubmit}>
          <input
            autoComplete="email" aria-label="メールアドレス"
            type="email"
            placeholder="メールアドレス"
            value={email}
            onChange={e => setEmail(e.target.value)}
            required
          />
          <input
            autoComplete={isSignUp ? 'new-password' : 'current-password'} aria-label="パスワード"
            type="password"
            placeholder="パスワード"
            value={password}
            onChange={e => setPassword(e.target.value)}
            required
          />
          {error && <p role="alert">{error}</p>}
          <button className="btn-primary" style={{ width: '100%', padding: '13px', marginTop: 8 }} disabled={loading}>
            {loading ? '処理中...' : isSignUp ? '新規登録' : 'ログイン'}
          </button>
        </form>

        <button onClick={() => setIsSignUp(!isSignUp)} className="switch-auth">
          {isSignUp ? 'アカウントをお持ちの方はこちら' : '新規登録はこちら'}
        </button>
        </section>
      </div>
    </main>
  );
}
