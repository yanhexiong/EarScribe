import { ArrowUpRight, Check, Palette, Pipette, RotateCcw } from 'lucide-react';
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { useCopy } from '../i18n/context';
import { useTheme } from './context';
import { accents, normalizeAccent, palettes } from './palettes';
import './palette-picker.css';

function swatch(color: string) {
  return { '--swatch': color } as CSSProperties;
}

function AccentPicker() {
  const t = useCopy();
  const { customAccent, paletteAccent, setAccent } = useTheme();
  const color = customAccent ?? paletteAccent;
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="palette-accent">
      <strong>{t('强调色微调')}</strong>
      <div className="palette-accent__controls">
        <div className="palette-swatch-list" role="group" aria-label={t('预设强调色')}>
          {accents.map(({ name, color }) => (
            <button
              key={color}
              type="button"
              className="palette-swatch"
              style={swatch(color)}
              aria-label={t(name)}
              aria-pressed={customAccent === color}
              data-tooltip={t(name)}
              onClick={() => setAccent(color)}
            >
              <Check size={13} aria-hidden="true" />
            </button>
          ))}
        </div>
        <div className="palette-accent__custom">
          <label className="palette-color-input">
            <span aria-hidden="true" style={swatch(color)} />
            <Pipette size={13} aria-hidden="true" />
            <input
              type="text"
              aria-label={t('自定义主题色')}
              spellCheck={false}
              autoComplete="off"
              maxLength={7}
              value={draft ?? color}
              onChange={(event) => {
                const value = event.target.value;
                const accent = normalizeAccent(value.startsWith('#') ? value : '#' + value);
                setDraft(accent ? null : value);
                if (accent) setAccent(accent);
              }}
              onBlur={() => setDraft(null)}
            />
          </label>
          {customAccent ? (
            <button
              type="button"
              className="button button--quiet button--small palette-accent__reset"
              aria-label={t('恢复调色盘默认')}
              onClick={() => setAccent(null)}
            >
              <RotateCcw size={13} aria-hidden="true" />
              {t('恢复默认')}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function PalettePicker({ compact = false }: { compact?: boolean }) {
  const t = useCopy();
  const { palette, setPalette } = useTheme();
  return (
    <div className={compact ? 'palette-picker palette-picker--compact' : 'palette-picker'}>
      <div className="palette-options" role="group" aria-label={t('界面调色盘')}>
        {palettes.map(({ id, name, description }) => (
          <button
            key={id}
            type="button"
            className="palette-option"
            data-preview={id}
            aria-label={t(name)}
            aria-pressed={palette === id}
            data-tooltip={compact ? t(description) : undefined}
            onClick={() => setPalette(id)}
          >
            <span className="palette-option__preview" aria-hidden="true">
              <span className="palette-option__sample">
                <i />
                <i />
              </span>
            </span>
            <span className="palette-option__name">
              {t(name)}
              <Check size={15} aria-hidden="true" />
            </span>
            {compact ? null : <small>{t(description)}</small>}
          </button>
        ))}
      </div>
      <AccentPicker />
    </div>
  );
}

export function PaletteSettings() {
  const t = useCopy();
  return (
    <section
      className="palette-settings"
      id="appearance"
      aria-labelledby="appearance-title"
      tabIndex={-1}
    >
      <h3 id="appearance-title">
        <Palette size={18} aria-hidden="true" />
        {t('外观与调色盘')}
      </h3>
      <PalettePicker />
    </section>
  );
}

export function QuickPalette() {
  const t = useCopy();
  const [open, setOpen] = useState(false);
  const dialogId = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    panel.current?.focus();

    function onPointer(event: PointerEvent) {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    }

    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    }

    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const label = t('界面调色盘');
  return (
    <div className="quick-palette" ref={wrapper}>
      <button
        ref={trigger}
        type="button"
        className="icon-button quick-palette__button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        data-tooltip={label}
        onClick={() => setOpen(!open)}
      >
        <Palette size={17} aria-hidden="true" />
      </button>
      {open ? (
        <div
          id={dialogId}
          ref={panel}
          className="quick-palette__panel"
          role="dialog"
          aria-label={label}
          tabIndex={-1}
        >
          <h2>{t('外观与调色盘')}</h2>
          <PalettePicker compact />
          <Link
            to="/settings#appearance"
            className="text-link quick-palette__settings"
            onClick={() => setOpen(false)}
          >
            {t('打开外观设置')}
            <ArrowUpRight size={15} aria-hidden="true" />
          </Link>
        </div>
      ) : null}
    </div>
  );
}
