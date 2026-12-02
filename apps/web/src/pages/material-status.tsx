import { useCopy } from '../i18n/context';

export function StatusTag({ status, label }: { status: string; label?: string }) {
  const t = useCopy();
  const names: Record<string, string> = {
    ready: '可练习',
    draft: '草稿',
    needs_review: '待校对',
    archived: '已归档',
    running: '处理中',
    failed: '失败',
  };
  return (
    <span className={'status-tag status-tag--' + status}>
      {t(label || names[status] || status)}
    </span>
  );
}

export function modeName(mode: string) {
  return (
    (
      {
        comprehensive: '综合训练',
        vocabulary: '词汇与短语',
        listening_discrimination: '听辨训练',
        manual: '手动练习',
      } as Record<string, string>
    )[mode] || mode
  );
}

export function statusName(status: string) {
  return (
    (
      { ready: '可供练习', draft: '草稿', needs_review: '等待校对', archived: '已归档' } as Record<
        string,
        string
      >
    )[status] || status
  );
}
