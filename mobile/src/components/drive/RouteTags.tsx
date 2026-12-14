import { StyleSheet, Text, View } from 'react-native';
import { routeLabels, type RouteLabel } from '../../utils/routeLabels';
import type { ScreenColors } from './screenTheme';

type Props = { ids?: string[]; index: ReadonlyMap<string, RouteLabel>; colors: ScreenColors };

export function RouteTags({ ids, index, colors }: Props) {
  const labels = routeLabels(ids, index);
  if (!labels.length) return null;
  return (
    <View style={s.row}>
      {labels.map(tag => (
        <View key={tag.id} style={[s.tag, { backgroundColor: colors.field, borderColor: colors.edge }]}>
          <View style={[s.dot, { backgroundColor: tag.color || colors.accent }]} />
          <Text style={[s.name, { color: colors.fg }]} numberOfLines={1}>{tag.name}</Text>
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  tag: { maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 8, paddingVertical: 3, borderRadius: 7, borderWidth: 1 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  name: { fontSize: 12, fontWeight: '700', flexShrink: 1 },
});
