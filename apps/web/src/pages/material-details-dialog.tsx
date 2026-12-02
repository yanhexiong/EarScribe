import { Save } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import type { Material, MaterialDetail, UpdateMaterialMetadataInput } from '@listening/contracts';
import { useApi } from '../api/context';
import { RecognitionDialogShell } from '../features/transcript-workspace/recognition-dialog-shell';
import { useCopy } from '../i18n/context';

const fields = [
  ['title', '标题', 'Title'],
  ['series', '系列', 'Series'],
  ['chapter', '章节', 'Chapter'],
  ['narrator', '朗读者', 'Narrator'],
  ['difficulty', '难度', 'Difficulty'],
] as const;

export function MaterialDetailsDialog({
  material,
  onClose,
  onSaved,
}: {
  material: Material;
  onClose: () => void;
  onSaved: (detail: MaterialDetail) => void;
}) {
  const api = useApi();
  const t = useCopy();
  const formId = useId();
  const [draft, setDraft] = useState<UpdateMaterialMetadataInput>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    if (!(draft.title ?? material.title).trim()) {
      setError('请输入材料标题。');
      return;
    }
    setSaving(true);
    try {
      onSaved(await api.updateMaterial(material.id, draft));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '材料信息保存失败。');
    } finally {
      setSaving(false);
    }
  }

  return (
    <RecognitionDialogShell
      title={t('编辑信息', 'Edit details')}
      onClose={() => {
        if (!saving) onClose();
      }}
      className="material-details-dialog"
      footer={
        <>
          <button
            type="button"
            className="button button--quiet"
            disabled={saving}
            onClick={onClose}
          >
            {t('取消')}
          </button>
          <button
            type="submit"
            form={formId}
            className="button button--primary"
            disabled={saving || !Object.keys(draft).length}
          >
            <Save size={16} />
            {saving ? t('正在保存') : t('保存信息', 'Save details')}
          </button>
        </>
      }
    >
      <form id={formId} className="material-details-form" onSubmit={(event) => void save(event)}>
        {fields.map(([field, zh, en]) => (
          <label className="field-label" key={field}>
            {t(zh, en)}
            <input
              value={draft[field] ?? material[field] ?? ''}
              required={field === 'title'}
              maxLength={field === 'title' ? 200 : 140}
              disabled={saving}
              onChange={(event) => setDraft({ ...draft, [field]: event.target.value })}
            />
          </label>
        ))}
        {error ? (
          <p className="inline-error" role="alert">
            {t(error)}
          </p>
        ) : null}
      </form>
    </RecognitionDialogShell>
  );
}
