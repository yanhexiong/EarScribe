import { Navigate, useSearchParams } from 'react-router-dom';
import { PageHeading } from '../components/page-heading';
import { DiscoveryWorkbench } from '../components/discovery-workbench';
import { MaterialAcquisitionNav } from '../components/material-acquisition-nav';
import { useCopy } from '../i18n/context';

export function DiscoverPage() {
  const t = useCopy();
  const [params] = useSearchParams();
  const tab = params.get('tab');
  const legacySource = params.has('source');
  if (tab === 'upload' && !legacySource) return <Navigate replace to="/materials/import" />;
  if (tab === 'rules' && params.get('rules') === 'cleanup')
    return <Navigate replace to="/settings#text-processing" />;
  if (tab === 'rules') return <Navigate replace to="/import-rules" />;
  const activeTab = legacySource ? 'sources' : tab === 'sources' || tab === 'ocr' ? tab : 'url';

  return (
    <div className="page-stack">
      <PageHeading
        title={
          activeTab === 'sources'
            ? t('发现来源', 'Discover sources')
            : t('添加材料', 'Add material')
        }
      />
      <MaterialAcquisitionNav active={activeTab} />
      <DiscoveryWorkbench activeTab={activeTab} />
    </div>
  );
}
