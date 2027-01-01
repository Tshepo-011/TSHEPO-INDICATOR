import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { generateVAPIDKeys, sendNotification, setVapidDetails } from 'web-push';

export interface StoredPushSubscription {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface StoredEventAlert {
  id: string;
  subscriptionId: string;
  subscription: StoredPushSubscription;
  eventId: string;
  title: string;
  country: string;
  impact: string;
  eventDate: string;
  minutesBefore: number;
  notifyAtMs: number;
  sent: boolean;
  sentAt?: string;
  createdAt: string;
}

interface VapidKeyPair {
  publicKey: string;
  privateKey: string;
  subject: string;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const ALERTS_FILE = path.join(DATA_DIR, 'event-alerts.json');
const VAPID_FILE = path.join(DATA_DIR, 'vapid-keys.json');
const BLOBS_STORE_NAME = 'tshepo-push-alerts';
const BLOBS_ALERTS_KEY = 'scheduled-event-alerts';
const BLOBS_VAPID_KEY = 'vapid-keypair';

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

async function getNetlifyStore() {
  try {
    const mod = await import('@netlify/blobs');
    return mod.getStore(BLOBS_STORE_NAME);
  } catch {
    return null;
  }
}

async function readBlobsJson<T>(key: string): Promise<T | null> {
  try {
    const store = await getNetlifyStore();
    if (!store) return null;
    const data = await store.get(key, { type: 'json' });
    return (data as T) ?? null;
  } catch {
    return null;
  }
}

async function writeBlobsJson(key: string, value: unknown): Promise<boolean> {
  try {
    const store = await getNetlifyStore();
    if (!store) return false;
    await store.setJSON(key, value);
    return true;
  } catch {
    return false;
  }
}

export function hashSubscriptionId(endpoint: string): string {
  return crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 24);
}

export function validatePushSubscription(raw: unknown): StoredPushSubscription | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const endpoint = typeof obj.endpoint === 'string' ? obj.endpoint.trim() : '';
  if (!endpoint || endpoint.length > 2048) return null;
  try {
    const parsedUrl = new URL(endpoint);
    if (parsedUrl.protocol !== 'https:') return null;
  } catch {
    return null;
  }
  const keys = obj.keys && typeof obj.keys === 'object' ? (obj.keys as Record<string, unknown>) : null;
  const p256dh = keys && typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = keys && typeof keys.auth === 'string' ? keys.auth.trim() : '';
  if (!p256dh || !auth || p256dh.length > 512 || auth.length > 256) return null;
  return {
    endpoint,
    expirationTime: typeof obj.expirationTime === 'number' ? obj.expirationTime : null,
    keys: { p256dh, auth },
  };
}

let cachedVapid: VapidKeyPair | null = null;

export async function getOrCreateVapidKeys(): Promise<VapidKeyPair> {
  const envPub = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPriv = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim() || 'mailto:alerts@tshepoindicator.app';

  if (envPub && envPriv) {
    return { publicKey: envPub, privateKey: envPriv, subject };
  }

  if (cachedVapid) return cachedVapid;

  const blobKeys = await readBlobsJson<VapidKeyPair>(BLOBS_VAPID_KEY);
  if (blobKeys?.publicKey && blobKeys?.privateKey) {
    cachedVapid = { ...blobKeys, subject: blobKeys.subject || subject };
    return cachedVapid;
  }

  try {
    if (fs.existsSync(VAPID_FILE)) {
      const diskKeys = JSON.parse(fs.readFileSync(VAPID_FILE, 'utf8')) as VapidKeyPair;
      if (diskKeys?.publicKey && diskKeys?.privateKey) {
        cachedVapid = { ...diskKeys, subject: diskKeys.subject || subject };
        return cachedVapid;
      }
    }
  } catch {
    // Regenerate below if unreadable
  }

  const generated = generateVAPIDKeys();
  const pair: VapidKeyPair = {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject,
  };
  cachedVapid = pair;

  const wroteBlob = await writeBlobsJson(BLOBS_VAPID_KEY, pair);
  if (!wroteBlob) {
    try {
      ensureDataDir();
      fs.writeFileSync(VAPID_FILE, JSON.stringify(pair, null, 2), 'utf8');
    } catch {
      // Ignore read-only filesystem errors
    }
  }
  return pair;
}

