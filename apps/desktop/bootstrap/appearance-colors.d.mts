export function contrastRatio(a: string, b: string): number;
export function primaryInk(accent: string): string;
export function accentColors(
  accent: string,
  surface: string,
  dark: boolean,
): { ink: string; tint: string; hover: string; onPrimary: string };
