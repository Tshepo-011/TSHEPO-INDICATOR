import type { SignalDirection, Timeframe } from './markets.ts';
import type { TradingStyle } from './themes.ts';

export interface TradingStyleRiskProfile {
  style: TradingStyle;
  anchorTimeframe: Timeframe;
  anchorMinutes: number;
  slAtrMultiplierMin: number;
  slAtrMultiplierTarget: number;
  slAtrMultiplierMax: number;
  tp1R: number;
  tp2R: number;
  tp3R: number;
  holdHorizon: string;
  guidance: string;
}

export const TIMEFRAME_MINUTES: Record<Timeframe, number> = {
  M1: 1,
  M5: 5,
  M15: 15,
  M30: 30,
  H1: 60,
  H4: 240,
  D1: 1440,
  W1: 10080,
};

export const TRADING_STYLE_PROFILES: Record<TradingStyle, TradingStyleRiskProfile> = {
  SCALPING: {
    style: 'SCALPING',
    anchorTimeframe: 'M5',
    anchorMinutes: 5,
    slAtrMultiplierMin: 0.6,
    slAtrMultiplierTarget: 1.0,
    slAtrMultiplierMax: 1.35,
    tp1R: 1.0,
    tp2R: 1.5,
    tp3R: 2.2,
    holdHorizon: 'Minutes to 1 hour',
    guidance:
      'Tight scalp stop-loss anchored to 5m volatility/micro-structure; fast partial TP1 (1.0R) and primary TP2 (1.5R). Never use wide intraday or swing stops.',
  },
  'NEWS TRADING': {
    style: 'NEWS TRADING',
    anchorTimeframe: 'M15',
    anchorMinutes: 15,
    slAtrMultiplierMin: 0.95,
    slAtrMultiplierTarget: 1.35,
    slAtrMultiplierMax: 1.8,
    tp1R: 1.2,
    tp2R: 2.0,
    tp3R: 3.2,
    holdHorizon: 'Event spike (15m to 2h)',
    guidance:
      'Event-volatility stop buffer anchored to 15m ATR to absorb spike wicks while targeting rapid momentum expansion at TP1 (1.2R) and TP2 (2.0R).',
  },
  'DAY TRADING': {
    style: 'DAY TRADING',
    anchorTimeframe: 'H1',
    anchorMinutes: 60,
    slAtrMultiplierMin: 0.85,
    slAtrMultiplierTarget: 1.15,
    slAtrMultiplierMax: 1.6,
    tp1R: 1.2,
    tp2R: 2.0,
    tp3R: 3.0,
    holdHorizon: 'Intraday (same session)',
    guidance:
      'Intraday structural stop-loss behind key H1 supply/demand or swing level; full session targets at TP1 (1.2R), TP2 (2.0R), and TP3 (3.0R).',
  },
  SWING: {
    style: 'SWING',
    anchorTimeframe: 'H4',
    anchorMinutes: 240,
    slAtrMultiplierMin: 0.95,
    slAtrMultiplierTarget: 1.35,
    slAtrMultiplierMax: 1.9,
    tp1R: 1.5,
    tp2R: 2.6,
    tp3R: 4.0,
    holdHorizon: '2 to 7 days',
    guidance:
      'Multi-day structural stop-loss beyond H4 swing structure to withstand intraday noise; extended targets at TP1 (1.5R), TP2 (2.6R), and TP3 (4.0R).',
  },
  POSITION: {
    style: 'POSITION',
    anchorTimeframe: 'D1',
    anchorMinutes: 1440,
    slAtrMultiplierMin: 1.0,
    slAtrMultiplierTarget: 1.45,
    slAtrMultiplierMax: 2.1,
    tp1R: 1.8,
    tp2R: 3.5,
    tp3R: 5.5,
    holdHorizon: 'Weeks to months',
    guidance:
      'Wide macro stop-loss beyond daily/weekly invalidation zone; long-horizon trend targets at TP1 (1.8R), TP2 (3.5R), and TP3 (5.5R).',
  },
};

export function resolveAutoTradingStyle(timeframe: Timeframe): TradingStyle {
  switch (timeframe) {
    case 'M1':
    case 'M5':
      return 'SCALPING';
    case 'M15':
    case 'M30':
    case 'H1':
      return 'DAY TRADING';
    case 'H4':
      return 'SWING';
    case 'D1':
    case 'W1':
      return 'POSITION';
  }
}

