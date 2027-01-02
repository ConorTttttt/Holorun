/**
 * Bridge to the native mobile shell (src-tauri/). Everything here works only inside the installed
 * app; check `isNativeApp()` first. Native errors are fixed codes, never free text.
 */
import { invoke, isTauri } from '@tauri-apps/api/core';

export function isNativeApp(): boolean {
  return isTauri();
}

/** Codes the Kotlin recorder rejects with. */
export type RecordingErrorCode = 'LOCATION_DENIED' | 'LOCATION_OFF' | 'FAILED';

export function nativeErrorCode(err: unknown): string | undefined {
  const text =
    typeof err === 'string' ? err : err && typeof err === 'object' ? (err as { message?: unknown }).message : undefined;
  return typeof text === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(text) ? text : undefined;
}

export interface NativeSession {
  appWebsocketUrl: string;
  token: number[];
  cellId: [string, string];
  /** The sharing network's cell. */
  sharing: { cellId: [string, string] };
  installedAppId: string;
  roleName: string;
  /** False when this build has no servers through which phones could find each other. */
  hasServers: boolean;
}

export function requestNativeSession(): Promise<unknown> {
  return invoke('network_session');
}

export interface NativeSignedCall {
  bytes: number[];
  signature: number[];
}

/** Signs a zome call in native code. The device's key never enters the web page. */
export function signNativeZomeCall(
  zomeName: string,
  fnName: string,
  payload: Uint8Array,
): Promise<NativeSignedCall> {
  return invoke('sign_zome_call', { zomeName, fnName, payload: Array.from(payload) });
}

export interface RecordedPoint {
  time: number;
  lat: number;
  lng: number;
  ele?: number;
  /** Goes up by one at every pause. */
  segment: number;
}

export interface RecordingStatus {
  state: 'idle' | 'recording' | 'paused';
  startedAt?: number;
  /** Recording time without pauses. */
  recordedMs: number;
  /** Points from the requested index on. */
  points: RecordedPoint[];
}

const call = <T>(command: string, args: Record<string, unknown> = {}) =>
  invoke<T>(`plugin:trailmesh-device|${command}`, args);

/** `from`: how many points the caller already has. */
export const recorder = {
  status: (from: number) => call<RecordingStatus>('recording_status', { from }),
  start: (from: number) => call<RecordingStatus>('start_recording', { from }),
  pause: (from: number) => call<RecordingStatus>('pause_recording', { from }),
  resume: (from: number) => call<RecordingStatus>('resume_recording', { from }),
  stop: (from: number) => call<RecordingStatus>('stop_recording', { from }),
  discard: () => call<void>('discard_recording'),
};
