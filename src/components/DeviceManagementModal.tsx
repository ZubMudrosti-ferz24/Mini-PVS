import React, { useCallback, useEffect, useState } from 'react';
import { Monitor, RefreshCw, Shield, Smartphone, Trash2, X } from 'lucide-react';
import type { User } from 'firebase/auth';
import { authenticatedApiFetch, getDeviceId, revokeAllDeviceSessions } from '../services/sessionClient';

interface DeviceRecord {
  deviceId: string;
  deviceName: string;
  platform: 'web' | 'android' | 'windows';
  browser: string;
  firstSeenAt: number;
  lastSeenAt: number;
}

interface DeviceManagementModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User;
  onGlobalSignOut: () => Promise<void>;
}

export const DeviceManagementModal: React.FC<DeviceManagementModalProps> = ({
  isOpen, onClose, user, onGlobalSignOut,
}) => {
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [currentDeviceId, setCurrentDeviceId] = useState('');

  const loadDevices = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await authenticatedApiFetch('/api/auth/devices', { cache: 'no-store' });
      const payload = await response.json().catch(() => ({})) as { devices?: DeviceRecord[]; error?: string };
      if (!response.ok) throw new Error(payload.error || 'Не удалось загрузить список устройств.');
      setDevices(Array.isArray(payload.devices) ? payload.devices : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка загрузки устройств.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    void getDeviceId().then((id) => { if (active) setCurrentDeviceId(id); }).catch((err) => {
      if (active) setError(err instanceof Error ? err.message : 'Не удалось определить устройство.');
    });
    void loadDevices();
    return () => { active = false; };
  }, [isOpen, loadDevices]);

  const removeDevice = async (deviceId: string) => {
    setBusyId(deviceId);
    setError('');
    try {
      const response = await authenticatedApiFetch(`/api/auth/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' });
      const payload = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(payload.error || 'Не удалось удалить устройство.');
      if (deviceId === await getDeviceId()) {
        await onGlobalSignOut();
        return;
      }
      await loadDevices();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка удаления устройства.');
    } finally {
      setBusyId('');
    }
  };

  const endAllSessions = async () => {
    setBusyId('all');
    setError('');
    try {
      await revokeAllDeviceSessions(user);
      await onGlobalSignOut();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось завершить все сессии.');
    } finally {
      setBusyId('');
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-6" role="dialog" aria-modal="true" aria-labelledby="device-modal-title">
      <div className="w-full max-w-2xl max-h-[85vh] overflow-hidden rounded-xl border border-slate-200 dark:border-[#33333D] bg-white dark:bg-[#1B1B20] shadow-2xl flex flex-col">
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-[#30303A]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-[#292932] flex items-center justify-center"><Shield className="w-5 h-5" /></div>
            <div>
              <h2 id="device-modal-title" className="font-semibold text-base">Устройства и сессии</h2>
              <p className="text-xs text-slate-500 dark:text-[#A1A1AA]">Активные входы в вашу учётную запись</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-2 rounded-md hover:bg-slate-100 dark:hover:bg-[#30303A]" aria-label="Закрыть"><X className="w-4 h-4" /></button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {error && <div className="rounded-md border border-red-300 bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300 dark:border-red-900 px-3 py-2 text-sm">{error}</div>}
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-slate-600 dark:text-[#A1A1AA]">Устройств: {devices.length}</p>
            <button type="button" onClick={() => void loadDevices()} disabled={loading} className="inline-flex items-center gap-2 text-sm px-3 py-2 rounded-md border border-slate-200 dark:border-[#3A3A45] hover:bg-slate-50 dark:hover:bg-[#292932] disabled:opacity-50"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />Обновить</button>
          </div>
          {loading && devices.length === 0 ? (
            <div className="py-8 text-center text-sm text-slate-500">Загрузка устройств…</div>
          ) : devices.length === 0 ? (
            <div className="py-8 text-center text-sm text-slate-500">Активных устройств не найдено.</div>
          ) : (
            <div className="space-y-2">
              {devices.map((device) => {
                const isCurrent = device.deviceId === currentDeviceId;
                const Icon = device.platform === 'android' ? Smartphone : Monitor;
                return (
                  <div key={device.deviceId} className="flex items-center gap-3 rounded-lg border border-slate-200 dark:border-[#34343E] p-3">
                    <div className="w-10 h-10 rounded-lg bg-slate-100 dark:bg-[#292932] flex items-center justify-center shrink-0"><Icon className="w-5 h-5" /></div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-medium truncate">{device.deviceName}</p>
                        {isCurrent && <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">Это устройство</span>}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-[#A1A1AA]">{device.browser} · Последняя активность: {device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString() : 'неизвестно'}</p>
                    </div>
                    <button type="button" onClick={() => void removeDevice(device.deviceId)} disabled={Boolean(busyId)} className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs rounded-md border border-red-200 text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950/30 disabled:opacity-50"><Trash2 className="w-3.5 h-3.5" />Удалить</button>
                  </div>
                );
              })}
            </div>
          )}
          <div className="pt-3 border-t border-slate-200 dark:border-[#30303A] space-y-2">
            <h3 className="text-sm font-semibold">Завершить все сеансы</h3>
            <p className="text-xs text-slate-500 dark:text-[#A1A1AA]">Выход будет выполнен на всех устройствах. Для повторного доступа потребуется восстановить вход через Google.</p>
            <button type="button" onClick={() => void endAllSessions()} disabled={Boolean(busyId)} className="w-full px-4 py-2.5 rounded-md bg-red-600 hover:bg-red-700 text-white text-sm font-medium disabled:opacity-50">{busyId === 'all' ? 'Завершение…' : 'Завершить все сеансы'}</button>
          </div>
        </div>
      </div>
    </div>
  );
};
