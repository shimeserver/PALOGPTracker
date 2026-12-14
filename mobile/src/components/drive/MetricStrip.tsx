import { StyleSheet, Text, View } from 'react-native';
import type { DriveTheme } from '../../utils/driveDisplay';

type Metric = [label: string, value: string, unit?: string];

export function MetricStrip({ theme, items }: { theme: DriveTheme; items: Metric[] }) {
  return (
    <View style={s.strip}>
      {items.map(([label, value, unit], index) => (
        <View key={label} style={[s.cell, index > 0 && { borderLeftWidth: 1, borderColor: theme.edge, paddingLeft: 12 }]}>
          <Text style={[s.label, { color: theme.sub }]} numberOfLines={1}>{label}</Text>
          <Text adjustsFontSizeToFit numberOfLines={1}
            style={[s.number, { color: index === 0 ? theme.accent : theme.fg }]}>
            {value}{unit && <Text style={[s.label, { color: theme.sub }]}> {unit}</Text>}
          </Text>
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  strip: { flexDirection: 'row', gap: 10, paddingVertical: 12 },
  cell: { flex: 1, gap: 3 },
  label: { fontSize: 12, fontWeight: '500' },
  number: { fontSize: 22, fontWeight: '700', fontVariant: ['tabular-nums'] },
});
