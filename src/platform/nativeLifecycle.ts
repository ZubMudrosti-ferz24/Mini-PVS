import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Network } from '@capacitor/network';

let nativeOnline: boolean | null = null;
let apiReachable: boolean | null = null;
let initialized = false;

function dispatchConnectivityChange(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(isNetworkOnline() ? 'online' : 'offline'));
}

/** Initializes native connectivity and foreground events before the React app mounts. */
export async function initializeNativeLifecycle(): Promise<void> {
  if (initialized) return;
  initialized = true;
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return;

  try {
    const status = await Network.getStatus();
    nativeOnline = status.connected;
  } catch {
    nativeOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
  }

  try {
    await Network.addListener('networkStatusChange', (status) => {
      nativeOnline = status.connected;
      dispatchConnectivityChange();
    });
  } catch {
    // Browser online/offline events remain a fallback if the native listener cannot start.
  }

  try {
    await App.addListener('appStateChange', ({ isActive }) => {
      if (isActive && typeof window !== 'undefined') {
        window.dispatchEvent(new Event('focus'));
      }
    });
  } catch {
    // Foreground refresh is an enhancement; it must not prevent application startup.
  }
}

/** Physical network state, before checking whether the Mini-PVS API can be reached. */
export function isDeviceNetworkConnected(): boolean {
  if (nativeOnline !== null) return nativeOnline;
  return typeof navigator === 'undefined' ? true : navigator.onLine;
}

/** Records API reachability so a connected Wi-Fi network without internet stays read-only. */
export function setApiReachable(available: boolean): void {
  if (apiReachable === available) return;
  apiReachable = available;
  dispatchConnectivityChange();
}

export function isNetworkOnline(): boolean {
  return isDeviceNetworkConnected() && apiReachable !== false;
}
