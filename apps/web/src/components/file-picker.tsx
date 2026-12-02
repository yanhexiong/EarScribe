import { FileText, Upload, X } from 'lucide-react';
import { useId, useRef, useState, type DragEvent } from 'react';
import { useLanguage } from '../i18n/context';
import './file-picker.css';

interface Props {
  label: string;
  hint: string;
  accept: string;
  file: File | null;
  onChange(file: File | null): void;
  variant?: 'compact' | 'dropzone';
  disabled?: boolean;
}

function accepts(file: File, accept: string) {
  const name = file.name.toLowerCase();
  const mime = file.type.toLowerCase();
  return accept.split(',').some((item) => {
    const type = item.trim().toLowerCase();
    if (type.startsWith('.')) return name.endsWith(type);
    return type.endsWith('/*') ? mime.startsWith(type.slice(0, -1)) : mime === type;
  });
}

function fileSize(bytes: number, locale: string) {
  const unit = bytes < 1024 ? 'B' : bytes < 1024 ** 2 ? 'KB' : 'MB';
  const size = bytes / (unit === 'B' ? 1 : unit === 'KB' ? 1024 : 1024 ** 2);
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(size) + ' ' + unit;
}

export function FilePicker({
  label,
  hint,
  accept,
  file,
  onChange,
  variant = 'compact',
  disabled = false,
}: Props) {
  const { locale, t } = useLanguage();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<'format' | 'count' | null>(null);
  const errorText = error === 'format' ? t('此文件格式不受支持。') : t('一次只能选择一个文件。');
  const hintId = id + '-hint';

  function choose(files: FileList) {
    if (disabled || !files.length) return;
    if (files.length > 1) {
      setError('count');
      return;
    }
    const picked = files[0]!;
    if (!accepts(picked, accept)) {
      setError('format');
      return;
    }
    setError(null);
    onChange(picked);
  }

  const isFileDrag = (event: DragEvent) => event.dataTransfer.types.includes('Files');

  return (
    <div
      className={'file-picker file-picker--' + variant}
      data-dragging={!disabled && dragging}
      onDragEnter={(event) => {
        if (!isFileDrag(event)) return;
        event.preventDefault();
        dragDepth.current += 1;
        if (!disabled) setDragging(true);
      }}
      onDragOver={(event) => {
        if (!isFileDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
      }}
      onDragLeave={(event) => {
        if (!isFileDrag(event)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDragging(false);
      }}
      onDrop={(event) => {
        if (!isFileDrag(event)) return;
        event.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        choose(event.dataTransfer.files);
      }}
    >
      <label className="visually-hidden" htmlFor={id}>
        {label}
      </label>
      <input
        ref={input}
        id={id}
        type="file"
        className="visually-hidden"
        tabIndex={-1}
        aria-describedby={hintId}
        accept={accept}
        disabled={disabled}
        onChange={(event) => {
          if (event.currentTarget.files) choose(event.currentTarget.files);
          event.currentTarget.value = '';
        }}
      />
      <button
        ref={trigger}
        type="button"
        className="button button--outline file-picker__trigger"
        aria-describedby={hintId}
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        <Upload size={variant === 'dropzone' ? 20 : 16} aria-hidden="true" />
        <span>
          {t('选择或拖入文件')}
          {variant === 'dropzone' ? <small id={hintId}>{hint}</small> : null}
        </span>
      </button>
      {variant === 'compact' ? (
        <small id={hintId} className="file-picker__hint">
          {hint}
        </small>
      ) : null}
      {file ? (
        <div className="file-picker__selection" role="status">
          <FileText size={16} aria-hidden="true" />
          <span className="file-picker__name" data-tooltip={file.name}>
            {file.name}
          </span>
          <small>{fileSize(file.size, locale)}</small>
          <button
            type="button"
            className="icon-button file-picker__remove"
            aria-label={t('移除所选文件')}
            data-tooltip={t('移除所选文件')}
            disabled={disabled}
            onClick={() => {
              onChange(null);
              setError(null);
              trigger.current?.focus();
            }}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {error ? (
        <small className="file-picker__error" role="alert">
          {errorText}
        </small>
      ) : null}
    </div>
  );
}
