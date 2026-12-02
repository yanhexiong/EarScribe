import { useWindowShortcuts } from '../lib/shortcut-settings';
import { useCopy } from '../i18n/context';
import { useEffect, useRef, useState } from 'react';
import { formatTimecode } from '../lib/timecode';
import { StudioAudio } from './studio-audio';

interface ClozeSourceCue {
  id: string;
  text: string;
  startMs: number | null;
  endMs: number | null;
  ordinal: number;
}

/** Stage two consumes the confirmed transcript; it cannot modify its text or timing. */
export function ClozeSourcePanel({
  cues,
  activeId,
  audioUrl,
  onSelect,
  onEditTranscript,
  disabled,
  hidden = false,
}: {
  cues: ClozeSourceCue[];
  activeId: string;
  audioUrl: string;
  onSelect: (id: string) => void;
  onEditTranscript: () => void;
  disabled: boolean;
  hidden?: boolean;
}) {
  const t = useCopy();
  const audioRef = useRef<HTMLAudioElement>(null);
  const endRef = useRef<number | null>(null);
  const playbackSelectionRef = useRef<string | null>(null);
  const [error, setError] = useState('');
  const active = cues.find((cue) => cue.id === activeId);
  useEffect(() => {
    const audio = audioRef.current;
    return () => audio?.pause();
  }, [audioUrl]);
  useEffect(() => {
    if (playbackSelectionRef.current === activeId) {
      playbackSelectionRef.current = null;
      return;
    }
    audioRef.current?.pause();
    endRef.current = null;
  }, [activeId]);
  async function playSentence() {
    const audio = audioRef.current;
    if (!audio || active?.startMs == null || active.endMs == null) return;
    audio.currentTime = active.startMs / 1000;
    endRef.current = active.endMs;
    try {
      await audio.play();
      setError('');
    } catch {
      setError('音频暂时无法播放，请重试。');
    }
  }
  useWindowShortcuts(
    {
      'cloze.replay': () => void playSentence(),
      'cloze.playToggle': () => {
        const audio = audioRef.current;
        if (!audio) return;
        if (!audio.paused) audio.pause();
        else void audio.play().catch(() => setError('音频暂时无法播放，请重试。'));
      },
    },
    Boolean(audioUrl) && !disabled && !hidden,
  );
  return (
    <section className="editor-transcript cloze-source-panel" aria-label={t('已校对文稿')}>
      <div className="editor-section-head">
        <h2>{t('已校对文稿')}</h2>
        <button
          className="button button--quiet button--small"
          type="button"
          disabled={disabled}
          onClick={onEditTranscript}
        >
          {t('返回第一阶段修改文稿')}
        </button>
      </div>
      <StudioAudio
        ref={audioRef}
        src={audioUrl}
        preload="metadata"
        aria-label={t('挖空试听播放器')}
        onTimeUpdate={(event) => {
          if (endRef.current != null && event.currentTarget.currentTime * 1000 >= endRef.current) {
            endRef.current = null;
            event.currentTarget.pause();
            return;
          }
          if (!disabled && endRef.current == null) {
            const timeMs = event.currentTarget.currentTime * 1000;
            const cue = cues.find(
              (entry) =>
                entry.startMs != null &&
                entry.endMs != null &&
                timeMs >= entry.startMs &&
                timeMs < entry.endMs,
            );
            if (cue && cue.id !== activeId) {
              playbackSelectionRef.current = cue.id;
              onSelect(cue.id);
            }
          }
        }}
      />
      <div className="cloze-source-panel__playback">
        <button
          type="button"
          className="button button--outline button--small"
          disabled={!active || disabled}
          onClick={() => void playSentence()}
        >
          {t('试听当前句')}
        </button>
        <button
          type="button"
          className="button button--quiet button--small"
          onClick={() => {
            endRef.current = null;
            if (audioRef.current) {
              audioRef.current.currentTime = 0;
              void audioRef.current.play().catch(() => setError('音频暂时无法播放，请重试。'));
            }
          }}
        >
          {t('播放完整音频')}
        </button>
      </div>
      {error ? <p role="alert">{t(error)}</p> : null}
      <div className="cloze-source-panel__sentences" role="group" aria-label={t('选择挖空句子')}>
        {cues.map((cue) => (
          <button
            key={cue.id}
            type="button"
            className={'cloze-source-sentence' + (cue.id === activeId ? ' is-active' : '')}
            aria-current={cue.id === activeId ? 'true' : undefined}
            aria-label={t('选择第 {0} 句挖空', undefined, [cue.ordinal])}
            disabled={disabled}
            onClick={() => onSelect(cue.id)}
          >
            <span className="cloze-source-sentence__number">{cue.ordinal}</span>
            <span>
              {cue.text}
              <small>
                {formatTimecode(cue.startMs)} – {formatTimecode(cue.endMs)}
              </small>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
