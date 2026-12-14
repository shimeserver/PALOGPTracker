import { defaults, readPreferences } from '../../../shared/src/driveTheme';

export const webDefaults = { ...defaults, day: true };
export const displayKey = 'palo.web.display.v3';

export function loadWebDisplay(getItem: (key: string) => string | null = key => localStorage.getItem(key)) {
  try {
    let raw = getItem(displayKey);
    if (raw === null) {
      // v2 は初回表示だけでも Android と同じ Night の初期値を保存していた。
      raw = getItem('palo.web.display.v2');
      if (raw === JSON.stringify(defaults)) return webDefaults;
    }
    if (!raw || typeof JSON.parse(raw)?.day !== 'boolean') return webDefaults;
    return readPreferences(raw);
  } catch {
    return webDefaults;
  }
}
