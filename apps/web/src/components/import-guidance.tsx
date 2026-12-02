import { Info } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useCopy } from '../i18n/context';
import './import-guidance.css';

export function MineruSetupNotice() {
  const t = useCopy();
  return (
    <div className="notice notice--neutral import-guidance" role="status">
      <Info size={18} aria-hidden="true" />
      <div>
        <p>
          {t(
            '扫描 PDF、图片、Word 和 PowerPoint 需要先配置 MinerU 文档解析。',
            'Set up MinerU to import scanned PDFs, images, Word, and PowerPoint files.',
          )}
        </p>
        <Link className="text-link" to="/settings#mineru">
          {t('去配置 MinerU 并查看接入教程', 'Set up MinerU and view instructions')}
        </Link>
      </div>
    </div>
  );
}

export function DownloadProxySettingsLink() {
  const t = useCopy();
  return (
    <Link className="text-link" to="/settings#network">
      {t('检查下载代理设置', 'Check download proxy settings')}
    </Link>
  );
}
