import { useScreenStyles, type ScreenColors } from './drive/screenTheme';
import { View, Text, StyleSheet, TouchableOpacity, Switch, ActivityIndicator, Alert } from 'react-native';
import { useExternalGpsStore, RecordHz, ExternalGpsStatus, isExternalGpsLive } from '../store/externalGpsStore';
import { useTrackingStore } from '../store/trackingStore';

const STATUS_LABEL: Record<ExternalGpsStatus, string> = {
  off: '未接続',
  scanning: '検索中…',
  connecting: '接続中…',
  connected: '接続済み',
  reconnecting: '再接続中…',
  notFound: '見つかりません（スマホGPSで記録中）',
  error: 'エラー',
};

const HZ_OPTIONS: RecordHz[] = [1, 2, 5, 10];

export default function ExternalGpsSettings() {
  const { colors, styles } = useScreenStyles(makeStyles);
  const s = useExternalGpsStore();
  const isTracking = useTrackingStore(t => t.isTracking);
  const live = isExternalGpsLive(s);
  const fix = s.lastFix;
  const scanning = s.status === 'scanning' || (s.scanResults.length > 0);

  const confirmForget = () => {
    Alert.alert('登録解除', `${s.deviceName ?? 'この機器'} の登録を解除しますか？`, [
      { text: 'キャンセル', style: 'cancel' },
      { text: '解除', style: 'destructive', onPress: () => s.forgetDevice() },
    ]);
  };

  return (
    <View style={styles.card}>
      <Text style={styles.desc}>
        RaceBox Mini / Mini S / Micro を Bluetooth で接続し、最大25Hzで受信した位置情報を、選択した頻度（最大10Hz）で記録します。
        外部GPSが途切れた区間は自動でスマホのGPSに切り替わります。
        記録を始めると自動で探して接続し、見つからなければスマホのGPSで記録します（記録停止で切断）。
      </Text>

      {s.deviceId ? (
        <>
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.deviceName}>📡 {s.deviceName ?? s.deviceId}</Text>
              <Text style={[styles.status, live ? styles.ok : s.status === 'error' ? styles.ng : null]}>
                {STATUS_LABEL[s.status]}
                {s.status === 'connected' && fix && !fix.validFix ? '（測位待ち）' : ''}
              </Text>
            </View>
            <Switch trackColor={{ true: colors.accent }} value={s.enabled} onValueChange={v => s.setEnabled(v)} />
          </View>

          {s.status === 'connected' && fix && (
            <View style={styles.liveBox}>
              <Live label="測位" value={fix.validFix ? '3D' : fix.fixType === 2 ? '2D' : 'なし'} />
              <Live label="衛星" value={String(fix.satellites)} />
              <Live label="精度" value={`±${fix.hAcc < 10 ? fix.hAcc.toFixed(1) : Math.round(fix.hAcc)}m`} />
              <Live label="受信" value={`${s.measuredHz}Hz`} />
              <Live label="電池" value={fix.battery != null ? `${fix.battery}%${fix.charging ? '⚡' : ''}` : '-'} />
            </View>
          )}

          {s.error && s.status !== 'connected' && <Text style={styles.error}>{s.error}</Text>}

          <View style={styles.btnRow}>
            {s.enabled && (s.status === 'off' || s.status === 'error' || s.status === 'notFound') && (
              <TouchableOpacity style={styles.btnPrimary} onPress={() => s.connect()}>
                <Text style={styles.btnPrimaryText}>{isTracking ? '再検索' : '接続テスト'}</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={styles.btn} onPress={() => s.startScan()} disabled={isTracking}>
              <Text style={[styles.btnText, isTracking && { opacity: 0.4 }]}>別の機器を検索</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.btn} onPress={confirmForget} disabled={isTracking}>
              <Text style={[styles.btnDanger, isTracking && { opacity: 0.4 }]}>登録解除</Text>
            </TouchableOpacity>
          </View>
        </>
      ) : (
        <>
          {s.error && <Text style={styles.error}>{s.error}</Text>}
          <TouchableOpacity style={styles.btnPrimary} onPress={() => s.startScan()} disabled={s.status === 'scanning'}>
            <Text style={styles.btnPrimaryText}>🔍 RaceBox を検索</Text>
          </TouchableOpacity>
        </>
      )}

      {scanning && (
        <View style={styles.scanBox}>
          <View style={styles.row}>
            {s.status === 'scanning' && <ActivityIndicator size="small" color={colors.accent} style={{ marginRight: 8 }} />}
            <Text style={styles.scanTitle}>
              {s.scanResults.length === 0 ? 'RaceBox の電源を入れて近づけてください…' : 'タップして接続'}
            </Text>
            <TouchableOpacity onPress={() => { s.stopScan(); useExternalGpsStore.setState({ scanResults: [] }); }}>
              <Text style={styles.btnText}>閉じる</Text>
            </TouchableOpacity>
          </View>
          {s.scanResults.map(r => (
            <TouchableOpacity key={r.id} style={styles.scanItem} onPress={() => s.selectDevice(r)}>
              <Text style={styles.deviceName}>{r.name}</Text>
              <Text style={styles.rssi}>{r.rssi != null ? `${r.rssi} dBm` : ''}</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}

      {s.deviceId && (
        <>
          <View style={styles.divider} />
          <Text style={styles.label}>記録間隔（外部GPS使用時）</Text>
          <View style={styles.segment}>
            {HZ_OPTIONS.map(hz => (
              <TouchableOpacity
                key={hz}
                style={[styles.segBtn, s.recordHz === hz && styles.segBtnActive]}
                onPress={() => s.setRecordHz(hz)}
              >
                <Text style={[styles.segText, s.recordHz === hz && styles.segTextActive]}>{hz}Hz</Text>
              </TouchableOpacity>
            ))}
          </View>
          <Text style={styles.note}>
            1Hz=1秒ごと。細かく残したいときは 2〜10Hz。10Hzは平均で毎秒10点です（受信状況により少なくなります）。
          </Text>
        </>
      )}
    </View>
  );
}

function Live({ label, value }: { label: string; value: string }) {
  const { styles } = useScreenStyles(makeStyles);
  return (
    <View style={styles.liveItem}>
      <Text style={styles.liveValue}>{value}</Text>
      <Text style={styles.liveLabel}>{label}</Text>
    </View>
  );
}

const makeStyles = (colors: ScreenColors) => StyleSheet.create({
  card: { backgroundColor: colors.panel, borderRadius: 12, padding: 16, marginBottom: 24, borderWidth: 1, borderColor: colors.edge },
  desc: { color: colors.sub, fontSize: 12, lineHeight: 18, marginBottom: 12 },
  row: { flexDirection: 'row', alignItems: 'center' },
  deviceName: { color: colors.fg, fontSize: 15, fontWeight: '600' },
  status: { color: colors.sub, fontSize: 12, marginTop: 2 },
  ok: { color: colors.success, fontWeight: '600' },
  ng: { color: colors.danger },
  liveBox: { flexDirection: 'row', justifyContent: 'space-between', backgroundColor: colors.field, borderRadius: 10, padding: 10, marginTop: 12 },
  liveItem: { alignItems: 'center', flex: 1 },
  liveValue: { color: colors.fg, fontSize: 14, fontWeight: '700' },
  liveLabel: { color: colors.sub, fontSize: 10, marginTop: 2 },
  error: { color: colors.danger, fontSize: 12, marginVertical: 8 },
  btnRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  btn: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, backgroundColor: colors.field },
  btnText: { color: colors.accent, fontSize: 13, fontWeight: '600' },
  btnDanger: { color: colors.danger, fontSize: 13, fontWeight: '600' },
  btnPrimary: { paddingVertical: 10, paddingHorizontal: 16, borderRadius: 8, backgroundColor: colors.accent, alignItems: 'center' },
  btnPrimaryText: { color: colors.onAccent, fontSize: 14, fontWeight: '700' },
  scanBox: { marginTop: 12, borderWidth: 1, borderColor: colors.edge, borderRadius: 10, padding: 10 },
  scanTitle: { flex: 1, color: colors.sub, fontSize: 12 },
  scanItem: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 10, borderTopWidth: 1, borderTopColor: colors.edge, marginTop: 6 },
  rssi: { color: colors.sub, fontSize: 12 },
  divider: { height: 1, backgroundColor: colors.edge, marginVertical: 14 },
  label: { color: colors.fg, fontSize: 13, fontWeight: '600', marginBottom: 8 },
  segment: { flexDirection: 'row', gap: 6 },
  segBtn: { flex: 1, paddingVertical: 8, borderRadius: 8, backgroundColor: colors.field, alignItems: 'center' },
  segBtnActive: { backgroundColor: colors.accent },
  segText: { color: colors.fg, fontSize: 13, fontWeight: '600' },
  segTextActive: { color: colors.onAccent },
  note: { color: colors.sub, fontSize: 11, marginTop: 6 },
});
