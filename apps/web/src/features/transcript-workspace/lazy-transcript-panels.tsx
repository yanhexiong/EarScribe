import { useCopy } from '../../i18n/context';
import { lazy, Suspense, type ReactNode } from 'react';

const TranscriptAcquisition = lazy(() =>
  import('./transcript-acquisition').then((module) => ({
    default: module.TranscriptAcquisition,
  })),
);
const TranscriptReviewWorkspace = lazy(() =>
  import('./transcript-review-workspace').then((module) => ({
    default: module.TranscriptReviewWorkspace,
  })),
);
const TranscriptImportDialog = lazy(() =>
  import('./transcript-import-dialog').then((module) => ({
    default: module.TranscriptImportDialog,
  })),
);
const ReviewProcessingDrawer = lazy(() =>
  import('./review-processing-drawer').then((module) => ({
    default: module.ReviewProcessingDrawer,
  })),
);

type AcquisitionProps = Parameters<
  typeof import('./transcript-acquisition').TranscriptAcquisition
>[0];
type WorkspaceProps = Parameters<
  typeof import('./transcript-review-workspace').TranscriptReviewWorkspace
>[0];
type ImportDialogProps = Parameters<
  typeof import('./transcript-import-dialog').TranscriptImportDialog
>[0];
type ProcessingDrawerProps = Parameters<
  typeof import('./review-processing-drawer').ReviewProcessingDrawer
>[0];

export function LazyTranscriptAcquisition(props: AcquisitionProps) {
  const t = useCopy();
  return (
    <Suspense fallback={<div role="status">{t('正在载入文稿获取选项…')}</div>}>
      <TranscriptAcquisition {...props} />
    </Suspense>
  );
}

export function LazyTranscriptReviewWorkspace(props: WorkspaceProps) {
  const t = useCopy();
  return (
    <Suspense
      fallback={
        <div className="workspace-loading" role="status">
          {t('正在载入校对工作区…')}
        </div>
      }
    >
      <TranscriptReviewWorkspace {...props} />
    </Suspense>
  );
}

export function LazyTranscriptImportDialog(props: ImportDialogProps) {
  const t = useCopy();
  return (
    <Suspense fallback={<div role="status">{t('正在载入字幕导入窗口…')}</div>}>
      <TranscriptImportDialog {...props} />
    </Suspense>
  );
}

export function LazyReviewProcessingDrawer({
  children,
  ...props
}: ProcessingDrawerProps & { children: ReactNode }) {
  return (
    <Suspense fallback={null}>
      <ReviewProcessingDrawer {...props}>{children}</ReviewProcessingDrawer>
    </Suspense>
  );
}
