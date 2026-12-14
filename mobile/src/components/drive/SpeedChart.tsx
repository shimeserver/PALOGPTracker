import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Line, Path, Stop } from 'react-native-svg';
import type { TrackPoint } from '../../types';
import { DriveTheme, speedSeries } from '../../utils/driveDisplay';

export function SpeedChart({ theme, points, now, wide }: {
  theme: DriveTheme; points: TrackPoint[]; now: number; wide: boolean;
}) {
  const { values, ceiling } = speedSeries(points, now);
  const runs: { x: number; y: number }[][] = [];
  let previous = -Infinity;
  values.forEach((v, i) => {
    if (v === null) return;
    // 手持ちGPSは通常3秒間隔。長い測位の空白はつながない。
    if (i - previous > 6) runs.push([]);
    runs[runs.length - 1].push({ x: 3 + i * (194 / 59), y: 53 - 48 * v / ceiling });
    previous = i;
  });
  const label = [styles.label, { color: theme.sub }];
  return (
    <View style={[styles.root, wide && styles.horizontal]}>
      <Text style={label}>速度履歴{wide ? '\n' : '  '}km/h</Text>
      <View style={{ flex: 1 }}>
        <View style={styles.plot}>
          <View style={{ flex: 1 }}>
            <Svg width="100%" height="100%" viewBox="0 0 200 58" preserveAspectRatio="none">
              <Defs>
                <LinearGradient id="fade" x1="0%" y1="0%" x2="0%" y2="100%">
                  <Stop offset="0" stopColor={theme.accent} stopOpacity={0.28} />
                  <Stop offset="1" stopColor={theme.accent} stopOpacity={0} />
                </LinearGradient>
              </Defs>
              {[5, 29, 53].map(y => <Line key={y} x1="0" x2="200" y1={y} y2={y} stroke={theme.edge} />)}
              {runs.map((run, index) => {
                const d = 'M' + run.map(p => p.x + ',' + p.y).join(' L');
                const end = run[run.length - 1];
                return (
                  <React.Fragment key={index}>
                    {run.length > 1 && <>
                      <Path d={d + ' L' + end.x + ',53 L' + run[0].x + ',53 Z'} fill="url(#fade)" />
                      <Path d={d} fill="none" stroke={theme.accent} strokeWidth={2} strokeLinejoin="round" />
                    </>}
                    <Circle cx={end.x} cy={end.y} r={2.6} fill={theme.accent} />
                  </React.Fragment>
                );
              })}
            </Svg>
          </View>
          <View style={styles.scale}>
            {[ceiling, ceiling / 2, 0].map(n => <Text style={label} key={n}>{n}</Text>)}
          </View>
        </View>
        <View style={styles.axis}>
          <Text style={label}>−60 s</Text>
          {wide && <Text style={label}>−30 s</Text>}
          <Text style={label}>now</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, gap: 5 },
  horizontal: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 0 },
  plot: { height: 52, flexDirection: 'row' },
  scale: { width: 27, alignItems: 'flex-end', justifyContent: 'space-between' },
  axis: { flexDirection: 'row', justifyContent: 'space-between', paddingRight: 27 },
  label: { fontSize: 11, lineHeight: 14, fontWeight: '500', fontVariant: ['tabular-nums'] },
});
