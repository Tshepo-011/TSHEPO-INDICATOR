export interface ScheduledEventAlert {
  id?: string;
  eventId: string;
  title: string;
  country: string;
  impact: string;
  eventDate: string;
  minutesBefore: number;
  notifyAtMs: number;
  sent: boolean;
}

const LOCAL_ALERTS_KEY = 'tshepo_event_alerts_v1';

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    nav.standalone === true
  );
}

export function isIosRequiresHomeScreen(): boolean {
  return isIosDevice() && !isStandalonePwa() && !('PushManager' in window);
}

export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function uint8ArrayToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function readCachedAlerts(): ScheduledEventAlert[] {
  try {
    const raw = window.localStorage.getItem(LOCAL_ALERTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cutoff = Date.now() - 60 * 60_000;
    return parsed.filter(
      (item): item is ScheduledEventAlert =>
        Boolean(item) &&
        typeof item.eventId === 'string' &&
        typeof item.eventDate === 'string' &&
        Date.parse(item.eventDate) > cutoff
    );
  } catch {
    return [];
  }
}

export function writeCachedAlerts(alerts: ScheduledEventAlert[]): void {
  try {
    window.localStorage.setItem(LOCAL_ALERTS_KEY, JSON.stringify(alerts));
  } catch {
    // Ignore storage quota issues
  }
}

export async function registerPushServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  await navigator.serviceWorker.ready;
  return reg;
}

export async function getExistingPushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  try {
    const reg = await registerPushServiceWorker();
    if (!reg) return null;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

async function fetchVapidPublicKey(): Promise<string> {
  const res = await fetch('/api/push/vapid-public-key');
  const data = await res.json();
  if (!res.ok || typeof data.publicKey !== 'string' || !data.publicKey) {
    throw new Error(data.error || 'Unable to load Web Push public key');
  }
  return data.publicKey;
}

export async function ensurePushSubscription(): Promise<PushSubscription> {
  if (isIosRequiresHomeScreen()) {
    throw new Error(
      'On iPhone/iPad, tap Share → Add to Home Screen first so background notifications can run when the app is closed.'
    );
  }
  if (!isPushSupported()) {
    throw new Error('Background push notifications are not supported on this browser.');
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }
  if (permission !== 'granted') {
    throw new Error(
      'Notification permission was blocked. Enable notifications in browser site settings to receive alerts when closed.'
    );
  }

  const reg = await registerPushServiceWorker();
  if (!reg) {
    throw new Error('Service Worker failed to register.');
  }

  const publicKey = await fetchVapidPublicKey();
  const existing = await reg.pushManager.getSubscription();

  if (existing) {
    const existingAppServerKey = existing.options?.applicationServerKey;
    if (existingAppServerKey) {
      const existingB64 = uint8ArrayToBase64Url(new Uint8Array(existingAppServerKey));
      if (existingB64 === publicKey) {
        return existing;
      }
      // Server VAPID key rotated — re-subscribe cleanly
      await existing.unsubscribe().catch(() => false);
    } else {
      return existing;
    }
  }

  const appServerKey = urlBase64ToUint8Array(publicKey);
  return await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: appServerKey,
  });
}

export async function syncRemoteAlerts(): Promise<ScheduledEventAlert[]> {
  const cached = readCachedAlerts();
  const sub = await getExistingPushSubscription();
  if (!sub) return cached;

  try {
    const res = await fetch(`/api/alerts/list?endpoint=${encodeURIComponent(sub.endpoint)}`);
    if (!res.ok) return cached;
    const data = await res.json();
    if (!Array.isArray(data.alerts)) return cached;
    const alerts = data.alerts as ScheduledEventAlert[];
    writeCachedAlerts(alerts);
    return alerts;
  } catch {
    return cached;
  }
}

export async function scheduleBackgroundEventAlert(params: {
  eventId: string;
  title: string;
  country: string;
  impact: string;
  eventDate: string;
  minutesBefore: number;
}): Promise<ScheduledEventAlert> {
  const sub = await ensurePushSubscription();
  const res = await fetch('/api/alerts/schedule', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      subscription: sub.toJSON(),
      eventId: params.eventId,
      title: params.title,
      country: params.country,
      impact: params.impact,
      eventDate: params.eventDate,
      minutesBefore: params.minutesBefore,
    }),
  });
  const data = await res.json();
  if (!res.ok || !data.alert) {
    throw new Error(data.error || 'Failed to schedule background alert');
  }
  const saved = data.alert as ScheduledEventAlert;
  const current = readCachedAlerts().filter((a) => a.eventId !== saved.eventId);
  writeCachedAlerts([...current, saved]);
  return saved;
}

export async function removeBackgroundEventAlert(eventId: string): Promise<void> {
  const sub = await getExistingPushSubscription();
  const nextLocal = readCachedAlerts().filter((a) => a.eventId !== eventId);
  writeCachedAlerts(nextLocal);
  if (!sub) return;

  await fetch('/api/alerts/remove', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      endpoint: sub.endpoint,
      eventId,
    }),
  });
}

export async function sendBackgroundTestNotification(params?: {
  title?: string;
  country?: string;
  minutesBefore?: number;
}): Promise<void> {
  const sub = await ensurePushSubscription();
  const res = await fetch('/api/alerts/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      subscription: sub.toJSON(),
      title: params?.title,
      country: params?.country,
      minutesBefore: params?.minutesBefore ?? 30,
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Test push notification failed');
  }
}
