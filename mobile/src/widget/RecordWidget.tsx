import { FlexWidget, SvgWidget, TextWidget } from 'react-native-android-widget';
import { RecordWidgetState, widgetLink, formatClock } from './widgetState';

// ホーム画面ウィジェット: 光る録画ボタンで記録の開始・停止。
// タップするとアプリの記録画面が開き、開始（停止は保存画面）まで進む。

const glow = (color: string) => `
  <circle cx="50" cy="50" r="49" fill="${color}" fill-opacity="0.10"/>
  <circle cx="50" cy="50" r="44" fill="${color}" fill-opacity="0.16"/>
  <circle cx="50" cy="50" r="40" fill="${color}" fill-opacity="0.22"/>`;

const REC_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <defs>
    <radialGradient id="core" cx="42%" cy="38%" r="65%">
      <stop offset="0%" stop-color="#ff8a8a"/>
      <stop offset="55%" stop-color="#ef4444"/>
      <stop offset="100%" stop-color="#991b1b"/>
    </radialGradient>
    <linearGradient id="ring" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#fca5a5"/>
      <stop offset="100%" stop-color="#b91c1c"/>
    </linearGradient>
  </defs>
  ${glow('#ef4444')}
  <circle cx="50" cy="50" r="35" fill="#0b1220" stroke="url(#ring)" stroke-width="4.5"/>
  <circle cx="50" cy="50" r="19" fill="url(#core)"/>
  <ellipse cx="44" cy="42" rx="7" ry="4" fill="#ffffff" fill-opacity="0.35"/>
</svg>`;

const STOP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <defs>
    <radialGradient id="core" cx="40%" cy="35%" r="70%">
      <stop offset="0%" stop-color="#ff6b6b"/>
      <stop offset="60%" stop-color="#dc2626"/>
      <stop offset="100%" stop-color="#7f1d1d"/>
    </radialGradient>
  </defs>
  ${glow('#f87171')}
  <circle cx="50" cy="50" r="36" fill="url(#core)" stroke="#fecaca" stroke-width="2"/>
  <rect x="38" y="38" width="24" height="24" rx="5" fill="#ffffff"/>
</svg>`;

const MODE_LABEL: Record<RecordWidgetState['mode'], string> = { car: '🚗', walk: '🚶', bicycle: '🚲' };

export function RecordWidget({ state }: { state: RecordWidgetState }) {
  const rec = state.tracking;
  return (
    <FlexWidget
      clickAction="OPEN_URI"
      clickActionData={{ uri: widgetLink(rec ? 'stop' : 'start') }}
      accessibilityLabel={rec ? '記録を停止して保存' : '記録を開始'}
      style={{
        width: 'match_parent',
        height: 'match_parent',
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 14,
        borderRadius: 26,
        backgroundGradient: rec
          ? { from: '#3b0a10', to: '#111827', orientation: 'TL_BR' }
          : { from: '#0f172a', to: '#1e293b', orientation: 'TL_BR' },
        borderWidth: 1,
        borderColor: rec ? '#7f1d1d' : '#334155',
      }}
    >
      <SvgWidget svg={rec ? STOP_SVG : REC_SVG} style={{ width: 60, height: 60 }} />
      <FlexWidget style={{ flex: 1, flexDirection: 'column', marginLeft: 12, justifyContent: 'center' }}>
        {rec ? (
          <>
            <TextWidget text="● REC  記録中" style={{ fontSize: 11, color: '#f87171', fontWeight: 'bold', letterSpacing: 0.05 }} />
            {/* 大きい数字は距離（止まっている間に更新が遅れても古くならない）。経過は開始時刻で示す */}
            <TextWidget
              text={`${state.distanceKm.toFixed(1)} km`}
              style={{ fontSize: 24, color: '#ffffff', fontWeight: 'bold', textShadowColor: '#ef4444', textShadowRadius: 8 }}
            />
            <TextWidget
              text={`${state.startTime ? `${formatClock(state.startTime)} から` : ''}  ${MODE_LABEL[state.mode]}  ・ タップで停止`}
              style={{ fontSize: 11, color: '#cbd5e1' }}
            />
          </>
        ) : (
          <>
            <TextWidget text="PALOGPTracker" style={{ fontSize: 11, color: '#94a3b8', fontWeight: 'bold', letterSpacing: 0.05 }} />
            <TextWidget text="タップで記録開始" style={{ fontSize: 18, color: '#f8fafc', fontWeight: 'bold' }} />
            <TextWidget
              text={state.monthKm != null ? `今月 ${Math.round(state.monthKm).toLocaleString()} km` : '準備OK'}
              style={{ fontSize: 11, color: '#64748b' }}
            />
          </>
        )}
      </FlexWidget>
    </FlexWidget>
  );
}