export interface StyleRiskBand {
  profile: TradingStyleRiskProfile;
  styleAtr: number;
  minSlDistance: number;
  targetSlDistance: number;
  maxSlDistance: number;
  tp1R: number;
  tp2R: number;
  tp3R: number;
}

export function computeStyleRiskBand(
  style: TradingStyle,
  timeframe: Timeframe,
  atr14: number | null | undefined,
  entryPrice: number
): StyleRiskBand {
  const profile = TRADING_STYLE_PROFILES[style] ?? TRADING_STYLE_PROFILES['DAY TRADING'];
  const tfMinutes = TIMEFRAME_MINUTES[timeframe] ?? 60;

  // Scale timeframe ATR toward each trading style's natural holding horizon
  // using square-root-of-time volatility scaling, so Scalping always stays tight
  // and Swing/Position stay structurally wide regardless of viewed timeframe.
  const rawAtr =
    atr14 !== null && atr14 !== undefined && Number.isFinite(atr14) && atr14 > 0
      ? atr14
      : entryPrice * 0.0022 * Math.sqrt(tfMinutes / 60);

  const horizonScale = Math.sqrt(profile.anchorMinutes / tfMinutes);
  const rawStyleAtr = rawAtr * horizonScale;

  // Keep effective ATR within sane percentage bounds for any asset class
  const minPriceAtrFloor = Math.max(entryPrice * 0.0003 * Math.sqrt(profile.anchorMinutes / 5), 1e-8);
  const maxPriceAtrCeil = Math.max(entryPrice * 0.08, minPriceAtrFloor * 2);
  const styleAtr = Math.min(maxPriceAtrCeil, Math.max(minPriceAtrFloor, rawStyleAtr));

  const minSlDistance = styleAtr * profile.slAtrMultiplierMin;
  const targetSlDistance = styleAtr * profile.slAtrMultiplierTarget;
  const maxSlDistance = styleAtr * profile.slAtrMultiplierMax;

  return {
    profile,
    styleAtr,
    minSlDistance,
    targetSlDistance,
    maxSlDistance,
    tp1R: profile.tp1R,
    tp2R: profile.tp2R,
    tp3R: profile.tp3R,
  };
}

