import 'expo-router/entry';
import { registerWidgetTaskHandler } from 'react-native-android-widget';
import { widgetTaskHandler } from './src/widget/widgetSync';

// ホーム画面ウィジェット（記録の開始・停止）: アプリが動いていなくても描き直せるように登録
registerWidgetTaskHandler(widgetTaskHandler);
