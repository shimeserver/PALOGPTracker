import { useEffect } from 'react';
import { Stack, router, useSegments } from 'expo-router';
import { useAuthStore } from '../src/store/authStore';
import { useCarStore } from '../src/store/carStore';
import { useExternalGpsStore } from '../src/store/externalGpsStore';
import { initErrorReporting } from '../src/utils/errorLog';
import { initWidgetSync } from '../src/widget/widgetSync';

initErrorReporting();

export default function RootLayout() {
  const { user, loading, init } = useAuthStore();
  const { loadActiveCar } = useCarStore();

  useEffect(() => {
    const unsubscribe = init();
    loadActiveCar();
    // 外部GPS（RaceBox）の設定読み込み＋有効なら自動接続
    useExternalGpsStore.getState().init();
    // ホーム画面ウィジェットを記録の状態と同期
    initWidgetSync();
    return unsubscribe;
  }, []);

  // ウィジェット等のリンクでタブ画面（記録画面など）が直接開かれた時は、地図へ飛ばさない
  const segments = useSegments();
  useEffect(() => {
    if (!loading) {
      if (user) {
        if (segments[0] !== '(tabs)') router.replace('/(tabs)/map');
      } else {
        router.replace('/auth');
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, loading]);

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="auth" />
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="route/[id]" options={{ headerShown: true, title: 'ルート詳細' }} />
      <Stack.Screen name="landmark/[id]" options={{ headerShown: true, title: 'ランドマーク' }} />
    </Stack>
  );
}
