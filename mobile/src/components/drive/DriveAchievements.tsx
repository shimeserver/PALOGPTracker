import { useEffect, useMemo, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { getUserCars, getUserTags, type TagDef } from '../../firebase/cars';
import type { Car } from '../../types';
import type { DriveTheme } from '../../utils/driveDisplay';
import { milestones, type Progress } from '../../utils/driveProgress';
import { forVehicle, prefecturePaths, territory } from '../../../../shared/src/exploration';

function Japan({ theme, scope }: { theme: DriveTheme; scope: ReturnType<typeof territory> }) {
  const { paths, viewBox } = useMemo(prefecturePaths, []);
  return <>
    <Svg width="100%" height={255} viewBox={viewBox}>
      {paths.map(({ name, d }) => <Path key={name} d={d} stroke={theme.bg} strokeWidth={0.025}
        fill={scope.visited.has(name) ? theme.accent : scope.all.has(name) ? theme.sub : theme.edge} />)}
    </Svg>
    <Text style={{ color: theme.accent }}>訪問済み　{[...scope.visited].join('・') || 'なし'}</Text>
    {!!scope.elsewhere.length && <Text style={{ color: theme.sub }}>この車では未訪問　{scope.elsewhere.join('・')}</Text>}
    <Text style={{ color: theme.sub, fontSize: 11 }}>この記録までの全移動を集計。車別は保存したタグで判定します。県境付近では誤差があります。</Text>
  </>;
}

export function DriveAchievements({ userId, theme, progress }: {
  userId: string; theme: DriveTheme; progress: Progress;
}) {
  const [garage, setGarage] = useState<{ cars: Car[]; tags: TagDef[] } | null>();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState('');
  const { first, current, records, changes, sapa } = progress;
  const { fg, sub, accent, edge, box, onAccent } = theme;
  useEffect(() => {
    let active = true;
    setGarage(undefined);
    setSelected('');
    Promise.all([getUserCars(userId), getUserTags(userId)]).then(([cars, tags]) => {
      if (active) setGarage({ cars: cars.filter(c => c.tagId && c.vehicleType !== 'bicycle'), tags });
    }).catch(() => { if (active) setGarage(null); });
    return () => { active = false; };
  }, [userId]);

  const vehicle = garage?.cars.find(c => c.id === selected);
  const scope = useMemo(() => territory([...records, current], vehicle, garage?.tags ?? []),
    [records, current, vehicle, garage]);
  const highlights = useMemo(() => {
    const lines: string[] = [];
    if (first.length) lines.push('初訪問　' + first.join('・'));
    if (garage) {
      for (const { car, target } of milestones(progress, garage.cars, garage.tags)) {
        lines.push(car.nickname + '　累計 ' + target.toLocaleString('ja-JP') + ' km 突破');
      }
      for (const car of garage.cars) {
        if (!forVehicle(current.route, car, garage.tags)) continue;
        const past = territory(records, car, garage.tags).visited;
        const newForCar = current.prefs.filter(name => !first.includes(name) && !past.has(name));
        if (newForCar.length) lines.push(car.nickname + ' で初訪問　' + newForCar.join('・'));
      }
    }
    if (sapa.length) lines.push('初立ち寄り　' + sapa.join('・'));
    for (const hw of changes) lines.push(hw.name + '　' + hw.before + '% → ' + hw.after + '%');
    return lines;
  }, [progress, garage, changes, current, first, records, sapa]);

  return <View style={[s.block, { borderColor: edge }]}>
    {!!highlights.length && <>
      <View style={s.row}>
        <Ionicons name="trophy-outline" size={18} color={accent} />
        <Text style={[s.title, { color: fg }]}>今回進んだ実績</Text>
      </View>
      {highlights.map((line, i) => <Text key={i} style={{ color: accent, fontWeight: '600' }}>{line}</Text>)}
      {(!!changes.length || !!sapa.length) && <Text style={{ color: sub, fontSize: 11 }}>高速走破率・SA/PAはGPSによる推定です。© OpenStreetMap contributors</Text>}
    </>}
    <TouchableOpacity style={[s.row, { minHeight: 44 }]} onPress={() => setOpen(!open)}
      accessibilityRole="button" accessibilityState={{ expanded: open }}>
      <Ionicons name="map-outline" size={18} color={sub} />
      <Text style={[s.title, { color: fg, flex: 1 }]}>都道府県制覇</Text>
      <Text style={[s.title, { color: accent }]}>{open ? scope.visited.size : scope.all.size} / 47</Text>
      <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={sub} />
    </TouchableOpacity>
    {open && <>
      {garage === null && <Text style={{ color: sub }}>車両情報を取得できないため、全体のみ表示しています。</Text>}
      <View style={[s.row, { flexWrap: 'wrap' }]}>
        {[{ id: '', nickname: '全体' }, ...(garage?.cars ?? [])].map(c =>
          <TouchableOpacity key={c.id} onPress={() => setSelected(c.id)} accessibilityRole="button"
            accessibilityState={{ selected: c.id === selected }}
            style={{ padding: 11, borderRadius: 8, backgroundColor: selected === c.id ? accent : box }}>
            <Text style={{ fontWeight: '600', color: selected === c.id ? onAccent : fg }}>{c.nickname}</Text>
          </TouchableOpacity>)}
      </View>
      <Japan scope={scope} theme={theme} />
    </>}
  </View>;
}

const s = StyleSheet.create({
  block: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 14, gap: 9 },
  title: { fontSize: 15, fontWeight: '700' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
