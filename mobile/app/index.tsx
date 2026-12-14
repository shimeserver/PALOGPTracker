import { View, ActivityIndicator } from 'react-native';
import { useDriveStore } from '../src/store/driveStore';
import { driveTheme } from '../src/utils/driveDisplay';

export default function Index() {
  const theme = driveTheme(useDriveStore(s => s.prefs));
  return (
    <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: theme.bg }}>
      <ActivityIndicator size="large" color={theme.accent} />
    </View>
  );
}
