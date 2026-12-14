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
import { useAuthStore } from '../../src/store/authStore';

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

const TABS: { name: string; title: string; icon: IoniconName; activeIcon: IoniconName }[] = [
  { name: 'map',       title: '地図',   icon: 'map-outline',        activeIcon: 'map' },
  { name: 'track',     title: '記録',   icon: 'radio-button-off',   activeIcon: 'radio-button-on' },
  { name: 'routes',    title: 'ルート', icon: 'list-outline',        activeIcon: 'list' },
  { name: 'landmarks', title: 'スポット',icon: 'location-outline',   activeIcon: 'location' },
  { name: 'cars',      title: '移動手段', icon: 'navigate-outline', activeIcon: 'navigate' },
  { name: 'settings',  title: '設定',   icon: 'settings-outline',    activeIcon: 'settings' },
];

const HELP_TABS = new Set(['map', 'routes', 'landmarks', 'cars']);

export default function TabLayout() {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { prefs, load, showTabs } = useDriveStore();
  const theme = driveTheme(prefs);
  useEffect(() => { void load(); }, [load]);
  const maintenanceWarning = useCarStore(s => s.maintenanceDue.length > 0);
  const refreshMaintenanceDue = useCarStore(s => s.refreshMaintenanceDue);
  const userId = useAuthStore(s => s.user?.uid);
  const lastMaintRefreshRef = useRef(0);
  const setHelpTarget = useUiStore(s => s.setHelpTarget);
  const backupNow = useTrackingStore(s => s.backupNow);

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
    <Tabs
      screenOptions={({ route }) => ({
        headerShown: route.name !== 'track',
        tabBarStyle: {
          display: route.name === 'track' && width > height && !showTabs ? 'none' : 'flex',
          backgroundColor: route.name === 'track' ? theme.bg : '#ffffff',
          borderTopColor: route.name === 'track' ? theme.edge : '#f0f0f0',
          borderTopWidth: 1,
          height: 60 + insets.bottom,
          paddingBottom: 8 + insets.bottom,
          paddingTop: 4,
        },
        tabBarActiveTintColor: route.name === 'track' ? theme.accent : '#2563eb',
        tabBarInactiveTintColor: route.name === 'track' ? theme.sub : '#9ca3af',
        tabBarLabelStyle: { fontSize: 10, fontWeight: '500' },
        headerStyle: { backgroundColor: '#ffffff' },
        headerTitleStyle: { fontSize: 16, fontWeight: '700', color: '#111827' },
        headerShadowVisible: false,
        tabBarIcon: ({ color, focused }) => {
          const tab = TABS.find(t => t.name === route.name);
          if (!tab) return null;
          return (
            <View>
              <Ionicons name={focused ? tab.activeIcon : tab.icon} size={22} color={color} />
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
            headerTitle: tab.title === '地図' ? 'PALOGPTracker' : tab.title,
            ...(HELP_TABS.has(tab.name) ? {
              headerRight: () => (
                <TouchableOpacity
                  onPress={() => setHelpTarget(tab.name)}
                  style={{ marginRight: 16, width: 24, height: 24, borderRadius: 12, backgroundColor: '#e5e7eb', justifyContent: 'center', alignItems: 'center' }}
                >
                  <Text style={{ fontSize: 13, color: '#6b7280', fontWeight: '700', lineHeight: 16 }}>?</Text>
                </TouchableOpacity>
              ),
            } : {}),
          }}
        />
      ))}
    </Tabs>
  );
}
