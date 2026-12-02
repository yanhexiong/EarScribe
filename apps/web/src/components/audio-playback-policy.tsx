import { useCopy } from '../i18n/context';
import type { useAudioRegions } from '../lib/use-audio-regions';
import './audio-regions.css';
export function AudioPlaybackPolicy({ policy }: { policy: ReturnType<typeof useAudioRegions> }) {
  const t = useCopy();
  return (
    <div className="audio-playback-policy">
      {policy.report?.regions.some((r) => r.action === 'skip') ? (
        <label>
          <input
            type="checkbox"
            checked={policy.enabled}
            onChange={(e) => policy.setEnabled(e.target.checked)}
          />
          {t('自动跳过已标记的静音／旁白')}
        </label>
      ) : null}
      {policy.error ? <small role="status">{t(policy.error)}</small> : null}
    </div>
  );
}
