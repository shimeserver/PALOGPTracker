import { StatusBar } from 'expo-status-bar';
import { useDriveStore } from '../src/store/driveStore';
import { driveTheme } from '../src/utils/driveDisplay';
import { useEffect } from 'react';
import { Stack, router, useSegments } from 'expo-router';
import { useAuthStore } from '../src/store/authStore';
import { useCarStore } from '../src/store/carStore';
import { useExternalGpsStore } from '../src/store/externalGpsStore';
import { initErrorReporting } from '../src/utils/errorLog';

initErrorReporting();

export default function RootLayout() {
  const theme = driveTheme(useDriveStore(s => s.prefs));
  const segments = useSegments();
  const { user, loading, init } = useAuthStore();
  const { loadActiveCar } = useCarStore();

  useEffect(() => {
    void useDriveStore.getState().load();
    const unsubscribe = init();
    loadActiveCar();
    // 外部GPS（RaceBox）の設定読み込み＋有効なら自動接続
    useExternalGpsStore.getState().init();
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!loading) {
      if (user) {
        router.replace('/(tabs)/track');
      } else {
        router.replace('/auth');
      }
    }
  }, [user, loading]);

  return (
    <>
      <StatusBar style={theme.day ? 'dark' : 'light'} />
      <Stack screenOptions={{
        headerShown: false, orientation: 'portrait_up', headerShadowVisible: false,
        headerStyle: { backgroundColor: theme.bg }, headerTintColor: theme.fg,
        contentStyle: { backgroundColor: theme.bg },
      }}>
        <Stack.Screen name="auth" />
        <Stack.Screen name="(tabs)" options={{
          orientation: segments[segments.length - 1] === 'track' ? 'all' : 'portrait_up',
        }} />
        <Stack.Screen name="route/[id]" options={{ headerShown: true, title: 'ルート詳細' }} />
        <Stack.Screen name="landmark/[id]" options={{ headerShown: true, title: 'スポット詳細' }} />
      </Stack>
    </>
  );
}
