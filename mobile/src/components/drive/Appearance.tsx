import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { useDriveStore } from '../../store/driveStore';
import { customColor, DriveTheme, tones } from '../../utils/driveDisplay';

export function Appearance({ theme, close }: { theme: DriveTheme; close: () => void }) {
  const change = useDriveStore(s => s.change);
  const { day, accent, bg, box, fg, sub, hue, tone, onAccent } = theme;
  const [preview, setPreview] = useState<number | null>(null);
  const [width, setWidth] = useState(1);
  const selected = preview ?? hue;
  const selectTone = (n: number) => change(day ? { dayTone: n } : { nightTone: n });
  const setHue = (n: number) => {
    setPreview(null);
    change(day ? { dayHue: n } : { nightHue: n });
  };
  const fromX = (x: number) => Math.max(0, Math.min(359, Math.round(359 * x / width)));
  const custom = customColor(day, selected);
  return (
    <Modal transparent animationType="fade" onRequestClose={close}>
      <View style={styles.screen}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityLabel="外観を閉じる" onPress={close} />
        <View style={[styles.panel, { backgroundColor: bg, borderColor: theme.edge }]}>
          <View style={styles.row}>
            <View style={[styles.switch, { backgroundColor: box }]}>
              {[false, true].map(d => (
                <TouchableOpacity key={String(d)} onPress={() => change({ day: d })}
                  accessibilityState={{ selected: day === d }}
                  style={[styles.option, { backgroundColor: d === day ? bg : box }]}>
                  <Ionicons name={d ? 'sunny-outline' : 'moon-outline'} color={d === day ? accent : sub} size={16} />
                  <Text style={{ color: d === day ? fg : sub, fontWeight: '600' }}>{d ? 'Day' : 'Night'}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <TouchableOpacity onPress={close} style={styles.option}>
              <Text style={{ fontWeight: 'bold', color: accent }}>完了</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.row}>
            {Array.from({ length: tones.length + 1 }, (_, i) => (
              <TouchableOpacity key={i} accessibilityLabel={tones[i]?.[0] ?? 'カスタム'}
                accessibilityState={{ selected: tone === i }} style={styles.choice} onPress={() => selectTone(i)}>
                <View style={[styles.ring, { borderColor: tone === i ? accent : 'transparent' }]}>
                  <View style={[styles.dot, { backgroundColor: tones[i]?.[day ? 2 : 1] ?? custom }]}>
                    {i === tones.length ? <Ionicons name="options" size={17} color={onAccent} />
                      : tone === i && <Ionicons name="checkmark" size={18} color={onAccent} />}
                  </View>
                </View>
              </TouchableOpacity>
            ))}
          </View>
          {tone === tones.length && (
            <View accessibilityRole="adjustable" accessibilityLabel="差し色の色相"
              accessibilityValue={{ min: 0, max: 359, now: hue }}
              accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
              onAccessibilityAction={e => setHue((hue + (e.nativeEvent.actionName === 'increment' ? 1 : 359)) % 360)}
              style={styles.slider} onLayout={e => setWidth(e.nativeEvent.layout.width)}
              onStartShouldSetResponder={() => true}
              onResponderGrant={e => setPreview(fromX(e.nativeEvent.locationX))}
              onResponderMove={e => setPreview(fromX(e.nativeEvent.locationX))}
              onResponderRelease={e => setHue(fromX(e.nativeEvent.locationX))}
              onResponderTerminate={() => setPreview(null)}>
              <View pointerEvents="none">
                <Svg width="100%" height={12}>
                  <Defs>
                    <LinearGradient id="hue" x1="0%" x2="100%" y1="0%" y2="0%">
                      {[0, 60, 120, 180, 240, 300, 360].map(n =>
                        <Stop key={n} offset={n / 360} stopColor={customColor(day, n)} />)}
                    </LinearGradient>
                  </Defs>
                  <Rect width="100%" height={12} rx={6} fill="url(#hue)" />
                </Svg>
                <View style={[styles.thumb, { left: (width - 12) * selected / 359 - 6, backgroundColor: custom }]} />
              </View>
            </View>
          )}
          <Text style={{ color: sub, fontSize: 12, textAlign: 'center' }}>
            {tones[tone]?.[0] ?? 'カスタム'}　{(tone === tones.length ? custom : accent).toUpperCase()}
          </Text>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#0007', justifyContent: 'flex-end', alignItems: 'center', paddingBottom: 32 },
  panel: { width: '96%', maxWidth: 390, padding: 14, borderRadius: 18, borderWidth: 1, gap: 7, elevation: 9 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  switch: { flexDirection: 'row', borderRadius: 12, padding: 3 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, height: 42, borderRadius: 9 },
  choice: { flex: 1, alignItems: 'center', justifyContent: 'center', height: 46 },
  ring: { padding: 3, borderWidth: 1.5, borderRadius: 24 },
  dot: { width: 29, height: 29, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  slider: { height: 42, marginHorizontal: 7, justifyContent: 'center' },
  thumb: { position: 'absolute', top: -6, width: 24, height: 24, borderRadius: 12, borderWidth: 3, borderColor: '#fff', elevation: 4 },
});
