import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { ActivityIndicator, Alert, Linking, StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native';
import { currentBuild, currentVersion, updateBlocked, useAppUpdateStore } from '../store/appUpdateStore';
import { useTrackingStore } from '../store/trackingStore';
import { RELEASES } from '../utils/appRelease';
import { useScreenStyles, type ScreenColors } from './drive/screenTheme';

export function UpdateNotice() {
  const { styles, colors } = useScreenStyles(makeStyles);
  const version = useAppUpdateStore(s => s.release?.version);
  return (
    <View style={styles.notice}>
      <TouchableOpacity style={styles.noticeLink} accessibilityRole="button"
        onPress={() => router.navigate('/(tabs)/settings')}>
        <Ionicons name="cloud-download-outline" size={19} color={colors.accent} />
        <Text style={styles.noticeText}>v{version} にアップデートできます</Text>
        <Ionicons name="chevron-forward" size={15} color={colors.accent} />
      </TouchableOpacity>
      <TouchableOpacity style={styles.close} accessibilityRole="button" accessibilityLabel="このバージョンのお知らせを閉じる"
        onPress={useAppUpdateStore.getState().dismiss}>
        <Ionicons name="close" size={20} color={colors.sub} />
      </TouchableOpacity>
    </View>
  );
}

function checkedTime(at: number) {
  const d = new Date(at);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function AppUpdateCard() {
  const { styles, colors } = useScreenStyles(makeStyles);
  const state = useAppUpdateStore();
  const { release, phase, checkedAt, error, ready, allowed, progress, automatic } = state;
  const blocked = useTrackingStore(updateBlocked);
  const downloading = phase === 'downloading';
  const checkable = !blocked && phase === 'idle';
  const status = phase === 'checking' ? '公開版を確認中…'
    : downloading ? (progress === 100 ? 'ファイルを検証中…' : `ダウンロード中  ${progress}%`)
    : ready ? 'インストールできます' : release ? `v${release.version} が利用できます`
    : error ? '確認できませんでした' : checkedAt ? '新しい公開版はありません' : '更新は未確認です';
  const action = downloading ? '中止' : phase === 'installing' ? '確認中…' : ready
    ? allowed ? 'インストール' : 'Androidの設定を開く'
    : `ダウンロード  ·  ${((release?.size ?? 0) / 1000000).toFixed(1)} MB`;
  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <View style={styles.icon}>
          <Ionicons name={release ? 'cloud-download-outline' : 'phone-portrait-outline'} size={22} color={colors.accent} />
        </View>
        <View style={styles.details}>
          <Text style={styles.title}>{status}</Text>
          <Text style={styles.caption}>使用中  v{currentVersion}  ·  build {currentBuild}</Text>
        </View>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="更新を確認" disabled={!checkable}
          style={[styles.check, !checkable && styles.dim]} onPress={() => void state.check(true)}>
          {phase === 'checking' ? <ActivityIndicator color={colors.accent} size="small" />
            : <Ionicons name="refresh" size={18} color={colors.accent} />}
          <Text style={styles.link}>確認</Text>
        </TouchableOpacity>
      </View>
      {release && (
        <>
          <View style={styles.row}>
            <Text style={styles.caption}>v{currentVersion}  →  v{release.version}</Text>
            <TouchableOpacity accessibilityRole="link" style={styles.notes}
              onPress={() => void Linking.openURL(`${RELEASES}/tag/v${release.version}`).catch(() => Alert.alert('更新内容を開けません'))}>
              <Text style={styles.link}>更新内容</Text>
              <Ionicons name="open-outline" size={14} color={colors.accent} />
            </TouchableOpacity>
          </View>
          {downloading && (
            <View style={styles.bar} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: progress }}>
              <View style={[styles.fill, { width: `${progress}%` }]} />
            </View>
          )}
          {ready && !allowed && !blocked && (
            <Text style={styles.hint}>Androidの設定で「この提供元のアプリを許可」をオンにし、ここに戻って「インストール」を押してください。</Text>
          )}
          {(!blocked || downloading) && (
            <TouchableOpacity accessibilityRole="button" disabled={!checkable && !downloading}
              style={[styles.action, downloading && styles.cancel, !checkable && !downloading && styles.dim]}
              onPress={downloading ? state.cancel : ready ? state.install : state.download}>
              <Text style={[styles.actionText, downloading && { color: colors.fg }]}>{action}</Text>
            </TouchableOpacity>
          )}
        </>
      )}
      {blocked && <Text style={styles.hint}>記録を終了し、ルートを保存すると更新できます。</Text>}
      {!!error && <Text style={styles.error}>{error}</Text>}
      <View style={[styles.row, styles.auto]}>
        <View style={styles.details}>
          <Text style={styles.setting}>新しいバージョンを自動で確認</Text>
          <Text style={styles.caption}>{checkedAt ? `最終確認  ${checkedTime(checkedAt)}` : 'ダウンロードは手動です'}</Text>
        </View>
        <Switch value={automatic} accessibilityLabel="新しいバージョンを自動で確認"
          onValueChange={state.setAutomatic} trackColor={{ true: colors.accent, false: colors.edge }}
          thumbColor={automatic ? colors.onAccent : colors.sub} />
      </View>
    </View>
  );
}

const makeStyles = (c: ScreenColors) => StyleSheet.create({
  card: { padding: 16, marginBottom: 16, backgroundColor: c.panel, borderColor: c.edge, borderWidth: 1, borderRadius: 12 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  icon: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: c.tint },
  details: { flex: 1, gap: 4 },
  title: { fontSize: 15, fontWeight: '700', color: c.fg },
  caption: { fontSize: 12, color: c.sub, fontVariant: ['tabular-nums'] },
  link: { fontSize: 13, fontWeight: '600', color: c.accent },
  check: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6 },
  notes: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 5 },
  auto: { borderTopWidth: 1, borderTopColor: c.edge, marginTop: 14, paddingTop: 12 },
  setting: { color: c.fg, fontSize: 14, fontWeight: '500' },
  bar: { height: 5, backgroundColor: c.edge, borderRadius: 4, overflow: 'hidden', marginBottom: 12 },
  fill: { height: 5, backgroundColor: c.accent },
  hint: { color: c.sub, fontSize: 13, lineHeight: 20, marginVertical: 8 },
  error: { color: c.danger, marginTop: 8, fontSize: 13, lineHeight: 20 },
  action: { minHeight: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 9, backgroundColor: c.accent },
  actionText: { color: c.onAccent, fontSize: 15, fontWeight: '700' },
  cancel: { backgroundColor: c.field, borderWidth: 1, borderColor: c.edge },
  dim: { opacity: 0.5 },
  notice: { flexDirection: 'row', alignItems: 'center', backgroundColor: c.tint, borderRadius: 10, marginBottom: 6 },
  noticeLink: { flexDirection: 'row', flex: 1, alignItems: 'center', paddingLeft: 12, minHeight: 44, gap: 8 },
  noticeText: { flex: 1, color: c.accent, fontWeight: '600', fontSize: 13 },
  close: { width: 44, height: 44, justifyContent: 'center', alignItems: 'center' },
});
