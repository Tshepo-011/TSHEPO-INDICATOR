import type { Candle } from './markets.ts';

export interface SeriesPoint {
  time: number;
  value: number;
}

export interface MacdPoint {
  time: number;
  macd: number;
  signal: number;
  histogram: number;
}

export interface SupportResistanceLevel {
  price: number;
  type: 'SUPPORT' | 'RESISTANCE';
  touches: number;
}

export interface TrendlineSegment {
  type: 'SUPPORT' | 'RESISTANCE';
  startTime: number;
  startPrice: number;
  endTime: number;
  endPrice: number;
}

export interface FibonacciLevel {
  ratio: number;
  label: string;
  price: number;
}

export interface TechnicalSummary {
  candleCount: number;
  lastClose: number | null;
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  emaAlignment: 'BULLISH' | 'BEARISH' | 'MIXED' | 'INSUFFICIENT';
  rsi14: number | null;
  rsiState: 'OVERBOUGHT' | 'OVERSOLD' | 'BULLISH_MOMENTUM' | 'BEARISH_MOMENTUM' | 'NEUTRAL' | 'INSUFFICIENT';
  macd: { macd: number; signal: number; histogram: number; state: string } | null;
  atr14: number | null;
  volatilityLabel: 'HIGH' | 'MODERATE' | 'LOW' | 'INSUFFICIENT';
  supportLevels: SupportResistanceLevel[];
  resistanceLevels: SupportResistanceLevel[];
  trendlines: TrendlineSegment[];
  fibonacci: { high: number; low: number; direction: 'UP' | 'DOWN'; levels: FibonacciLevel[] } | null;
  marketStructure: string;
  bosStatus: string;
  chochStatus: string;
  liquiditySweep: string;
  candlestickPatterns: string[];
  trendBias: 'BULLISH' | 'BEARISH' | 'RANGING' | 'INSUFFICIENT_DATA';
}

export function calculateEMA(candles: Candle[], period: number): SeriesPoint[] {
  if (candles.length < period) return [];
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += candles[i].close;
  let ema = sum / period;
  const result: SeriesPoint[] = [{ time: candles[period - 1].time, value: ema }];
  for (let i = period; i < candles.length; i++) {
    ema = candles[i].close * k + ema * (1 - k);
    result.push({ time: candles[i].time, value: ema });
  }
  return result;
}

export function calculateRSI(candles: Candle[], period = 14): SeriesPoint[] {
  if (candles.length <= period) return [];
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  const result: SeriesPoint[] = [];

  const toRsi = (g: number, l: number) => (l === 0 ? 100 : 100 - 100 / (1 + g / l));
  result.push({ time: candles[period].time, value: toRsi(avgGain, avgLoss) });

  for (let i = period + 1; i < candles.length; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    result.push({ time: candles[i].time, value: toRsi(avgGain, avgLoss) });
  }
  return result;
}

export function calculateMACD(candles: Candle[], fast = 12, slow = 26, signalPeriod = 9): MacdPoint[] {
  if (candles.length < slow + signalPeriod) return [];
  const emaFast = calculateEMA(candles, fast);
  const emaSlow = calculateEMA(candles, slow);
  const fastMap = new Map(emaFast.map((p) => [p.time, p.value]));

  const macdLine: SeriesPoint[] = [];
  for (const s of emaSlow) {
    const f = fastMap.get(s.time);
    if (f !== undefined) {
      macdLine.push({ time: s.time, value: f - s.value });
    }
  }
  if (macdLine.length < signalPeriod) return [];

  const k = 2 / (signalPeriod + 1);
  let sum = 0;
  for (let i = 0; i < signalPeriod; i++) sum += macdLine[i].value;
  let sig = sum / signalPeriod;

  const result: MacdPoint[] = [
    {
      time: macdLine[signalPeriod - 1].time,
      macd: macdLine[signalPeriod - 1].value,
      signal: sig,
      histogram: macdLine[signalPeriod - 1].value - sig,
    },
  ];
  for (let i = signalPeriod; i < macdLine.length; i++) {
    sig = macdLine[i].value * k + sig * (1 - k);
    result.push({
      time: macdLine[i].time,
      macd: macdLine[i].value,
      signal: sig,
      histogram: macdLine[i].value - sig,
    });
  }
  return result;
}

export function calculateATR(candles: Candle[], period = 14): number | null {
  if (candles.length <= period) return null;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose)
    );
    trs.push(tr);
  }
  if (trs.length < period) return null;
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr;
}