async function readAlertsStore(): Promise<StoredEventAlert[]> {
  const blobList = await readBlobsJson<StoredEventAlert[]>(BLOBS_ALERTS_KEY);
  if (Array.isArray(blobList)) return blobList;

  try {
    if (fs.existsSync(ALERTS_FILE)) {
      const raw = JSON.parse(fs.readFileSync(ALERTS_FILE, 'utf8'));
      if (Array.isArray(raw)) return raw as StoredEventAlert[];
    }
  } catch {
    // Fall through
  }
  return [];
}

async function writeAlertsStore(alerts: StoredEventAlert[]): Promise<void> {
  const trimmed = alerts.slice(-500);
  const wroteBlob = await writeBlobsJson(BLOBS_ALERTS_KEY, trimmed);
  if (!wroteBlob) {
    try {
      ensureDataDir();
      fs.writeFileSync(ALERTS_FILE, JSON.stringify(trimmed, null, 2), 'utf8');
    } catch {
      // Ignore read-only filesystem errors
    }
  }
}

const CURRENCY_PAIR_HINTS: Record<string, string> = {
  USD: 'EURUSD · GBPUSD · XAUUSD · US30',
  EUR: 'EURUSD · EURJPY · EURZAR',
  GBP: 'GBPUSD · GBPJPY · GBPZAR',
  JPY: 'USDJPY · EURJPY · GBPJPY',
  AUD: 'AUDUSD',
  CAD: 'USDCAD',
  CHF: 'USDCHF',
  NZD: 'NZDUSD',
  ZAR: 'USDZAR · EURZAR · GBPZAR',
  CNY: 'AUDUSD · XAUUSD',
};

export async function scheduleEventAlert(input: {
  subscription: StoredPushSubscription;
  eventId: string;
  title: string;
  country: string;
  impact: string;
  eventDate: string;
  minutesBefore: number;
}): Promise<StoredEventAlert> {
  const subscriptionId = hashSubscriptionId(input.subscription.endpoint);
  const alertId = crypto
    .createHash('sha256')
    .update(`${subscriptionId}:${input.eventId}`)
    .digest('hex')
    .slice(0, 24);

  const eventMs = Date.parse(input.eventDate);
  const notifyAtMs = eventMs - input.minutesBefore * 60_000;

  const entry: StoredEventAlert = {
    id: alertId,
    subscriptionId,
    subscription: input.subscription,
    eventId: input.eventId,
    title: input.title,
    country: input.country,
    impact: input.impact,
    eventDate: input.eventDate,
    minutesBefore: input.minutesBefore,
    notifyAtMs,
    sent: false,
    createdAt: new Date().toISOString(),
  };

  const existing = await readAlertsStore();
  const now = Date.now();
  const filtered = existing.filter(
    (item) =>
      item.id !== alertId &&
      Date.parse(item.eventDate) + 24 * 60 * 60_000 > now
  );
  filtered.push(entry);
  await writeAlertsStore(filtered);
  return entry;
}

export async function removeEventAlert(params: {
  subscriptionId: string;
  eventId?: string;
  alertId?: string;
}): Promise<boolean> {
  const existing = await readAlertsStore();
  const next = existing.filter((item) => {
    if (item.subscriptionId !== params.subscriptionId) return true;
    if (params.alertId && item.id === params.alertId) return false;
    if (params.eventId && item.eventId === params.eventId) return false;
    return true;
  });
  const removed = next.length !== existing.length;
  if (removed) await writeAlertsStore(next);
  return removed;
}

export async function listAlertsForSubscription(subscriptionId: string): Promise<
  Array<{
    id: string;
    eventId: string;
    title: string;
    country: string;
    impact: string;
    eventDate: string;
    minutesBefore: number;
    notifyAtMs: number;
    sent: boolean;
  }>
