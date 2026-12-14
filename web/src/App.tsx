import { lazy, Suspense, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { useJsApiLoader, type Libraries } from '@react-google-maps/api';
import { auth } from './firebase/config';
import AuthPage from './pages/AuthPage';
import './App.css';

// メイン画面（地図・パネル群）はログイン後にのみ必要なので遅延ロードして初期表示を軽くする
const MainPage = lazy(() => import('./pages/MainPage'));

// librariesを外部で定義することで安定した参照を保つ（useJsApiLoaderの要件）
const LIBRARIES: Libraries = ['places'];

// Google Maps スクリプトをアプリ最上位で1回だけロード
// これにより地図コンポーネントの再マウント時に再課金されない
export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const { isLoaded: mapsLoaded, loadError } = useJsApiLoader({
    googleMapsApiKey: import.meta.env.VITE_GOOGLE_MAPS_API_KEY,
    libraries: LIBRARIES,
    language: 'ja',
  });

  useEffect(() => {
    return onAuthStateChanged(auth, u => {
      setUser(u);
      setAuthLoading(false);
    });
  }, []);

  if (user && loadError) return <div className="loading-screen">地図を読み込めません。接続を確認して再読み込みしてください。</div>;
  if (authLoading || (user && !mapsLoaded)) {
    return (
      <div className="loading-screen">
        <div className="loading-text">読み込み中...</div>
      </div>
    );
  }

  return user ? (
    <Suspense fallback={<div className="loading-screen"><div className="loading-text">読み込み中...</div></div>}>
      <MainPage user={user} />
    </Suspense>
  ) : <AuthPage />;
}
