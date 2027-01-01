import { useCallback, useEffect, useMemo, useState } from 'react';
import { Bell, BellRing, Calendar, CheckCircle2, ChevronLeft, Clock, Flame, RefreshCw, Send, Trash2, X } from 'lucide-react';
import {
  getNotificationPermission,
  isIosRequiresHomeScreen,
  isPushSupported,
  readCachedAlerts,
  removeBackgroundEventAlert,
  scheduleBackgroundEventAlert,
  sendBackgroundTestNotification,
  syncRemoteAlerts,
  type ScheduledEventAlert,
} from '../lib/pushNotifications.ts';

export interface EconomicEvent {
  id: string;
  title: string;
  country: string;
  date: string;
  impact: 'High' | 'Medium' | 'Low' | 'Holiday';
  forecast: string;
  previous: string;
}

interface FundamentalsViewProps {
  onBack: () => void;
}

interface SessionConfig {
  id: 'SYDNEY' | 'TOKYO' | 'LONDON' | 'NEW YORK';
  label: string;
  currency: 'AUD' | 'JPY' | 'GBP' | 'USD';
  openHourUtc: number;
  closeHourUtc: number;
}

const SESSIONS: SessionConfig[] = [
  { id: 'SYDNEY', label: 'SYDNEY', currency: 'AUD', openHourUtc: 22, closeHourUtc: 7 },
  { id: 'TOKYO', label: 'TOKYO', currency: 'JPY', openHourUtc: 0, closeHourUtc: 9 },
  { id: 'LONDON', label: 'LONDON', currency: 'GBP', openHourUtc: 8, closeHourUtc: 17 },
  { id: 'NEW YORK', label: 'NEW YORK', currency: 'USD', openHourUtc: 13, closeHourUtc: 22 },
];

type DayFilter = 'TODAY' | 'TOMORROW' | 'ALL WEEK';

const LEAD_TIME_PRESETS: Array<{ minutes: number; label: string }> = [
  { minutes: 0, label: 'AT EVENT' },
  { minutes: 10, label: '10 MIN' },
  { minutes: 15, label: '15 MIN' },
  { minutes: 30, label: '30 MIN' },
  { minutes: 60, label: '1 HOUR' },
  { minutes: 120, label: '2 HOURS' },
];