function clampValue(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export interface CalibratedLevels {
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  riskRewardRatio: string;
  band: StyleRiskBand;
}

export function calibrateLevelsForStyle(params: {
  style: TradingStyle;
  timeframe: Timeframe;
  decision: SignalDirection;
  entryPrice: number;
  rawStopLoss: number;
  rawTp1: number;
  rawTp2: number;
  rawTp3: number;
  atr14: number | null | undefined;
  decimals: number;
}): CalibratedLevels {
  const {
    style,
    timeframe,
    decision,
    entryPrice,
    rawStopLoss,
    rawTp1,
    rawTp2,
    rawTp3,
    atr14,
    decimals,
  } = params;

  const band = computeStyleRiskBand(style, timeframe, atr14, entryPrice);
  const round = (n: number) => Number(n.toFixed(decimals));

  if (decision === 'WAIT' || entryPrice <= 0) {
    return {
      stopLoss: 0,
      tp1: 0,
      tp2: 0,
      tp3: 0,
      riskRewardRatio: '—',
      band,
    };
  }

  const sign = decision === 'BUY' ? 1 : -1;

  // 1. Calibrate Stop Loss strictly within the active style's ATR window
  const rawSlDist =
    rawStopLoss > 0 && (decision === 'BUY' ? rawStopLoss < entryPrice : rawStopLoss > entryPrice)
      ? Math.abs(entryPrice - rawStopLoss)
      : band.targetSlDistance;

  let slDist = clampValue(rawSlDist, band.minSlDistance, band.maxSlDistance);

  // Guard positive SL for BUY near low-priced assets
  if (decision === 'BUY' && entryPrice - slDist <= 0) {
    slDist = entryPrice * 0.5;
  }

  const calibratedSl = round(entryPrice - sign * slDist);
  const effectiveSlDist = Math.max(Math.abs(entryPrice - calibratedSl), Math.pow(10, -decimals));

  // 2. Calibrate TP1 / TP2 / TP3 strictly according to the style's R-multiple progression
  const rawTp1Dist =
    rawTp1 > 0 && (decision === 'BUY' ? rawTp1 > entryPrice : rawTp1 < entryPrice)
      ? Math.abs(rawTp1 - entryPrice)
      : effectiveSlDist * band.tp1R;

  const tp1Dist = clampValue(
    rawTp1Dist,
    effectiveSlDist * (band.tp1R * 0.8),
    effectiveSlDist * (band.tp1R * 1.25)
  );

  const rawTp2Dist =
    rawTp2 > 0 && (decision === 'BUY' ? rawTp2 > entryPrice : rawTp2 < entryPrice)
      ? Math.abs(rawTp2 - entryPrice)
      : effectiveSlDist * band.tp2R;

  const minTp2Dist = Math.max(tp1Dist * 1.15, effectiveSlDist * (band.tp2R * 0.85));
  const maxTp2Dist = Math.max(minTp2Dist * 1.05, effectiveSlDist * (band.tp2R * 1.25));
  const tp2Dist = clampValue(rawTp2Dist, minTp2Dist, maxTp2Dist);

  const rawTp3Dist =
    rawTp3 > 0 && (decision === 'BUY' ? rawTp3 > entryPrice : rawTp3 < entryPrice)
      ? Math.abs(rawTp3 - entryPrice)
      : effectiveSlDist * band.tp3R;

  const minTp3Dist = Math.max(tp2Dist * 1.15, effectiveSlDist * (band.tp3R * 0.85));
  const maxTp3Dist = Math.max(minTp3Dist * 1.05, effectiveSlDist * (band.tp3R * 1.3));
  const tp3Dist = clampValue(rawTp3Dist, minTp3Dist, maxTp3Dist);

  // Guard positive targets for SELL near low-priced assets
  const safePrice = (dist: number) => {
    const raw = entryPrice + sign * dist;
    return round(raw > 0 ? raw : Math.pow(10, -decimals));
  };

  const calibratedTp1 = safePrice(tp1Dist);
  const calibratedTp2 = safePrice(tp2Dist);
  const calibratedTp3 = safePrice(tp3Dist);

  const rr = Math.max(0.5, tp2Dist / effectiveSlDist);

  return {
    stopLoss: calibratedSl,
    tp1: calibratedTp1,
    tp2: calibratedTp2,
    tp3: calibratedTp3,
    riskRewardRatio: `1:${rr.toFixed(1)}`,
    band,
  };
}

export function rebaseAnalysisToLivePrice<
  T extends {
    decision: SignalDirection;
    entryPrice: number;
    stopLoss: number;
    tp1: number;
    tp2: number;
    tp3: number;
    currentPrice: number | null;
  },
>(base: T, livePrice: number | null | undefined, decimals: number): T {
  if (livePrice === null || livePrice === undefined || !Number.isFinite(livePrice) || livePrice <= 0) {
    return base;
  }

  const round = (n: number) => Number(n.toFixed(decimals));
  const minTick = Math.pow(10, -decimals);
  const newEntry = round(livePrice);

  if (base.decision === 'WAIT' || base.entryPrice <= 0) {
    return {
      ...base,
      currentPrice: newEntry,
      entryPrice: newEntry,
    };
  }

  const baseEntry = base.entryPrice;
  const isBuy = base.decision === 'BUY';
  const sign = isBuy ? 1 : -1;

  const slDist =
    base.stopLoss > 0 ? Math.max(minTick, Math.abs(baseEntry - base.stopLoss)) : 0;
  const tp1Dist =
    base.tp1 > 0 ? Math.max(minTick, Math.abs(base.tp1 - baseEntry)) : 0;
  const tp2Dist =
    base.tp2 > 0 ? Math.max(Math.max(tp1Dist + minTick, minTick), Math.abs(base.tp2 - baseEntry)) : 0;
  const tp3Dist =
    base.tp3 > 0 ? Math.max(Math.max(tp2Dist + minTick, minTick), Math.abs(base.tp3 - baseEntry)) : 0;

  const safeLevel = (raw: number) => round(raw > minTick ? raw : minTick);

  return {
    ...base,
    currentPrice: newEntry,
    entryPrice: newEntry,
    stopLoss: slDist > 0 ? safeLevel(newEntry - sign * slDist) : 0,
    tp1: tp1Dist > 0 ? safeLevel(newEntry + sign * tp1Dist) : 0,
    tp2: tp2Dist > 0 ? safeLevel(newEntry + sign * tp2Dist) : 0,
    tp3: tp3Dist > 0 ? safeLevel(newEntry + sign * tp3Dist) : 0,
  };
}

