import { useMemo } from 'react';
import { useDriveStore } from '../../store/driveStore';
import { driveTheme, type DrivePreferences } from '../../utils/driveDisplay';

function screenColors(prefs: DrivePreferences) {
  const theme = driveTheme(prefs);
  const { day, accent } = theme;
  return {
    ...theme,
    canvas: day ? '#f4f6f9' : theme.bg,
    panel: day ? theme.bg : theme.box,
    field: day ? theme.box : '#111519',
    tint: accent + (day ? '12' : '1c'),
    danger: day ? '#b91c1c' : '#ff8686',
    dangerBg: day ? '#fff1f1' : '#381c22',
    warning: day ? '#92400e' : '#ffc66d',
    warningBg: day ? '#fff5de' : '#352a19',
    success: day ? '#147242' : '#6be1ad',
    successBg: day ? '#e3f7ec' : '#163429',
  };
}
export type ScreenColors = ReturnType<typeof screenColors>;

export function useScreenStyles<T>(create: (colors: ScreenColors) => T) {
  const prefs = useDriveStore(s => s.prefs);
  return useMemo(() => {
    const colors = screenColors(prefs);
    return { colors, styles: create(colors) };
  }, [prefs, create]);
}
