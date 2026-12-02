export {
  accentColors,
  contrastRatio,
  primaryInk,
} from '../../../desktop/bootstrap/appearance-colors.mjs';

export const palettes = [
  { id: 'pine', name: '松绿工作室', description: '清新的松绿与柔和的浅灰。' },
  { id: 'slate', name: '晴蓝静研', description: '清爽的蓝色与偏冷的浅灰。' },
  { id: 'sand', name: '暖纸书房', description: '温润的米色与陶棕色。' },
  { id: 'indigo', name: '靛紫专注', description: '柔和的淡紫与清晰的靛蓝。' },
  { id: 'graphite', name: '极简石墨', description: '从纸白到石墨灰的单色界面。' },
  { id: 'midnight', name: '静夜深色', description: '低亮度的深灰与明亮的青绿。' },
] as const;

export type PaletteId = (typeof palettes)[number]['id'];

export interface Appearance {
  palette: PaletteId;
  customAccent: string | null;
}

export const accents = [
  { name: '松绿', color: '#0f5c47' },
  { name: '钴蓝', color: '#1d5bbf' },
  { name: '靛蓝', color: '#4338ca' },
  { name: '梅紫', color: '#7e22ce' },
  { name: '陶土', color: '#b45309' },
  { name: '玫红', color: '#be185d' },
  { name: '岩灰', color: '#334155' },
  { name: '蓝绿', color: '#0f766e' },
] as const;

export const paletteKey = 'listening.theme.palette';
export const accentKey = 'listening.theme.accent';

export function isPalette(value: string | null): value is PaletteId {
  return palettes.some(({ id }) => id === value);
}

export function normalizeAccent(value: string | null): string | null {
  return value && /^#[\da-f]{6}$/i.test(value) ? value.toLowerCase() : null;
}
