export type ThemeId =
  | 'lime'
  | 'matrix'
  | 'oldschool'
  | 'neon'
  | 'mono'
  | 'sunset';

export type ButtonShape = 'rounded' | 'pill' | 'square' | 'soft';

export type TradingStyle =
  | 'SCALPING'
  | 'DAY TRADING'
  | 'SWING'
  | 'POSITION'
  | 'NEWS TRADING';

export const TRADING_STYLES: TradingStyle[] = [
  'SCALPING',
  'DAY TRADING',
  'SWING',
  'POSITION',
  'NEWS TRADING',
];

export const ALL_STRATEGIES: string[] = [
  'AI Strategy',
  'Smart Money Concepts',
  'ICT',
  'Supply & Demand',
  'Price Action',
  'Break of Structure',
  'Order Blocks',
  'Liquidity Sweeps',
  'Fibonacci Retracement',
  'Trend Following',
  'Mean Reversion',
];

export interface ThemePalette {
  id: ThemeId;
  name: string;
  label: string;
  preview: [string, string, string];
  bg: string;
  card: string;
  cardHover: string;
  border: string;
  borderBright: string;
  accent: string;
  accentSecondary: string;
  accentMuted: string;
  textBright: string;
  textMuted: string;
  textDim: string;
  negative: string;
  glowRgba: string;
}

export const THEMES: ThemePalette[] = [
  {
    id: 'lime',
    name: 'Lime',
    label: 'Lime',
    preview: ['#A8FF1A', '#5FA800', '#0B1602'],
    bg: '#000000',
    card: '#040901',
    cardHover: '#081203',
    border: '#193608',
    borderBright: '#3E7A14',
    accent: '#A8FF1A',
    accentSecondary: '#76CC00',
    accentMuted: '#3E7A14',
    textBright: '#E9FFC4',
    textMuted: '#89B058',
    textDim: '#4E6B2C',
    negative: '#FF334F',
    glowRgba: 'rgba(168, 255, 26, 0.34)',
  },
  {
    id: 'matrix',
    name: 'Matrix',
    label: 'Matrix (Default)',
    preview: ['#00FF55', '#00C853', '#087A32'],
    bg: '#000000',
    card: '#020805',
    cardHover: '#04120A',
    border: '#092A17',
    borderBright: '#087A32',
    accent: '#00FF55',
    accentSecondary: '#00C853',
    accentMuted: '#087A32',
    textBright: '#D7FFE4',
    textMuted: '#69A87F',
    textDim: '#356647',
    negative: '#FF334F',
    glowRgba: 'rgba(0, 255, 85, 0.34)',
  },
  {
    id: 'oldschool',
    name: 'Old School',
    label: 'Old School',
    preview: ['#33FF33', '#149414', '#062406'],
    bg: '#000000',
    card: '#020702',
    cardHover: '#051005',
    border: '#0A2E0A',
    borderBright: '#1B6E1B',
    accent: '#33FF33',
    accentSecondary: '#149414',
    accentMuted: '#0E660E',
    textBright: '#D2FFD2',
    textMuted: '#62A862',
    textDim: '#2F662F',
    negative: '#FF334F',
    glowRgba: 'rgba(51, 255, 51, 0.32)',
  },
  {
    id: 'neon',
    name: 'Neon',
    label: 'Neon',
    preview: ['#00FFAA', '#00C88C', '#073E2D'],
    bg: '#000000',
    card: '#010806',
    cardHover: '#03130F',
    border: '#063326',
    borderBright: '#0A7A5B',
    accent: '#00FFAA',
    accentSecondary: '#00C88C',
    accentMuted: '#087353',
    textBright: '#D1FFF0',
    textMuted: '#62A890',
    textDim: '#2D6654',
    negative: '#FF334F',
    glowRgba: 'rgba(0, 255, 170, 0.34)',
  },
  {
    id: 'mono',
    name: 'Mono',
    label: 'Mono',
    preview: ['#F3F4F6', '#9CA3AF', '#262626'],
    bg: '#000000',
    card: '#060606',
    cardHover: '#111111',
    border: '#262626',
    borderBright: '#525252',
    accent: '#F3F4F6',
    accentSecondary: '#A3A3A3',
    accentMuted: '#525252',
    textBright: '#F5F5F5',
    textMuted: '#9CA3AF',
    textDim: '#525252',
    negative: '#FF334F',
    glowRgba: 'rgba(243, 244, 246, 0.25)',
  },
  {
    id: 'sunset',
    name: 'Sunset',
    label: 'Sunset',
    preview: ['#FFA526', '#FF5E1A', '#3B1806'],
    bg: '#000000',
    card: '#090401',
    cardHover: '#140903',
    border: '#331606',
    borderBright: '#8A3E10',
    accent: '#FFA526',
    accentSecondary: '#FF6B1A',
    accentMuted: '#8A3E10',
    textBright: '#FFE8C8',
    textMuted: '#B8895C',
    textDim: '#6B4829',
    negative: '#FF334F',
    glowRgba: 'rgba(255, 165, 38, 0.34)',
  },
];

export const THEME_MAP: Record<ThemeId, ThemePalette> = Object.fromEntries(
  THEMES.map((t) => [t.id, t])
) as Record<ThemeId, ThemePalette>;

export const BUTTON_SHAPES: { id: ButtonShape; label: string; radiusPx: string }[] = [
  { id: 'rounded', label: 'Rounded', radiusPx: '12px' },
  { id: 'pill', label: 'Pill', radiusPx: '9999px' },
  { id: 'square', label: 'Square', radiusPx: '2px' },
  { id: 'soft', label: 'Soft', radiusPx: '6px' },
];

export function applyThemeAndShape(themeId: ThemeId, shape: ButtonShape) {
  const palette = THEME_MAP[themeId] ?? THEME_MAP.matrix;
  const shapeObj = BUTTON_SHAPES.find((s) => s.id === shape) ?? BUTTON_SHAPES[0];
  const root = document.documentElement;
  root.style.setProperty('--bg', palette.bg);
  root.style.setProperty('--card', palette.card);
  root.style.setProperty('--card-hover', palette.cardHover);
  root.style.setProperty('--border', palette.border);
  root.style.setProperty('--border-bright', palette.borderBright);
  root.style.setProperty('--accent', palette.accent);
  root.style.setProperty('--accent-2', palette.accentSecondary);
  root.style.setProperty('--accent-muted', palette.accentMuted);
  root.style.setProperty('--text-bright', palette.textBright);
  root.style.setProperty('--text-muted', palette.textMuted);
  root.style.setProperty('--text-dim', palette.textDim);
  root.style.setProperty('--negative', palette.negative);
  root.style.setProperty('--glow-color', palette.glowRgba);
  root.style.setProperty('--btn-radius', shapeObj.radiusPx);
}
