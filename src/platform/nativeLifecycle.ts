import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Network } from '@capacitor/network';
import { apiFetch } from './apiTransport';

let nativeOnline: boolean | null = null;
let apiReachable: boolean | null = null;
let initialized = false;
let healthMonitorTimer: number | null = null;
let healthCheckInProgress = false;

function dispatchConnectivityChange(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(isNetworkOnline() ? 'online' : 'offline'));
}

async function checkApiHealth(): Promise<void> {
  if (healthCheckInProgress || !isDeviceNetworkConnected()) return;
  healthCheckInProgress = true;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 7000);
  try {
    const response = await apiFetch('/api/health', {
      method: 'GET',
      cache: 'no-store',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => null) as { ok?: boolean } | null;
    setApiReachable(response.ok && payload?.ok === true);
  } catch {
    setApiReachable(false);
  } finally {
    window.clearTimeout(timeout);
    healthCheckInProgress = false;
  }
}

function startBackendHealthMonitor(): void {
  if (typeof window === 'undefined') return;
  if (healthMonitorTimer === null) {
    healthMonitorTimer = window.setInterval(() => {
      void checkApiHealth();
    }, 15_000);
  }
  void checkApiHealth();
}

function stopBackendHealthMonitor(): void {
  if (healthMonitorTimer === null || typeof window === 'undefined') return;
  window.clearInterval(healthMonitorTimer);
  healthMonitorTimer = null;
}

/** Initializes native connectivity and foreground events before the React app mounts. */
export async function initializeNativeLifecycle(): Promise<void> {
  if (initialized) return;
  initialized = true;

  if (typeof window !== 'undefined') {
    window.addEventListener('offline', () => setApiReachable(false));
    window.addEventListener('online', () => {
      if (apiReachable === false) startBackendHealthMonitor();
    });
  }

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
      if (!status.connected) setApiReachable(false);
      else if (apiReachable === false) startBackendHealthMonitor();
      dispatchConnectivityChange();
    });
  } catch {
    // Browser online/offline events remain a fallback if the native listener cannot start.
  }

  try {
    await App.addListener('appStateChange', ({ isActive }) => {
      if (isActive && typeof window !== 'undefined') {
        window.dispatchEvent(new Event('focus'));
        if (apiReachable === false) startBackendHealthMonitor();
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

/** Records API reachability so connected Wi-Fi without internet stays read-only. */
export function setApiReachable(available: boolean): void {
  const changed = apiReachable !== available;
  apiReachable = available;
  if (available) stopBackendHealthMonitor();
  else startBackendHealthMonitor();
  if (changed) dispatchConnectivityChange();
}

export function combineConnectivity(physicalConnected: boolean, apiAvailable: boolean | null): boolean {
  return physicalConnected && apiAvailable !== false;
}

export function isNetworkOnline(): boolean {
  return combineConnectivity(isDeviceNetworkConnected(), apiReachable);
}
