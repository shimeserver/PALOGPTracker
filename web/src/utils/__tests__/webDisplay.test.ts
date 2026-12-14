import { expect, it } from 'vitest';
import { defaults, driveTheme } from '../../../../shared/src/driveTheme';
import { displayKey, loadWebDisplay } from '../webDisplay';

const legacy = 'palo.web.display.v2';
const load = (entries: Record<string, string>) => loadWebDisplay(key => entries[key] ?? null);

it('starts the Web UI in Day with blue accents without changing Android', () => {
  expect(driveTheme(load({}))).toMatchObject({ day: true, accent: '#1456e7' });
  expect(defaults.day).toBe(false);
});

it('migrates the automatic Night value once and respects later Night choices', () => {
  const night = JSON.stringify(defaults);
  expect(load({ [legacy]: night }).day).toBe(true);
  expect(load({ [displayKey]: night, [legacy]: night }).day).toBe(false);
});

it('keeps existing custom colors and the chosen skin', () => {
  for (const day of [false, true]) {
    const prefs = { ...defaults, day, dayTone: 5, nightHue: 30 };
    expect(load({ [legacy]: JSON.stringify(prefs) })).toEqual(prefs);
  }
});

it('falls back to Day for blocked or damaged storage', () => {
  expect(loadWebDisplay(() => { throw Error('blocked'); }).day).toBe(true);
  for (const value of ['{', '{}', '{"day":"false"}']) {
    expect(load({ [displayKey]: value }).day).toBe(true);
  }
});
