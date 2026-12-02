import { Files, Link2, Radio, ScanText, SlidersHorizontal } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useCopy } from '../i18n/context';
import './material-acquisition-nav.css';

const methods = [
  {
    id: 'local',
    to: '/materials/import',
    zh: '本地文件导入',
    en: 'Import local files',
    icon: Files,
  },
  { id: 'url', to: '/discover?tab=url', zh: '从链接导入', en: 'Import from link', icon: Link2 },
  {
    id: 'ocr',
    to: '/discover?tab=ocr',
    zh: '扫描件与文档 OCR',
    en: 'Scans and document OCR',
    icon: ScanText,
  },
  {
    id: 'sources',
    to: '/discover?tab=sources',
    zh: '精选来源',
    en: 'Curated sources',
    icon: Radio,
  },
  {
    id: 'rules',
    to: '/import-rules',
    zh: '导入规则库',
    en: 'Import Rule Library',
    icon: SlidersHorizontal,
  },
] as const;

type AcquisitionMethod = (typeof methods)[number]['id'];

export function MaterialAcquisitionNav({ active }: { active: AcquisitionMethod | 'rules' }) {
  const t = useCopy();
  return (
    <nav
      className="acquisition-nav"
      aria-label={t('材料来源与设置', 'Material acquisition methods')}
    >
      {methods.map(({ id, to, zh, en, icon: Icon }) => (
        <Link key={id} to={to} aria-current={id === active ? 'page' : undefined}>
          <Icon size={16} aria-hidden="true" />
          {t(zh, en)}
        </Link>
      ))}
    </nav>
  );
}
