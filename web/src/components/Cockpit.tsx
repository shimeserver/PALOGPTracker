import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { defaults, driveTheme, readPreferences, tones, type DrivePreferences } from '../../../shared/src/driveTheme';

const KEY = 'palo.web.display.v2';
const Display = createContext({ theme: driveTheme(defaults), change: (_patch: Partial<DrivePreferences>) => {} });
export const useDisplay = () => useContext(Display);

export function DisplayProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState(() => {
    try { return readPreferences(localStorage.getItem(KEY)); } catch { return defaults; }
  });
  const theme = driveTheme(prefs);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.skin = theme.day ? 'day' : 'night';
    root.style.setProperty('--accent', theme.accent);
    try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* ブラウザの保存が無効 */ }
  }, [prefs, theme.day, theme.accent]);
  return <Display.Provider value={{ theme, change: patch => setPrefs(prev => ({ ...prev, ...patch })) }}>
    {children}
  </Display.Provider>;
}

const icons = {
  routes: 'M6 14V6a3 3 0 1 1 6 0v12a3 3 0 0 0 6 0v-8 M6 14a3 3 0 1 0 .01 0M18 10a3 3 0 1 0-.01 0',
  pin: 'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0M15 10a3 3 0 1 0-6 0a3 3 0 1 0 6 0',
  time: 'M9 2h6m-3 0v3m7 2 2-2M12 13l4-4m4 4a8 8 0 1 1-16 0a8 8 0 1 1 16 0',
  stats: 'M4 20V10m5 10V4m5 16V13m5 7V7',
  map: 'M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15m6-12v15',
  car: 'M3 10l3-6h12l3 6v8H3zM3 10h18M6 14h2m8 0h2M5 18v2m14-2v2',
  tag: 'M3 3h9l10 10-9 9L3 12zM7.5 7.5h.5v.5h-.5z',
  activity: 'M2 12h5l3-9 4 18 3-9h5',
  scan: 'M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5M12 7v5m0 4h.1',
  settings: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0a2 2 0 1 1 4 0m6 10a2 2 0 1 1-4 0a2 2 0 1 1 4 0',
  edit: 'M4 15 16 3l5 5L9 20l-6 1zM13 6l5 5',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  logout: 'M10 4H4v16h6M9 12h12m-5-5 5 5-5 5',
  moon: 'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z',
  sun: 'M17 12a5 5 0 1 1-10 0a5 5 0 1 1 10 0M12 1v2m0 18v2M1 12h2m18 0h2M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2',
};
export function Icon({ name, size = 17 }: { name: keyof typeof icons; size?: number }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width={size} height={size} fill="none"
    stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]} /></svg>;
}

export function Brand() {
  return <div className="brand"><svg aria-hidden="true" viewBox="0 0 36 26" width="33" fill="currentColor">
    <path d="M0 25 11 1h5L5 25zm9 0L20 1h11q6 0 4 6l-4 8q-1 3-5 3H17l-3 7zm10-12h7l3-7h-7z"/>
  </svg>PALO <span>GP TRACKER</span></div>;
}

export function Appearance() {
  const { theme: { day, tone, hue }, change } = useDisplay();
  const ref = useRef<HTMLDetailsElement>(null);
  return <details className="appearance" ref={ref}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}
    onKeyDown={e => { if (e.key === 'Escape') { ref.current!.open = false; ref.current?.querySelector('summary')?.focus(); } }}>
    <summary title="表示と差し色"><Icon name={day ? 'sun' : 'moon'} size={15} />{day ? 'Day' : 'Night'}</summary>
    <div className="palette">
      <div className="choices">{['Night', 'Day'].map((label, i) =>
        <button key={label} aria-pressed={day === !!i} onClick={() => change({ day: !!i })}>{label}</button>)}</div>
      <div className="eyebrow">ACCENT</div>
      <div className="swatches">{tones.map(([label, night, light], i) =>
        <button key={label} aria-pressed={tone === i} aria-label={label} title={label}
          style={{ background: day ? light : night }} onClick={() => change(day ? { dayTone: i } : { nightTone: i })} />)}</div>
      <input aria-label="カスタム色相" type="range" min="0" max="359" value={hue}
        onChange={e => change(day ? { dayHue: +e.target.value, dayTone: tones.length }
          : { nightHue: +e.target.value, nightTone: tones.length })} />
      <button className="reset-tone" onClick={() => change(day ? { dayTone: defaults.dayTone, dayHue: defaults.dayHue }
        : { nightTone: defaults.nightTone, nightHue: defaults.nightHue })}>差し色をリセット</button>
    </div>
  </details>;
}
