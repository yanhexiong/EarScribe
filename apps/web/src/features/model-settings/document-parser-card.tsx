import { StudioSelect, StudioOption } from '../../components/studio-select';
import { StudioSummary } from '../../components/studio-summary';
import { Check, CircleMinus, Link2, LoaderCircle, PlugZap, Save, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type { ModelSettingsView } from '@listening/contracts';
import { useApi } from '../../api/context';
import type { DocumentParserSaveInput, ModelTestResult } from '../../api/model-settings-api';
import { ConnectionTestLine, type ConnectionTestState } from './connection-test-line';
import { describeModelSettingsError } from './model-settings-errors';
import { useCopy } from '../../i18n/context';
import { confirmAction } from '../../platform/confirm';
import { CredentialField } from './credential-field';

const officialAddress = 'https://mineru.net/api/v4';

export function DocumentParserCard({
  parser,
  saving,
  disabled,
  onSave,
}: {
  parser: ModelSettingsView['documentParser'];
  saving: boolean;
  disabled: boolean;
  onSave: (input: DocumentParserSaveInput) => Promise<boolean>;
}) {
  const t = useCopy();
  const { hash, key } = useLocation();
  const card = useRef<HTMLElement>(null);
  const guide = useRef<HTMLDetailsElement>(null);
  const [baseURL, setBaseURL] = useState(parser.baseURL);
  const [model, setModel] = useState(parser.model || 'vlm');
  const [apiKey, setApiKey] = useState('');
  const [lastSavedKey, setLastSavedKey] = useState('');
  const saveInProgress = useRef(false);
  const candidateKey = apiKey.trim();
  const api = useApi();
  const [test, setTest] = useState<ConnectionTestState | null>(null);
  const testController = useRef<AbortController | null>(null);
  useEffect(() => {
    setBaseURL(parser.baseURL);
    setModel(parser.model || 'vlm');
  }, [parser.baseURL, parser.model]);
  useEffect(() => () => testController.current?.abort(), []);
  useEffect(() => {
    if (hash !== '#mineru' || !card.current || !guide.current) return;
    guide.current.open = true;
    card.current.scrollIntoView({ block: 'start' });
    card.current.focus({ preventScroll: true });
  }, [hash, key]);

  /** A result describes the values it ran with; editing them makes it stale. */
  function editField(apply: () => void) {
    testController.current?.abort();
    testController.current = null;
    setTest(null);
    apply();
  }

  async function testConnection() {
    testController.current?.abort();
    const controller = new AbortController();
    testController.current = controller;
    setTest({ state: 'running', controller });
    let result: ModelTestResult;
    try {
      result = await api.testDocumentParser(
        {
          ...(baseURL.trim() ? { baseURL: baseURL.trim() } : {}),
          ...(candidateKey && candidateKey !== lastSavedKey ? { apiKey: candidateKey } : {}),
        },
        controller.signal,
      );
    } catch (reason) {
      if (testController.current !== controller) return;
      result = {
        ok: false,
        durationMs: 0,
        message: controller.signal.aborted
          ? '测试已取消。'
          : describeModelSettingsError(reason, '测试请求失败', t),
      };
    }
    if (testController.current !== controller) return;
    testController.current = null;
    if (controller.signal.aborted) result = { ok: false, durationMs: 0, message: '测试已取消。' };
    setTest({ state: 'done', result });
  }

  async function save(input: DocumentParserSaveInput) {
    if (saveInProgress.current) return;
    saveInProgress.current = true;
    try {
      if (!(await onSave(input))) return;
      if (input.clearApiKey) {
        editField(() => {
          setLastSavedKey('');
          setApiKey('');
        });
      } else if (input.apiKey) {
        setLastSavedKey(input.apiKey);
      }
    } finally {
      saveInProgress.current = false;
    }
  }

  return (
    <section
      className="provider-card document-parser-card"
      id="mineru"
      aria-labelledby="mineru-title"
      tabIndex={-1}
      ref={card}
    >
      <div className="provider-card-head">
        <div>
          <h3 id="mineru-title">{t('文档解析 · MinerU')}</h3>
          <p>
            {t(
              '解析扫描 PDF、图片、Word 和 PPT，结果可用于文稿校对。',
              'Parse scanned PDFs, images, Word and PowerPoint files for transcript review.',
            )}
          </p>
        </div>
        <span className={'provider-config-status' + (parser.configured ? ' is-configured' : '')}>
          {parser.configured ? (
            <Check size={14} aria-hidden="true" />
          ) : (
            <CircleMinus size={14} aria-hidden="true" />
          )}
          {parser.configured ? t('已配置') : t('未配置')}
        </span>
      </div>
      <details className="settings-guide document-parser-card__guide" ref={guide}>
        <StudioSummary>{t('查看接入教程', 'View setup instructions')}</StudioSummary>
        <ol>
          <li>
            {t('登录', 'Sign in to')}{' '}
            <a href="https://mineru.net" target="_blank" rel="noreferrer">
              MinerU
            </a>
            {t('，在 API 管理页面申请 Token。', ' and create a token in API management.')}
          </li>
          <li>
            {t('服务地址填', 'Enter')} <code>{officialAddress}</code>
            {t('，无需添加 /extract/task。', ' as the base URL. Leave off /extract/task.')}
          </li>
          <li>
            {t(
              '在 API 密钥处粘贴原始 Token，省略 Bearer 前缀。',
              'Paste the raw token into the API key field. Omit the Bearer prefix.',
            )}
          </li>
          <li>
            {t(
              '复杂排版和扫描书页可选 VLM，常规文字识别可选 Pipeline，然后点击「测试连接」。',
              'Choose VLM for complex layouts and scanned pages or Pipeline for standard OCR. Then select Test connection.',
            )}
          </li>
        </ol>
        <p>
          {t(
            '自建服务须兼容云端 v4 异步任务和文件上传。只提供 /file_parse 的服务不能直接接入。',
            'Self-hosted servers must implement the cloud v4 async task and upload protocol. A /file_parse-only server is incompatible.',
          )}
        </p>
        <p>
          {t(
            '遇到 401 请检查 Token。网络超时请核对代理设置。MinerU 解析文档，视频字幕识别和语音转写在扩展组件或模型服务中分别配置。',
            'For a 401 error, check the token. For timeouts, check proxy settings. Configure video subtitles and speech transcription separately in Extensions or Model services.',
          )}
        </p>
      </details>
      <div className="document-parser-card__fields">
        <div className="document-parser-card__address">
          <label className="field-label">
            {t('服务地址')}
            <input
              value={baseURL}
              disabled={saving}
              onChange={(event) => editField(() => setBaseURL(event.target.value))}
              spellCheck={false}
            />
          </label>
          <button
            type="button"
            className="button button--outline button--small"
            disabled={saving}
            onClick={() => editField(() => setBaseURL(officialAddress))}
          >
            <Link2 size={14} aria-hidden="true" />
            {t('填入官方地址', 'Use the official URL')}
          </button>
        </div>
        <label className="field-label">
          {t('默认解析方式')}
          <StudioSelect
            value={model}
            disabled={saving}
            onValueChange={(selectedValue) => setModel(selectedValue)}
          >
            <StudioOption value="vlm">{t('VLM 结构化解析')}</StudioOption>
            <StudioOption value="pipeline">{t('OCR / Pipeline 文字识别')}</StudioOption>
            {!['vlm', 'pipeline'].includes(model) ? (
              <StudioOption value={model}>{model}</StudioOption>
            ) : null}
          </StudioSelect>
        </label>
        <CredentialField
          configured={parser.keyConfigured}
          value={apiKey}
          disabled={saving || disabled}
          onChange={(value) => editField(() => setApiKey(value))}
          onClear={async () => {
            if (
              await confirmAction(
                t(
                  '清除 MinerU 密钥？之后无法提交文档解析。',
                  'Clear the MinerU token? Document parsing will require a new token.',
                ),
              )
            )
              void save({ baseURL: parser.baseURL, model: parser.model, clearApiKey: true });
          }}
        />
      </div>
      <div className="provider-card-actions">
        <button
          type="button"
          className="button button--primary button--small"
          disabled={saving || disabled}
          onClick={() =>
            void save({
              baseURL: baseURL.trim(),
              model,
              ...(candidateKey && candidateKey !== lastSavedKey ? { apiKey: candidateKey } : {}),
            })
          }
        >
          {saving ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />}
          {t('保存')}
        </button>
        {test?.state === 'running' ? (
          <button
            type="button"
            className="button button--quiet button--small"
            onClick={() => test.controller.abort()}
          >
            <X size={14} />
            {t('取消测试')}
          </button>
        ) : (
          <button
            type="button"
            className="button button--outline button--small"
            disabled={saving || (!baseURL.trim() && !parser.baseURL)}
            data-tooltip={t('用当前填写的地址和密钥试连 MinerU，不会保存，也不会上传文档')}
            onClick={() => void testConnection()}
          >
            <PlugZap size={15} />
            {t('测试连接')}
          </button>
        )}
      </div>
      {test ? (
        <ConnectionTestLine test={test} timeoutSeconds={15} className="provider-model__test" />
      ) : null}
    </section>
  );
}
