import { DeviceEventEmitter, NativeModules, PermissionsAndroid, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { LocationObject } from 'expo-location';
import type { TrackingMode } from '../types';

type PhonePoint = {
  lat: number; lng: number; timestamp: number; accuracy: number; speed: number; alt?: number;
};
type Event = PhonePoint & { session: number; heartbeat?: number; writeError?: boolean };
export type Journal = { startTime: number; mode: TrackingMode; points: PhonePoint[] };

interface Recorder {
  start(session: number, mode: TrackingMode): Promise<void>;
  stop(): Promise<void>;
  read(): Promise<string | null>;
  clear(): Promise<void>;
}

export const phone: Recorder | undefined = Platform.OS === 'android' ? NativeModules?.PaloPhoneGps : undefined;

// Notification permission is optional. Never block recording on a denial.
export async function requestGpsNotifications() {
  if (!phone || Platform.OS !== 'android' || Platform.Version < 33) return;
  const key = 'gps_notification_prompt';
  if (await AsyncStorage.getItem(key)) return;
  const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
  if (!await PermissionsAndroid.check(permission)) await PermissionsAndroid.request(permission);
  await AsyncStorage.setItem(key, '1');
}

export function toLocation(pt: PhonePoint): LocationObject {
  return {
    timestamp: pt.timestamp,
    coords: {
      latitude: pt.lat, longitude: pt.lng, altitude: pt.alt ?? null,
      accuracy: pt.accuracy, speed: pt.speed, heading: null, altitudeAccuracy: null,
    },
  };
}

export function onPhoneFix(listener: (fix: Event) => void) {
  if (phone) DeviceEventEmitter.addListener('PaloPhoneFix', (data: string) => listener(JSON.parse(data)));
}

export async function readJournal(): Promise<Journal | null> {
  const json = await phone?.read();
  return json ? JSON.parse(json) : null;
}