interface Pivot {
  index: number;
  time: number;
  price: number;
  kind: 'HIGH' | 'LOW';
}

function findPivots(candles: Candle[], left = 3, right = 3): Pivot[] {
  const pivots: Pivot[] = [];
  for (let i = left; i < candles.length - right; i++) {
    const c = candles[i];
    let isHigh = true;
    let isLow = true;
    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      if (candles[j].high >= c.high) isHigh = false;
      if (candles[j].low <= c.low) isLow = false;
    }
    if (isHigh) pivots.push({ index: i, time: c.time, price: c.high, kind: 'HIGH' });
    if (isLow) pivots.push({ index: i, time: c.time, price: c.low, kind: 'LOW' });
  }
  return pivots;
}

function clusterLevels(
  prices: number[],
  tolerance: number,
  type: 'SUPPORT' | 'RESISTANCE'
): SupportResistanceLevel[] {
  const clusters: { sum: number; count: number }[] = [];
  for (const p of prices) {
    const match = clusters.find((cl) => Math.abs(cl.sum / cl.count - p) <= tolerance);
    if (match) {
      match.sum += p;
      match.count += 1;
    } else {
      clusters.push({ sum: p, count: 1 });
    }
  }
  return clusters
    .map((cl) => ({ price: cl.sum / cl.count, type, touches: cl.count }))
    .sort((a, b) => b.touches - a.touches)
    .slice(0, 3);
}

export function computeFibonacci(candles: Candle[]) {
  if (candles.length < 20) return null;
  const window = candles.slice(-Math.min(candles.length, 90));
  let high = -Infinity;
  let low = Infinity;
  let highIdx = 0;
  let lowIdx = 0;
  window.forEach((c, i) => {
    if (c.high > high) {
      high = c.high;
      highIdx = i;
    }
    if (c.low < low) {
      low = c.low;
      lowIdx = i;
    }
  });
  const range = high - low;
  if (range <= 0) return null;
  const direction: 'UP' | 'DOWN' = highIdx >= lowIdx ? 'UP' : 'DOWN';
  const ratios = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
  const levels: FibonacciLevel[] = ratios.map((r) => ({
    ratio: r,
    label: `${(r * 100).toFixed(1)}%`,
    price: direction === 'UP' ? high - range * r : low + range * r,
  }));
  return { high, low, direction, levels };
}

export function computeTrendlines(candles: Candle[]): TrendlineSegment[] {
  if (candles.length < 30) return [];
  const pivots = findPivots(candles, 3, 3);
  const highs = pivots.filter((p) => p.kind === 'HIGH').slice(-4);
  const lows = pivots.filter((p) => p.kind === 'LOW').slice(-4);
  const segments: TrendlineSegment[] = [];

  if (highs.length >= 2) {
    const a = highs[0];
    const b = highs[highs.length - 1];
    if (b.time > a.time) {
      segments.push({
        type: 'RESISTANCE',
        startTime: a.time,
        startPrice: a.price,
        endTime: b.time,
        endPrice: b.price,
      });
    }
  }
  if (lows.length >= 2) {
    const a = lows[0];
    const b = lows[lows.length - 1];
    if (b.time > a.time) {
      segments.push({
        type: 'SUPPORT',
        startTime: a.time,
        startPrice: a.price,
        endTime: b.time,
        endPrice: b.price,
      });
    }
  }
  return segments;
}

