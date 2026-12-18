import { useEffect, useRef } from 'react';
import { View, TouchableOpacity, Text, AppState, useWindowDimensions } from 'react-native';
import { useDriveStore } from '../../src/store/driveStore';
import { driveTheme } from '../../src/utils/driveDisplay';
import { Tabs } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCarStore } from '../../src/store/carStore';
import { useUiStore } from '../../src/store/uiStore';
import { useTrackingStore } from '../../src/store/trackingStore';
import { supportsUpdates, updateBlocked, useAppUpdateStore } from '../../src/store/appUpdateStore';
import { useAuthStore } from '../../src/store/authStore';

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

const TABS: { name: string; title: string; icon: IoniconName; activeIcon: IoniconName }[] = [
  { name: 'track',     title: '記録',   icon: 'radio-button-off',   activeIcon: 'radio-button-on' },
  { name: 'routes',    title: 'ルート', icon: 'list-outline',        activeIcon: 'list' },
  { name: 'landmarks', title: 'スポット',icon: 'location-outline',   activeIcon: 'location' },
  { name: 'cars',      title: '移動手段', icon: 'navigate-outline', activeIcon: 'navigate' },
  { name: 'settings',  title: '設定',   icon: 'settings-outline',    activeIcon: 'settings' },
];

const HELP_TABS = new Set(['routes', 'landmarks', 'cars']);

export default function TabLayout() {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { prefs, showTabs } = useDriveStore();
  const theme = driveTheme(prefs);
  const maintenanceWarning = useCarStore(s => s.maintenanceDue.length > 0);
  const refreshMaintenanceDue = useCarStore(s => s.refreshMaintenanceDue);
  const userId = useAuthStore(s => s.user?.uid);
  const lastMaintRefreshRef = useRef(0);
  const setHelpTarget = useUiStore(s => s.setHelpTarget);
  const backupNow = useTrackingStore(s => s.backupNow);
  const blocked = useTrackingStore(updateBlocked);
  const updateAvailable = useAppUpdateStore(s => !!s.release);

  useEffect(() => {
    if (!supportsUpdates || !userId || blocked) return;
    const refresh = () => void useAppUpdateStore.getState().check();
    refresh();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => sub.remove();
  }, [userId, blocked]);

  // 記録中にアプリがバックグラウンドへ行く瞬間に即バックアップ
  // （電源断・強制終了・OSキルへの備え。通常の30点ごとバックアップの補完）
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state === 'background' || state === 'inactive') backupNow();
    });
    return () => sub.remove();
  }, [backupNow]);

  // 整備の時期: 起動時と、前回から30分以上たってアプリに戻ってきた時に判定し直す
  // （移動手段タブを開かなくても記録画面のバナー・タブのバッジに出すため）
  useEffect(() => {
    if (!userId) return;
    const refresh = () => {
      if (Date.now() - lastMaintRefreshRef.current < 30 * 60 * 1000) return;
      lastMaintRefreshRef.current = Date.now();
      refreshMaintenanceDue(userId).catch(() => {});
    };
    refresh();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => sub.remove();
  }, [userId, refreshMaintenanceDue]);
  return (
    <Tabs initialRouteName="track"
      screenOptions={({ route }) => ({
        headerShown: route.name !== 'track',
        tabBarStyle: {
          display: route.name === 'track' && width > height && !showTabs ? 'none' : 'flex',
          backgroundColor: theme.bg,
          borderTopColor: theme.edge,
          borderTopWidth: 1,
          height: 60 + insets.bottom,
          paddingBottom: 8 + insets.bottom,
          paddingTop: 4,
        },
        tabBarActiveTintColor: theme.accent,
        tabBarInactiveTintColor: theme.sub,
        tabBarLabelStyle: { fontSize: 11, fontWeight: '600' },
        sceneStyle: { backgroundColor: theme.bg },
        headerStyle: { backgroundColor: theme.bg },
        headerTintColor: theme.fg,
        headerShadowVisible: false,
        tabBarIcon: ({ color, focused }) => {
          const tab = TABS.find(t => t.name === route.name);
          if (!tab) return null;
          return (
            <View>
              <Ionicons name={focused ? tab.activeIcon : tab.icon} size={22} color={color} />
              {tab.name === 'settings' && updateAvailable && !blocked && (
                <View accessibilityLabel="アプリの更新あり" style={{ position: 'absolute', top: -2, right: -4, width: 9, height: 9,
                  borderRadius: 5, backgroundColor: theme.accent, borderWidth: 1, borderColor: theme.bg }} />
              )}
              {tab.name === 'cars' && maintenanceWarning && (
                <View style={{ position: 'absolute', top: -2, right: -4, width: 8, height: 8, borderRadius: 4, backgroundColor: '#ef4444', borderWidth: 1, borderColor: '#fff' }} />
              )}
            </View>
          );
        },
      })}
    >
      {TABS.map(tab => (
        <Tabs.Screen
          key={tab.name}
          name={tab.name}
          options={{
            title: tab.title,
            headerTitle: () => (
              <Text style={{ color: theme.fg, fontWeight: '700', fontSize: 20, letterSpacing: 0.5 }}>
                <Text style={{ color: theme.accent }}>// </Text>{tab.title}
              </Text>
            ),
            ...(HELP_TABS.has(tab.name) ? {
              headerRight: () => (
                <TouchableOpacity
                  onPress={() => setHelpTarget(tab.name)}
                  accessibilityLabel={tab.title + 'の使い方'}
                  style={{ marginRight: 6, width: 44, height: 44, justifyContent: 'center', alignItems: 'center' }}
                >
                  <Ionicons name="help-circle-outline" size={24} color={theme.sub} />
                </TouchableOpacity>
              ),
            } : {}),
          }}
        />
      ))}
    </Tabs>
  );
}
