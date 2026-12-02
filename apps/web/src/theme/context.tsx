import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useCopy } from '../i18n/context';
import { syncPaletteFavicon } from '../components/brand-mark';
import { desktopSettings } from '../platform/desktop';
import { browserStorage } from '../platform/storage';
import {
  accentColors,
  accentKey,
  isPalette,
  normalizeAccent,
  paletteKey,
  type Appearance,
  type PaletteId,
} from './palettes';

interface ThemeControls extends Appearance {
  paletteAccent: string;
  setPalette(palette: PaletteId): void;
  setAccent(accent: string | null): void;
}

const ThemeContext = createContext<ThemeControls | null>(null);

const accentProperties = [
  '--forest',
  '--forest-soft',
  '--teal',
  '--teal-soft',
  '--border-active',
  '--focus-ring',
  '--focus-halo',
  '--on-primary',
] as const;

function readTheme(): Appearance {
  // The desktop backend chooses a new port at startup, so its WebView origin can change.
  if (desktopSettings()) {
    const params = new URLSearchParams(location.search);
    const palette = params.get('palette');
    if (isPalette(palette)) {
      return { palette, customAccent: normalizeAccent(params.get('accent')) };
    }
  }
  const palette = browserStorage.get(paletteKey);
  return {
    palette: isPalette(palette) ? palette : 'pine',
    customAccent: normalizeAccent(browserStorage.get(accentKey)),
  };
}

function applyTheme({ palette, customAccent }: Appearance) {
  const root = document.documentElement;
  root.dataset.palette = palette;
  root.toggleAttribute('data-custom-accent', Boolean(customAccent));
  const styles = getComputedStyle(root);
  const paper = styles.getPropertyValue('--paper').trim();
  const paletteAccent = styles.getPropertyValue('--palette-' + palette + '-accent').trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', paper);

  if (customAccent) {
    const { ink, tint, hover, onPrimary } = accentColors(
      customAccent,
      paper,
      palette === 'midnight',
    );
    const values = {
      '--forest': customAccent,
      '--forest-soft': hover,
      '--teal': ink,
      '--teal-soft': tint,
      '--border-active': 'color-mix(in srgb, var(--teal) 55%, var(--border-strong))',
      '--focus-ring': 'color-mix(in srgb, var(--teal) 36%, transparent)',
      '--focus-halo': 'color-mix(in srgb, var(--teal) 12%, transparent)',
      '--on-primary': onPrimary,
    };
    accentProperties.forEach((property) => root.style.setProperty(property, values[property]));
  } else {
    accentProperties.forEach((property) => root.style.removeProperty(property));
  }
  syncPaletteFavicon();
  return paletteAccent;
}

export function prepareTheme() {
  const appearance = readTheme();
  return { appearance, paletteAccent: applyTheme(appearance) };
}

export function ThemeProvider({
  initialTheme,
  children,
}: {
  initialTheme: ReturnType<typeof prepareTheme>;
  children: ReactNode;
}) {
  const t = useCopy();
  const [theme, setTheme] = useState(initialTheme.appearance);
  const [paletteAccent, setPaletteAccent] = useState(initialTheme.paletteAccent);
  const [saveError, setSaveError] = useState(false);
  const desktopWrites = useRef(Promise.resolve());

  useLayoutEffect(() => {
    setPaletteAccent(applyTheme(theme));
    browserStorage.set(paletteKey, theme.palette);
    if (theme.customAccent) browserStorage.set(accentKey, theme.customAccent);
    else browserStorage.remove(accentKey);

    const desktop = desktopSettings();
    if (!desktop || theme === initialTheme.appearance) return;
    const url = new URL(location.href);
    if (url.searchParams.has('palette')) {
      url.searchParams.set('palette', theme.palette);
      if (theme.customAccent) url.searchParams.set('accent', theme.customAccent);
      else url.searchParams.delete('accent');
      history.replaceState(history.state, '', url);
    }
    desktopWrites.current = desktopWrites.current
      .then(() => desktop.setAppearance(theme))
      .then(
        () => setSaveError(false),
        () => setSaveError(true),
      );
  }, [initialTheme, theme]);

  return (
    <ThemeContext.Provider
      value={{
        ...theme,
        paletteAccent,
        setPalette: (palette) =>
          setTheme((current) =>
            current.palette === palette && !saveError ? current : { ...current, palette },
          ),
        setAccent: (accent) => {
          const customAccent = normalizeAccent(accent);
          setTheme((current) =>
            current.customAccent === customAccent && !saveError
              ? current
              : { ...current, customAccent },
          );
        },
      }}
    >
      {saveError ? (
        <p className="notice notice--error" role="alert">
          {t('桌面外观未保存，请重试。')}
        </p>
      ) : null}
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const theme = useContext(ThemeContext);
  if (!theme) throw new Error('ThemeProvider is required');
  return theme;
}