function detectCandlestickPatterns(candles: Candle[]): string[] {
  if (candles.length < 3) return [];
  const patterns: string[] = [];
  const c = candles[candles.length - 1];
  const p = candles[candles.length - 2];
  const pp = candles[candles.length - 3];

  const body = Math.abs(c.close - c.open);
  const range = Math.max(c.high - c.low, 1e-9);
  const upperWick = c.high - Math.max(c.open, c.close);
  const lowerWick = Math.min(c.open, c.close) - c.low;

  const pBody = Math.abs(p.close - p.open);
  const pBull = p.close > p.open;
  const cBull = c.close > c.open;

  if (body / range <= 0.12) patterns.push('Doji (Indecision)');
  if (lowerWick >= body * 2 && upperWick <= body * 0.6 && body / range > 0.08) {
    patterns.push(cBull ? 'Bullish Hammer / Pin Bar' : 'Hanging Man / Lower Rejection');
  }
  if (upperWick >= body * 2 && lowerWick <= body * 0.6 && body / range > 0.08) {
    patterns.push(!cBull ? 'Bearish Shooting Star' : 'Inverted Hammer / Upper Rejection');
  }
  if (!pBull && cBull && c.close >= p.open && c.open <= p.close && body > pBody) {
    patterns.push('Bullish Engulfing');
  }
  if (pBull && !cBull && c.close <= p.open && c.open >= p.close && body > pBody) {
    patterns.push('Bearish Engulfing');
  }
  // Morning / Evening Star
  const ppBull = pp.close > pp.open;
  const ppBody = Math.abs(pp.close - pp.open);
  const pRange = Math.max(p.high - p.low, 1e-9);
  if (!ppBull && ppBody > pRange * 0.8 && pBody / pRange < 0.3 && cBull && c.close > (pp.open + pp.close) / 2) {
    patterns.push('Morning Star');
  }
  if (ppBull && ppBody > pRange * 0.8 && pBody / pRange < 0.3 && !cBull && c.close < (pp.open + pp.close) / 2) {
    patterns.push('Evening Star');
  }

  return patterns.length > 0 ? patterns : ['No classic reversal pattern on last candle'];
}