const AFFECTED_PAIRS: Record<string, string> = {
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

function getSessionStatus(session: SessionConfig, now: Date): { open: boolean; hoursLeft: number; minutesLeft: number } {
  const day = now.getUTCDay();
  const h = now.getUTCHours();
  const m = now.getUTCMinutes();
  const currentMinutes = h * 60 + m;

  const isWeekend =
    day === 6 || (day === 5 && h >= 22) || (day === 0 && h < 22);

  if (isWeekend) {
    let daysUntilSun = (7 - day) % 7;
    if (day === 0 && h < 22) daysUntilSun = 0;
    const minsUntilFxOpen = Math.max(
      0,
      daysUntilSun * 1440 + (22 * 60 - currentMinutes)
    );
    const offsetAfterSun22 = (session.openHourUtc - 22 + 24) % 24;
    const total = minsUntilFxOpen + offsetAfterSun22 * 60;
    return { open: false, hoursLeft: Math.floor(total / 60), minutesLeft: total % 60 };
  }

  const openMin = session.openHourUtc * 60;
  const closeMin = session.closeHourUtc * 60;
  let open = false;
  if (openMin > closeMin) {
    open = currentMinutes >= openMin || currentMinutes < closeMin;
  } else {
    open = currentMinutes >= openMin && currentMinutes < closeMin;
  }

  if (open) {
    const minsUntilClose =
      closeMin > currentMinutes ? closeMin - currentMinutes : 1440 - currentMinutes + closeMin;
    return { open: true, hoursLeft: Math.floor(minsUntilClose / 60), minutesLeft: minsUntilClose % 60 };
  }

  const minsUntilOpen =
    openMin > currentMinutes ? openMin - currentMinutes : 1440 - currentMinutes + openMin;
  return { open: false, hoursLeft: Math.floor(minsUntilOpen / 60), minutesLeft: minsUntilOpen % 60 };
}

function formatDurationShort(hours: number, minutes: number): string {
  if (hours <= 0) return `${Math.max(1, minutes)}m`;
  return `${hours}h`;
}

function formatLeadShort(minutes: number): string {
  if (minutes <= 0) return '0m';
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

function CurrencyFlag({ code, className = 'w-6 h-4 rounded-[3px]' }: { code: string; className?: string }) {
  const c = code.toUpperCase();
  if (c === 'USD') {
    return (
      <svg viewBox="0 0 36 24" className={className} aria-hidden="true">
        <rect width="36" height="24" fill="#b22234" />
        <path d="M0 3h36M0 7h36M0 11h36M0 15h36M0 19h36M0 23h36" stroke="#fff" strokeWidth="1.9" />
        <rect width="15" height="13" fill="#3c3b6e" />
        <g fill="#fff">
          <circle cx="3" cy="2.6" r="0.7" /><circle cx="6" cy="2.6" r="0.7" /><circle cx="9" cy="2.6" r="0.7" /><circle cx="12" cy="2.6" r="0.7" />
          <circle cx="4.5" cy="5" r="0.7" /><circle cx="7.5" cy="5" r="0.7" /><circle cx="10.5" cy="5" r="0.7" />
          <circle cx="3" cy="7.4" r="0.7" /><circle cx="6" cy="7.4" r="0.7" /><circle cx="9" cy="7.4" r="0.7" /><circle cx="12" cy="7.4" r="0.7" />
          <circle cx="4.5" cy="9.8" r="0.7" /><circle cx="7.5" cy="9.8" r="0.7" /><circle cx="10.5" cy="9.8" r="0.7" />
        </g>
      </svg>
    );
  }
  if (c === 'GBP') {
    return (
      <svg viewBox="0 0 36 24" className={className} aria-hidden="true">
        <rect width="36" height="24" fill="#012169" />
        <path d="M0 0l36 24M36 0L0 24" stroke="#fff" strokeWidth="4.5" />
        <path d="M0 0l36 24M36 0L0 24" stroke="#c8102e" strokeWidth="2.2" />
        <path d="M18 0v24M0 12h36" stroke="#fff" strokeWidth="7" />
        <path d="M18 0v24M0 12h36" stroke="#c8102e" strokeWidth="4" />
      </svg>
    );
  }
  if (c === 'JPY') {
    return (
      <svg viewBox="0 0 36 24" className={className} aria-hidden="true">
        <rect width="36" height="24" fill="#fff" />
        <circle cx="18" cy="12" r="6.8" fill="#bc002d" />
      </svg>
    );
  }
  if (c === 'AUD') {
    return (
      <svg viewBox="0 0 36 24" className={className} aria-hidden="true">
        <rect width="36" height="24" fill="#00008b" />
        <rect width="18" height="12" fill="#012169" />
        <path d="M0 0l18 12M18 0L0 12" stroke="#fff" strokeWidth="2.5" />
        <path d="M0 0l18 12M18 0L0 12" stroke="#c8102e" strokeWidth="1.2" />
        <path d="M9 0v12M0 6h18" stroke="#fff" strokeWidth="4" />
        <path d="M9 0v12M0 6h18" stroke="#c8102e" strokeWidth="2.2" />
        <g fill="#fff">
          <circle cx="9" cy="18" r="2" />
          <circle cx="27" cy="6" r="1.2" />
          <circle cx="31" cy="10" r="1.2" />
          <circle cx="27" cy="16" r="1.3" />
          <circle cx="23" cy="11" r="1.1" />
        </g>
      </svg>
    );
  }
  if (c === 'EUR') {
    return (
      <svg viewBox="0 0 36 24" className={className} aria-hidden="true">
        <rect width="36" height="24" fill="#003399" />
        <g fill="#ffcc00">
          {Array.from({ length: 12 }).map((_, i) => {
            const angle = (i * 30 * Math.PI) / 180;
            return <circle key={i} cx={18 + Math.cos(angle) * 7} cy={12 + Math.sin(angle) * 7} r="1" />;
          })}
        </g>
      </svg>
    );
  }
  if (c === 'CNY') {
    return (
      <svg viewBox="0 0 36 24" className={className} aria-hidden="true">
        <rect width="36" height="24" fill="#de2910" />
        <g fill="#ffde00">
          <circle cx="7" cy="7" r="2.6" />
          <circle cx="12" cy="3.5" r="0.9" />
          <circle cx="14" cy="6" r="0.9" />
          <circle cx="14" cy="9" r="0.9" />
          <circle cx="12" cy="11.5" r="0.9" />
        </g>
      </svg>
    );
  }
  if (c === 'CAD') {
    return (
      <svg viewBox="0 0 36 24" className={className} aria-hidden="true">
        <rect width="36" height="24" fill="#fff" />
        <rect width="9" height="24" fill="#ff0000" />
        <rect x="27" width="9" height="24" fill="#ff0000" />
        <polygon points="18,6 20,11 23,11 20,14 21,17 18,15.5 15,17 16,14 13,11 16,11" fill="#ff0000" />
      </svg>
    );
  }
  if (c === 'CHF') {
    return (
      <svg viewBox="0 0 36 24" className={className} aria-hidden="true">
        <rect width="36" height="24" fill="#d52b1e" />
        <rect x="15.5" y="5" width="5" height="14" fill="#fff" />
        <rect x="11" y="9.5" width="14" height="5" fill="#fff" />
      </svg>
    );
  }
  if (c === 'NZD') {
    return (
      <svg viewBox="0 0 36 24" className={className} aria-hidden="true">
        <rect width="36" height="24" fill="#00247d" />
        <rect width="18" height="12" fill="#012169" />
        <path d="M0 0l18 12M18 0L0 12" stroke="#fff" strokeWidth="2.5" />
        <path d="M0 0l18 12M18 0L0 12" stroke="#c8102e" strokeWidth="1.2" />
        <path d="M9 0v12M0 6h18" stroke="#fff" strokeWidth="4" />
        <path d="M9 0v12M0 6h18" stroke="#c8102e" strokeWidth="2.2" />
        <g fill="#cc142b" stroke="#fff" strokeWidth="0.6">
          <circle cx="27" cy="6" r="1.4" />
          <circle cx="31" cy="10" r="1.4" />
          <circle cx="27" cy="17" r="1.6" />
          <circle cx="23" cy="11" r="1.3" />
        </g>
      </svg>
    );
  }
  return (
    <span
      className={`inline-flex items-center justify-center text-[9px] font-bold rounded-[3px] border border-white/20 bg-white/10 text-white ${className}`}
    >
      {c.slice(0, 2)}
    </span>
  );
}

function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function formatCountdown(targetMs: number, nowMs: number): string {
  const diff = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  const hrs = Math.floor(diff / 3600);
  const mins = Math.floor((diff % 3600) / 60);
  const secs = diff % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
}

export function FundamentalsView({ onBack }: FundamentalsViewProps) {
  const [now, setNow] = useState(() => new Date());
  const [events, setEvents] = useState<EconomicEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [highImpactOnly, setHighImpactOnly] = useState(false);
  const [dayFilter, setDayFilter] = useState<DayFilter>('ALL WEEK');

  // Event alert state
  const [scheduledAlerts, setScheduledAlerts] = useState<ScheduledEventAlert[]>(() => readCachedAlerts());
  const [selectedEvent, setSelectedEvent] = useState<EconomicEvent | null>(null);
  const [minutesBefore, setMinutesBefore] = useState<number>(30);
  const [customMinutesInput, setCustomMinutesInput] = useState<string>('30');
  const [alertBusy, setAlertBusy] = useState<boolean>(false);
  const [testBusy, setTestBusy] = useState<boolean>(false);
  const [alertFeedback, setAlertFeedback] = useState<{ text: string; tone: 'green' | 'red' } | null>(null);
  const [permissionState, setPermissionState] = useState(() => getNotificationPermission());

  // Tick every second for the live session status & next event countdown
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const loadCalendar = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/calendar');
      const contentType = res.headers.get('content-type') || '';
      if (!res.ok || !contentType.includes('application/json')) {
        throw new Error('Economic calendar feed is currently unavailable.');
      }
      const data = await res.json();
      if (!Array.isArray(data.events)) {
        throw new Error('Invalid calendar data received.');
      }
      setEvents(data.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load economic calendar');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCalendar();
  }, [loadCalendar]);

  useEffect(() => {
    syncRemoteAlerts()
      .then((list) => setScheduledAlerts(list))
      .catch(() => {
        // Keep local cache
      });
  }, []);

  const alertByEventId = useMemo(() => {
    const map = new Map<string, ScheduledEventAlert>();
    for (const item of scheduledAlerts) {
      map.set(item.eventId, item);
    }
    return map;
  }, [scheduledAlerts]);

  const openEventModal = useCallback(
    (ev: EconomicEvent) => {
      const existing = alertByEventId.get(ev.id);
      const mins = existing ? existing.minutesBefore : 30;
      setSelectedEvent(ev);
      setMinutesBefore(mins);
      setCustomMinutesInput(String(mins));
      setAlertFeedback(null);
      setPermissionState(getNotificationPermission());
    },
    [alertByEventId]
  );

  const handleSaveAlert = async () => {
    if (!selectedEvent) return;
    const clampedMins = Math.max(0, Math.min(1440, Math.round(Number(minutesBefore) || 0)));
    setAlertBusy(true);
    setAlertFeedback(null);
    try {
      const saved = await scheduleBackgroundEventAlert({
        eventId: selectedEvent.id,
        title: selectedEvent.title,
        country: selectedEvent.country,
        impact: selectedEvent.impact,
        eventDate: selectedEvent.date,
        minutesBefore: clampedMins,
      });
      setScheduledAlerts((prev) => [...prev.filter((a) => a.eventId !== saved.eventId), saved]);
      setPermissionState(getNotificationPermission());
      const notifyTime = new Date(saved.notifyAtMs).toLocaleTimeString('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      setAlertFeedback({
        tone: 'green',
        text: `Alert locked for ${notifyTime} (${formatLeadShort(clampedMins)} before). Background push stays active even if you close this app.`,
      });
    } catch (err) {
      setPermissionState(getNotificationPermission());
      setAlertFeedback({
        tone: 'red',
        text: err instanceof Error ? err.message : 'Unable to save push alert',
      });
    } finally {
      setAlertBusy(false);
    }
  };

  const handleRemoveAlert = async () => {
    if (!selectedEvent) return;
    setAlertBusy(true);
    setAlertFeedback(null);
    try {
      await removeBackgroundEventAlert(selectedEvent.id);
      setScheduledAlerts((prev) => prev.filter((a) => a.eventId !== selectedEvent.id));
      setAlertFeedback({
        tone: 'green',
        text: 'Alert removed.',
      });
    } catch (err) {
      setAlertFeedback({
        tone: 'red',
        text: err instanceof Error ? err.message : 'Unable to remove alert',
      });
    } finally {
      setAlertBusy(false);
    }
  };

  const handleSendTestPush = async () => {
    if (!selectedEvent) return;
    setTestBusy(true);
    setAlertFeedback(null);
    try {
      await sendBackgroundTestNotification({
        title: selectedEvent.title,
        country: selectedEvent.country,
        minutesBefore,
      });
      setPermissionState(getNotificationPermission());
      setAlertFeedback({
        tone: 'green',
        text: 'Test push sent! Check your device notification shade.',
      });
    } catch (err) {
      setPermissionState(getNotificationPermission());
      setAlertFeedback({
        tone: 'red',
        text: err instanceof Error ? err.message : 'Test push failed',
      });
    } finally {
      setTestBusy(false);
    }
  };

  const sessionStatuses = useMemo(
    () => SESSIONS.map((s) => ({ ...s, ...getSessionStatus(s, now) })),
    [now]
  );

  const openSessions = sessionStatuses.filter((s) => s.open);
  const heroSession =
    [...openSessions].sort((a, b) => {
      const rank: Record<string, number> = { 'NEW YORK': 4, LONDON: 3, TOKYO: 2, SYDNEY: 1 };
      return (rank[b.id] || 0) - (rank[a.id] || 0);
    })[0] ?? null;

  const nextClosedSession = useMemo(() => {
    const closed = sessionStatuses.filter((s) => !s.open);
    if (closed.length === 0) return null;
    return closed.sort((a, b) => a.hoursLeft * 60 + a.minutesLeft - (b.hoursLeft * 60 + b.minutesLeft))[0];
  }, [sessionStatuses]);

  const tomorrow = useMemo(() => {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    return d;
  }, [now]);

  const nextUpcomingEvent = useMemo(() => {
    const nowMs = now.getTime();
    return events.find((e) => {
      if (highImpactOnly && e.impact !== 'High') return false;
      return Date.parse(e.date) > nowMs;
    }) ?? null;
  }, [events, now, highImpactOnly]);

  const groupedEvents = useMemo(() => {
    const filtered = events.filter((e) => {
      if (highImpactOnly && e.impact !== 'High') return false;
      const d = new Date(e.date);
      if (dayFilter === 'TODAY') return isSameLocalDay(d, now);
      if (dayFilter === 'TOMORROW') return isSameLocalDay(d, tomorrow);
      return true;
    });

    const groups: { label: string; items: EconomicEvent[] }[] = [];
    const byKey = new Map<string, EconomicEvent[]>();

    for (const ev of filtered) {
      const d = new Date(ev.date);
      let label = d.toLocaleDateString('en-GB', { weekday: 'long', day: '2-digit', month: 'short' }).toUpperCase();
      if (isSameLocalDay(d, now)) label = 'TODAY';
      else if (isSameLocalDay(d, tomorrow)) label = 'TOMORROW';

      const list = byKey.get(label) || [];
      list.push(ev);
      byKey.set(label, list);
    }

    for (const [label, items] of byKey.entries()) {
      groups.push({ label, items });
    }
    return groups;
  }, [events, highImpactOnly, dayFilter, now, tomorrow]);

  const CYAN = 'var(--accent)';
  const existingAlertForSelected = selectedEvent ? alertByEventId.get(selectedEvent.id) : undefined;
  const selectedEventMs = selectedEvent ? Date.parse(selectedEvent.date) : 0;
  const previewNotifyMs = selectedEventMs - minutesBefore * 60_000;
  const selectedEventEnded = selectedEvent ? selectedEventMs + 60 * 60_000 < now.getTime() : false;
  const previewTimePassed = selectedEvent ? previewNotifyMs < now.getTime() && !selectedEventEnded : false;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="relative flex items-center justify-between pt-1 pb-4 border-b" style={{ borderColor: 'var(--border)' }}>
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to Settings"
          className="w-10 h-10 rounded-full border flex items-center justify-center cursor-pointer transition-colors hover:bg-green-500/10 shrink-0"
          style={{
            borderColor: 'rgba(0, 255, 85, 0.4)',
            backgroundColor: 'rgba(0, 255, 85, 0.06)',
            color: 'var(--text-bright)',
          }}
        >
          <ChevronLeft className="w-5 h-5" />
        </button>

        <div className="text-center space-y-1 min-w-0 px-2">
          <div className="inline-flex items-center justify-center gap-2">
            <Calendar className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" style={{ color: CYAN }} />
            <h1
              className="text-lg sm:text-2xl font-bold tracking-[0.22em] uppercase"
              style={{ color: 'var(--text-bright)' }}
            >
              FUNDAMENTALS
            </h1>
          </div>
          <p className="text-[11px] sm:text-xs font-sans" style={{ color: 'var(--text-muted)' }}>
            Tap any event or bank holiday to set a background signal alert
          </p>
        </div>

        <div className="w-10 h-10 shrink-0 flex items-center justify-end">
          {scheduledAlerts.length > 0 && (
            <span
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[10px] font-bold tabular-nums"
              style={{
                borderColor: 'rgba(0, 255, 85, 0.45)',
                backgroundColor: 'rgba(0, 255, 85, 0.1)',
                color: CYAN,
              }}
              title={`${scheduledAlerts.length} active background alert(s)`}
            >
              <BellRing className="w-3 h-3" />
              {scheduledAlerts.length}
            </span>
          )}
        </div>
      </div>

      {/* Market Sessions Hero */}
      <section className="space-y-5">
        <div className="flex items-start justify-between gap-3">
          <span
            className="text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase"
            style={{ color: 'var(--text-muted)' }}
          >
            MARKET SESSIONS
          </span>
          <div className="text-right leading-tight">
            <div className="text-xs font-bold tracking-wider" style={{ color: CYAN }}>
              {openSessions.length} OPEN
            </div>
            {nextClosedSession && (
              <div className="text-[10px] font-semibold tracking-wider uppercase" style={{ color: 'var(--text-muted)' }}>
                NEXT · {nextClosedSession.label} IN {formatDurationShort(nextClosedSession.hoursLeft, nextClosedSession.minutesLeft)}
              </div>
            )}
          </div>
        </div>

        {/* Hero Open Flag */}
        <div className="flex flex-col items-center justify-center text-center space-y-3 py-1">
          <div
            className="rounded-xl overflow-hidden border p-0.5"
            style={{
              borderColor: heroSession ? CYAN : 'var(--border)',
              boxShadow: heroSession ? '0 0 28px rgba(0, 255, 85, 0.25)' : 'none',
            }}
          >
            <CurrencyFlag
              code={heroSession ? heroSession.currency : 'USD'}
              className={`w-28 h-[74px] sm:w-32 sm:h-[84px] rounded-[9px] block ${heroSession ? '' : 'opacity-30 grayscale'}`}
            />
          </div>
          <div className="space-y-0.5">
            <div
              className="text-sm sm:text-base font-bold tracking-[0.12em] uppercase"
              style={{ color: heroSession ? CYAN : 'var(--text-muted)' }}
            >
              {heroSession ? `${heroSession.label} OPEN` : 'MARKETS CLOSED'}
            </div>
            <div className="text-[11px] font-sans" style={{ color: 'var(--text-muted)' }}>
              {heroSession
                ? `Closes in ${formatDurationShort(heroSession.hoursLeft, heroSession.minutesLeft)}`
                : nextClosedSession
                  ? `${nextClosedSession.label} opens in ${formatDurationShort(nextClosedSession.hoursLeft, nextClosedSession.minutesLeft)}`
                  : 'FX weekend closure'}
            </div>
          </div>
        </div>

        {/* 4 Circular Session Flags */}
        <div className="grid grid-cols-4 gap-2 sm:gap-4 pt-1">
          {sessionStatuses.map((s) => (
            <div key={s.id} className="flex flex-col items-center text-center space-y-2">
              <div
                className="w-12 h-12 sm:w-14 sm:h-14 rounded-full overflow-hidden border-2 flex items-center justify-center transition-all"
                style={{
                  borderColor: s.open ? 'var(--accent)' : 'rgba(255, 255, 255, 0.14)',
                  boxShadow: s.open ? '0 0 22px rgba(0, 255, 85, 0.45)' : 'none',
                  opacity: s.open ? 1 : 0.45,
                }}
              >
                <CurrencyFlag code={s.currency} className="w-full h-full object-cover scale-125" />
              </div>
              <div className="leading-tight space-y-0.5">
                <div
                  className="text-[10px] font-bold tracking-[0.08em] uppercase"
                  style={{ color: s.open ? 'var(--text-bright)' : 'var(--text-muted)' }}
                >
                  {s.label}
                </div>
                <div
                  className="text-[9px] sm:text-[10px] font-semibold tracking-wider tabular-nums"
                  style={{ color: s.open ? CYAN : 'var(--text-muted)' }}
                >
                  {s.open
                    ? `OPEN · ${formatDurationShort(s.hoursLeft, s.minutesLeft)}`
                    : `IN ${formatDurationShort(s.hoursLeft, s.minutesLeft)}`}
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Controls Bar: High Impact, Next Event Countdown, Refresh */}
      <div className="space-y-3 pt-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setHighImpactOnly((prev) => !prev)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-full border text-[11px] font-bold tracking-[0.08em] uppercase cursor-pointer transition-colors"
              style={
                highImpactOnly
                  ? {
                      borderColor: 'rgba(255, 51, 79, 0.7)',
                      backgroundColor: 'rgba(255, 51, 79, 0.14)',
                      color: '#ff4d67',
                    }
                  : {
                      borderColor: 'rgba(255, 255, 255, 0.14)',
                      backgroundColor: 'rgba(255, 255, 255, 0.04)',
                      color: 'var(--text-muted)',
                    }
              }
            >
              <span className="w-2 h-2 rounded-full bg-[#ff3b5c]" />
              HIGH IMPACT
            </button>

            <div
              className="inline-flex items-center gap-2 px-4 py-2 rounded-full border text-[11px] font-bold tracking-[0.08em] tabular-nums"
              style={{
                borderColor: 'rgba(0, 255, 85, 0.65)',
                backgroundColor: 'rgba(0, 255, 85, 0.09)',
                color: CYAN,
              }}
              title={nextUpcomingEvent ? `Next: ${nextUpcomingEvent.country} ${nextUpcomingEvent.title}` : 'No upcoming events'}
            >
              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: CYAN }} />
              {nextUpcomingEvent
                ? formatCountdown(Date.parse(nextUpcomingEvent.date), now.getTime())
                : '--:--:--'}
            </div>
          </div>

          <button
            type="button"
            onClick={loadCalendar}
            disabled={loading}
            aria-label="Refresh economic calendar"
            className="w-10 h-10 rounded-xl border flex items-center justify-center cursor-pointer disabled:opacity-50 hover:bg-white/5"
            style={{
              borderColor: 'rgba(255, 255, 255, 0.14)',
              backgroundColor: 'rgba(255, 255, 255, 0.03)',
              color: 'var(--text-muted)',
            }}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* Day Filter Pills */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
          {(['TODAY', 'TOMORROW', 'ALL WEEK'] as DayFilter[]).map((tab) => {
            const active = dayFilter === tab;
            return (
              <button
                key={tab}
                type="button"
                onClick={() => setDayFilter(tab)}
                className="px-4 py-1.5 rounded-full border text-[11px] font-bold tracking-[0.08em] uppercase whitespace-nowrap cursor-pointer transition-colors"
                style={
                  active
                    ? {
                        borderColor: CYAN,
                        backgroundColor: 'rgba(0, 255, 85, 0.1)',
                        color: CYAN,
                      }
                    : {
                        borderColor: 'rgba(255, 255, 255, 0.14)',
                        backgroundColor: 'transparent',
                        color: 'var(--text-muted)',
                      }
                }
              >
                {tab}
              </button>
            );
          })}
        </div>
      </div>

      {/* Economic Events List */}
      {loading && events.length === 0 ? (
        <div className="space-y-2.5">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="terminal-card h-16 animate-pulse" />
          ))}
        </div>
      ) : error ? (
        <div
          className="terminal-card p-6 text-center space-y-3"
          style={{ borderColor: 'rgba(255, 51, 79, 0.35)' }}
        >
          <p className="text-xs font-sans" style={{ color: 'var(--text-muted)' }}>
            {error}
          </p>
          <button
            type="button"
            onClick={loadCalendar}
            className="app-btn-ghost px-4 py-2 text-xs font-bold tracking-wider cursor-pointer"
          >
            RETRY
          </button>
        </div>
      ) : groupedEvents.length === 0 ? (
        <div className="terminal-card p-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
          No economic events match the current filter.
        </div>
      ) : (
        <div className="space-y-4">
          {groupedEvents.map((group) => (
            <div key={group.label} className="space-y-2">
              <div
                className="text-[11px] font-bold tracking-[0.14em] uppercase px-0.5"
                style={{ color: CYAN }}
              >
                {group.label}
              </div>

              <div className="space-y-2">
                {group.items.map((ev) => {
                  const d = new Date(ev.date);
                  const timeStr = d.toLocaleTimeString('en-GB', {
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false,
                  });
                  const impactLevel = ev.impact === 'High' ? 3 : ev.impact === 'Medium' ? 2 : 1;
                  const impactColor =
                    ev.impact === 'High'
                      ? '#ff3b5c'
                      : ev.impact === 'Medium'
                        ? '#f5a623'
                        : CYAN;
                  const activeAlert = alertByEventId.get(ev.id);

                  return (
                    <button
                      key={ev.id}
                      type="button"
                      onClick={() => openEventModal(ev)}
                      className="w-full text-left terminal-card px-4 py-3 flex items-center justify-between gap-3 cursor-pointer transition-colors hover:border-green-500/45"
                      style={
                        activeAlert
                          ? {
                              borderColor: 'rgba(0, 255, 85, 0.55)',
                              backgroundColor: 'rgba(0, 255, 85, 0.04)',
                            }
                          : undefined
                      }
                    >
                      <div className="flex items-start gap-3.5 min-w-0">
                        <div className="w-12 shrink-0 space-y-1">
                          <div className="text-xs font-semibold tabular-nums" style={{ color: 'var(--text-muted)' }}>
                            {timeStr}
                          </div>
                          <div className="flex items-center gap-0.5" title={`${ev.impact} impact`}>
                            {[1, 2, 3].map((n) => (
                              <Flame
                                key={n}
                                className="w-3 h-3"
                                style={{
                                  color: n <= impactLevel ? impactColor : 'rgba(255,255,255,0.16)',
                                  fill: n <= impactLevel ? impactColor : 'transparent',
                                }}
                              />
                            ))}
                          </div>
                        </div>

                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2.5 flex-wrap">
                            <span className="text-xs font-bold tracking-wider" style={{ color: CYAN }}>
                              {ev.country}
                            </span>
                            <span className="text-xs sm:text-sm font-medium text-white truncate">
                              {ev.title}
                            </span>
                            {ev.impact === 'Holiday' && (
                              <span
                                className="px-1.5 py-0.5 rounded border text-[9px] font-bold tracking-wider uppercase"
                                style={{
                                  borderColor: 'rgba(0, 255, 85, 0.35)',
                                  backgroundColor: 'rgba(0, 255, 85, 0.08)',
                                  color: CYAN,
                                }}
                              >
                                HOLIDAY
                              </span>
                            )}
                          </div>
                          {(ev.forecast || ev.previous) && (
                            <div className="flex items-center gap-3 text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                              {ev.forecast && (
                                <span>
                                  FCST: <strong className="text-white/90">{ev.forecast}</strong>
                                </span>
                              )}
                              {ev.previous && (
                                <span>
                                  PREV: <strong className="text-white/75">{ev.previous}</strong>
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="shrink-0 flex items-center gap-2.5">
                        {activeAlert ? (
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-bold tabular-nums"
                            style={{
                              borderColor: 'rgba(0, 255, 85, 0.55)',
                              backgroundColor: 'rgba(0, 255, 85, 0.12)',
                              color: CYAN,
                            }}
                            title={`Background alert set for ${activeAlert.minutesBefore}m before`}
                          >
                            <BellRing className="w-3 h-3" />
                            {formatLeadShort(activeAlert.minutesBefore)}
                          </span>
                        ) : (
                          <Bell
                            className="w-3.5 h-3.5 opacity-40"
                            style={{ color: 'var(--text-muted)' }}
                          />
                        )}
                        <CurrencyFlag code={ev.country} className="w-6 h-4 rounded-[3px] shadow-sm" />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Event Alert Setup Modal */}
      {selectedEvent && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Set Event Signal Alert"
        >
          <div
            className="w-full max-w-md terminal-card p-5 space-y-4 border shadow-2xl max-h-[90vh] overflow-y-auto"
            style={{
              borderColor: 'rgba(0, 255, 85, 0.45)',
              backgroundColor: 'var(--surface-1, #070d09)',
            }}
          >
            {/* Modal Header */}
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2">
                  <CurrencyFlag code={selectedEvent.country} className="w-5 h-3.5 rounded-[2px]" />
                  <span className="text-[11px] font-bold tracking-[0.14em]" style={{ color: CYAN }}>
                    {selectedEvent.country} · {selectedEvent.impact.toUpperCase()}
                  </span>
                </div>
                <h2 className="text-sm sm:text-base font-bold text-white leading-snug">
                  {selectedEvent.title}
                </h2>
                <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  Event Time:{' '}
                  <strong className="text-white/90">
                    {new Date(selectedEvent.date).toLocaleString('en-GB', {
                      weekday: 'short',
                      day: '2-digit',
                      month: 'short',
                      hour: '2-digit',
                      minute: '2-digit',
                      hour12: false,
                    })}
                  </strong>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSelectedEvent(null)}
                aria-label="Close modal"
                className="w-8 h-8 rounded-lg border flex items-center justify-center cursor-pointer hover:bg-white/5 shrink-0"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Affected Pairs */}
            <div
              className="px-3 py-2 rounded-lg border text-[11px] flex items-center justify-between gap-2"
              style={{
                borderColor: 'var(--border)',
                backgroundColor: 'rgba(255, 255, 255, 0.02)',
              }}
            >
              <span style={{ color: 'var(--text-muted)' }}>WATCH PAIRS</span>
              <span className="font-bold tracking-wider truncate" style={{ color: CYAN }}>
                {AFFECTED_PAIRS[selectedEvent.country] || `${selectedEvent.country} PAIRS`}
              </span>
            </div>

            {/* Lead-time Presets */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-[10px] font-bold tracking-[0.14em] uppercase" style={{ color: 'var(--text-muted)' }}>
                  NOTIFY ME BEFORE EVENT
                </label>
                <span className="text-[11px] font-bold tabular-nums" style={{ color: CYAN }}>
                  {minutesBefore === 0 ? 'AT EVENT TIME' : `${minutesBefore} MINS BEFORE`}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2">
                {LEAD_TIME_PRESETS.map((preset) => {
                  const active = minutesBefore === preset.minutes;
                  return (
                    <button
                      key={preset.minutes}
                      type="button"
                      onClick={() => {
                        setMinutesBefore(preset.minutes);
                        setCustomMinutesInput(String(preset.minutes));
                      }}
                      className="py-2 px-2 rounded-lg border text-[11px] font-bold tracking-wider cursor-pointer transition-colors"
                      style={
                        active
                          ? {
                              borderColor: CYAN,
                              backgroundColor: 'rgba(0, 255, 85, 0.14)',
                              color: CYAN,
                            }
                          : {
                              borderColor: 'var(--border)',
                              backgroundColor: 'rgba(255, 255, 255, 0.02)',
                              color: 'var(--text-muted)',
                            }
                      }
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>

              {/* Custom minutes input */}
              <div className="flex items-center gap-2 pt-1">
                <span className="text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                  Custom minutes:
                </span>
                <input
                  type="number"
                  min={0}
                  max={1440}
                  value={customMinutesInput}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCustomMinutesInput(val);
                    const num = Number(val);
                    if (Number.isFinite(num) && num >= 0 && num <= 1440) {
                      setMinutesBefore(Math.round(num));
                    }
                  }}
                  className="w-24 px-2.5 py-1.5 rounded-lg border text-xs font-bold tabular-nums text-white bg-black/40 focus:outline-none"
                  style={{ borderColor: 'rgba(0, 255, 85, 0.35)' }}
                />
                <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  (0 – 1440 min)
                </span>
              </div>
            </div>

            {/* Notification Fire Preview */}
            <div
              className="px-3 py-2.5 rounded-lg border space-y-1"
              style={{
                borderColor: 'rgba(0, 255, 85, 0.3)',
                backgroundColor: 'rgba(0, 255, 85, 0.05)',
              }}
            >
              <div className="flex items-center gap-2 text-[11px] font-bold" style={{ color: CYAN }}>
                <Clock className="w-3.5 h-3.5 shrink-0" />
                <span>
                  SIGNAL NOTIFICATION AT:{' '}
                  {new Date(previewNotifyMs).toLocaleString('en-GB', {
                    weekday: 'short',
                    day: '2-digit',
                    month: 'short',
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false,
                  })}
                </span>
              </div>
              <p className="text-[10px] font-sans leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                {selectedEventEnded
                  ? 'This event has already ended.'
                  : previewTimePassed
                    ? 'This lead time is already in the past — saving will trigger immediately on the next background push check.'
                    : 'Delivered via background Web Push — works even when you close the app or browser tab.'}
              </p>
            </div>

            {/* Platform / Permission Guidance */}
            {isIosRequiresHomeScreen() && (
              <div
                className="px-3 py-2 rounded-lg border text-[11px] font-sans"
                style={{
                  borderColor: 'rgba(245, 166, 35, 0.45)',
                  backgroundColor: 'rgba(245, 166, 35, 0.08)',
                  color: '#ffd080',
                }}
              >
                iPhone/iPad: Tap <strong>Share → Add to Home Screen</strong> first, then open TSHEPO from your Home Screen icon so iOS can deliver background push notifications when closed.
              </div>
            )}

            {!isPushSupported() && !isIosRequiresHomeScreen() && (
              <div
                className="px-3 py-2 rounded-lg border text-[11px] font-sans"
                style={{
                  borderColor: 'rgba(255, 51, 79, 0.4)',
                  backgroundColor: 'rgba(255, 51, 79, 0.08)',
                  color: '#ff9aa8',
                }}
              >
                This browser does not support background Web Push notifications. Use Chrome, Edge, Firefox, or installed PWA mode.
              </div>
            )}

            {permissionState === 'denied' && (
              <div
                className="px-3 py-2 rounded-lg border text-[11px] font-sans"
                style={{
                  borderColor: 'rgba(255, 51, 79, 0.4)',
                  backgroundColor: 'rgba(255, 51, 79, 0.08)',
                  color: '#ff9aa8',
                }}
              >
                Browser notifications are currently blocked. Open site permissions in your browser settings and set Notifications to Allow.
              </div>
            )}

            {alertFeedback && (
              <div
                className="px-3 py-2 rounded-lg border text-[11px] font-sans flex items-start gap-2"
                style={{
                  borderColor:
                    alertFeedback.tone === 'green'
                      ? 'rgba(0, 255, 85, 0.5)'
                      : 'rgba(255, 51, 79, 0.5)',
                  backgroundColor:
                    alertFeedback.tone === 'green'
                      ? 'rgba(0, 255, 85, 0.1)'
                      : 'rgba(255, 51, 79, 0.1)',
                  color: alertFeedback.tone === 'green' ? CYAN : '#ff8c9e',
                }}
              >
                {alertFeedback.tone === 'green' && (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                )}
                <span>{alertFeedback.text}</span>
              </div>
            )}

            {/* Action Buttons */}
            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={handleSaveAlert}
                disabled={alertBusy || selectedEventEnded}
                className="w-full py-2.5 px-4 rounded-xl font-bold text-xs tracking-[0.12em] uppercase cursor-pointer disabled:opacity-45 flex items-center justify-center gap-2 transition-opacity"
                style={{
                  backgroundColor: CYAN,
                  color: '#031208',
                }}
              >
                <BellRing className="w-4 h-4" />
                {alertBusy
                  ? 'SAVING ALERT...'
                  : existingAlertForSelected
                    ? `UPDATE ALERT (${formatLeadShort(minutesBefore)} BEFORE)`
                    : `SET ALERT · ${formatLeadShort(minutesBefore)} BEFORE`}
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSendTestPush}
                  disabled={testBusy}
                  className="flex-1 py-2 px-3 rounded-xl border text-[11px] font-bold tracking-wider uppercase cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5 hover:bg-white/5"
                  style={{
                    borderColor: 'rgba(0, 255, 85, 0.4)',
                    color: CYAN,
                  }}
                >
                  <Send className="w-3.5 h-3.5" />
                  {testBusy ? 'SENDING...' : 'TEST NOTIFICATION'}
                </button>

                {existingAlertForSelected && (
                  <button
                    type="button"
                    onClick={handleRemoveAlert}
                    disabled={alertBusy}
                    className="py-2 px-3 rounded-xl border text-[11px] font-bold tracking-wider uppercase cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5 hover:bg-red-500/10"
                    style={{
                      borderColor: 'rgba(255, 51, 79, 0.45)',
                      color: '#ff5c77',
                    }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    REMOVE
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