> {
  const existing = await readAlertsStore();
  const now = Date.now();
  return existing
    .filter(
      (item) =>
        item.subscriptionId === subscriptionId &&
        Date.parse(item.eventDate) + 60 * 60_000 > now
    )
    .map((item) => ({
      id: item.id,
      eventId: item.eventId,
      title: item.title,
      country: item.country,
      impact: item.impact,
      eventDate: item.eventDate,
      minutesBefore: item.minutesBefore,
      notifyAtMs: item.notifyAtMs,
      sent: item.sent,
    }));
}

export async function sendTestPushNotification(
  subscription: StoredPushSubscription,
  eventTitle?: string,
  country?: string,
  minutesBefore?: number
): Promise<void> {
  const vapid = await getOrCreateVapidKeys();
  setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);

  const label = eventTitle
    ? `${country ? `${country} · ` : ''}${eventTitle} (${minutesBefore ?? 30}m before)`
    : 'Background push notifications are active.';

  await sendNotification(
    subscription,
    JSON.stringify({
      title: 'TSHEPO INDICATOR · ALERT TEST',
      body: `${label} — You will still receive alerts even when the app is closed.`,
      tag: 'tshepo-push-test',
      url: '/?view=fundamentals',
      requireInteraction: false,
    }),
    { TTL: 300, urgency: 'high' }
  );
}

export async function dispatchDueEventAlerts(): Promise<{ checked: number; sent: number }> {
  const alerts = await readAlertsStore();
  if (alerts.length === 0) return { checked: 0, sent: 0 };

  const now = Date.now();
  const vapid = await getOrCreateVapidKeys();
  setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);

  let sentCount = 0;
  let dirty = false;
  const expiredEndpoints = new Set<string>();

  for (const alert of alerts) {
    if (alert.sent) continue;
    const eventMs = Date.parse(alert.eventDate);
    // Skip ancient events older than 12h after the event itself
    if (!Number.isFinite(eventMs) || eventMs + 12 * 60 * 60_000 < now) {
      alert.sent = true;
      dirty = true;
      continue;
    }
    if (alert.notifyAtMs > now) continue;

    const leadText =
      alert.minutesBefore <= 0
        ? 'Starting NOW'
        : alert.minutesBefore === 60
          ? 'In 1 hour'
          : `In ${alert.minutesBefore} mins`;
    const utcTime = new Date(eventMs).toISOString().slice(11, 16) + ' UTC';
    const pairHint = CURRENCY_PAIR_HINTS[alert.country] || `${alert.country} pairs`;

    const payload = JSON.stringify({
      title: `TSHEPO INDICATOR · ${alert.country} ${leadText}`,
      body: `${alert.title} (${utcTime}, ${alert.impact}) — Signal check ready for ${pairHint}.`,
      tag: `tshepo-event-${alert.id}`,
      url: '/?view=fundamentals',
      requireInteraction: true,
    });

    try {
      await sendNotification(alert.subscription, payload, {
        TTL: 3600,
        urgency: 'high',
      });
      alert.sent = true;
      alert.sentAt = new Date().toISOString();
      sentCount += 1;
      dirty = true;
    } catch (err: unknown) {
      const statusCode =
        typeof err === 'object' && err !== null && 'statusCode' in err
          ? Number((err as { statusCode?: unknown }).statusCode)
          : 0;
      if (statusCode === 404 || statusCode === 410) {
        expiredEndpoints.add(alert.subscription.endpoint);
        dirty = true;
      }
    }
  }

  if (dirty) {
    const cleaned = alerts.filter(
      (item) =>
        !expiredEndpoints.has(item.subscription.endpoint) &&
        Date.parse(item.eventDate) + 24 * 60 * 60_000 > now
    );
    await writeAlertsStore(cleaned);
  }

  return { checked: alerts.length, sent: sentCount };
}

let schedulerStarted = false;
export function startEventAlertScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;
  // Poll every 15s on persistent Node servers (Express dev / production)
  const timer = setInterval(() => {
    void dispatchDueEventAlerts();
  }, 15_000);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
}