export function analyzeTechnicals(candles: Candle[]): TechnicalSummary {
  if (candles.length < 30) {
    return {
      candleCount: candles.length,
      lastClose: candles.length ? candles[candles.length - 1].close : null,
      ema20: null,
      ema50: null,
      ema200: null,
      emaAlignment: 'INSUFFICIENT',
      rsi14: null,
      rsiState: 'INSUFFICIENT',
      macd: null,
      atr14: null,
      volatilityLabel: 'INSUFFICIENT',
      supportLevels: [],
      resistanceLevels: [],
      trendlines: [],
      fibonacci: null,
      marketStructure: 'Insufficient candle history',
      bosStatus: 'None detected (insufficient data)',
      chochStatus: 'None detected (insufficient data)',
      liquiditySweep: 'None detected',
      candlestickPatterns: [],
      trendBias: 'INSUFFICIENT_DATA',
    };
  }

  const last = candles[candles.length - 1];
  const ema20Arr = calculateEMA(candles, 20);
  const ema50Arr = calculateEMA(candles, 50);
  const ema200Arr = calculateEMA(candles, 200);
  const rsiArr = calculateRSI(candles, 14);
  const macdArr = calculateMACD(candles);
  const atr = calculateATR(candles, 14);

  const ema20 = ema20Arr.length ? ema20Arr[ema20Arr.length - 1].value : null;
  const ema50 = ema50Arr.length ? ema50Arr[ema50Arr.length - 1].value : null;
  const ema200 = ema200Arr.length ? ema200Arr[ema200Arr.length - 1].value : null;

  let emaAlignment: TechnicalSummary['emaAlignment'] = 'INSUFFICIENT';
  if (ema20 !== null && ema50 !== null) {
    if (ema200 !== null) {
      if (ema20 > ema50 && ema50 > ema200) emaAlignment = 'BULLISH';
      else if (ema20 < ema50 && ema50 < ema200) emaAlignment = 'BEARISH';
      else emaAlignment = 'MIXED';
    } else {
      if (ema20 > ema50 && last.close > ema20) emaAlignment = 'BULLISH';
      else if (ema20 < ema50 && last.close < ema20) emaAlignment = 'BEARISH';
      else emaAlignment = 'MIXED';
    }
  }

  const rsi14 = rsiArr.length ? rsiArr[rsiArr.length - 1].value : null;
  let rsiState: TechnicalSummary['rsiState'] = 'INSUFFICIENT';
  if (rsi14 !== null) {
    if (rsi14 >= 70) rsiState = 'OVERBOUGHT';
    else if (rsi14 <= 30) rsiState = 'OVERSOLD';
    else if (rsi14 >= 55) rsiState = 'BULLISH_MOMENTUM';
    else if (rsi14 <= 45) rsiState = 'BEARISH_MOMENTUM';
    else rsiState = 'NEUTRAL';
  }

  const lastMacd = macdArr.length ? macdArr[macdArr.length - 1] : null;
  const macd = lastMacd
    ? {
        macd: lastMacd.macd,
        signal: lastMacd.signal,
        histogram: lastMacd.histogram,
        state:
          lastMacd.macd > lastMacd.signal && lastMacd.histogram >= 0
            ? 'BULLISH_CROSSOVER'
            : lastMacd.macd < lastMacd.signal && lastMacd.histogram <= 0
              ? 'BEARISH_CROSSOVER'
              : 'NEUTRAL_MOMENTUM',
      }
    : null;

  let volatilityLabel: TechnicalSummary['volatilityLabel'] = 'INSUFFICIENT';
  if (atr !== null && last.close > 0) {
    const pct = (atr / last.close) * 100;
    if (pct >= 0.9) volatilityLabel = 'HIGH';
    else if (pct >= 0.25) volatilityLabel = 'MODERATE';
    else volatilityLabel = 'LOW';
  }

  const pivots = findPivots(candles.slice(-120), 3, 3);
  const tolerance = atr !== null ? atr * 0.65 : last.close * 0.002;
  const swingHighs = pivots.filter((p) => p.kind === 'HIGH');
  const swingLows = pivots.filter((p) => p.kind === 'LOW');

  const resistanceLevels = clusterLevels(
    swingHighs.map((p) => p.price).filter((p) => p >= last.close * 0.999),
    tolerance,
    'RESISTANCE'
  );
  const supportLevels = clusterLevels(
    swingLows.map((p) => p.price).filter((p) => p <= last.close * 1.001),
    tolerance,
    'SUPPORT'
  );

  // Market structure (HH/HL vs LH/LL), BOS, CHoCH
  let marketStructure = 'Ranging / Transitional Structure';
  let trendBias: TechnicalSummary['trendBias'] = 'RANGING';
  let bosStatus = 'No confirmed BOS on recent swing';
  let chochStatus = 'No confirmed CHoCH on recent swing';
  let liquiditySweep = 'No recent liquidity sweep detected';

  if (swingHighs.length >= 2 && swingLows.length >= 2) {
    const prevH = swingHighs[swingHighs.length - 2].price;
    const lastH = swingHighs[swingHighs.length - 1].price;
    const prevL = swingLows[swingLows.length - 2].price;
    const lastL = swingLows[swingLows.length - 1].price;

    if (lastH > prevH && lastL > prevL) {
      marketStructure = 'Uptrend (Higher Highs & Higher Lows)';
      trendBias = 'BULLISH';
    } else if (lastH < prevH && lastL < prevL) {
      marketStructure = 'Downtrend (Lower Highs & Lower Lows)';
      trendBias = 'BEARISH';
    } else if (lastH > prevH && lastL < prevL) {
      marketStructure = 'Expanding Range (Volatility Broadening)';
      trendBias = 'RANGING';
    } else {
      marketStructure = 'Contracting Range / Consolidation';
      trendBias = 'RANGING';
    }

    if (last.close > lastH) {
      bosStatus =
        trendBias === 'BULLISH'
          ? 'Bullish BOS — close above recent swing high'
          : 'Potential Bullish CHoCH break above swing high';
      if (trendBias === 'BEARISH') chochStatus = 'Bullish CHoCH — bearish structure broken upward';
    } else if (last.close < lastL) {
      bosStatus =
        trendBias === 'BEARISH'
          ? 'Bearish BOS — close below recent swing low'
          : 'Potential Bearish CHoCH break below swing low';
      if (trendBias === 'BULLISH') chochStatus = 'Bearish CHoCH — bullish structure broken downward';
    }

    // Liquidity sweep check on last 3 candles
    const recent3 = candles.slice(-3);
    const sweptHigh = recent3.some((c) => c.high > lastH && c.close < lastH);
    const sweptLow = recent3.some((c) => c.low < lastL && c.close > lastL);
    if (sweptHigh && !sweptLow) {
      liquiditySweep = 'Buy-side liquidity sweep (wick above swing high, closed back below)';
    } else if (sweptLow && !sweptHigh) {
      liquiditySweep = 'Sell-side liquidity sweep (wick below swing low, closed back above)';
    } else if (sweptHigh && sweptLow) {
      liquiditySweep = 'Two-sided sweep (high & low wicks rejected)';
    }
  }

  return {
    candleCount: candles.length,
    lastClose: last.close,
    ema20,
    ema50,
    ema200,
    emaAlignment,
    rsi14,
    rsiState,
    macd,
    atr14: atr,
    volatilityLabel,
    supportLevels,
    resistanceLevels,
    trendlines: computeTrendlines(candles),
    fibonacci: computeFibonacci(candles),
    marketStructure,
    bosStatus,
    chochStatus,
    liquiditySweep,
    candlestickPatterns: detectCandlestickPatterns(candles),
    trendBias,
  };
}
