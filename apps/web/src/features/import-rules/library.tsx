import {
  IMPORT_CHANNEL_IDS,
  type ImportChannelId,
  type ImportRule,
  type ImportRuleInput,
} from '@listening/contracts';
import { Copy, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { PreviewDialog } from '../../components/preview-dialog';
import { StudioOption, StudioSelect } from '../../components/studio-select';
import { StudioSummary } from '../../components/studio-summary';
import { useCopy } from '../../i18n/context';
import { confirmAction } from '../../platform/confirm';
import { importRuleApi } from './api';
import { channelName, ruleDescription, ruleName, summarizeOptions } from './labels';
import { ImportRuleOptionFields } from './option-fields';
import './import-rules.css';

type Editor = { mode: 'create' } | { mode: 'edit' | 'duplicate'; rule: ImportRule };

function RuleEditor({
  editor,
  onClose,
  onSaved,
}: {
  editor: Editor;
  onClose: () => void;
  onSaved: (rule: ImportRule) => void;
}) {
  const t = useCopy();
  const id = useId();
  const original = editor.mode === 'create' ? undefined : editor.rule;
  const [name, setName] = useState(
    editor.mode === 'duplicate'
      ? t('{0}（副本）', '{0} (copy)', [
          Array.from(ruleName(editor.rule, t)).slice(0, 108).join(''),
        ])
      : (original?.name ?? ''),
  );
  const [description, setDescription] = useState(original?.description ?? '');
  const [channel, setChannel] = useState<ImportChannelId>(original?.match.channel ?? 'unknown');
  const [hosts, setHosts] = useState(original?.match.hosts?.join(', ') ?? '');
  const [extensions, setExtensions] = useState(original?.match.extensions?.join(', ') ?? '');
  const [options, setOptions] = useState<ImportRuleInput['options']>(original?.options ?? {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError('');
    try {
      const list = (text: string) => text.split(/[\s,，]+/u).filter(Boolean);
      const input = {
        name: name.trim(),
        description: description.trim() || undefined,
        match: { channel, hosts: list(hosts), extensions: list(extensions) },
        options,
      };
      const saved =
        editor.mode === 'duplicate'
          ? await importRuleApi.duplicate(editor.rule, input.name, ruleDescription(editor.rule, t))
          : editor.mode === 'edit'
            ? await importRuleApi.update(editor.rule, input)
            : await importRuleApi.create(input);
      onSaved(saved);
    } catch {
      setError(
        t(
          '无法保存规则。请检查规则内容，或关闭弹窗后刷新规则列表。',
          'Could not save the rule. Check its fields, or close this dialog and refresh the rule list.',
        ),
      );
      setBusy(false);
    }
  }

  return createPortal(
    <PreviewDialog
      title={
        editor.mode === 'duplicate'
          ? t('复制导入规则', 'Duplicate import rule')
          : editor.mode === 'edit'
            ? t('编辑导入规则', 'Edit import rule')
            : t('新建导入规则', 'New import rule')
      }
      onClose={onClose}
      busy={busy}
      className="import-rule-editor"
      actions={
        <button
          className="button button--primary"
          form={id}
          type="submit"
          disabled={busy || !name.trim()}
        >
          {editor.mode === 'duplicate'
            ? t('复制规则', 'Duplicate rule')
            : t('保存规则', 'Save rule')}
        </button>
      }
    >
      <form id={id} className="import-rules-fields" onSubmit={(event) => void save(event)}>
        <label className="field-label import-rules-fields__wide">
          {t('规则名称', 'Rule name')}
          <input
            value={name}
            required
            maxLength={120}
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {editor.mode !== 'duplicate' ? (
          <>
            <label className="field-label import-rules-fields__wide">
              {t('说明', 'Description')}
              <textarea
                rows={2}
                value={description}
                maxLength={600}
                disabled={busy}
                onChange={(event) => setDescription(event.target.value)}
              />
            </label>
            <label className="field-label" htmlFor={id + '-channel'}>
              {t('来源渠道', 'Source channel')}
              <StudioSelect
                id={id + '-channel'}
                value={channel}
                disabled={busy}
                onValueChange={(value) => setChannel(value as ImportChannelId)}
              >
                {IMPORT_CHANNEL_IDS.map((key) => (
                  <StudioOption key={key} value={key}>
                    {channelName(key, t)}
                  </StudioOption>
                ))}
              </StudioSelect>
            </label>
            <label className="field-label">
              {t('匹配域名', 'Match domains')}
              <input
                value={hosts}
                disabled={busy}
                placeholder="example.org, *.example.net"
                onChange={(event) => setHosts(event.target.value)}
              />
            </label>
            <label className="field-label">
              {t('匹配扩展名', 'Match file extensions')}
              <input
                value={extensions}
                disabled={busy}
                placeholder="srt, vtt, mp3"
                onChange={(event) => setExtensions(event.target.value)}
              />
            </label>
            <details className="import-rules-overrides import-rules-fields__wide">
              <StudioSummary>{t('解析与语言选项', 'Parsing and language options')}</StudioSummary>
              <ImportRuleOptionFields value={options} onChange={setOptions} disabled={busy} />
            </details>
          </>
        ) : null}
        {error ? (
          <p role="alert" className="inline-error import-rules-fields__wide">
            {error}
          </p>
        ) : null}
      </form>
    </PreviewDialog>,
    document.body,
  );
}

export function ImportRuleLibrary({ onChange }: { onChange?: () => void }) {
  const t = useCopy();
  const titleId = useId();
  const searchField = useRef<HTMLInputElement>(null);
  const [rules, setRules] = useState<ImportRule[] | null>(null);
  const [query, setQuery] = useState('');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'load' | 'mutate' | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    void importRuleApi
      .list(controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) setRules(loaded);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('load');
      });
    return () => controller.abort();
  }, [reload]);

  function merge(rule: ImportRule) {
    setRules((current) => {
      const next = current ?? [];
      return next.some((candidate) => candidate.id === rule.id)
        ? next.map((candidate) => (candidate.id === rule.id ? rule : candidate))
        : [...next, rule];
    });
    onChange?.();
  }

  async function mutate(rule: ImportRule, action: 'toggle' | 'reset' | 'remove') {
    if (busy) return;
    if (
      action === 'remove' &&
      !(await confirmAction(t('删除规则“{0}”？', 'Delete the rule “{0}”?', [ruleName(rule, t)])))
    )
      return;
    setBusy(true);
    setError(null);
    try {
      if (action === 'remove') {
        await importRuleApi.remove(rule);
        setRules((current) => current?.filter((candidate) => candidate.id !== rule.id) ?? []);
        searchField.current?.focus();
        onChange?.();
      } else {
        merge(await importRuleApi[action](rule));
      }
    } catch {
      setError('mutate');
    } finally {
      setBusy(false);
    }
  }

  const search = query.trim().toLocaleLowerCase();
  const filtered = rules?.filter((rule) =>
    [
      ruleName(rule, t),
      ruleDescription(rule, t),
      channelName(rule.match.channel, t),
      rule.id,
      ...(rule.match.hosts ?? []),
      ...(rule.match.extensions ?? []),
    ].some((text) => text.toLocaleLowerCase().includes(search)),
  );

  return (
    <section className="import-rules-library" aria-labelledby={titleId}>
      <div className="import-rules-library__heading">
        <h1 id={titleId}>{t('导入规则库', 'Import Rule Library')}</h1>
        <button
          type="button"
          className="button button--primary"
          disabled={busy || !rules}
          onClick={() => setEditor({ mode: 'create' })}
        >
          <Plus size={16} aria-hidden="true" />
          {t('新建规则', 'New rule')}
        </button>
      </div>
      <label className="field-label">
        {t('搜索规则', 'Search rules')}
        <input
          ref={searchField}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {error ? (
        <p className="inline-error" role="alert">
          {error === 'load'
            ? t('无法加载导入规则。', 'Could not load the import rules.')
            : t('无法更改规则。', 'Could not change the rule.')}{' '}
          <button
            type="button"
            className="text-link"
            onClick={() => setReload((value) => value + 1)}
          >
            {t('刷新', 'Refresh')}
          </button>
        </p>
      ) : null}
      {!rules && !error ? <p role="status">{t('正在加载规则…', 'Loading rules…')}</p> : null}
      {filtered?.length === 0 ? (
        <p role="status">{t('没有匹配的规则。', 'No matching rules.')}</p>
      ) : null}
      <ul className="import-rules-library__list">
        {filtered?.map((rule) => {
          const name = ruleName(rule, t);
          const description = ruleDescription(rule, t);
          const summary = summarizeOptions(rule.options, t);
          return (
            <li key={rule.id}>
              <div className="import-rules-library__info">
                <h3>{name}</h3>
                <span>
                  {rule.origin === 'builtin' ? t('内置', 'Built-in') : t('自定义', 'Custom')} ·{' '}
                  {rule.enabled ? t('已启用', 'Enabled') : t('已禁用', 'Disabled')}
                </span>
                {description ? <p>{description}</p> : null}
                {summary ? <p>{summary}</p> : null}
                {rule.match.hosts?.length ? (
                  <p>{t('域名 {0}', 'Domains {0}', [rule.match.hosts.join(', ')])}</p>
                ) : null}
                {rule.match.extensions?.length ? (
                  <p>{t('扩展名 {0}', 'Extensions {0}', [rule.match.extensions.join(', ')])}</p>
                ) : null}
              </div>
              <div className="import-rules-library__actions">
                <button
                  type="button"
                  className="button button--outline button--small"
                  disabled={busy}
                  aria-label={
                    rule.enabled
                      ? t('停用 {0}', 'Disable {0}', [name])
                      : t('启用 {0}', 'Enable {0}', [name])
                  }
                  onClick={() => void mutate(rule, 'toggle')}
                >
                  {rule.enabled ? t('停用', 'Disable') : t('启用', 'Enable')}
                </button>
                <button
                  type="button"
                  className="icon-button"
                  disabled={busy}
                  aria-label={t('复制 {0}', 'Duplicate {0}', [name])}
                  data-tooltip={t('复制', 'Duplicate')}
                  onClick={() => setEditor({ mode: 'duplicate', rule })}
                >
                  <Copy size={16} aria-hidden="true" />
                </button>
                {rule.origin === 'builtin' ? (
                  <button
                    type="button"
                    className="icon-button"
                    disabled={busy}
                    aria-label={t('恢复 {0} 的默认设置', 'Reset {0} to its defaults', [name])}
                    data-tooltip={t('恢复默认', 'Reset to defaults')}
                    onClick={() => void mutate(rule, 'reset')}
                  >
                    <RotateCcw size={16} aria-hidden="true" />
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="icon-button"
                      disabled={busy}
                      aria-label={t('编辑 {0}', 'Edit {0}', [name])}
                      data-tooltip={t('编辑', 'Edit')}
                      onClick={() => setEditor({ mode: 'edit', rule })}
                    >
                      <Pencil size={16} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      disabled={busy}
                      aria-label={t('删除 {0}', 'Delete {0}', [name])}
                      data-tooltip={t('删除', 'Delete')}
                      onClick={() => void mutate(rule, 'remove')}
                    >
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {editor ? (
        <RuleEditor
          editor={editor}
          onClose={() => setEditor(null)}
          onSaved={(rule) => {
            merge(rule);
            setEditor(null);
          }}
        />
      ) : null}
    </section>
  );
}
