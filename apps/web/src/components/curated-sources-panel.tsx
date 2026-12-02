import { useCopy } from '../i18n/context';
import { ExternalLink as PlatformExternalLink } from '../platform/links';
import {
  ArrowDownToLine,
  ArrowRight,
  Clapperboard,
  ExternalLink,
  FolderOpen,
  Headphones,
  LoaderCircle,
  RefreshCw,
  Search,
  Waves,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useApi } from '../api/context';
import type { Candidate, SourceMetadata } from '../api/types';
import { EmptyState, ErrorState, LoadingState } from './feedback';
import { DownloadProxySettingsLink } from './import-guidance';
import { formatDuration } from '../lib/format';
import './curated-sources-panel.css';

const examSources = new Set(['ielts_listening', 'toefl_listening']);
const sourceGroups = [
  { label: '英语听力', english: 'General listening', isExam: false },
  { label: '官方考试样题', english: 'Official exam practice', isExam: true },
];
const importChannels = [
  {
    heading: ['考试与教材', 'Exams and coursebooks'],
    badge: ['本地材料包', 'Local pack'],
    icon: FolderOpen,
    links: [
      {
        title: ['剑桥雅思听力系列', 'Cambridge IELTS Listening'],
        to: '/materials/import?pack=cambridge',
      },
      { title: ['托福 TPO 听力', 'TOEFL TPO Listening'], to: '/materials/import?pack=toefl' },
    ],
  },
  {
    heading: ['视频平台', 'Video platforms'],
    badge: ['链接导入', 'Link import'],
    icon: Clapperboard,
    links: [
      { title: ['B站', 'Bilibili'], to: '/discover?tab=url&channel=bilibili' },
      { title: ['YouTube', 'YouTube'], to: '/discover?tab=url&channel=youtube' },
    ],
  },
] as const;
const ellloChannels = [
  { id: '', title: '全部频道', english: 'All channels' },
  { id: 'mixers', title: 'Mixers · 多人话题', english: 'Mixers · Group discussions' },
  { id: 'talks', title: 'Talks · 短讲', english: 'Talks · Short talks' },
  { id: 'views', title: 'Views · 访谈', english: 'Views · Interviews' },
];
const listeningStyles: Record<string, [string, string]> = {
  social_conversation: ['生活对话', 'Everyday conversation'],
  social_monologue: ['生活独白', 'Everyday monologue'],
  academic_conversation: ['学术对话', 'Academic conversation'],
  academic_monologue: ['学术独白', 'Academic monologue'],
  conversation: ['校园对话', 'Campus conversation'],
  lecture: ['学术讲座', 'Academic lecture'],
};
const sourceEnglish: Record<string, string> = {
  '来自不同国家讲者的日常对话、访谈和主题听力。':
    'Everyday conversations, interviews, and talks by speakers from around the world.',
  '配有原文和学习材料的英语播客内容。': 'British Council English-learning podcasts.',
  'IELTS Listening 官方样题': 'Official IELTS Listening samples',
  'IELTS 官方公开样题，覆盖 Part 1–4，配原始录音和原文。':
    'Public IELTS practice recordings and transcripts for Parts 1–4.',
  'TOEFL iBT Listening 官方样题': 'Official TOEFL iBT Listening samples',
  'ETS 公开的旧版听力练习，含校园对话与学术讲座。':
    'Public ETS practice from the earlier format, with campus conversations and academic lectures.',
};

export function CuratedSourcesPanel({ collectionId }: { collectionId?: string | null } = {}) {
  const t = useCopy();
  const api = useApi();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedSource = searchParams.get('source');
  const [sources, setSources] = useState<SourceMetadata[]>([]);
  const [sourceId, setSourceId] = useState(() => {
    if (requestedSource) return requestedSource;
    try {
      return window.localStorage.getItem('listening.discovery.source') || '';
    } catch {
      return '';
    }
  });
  const [sourceLoading, setSourceLoading] = useState(true);
  const [sourceError, setSourceError] = useState('');
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [importingId, setImportingId] = useState('');
  const [error, setError] = useState<{ message: string; checkProxy?: boolean }>();
  const [message, setMessage] = useState('');
  const [query, setQuery] = useState('');
  const [channel, setChannel] = useState('');
  const candidateRequestId = useRef(0);

  async function loadSources() {
    setSourceLoading(true);
    setSourceError('');
    try {
      const profiles = await api.listSources();
      setSources(profiles);
      setSourceId((current) => {
        if (profiles.some((source) => source.id === current)) return current;
        return profiles.find((source) => source.id === 'elllo')?.id || profiles[0]?.id || '';
      });
    } catch (reason) {
      setSourceError(reason instanceof Error ? reason.message : '精选来源暂时无法读取。');
    } finally {
      setSourceLoading(false);
    }
  }

  async function loadCandidates(nextSourceId = sourceId) {
    const requestId = ++candidateRequestId.current;
    if (!nextSourceId) {
      setCandidates([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(undefined);
    try {
      const result = await api.listCandidates(nextSourceId);
      if (requestId === candidateRequestId.current) setCandidates(result);
    } catch (reason) {
      if (requestId === candidateRequestId.current)
        setError({ message: reason instanceof Error ? reason.message : '来源目录暂时无法读取。' });
    } finally {
      if (requestId === candidateRequestId.current) setLoading(false);
    }
  }

  useEffect(() => {
    void loadSources();
  }, []);

  useEffect(() => {
    if (requestedSource && sources.some((source) => source.id === requestedSource))
      setSourceId(requestedSource);
  }, [requestedSource, sources]);

  useEffect(() => {
    if (!sourceId) return;
    try {
      window.localStorage.setItem('listening.discovery.source', sourceId);
    } catch {}
  }, [sourceId]);

  useEffect(() => {
    if (sourceLoading || sourceError) return;
    if (sources.some((source) => source.id === sourceId)) {
      void loadCandidates();
    } else {
      candidateRequestId.current += 1;
      setCandidates([]);
      setLoading(false);
    }
  }, [sourceId, sourceLoading, sourceError, sources]);

  function selectSource(nextSourceId: string) {
    setSourceId(nextSourceId);
    setQuery('');
    setChannel('');
    const next = new URLSearchParams(searchParams);
    next.set('source', nextSourceId);
    next.set('tab', 'sources');
    setSearchParams(next);
  }

  async function refresh() {
    if (!sourceId) return;
    setRefreshing(true);
    setError(undefined);
    setMessage('');
    try {
      const result = await api.refreshCandidates(sourceId);
      if (result.jobId) {
        navigate('/jobs');
      } else {
        await loadCandidates();
        setMessage('精选来源目录已刷新。');
      }
    } catch (reason) {
      setError({
        message: reason instanceof Error ? reason.message : '目录刷新失败。',
        checkProxy: true,
      });
    } finally {
      setRefreshing(false);
    }
  }

  async function importItem(candidateId: string) {
    if (!sourceId) return;
    setImportingId(candidateId);
    setError(undefined);
    try {
      const candidate = candidates.find((item) => item.id === candidateId);
      const result = await api.importCandidate(
        sourceId,
        candidate?.sourceItemId || candidateId,
        collectionId,
      );
      if (result.materialId) navigate('/materials/' + result.materialId);
      else if (result.jobId) navigate('/jobs');
      else setMessage('材料已加入导入队列。');
    } catch (reason) {
      setError({ message: reason instanceof Error ? reason.message : '无法导入该材料。' });
    } finally {
      setImportingId('');
    }
  }

  const source = sources.find((item) => item.id === sourceId);
  const filtered = candidates.filter((item) => {
    const listings = String(item.metadata?.listings ?? item.metadata?.listing ?? '').split(',');
    if (sourceId === 'elllo' && channel && !listings.includes(channel)) return false;
    return [
      item.title,
      item.description,
      item.topic,
      ...(listeningStyles[String(item.metadata?.style)] ?? []),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase());
  });

  return (
    <div className="curated-sources-panel">
      <div className="curated-sources-panel__heading">
        <div>
          <h2>{t('精选来源')}</h2>
          <p>
            {t(
              '选择日常听力或官方考试样题，导入录音及配套原文。',
              'Import recordings and transcripts for everyday listening or official exam practice.',
            )}
          </p>
        </div>
        <button
          type="button"
          className="button button--outline"
          onClick={() => void refresh()}
          disabled={refreshing || !source}
        >
          {refreshing ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />}
          {t('刷新目录')}
        </button>
      </div>

      {sourceLoading ? <LoadingState label={t('正在读取精选来源')} /> : null}
      {sourceError ? (
        <ErrorState message={t(sourceError)} onRetry={() => void loadSources()} />
      ) : null}
      {!sourceLoading && !sourceError && !sources.length ? (
        <EmptyState
          icon={Waves}
          title={t('当前没有可用来源')}
          description={t('来源暂不可用时，也可以通过链接或本地文件导入材料。')}
        />
      ) : null}

      {!sourceLoading && !sourceError && sources.length
        ? sourceGroups.map(({ label, english, isExam }) => {
            const entries = sources.filter((item) => examSources.has(item.id) === isExam);
            return entries.length ? (
              <section
                className="curated-sources-panel__group"
                key={label}
                aria-label={t(label, english)}
              >
                <h3>
                  {t(label, english)} <span className="tag">{t('在线公开', 'Public online')}</span>
                </h3>
                <div className="source-feature-row">
                  {entries.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={
                        'source-feature source-feature--' +
                        item.color +
                        (sourceId === item.id ? ' source-feature--active' : '')
                      }
                      aria-pressed={sourceId === item.id}
                      onClick={() => selectSource(item.id)}
                    >
                      <span className="source-feature-copy">
                        <strong>{t(item.title, sourceEnglish[item.title])}</strong>
                        <span>{t(item.description, sourceEnglish[item.description])}</span>
                      </span>
                      <ArrowRight className="source-feature-arrow" size={17} />
                    </button>
                  ))}
                </div>
              </section>
            ) : null;
          })
        : null}
      <div className="curated-sources-panel__import-channels">
        {importChannels.map(({ heading, badge, links, icon: Icon }) => (
          <section
            className="curated-sources-panel__group"
            key={heading[1]}
            aria-label={t(heading[0], heading[1])}
          >
            <h3>
              {t(heading[0], heading[1])} <span className="tag">{t(badge[0], badge[1])}</span>
            </h3>
            <div>
              {links.map(({ title, to }) => (
                <Link key={to} to={to} className="button button--outline button--small">
                  <Icon size={15} aria-hidden="true" />
                  {t(title[0], title[1])}
                </Link>
              ))}
            </div>
          </section>
        ))}
      </div>
      {!sourceLoading && !sourceError && sources.length ? (
        <>
          {source ? (
            <div className="source-results-head">
              <div>
                <h2>
                  {t('{0} 候选材料', '{0} catalog', [t(source.title, sourceEnglish[source.title])])}
                </h2>
              </div>
              <div className="source-results-tools">
                <label className="curated-sources-panel__search">
                  <Search size={15} />
                  <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t('筛选主题或标题')}
                    aria-label={t('筛选候选材料')}
                  />
                </label>
                <span className="subtle-count">{t('{0} 项', '{0} items', [filtered.length])}</span>
              </div>
            </div>
          ) : null}
          {sourceId === 'elllo' ? (
            <div
              className="curated-sources-panel__channels"
              aria-label={t('ELLLO 频道', 'ELLLO channels')}
            >
              {ellloChannels.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="button button--outline button--small"
                  aria-pressed={channel === entry.id}
                  onClick={() => setChannel(entry.id)}
                >
                  {t(entry.title, entry.english)}
                </button>
              ))}
            </div>
          ) : null}
        </>
      ) : null}

      {message ? <div className="notice notice--success">{t(message)}</div> : null}
      {error ? (
        <ErrorState
          message={error.message}
          onRetry={error.checkProxy ? () => void refresh() : () => void loadCandidates()}
          action={error.checkProxy ? <DownloadProxySettingsLink /> : undefined}
        />
      ) : null}
      {source && loading ? <LoadingState label={t('正在读取已缓存的来源目录')} /> : null}
      {source && !loading && !error && !filtered.length ? (
        <EmptyState
          icon={Waves}
          title={candidates.length ? t('没有符合筛选条件的材料') : t('这个来源还没有候选材料')}
          description={
            candidates.length
              ? t('试试更短的关键词。')
              : t(
                  '刷新目录后会读取来源页面并缓存可用条目。来源暂不可用时，也可以导入链接或本地材料。',
                )
          }
          action={
            !candidates.length ? (
              <button
                type="button"
                className="button button--outline"
                onClick={() => void refresh()}
                disabled={refreshing}
              >
                <RefreshCw size={15} />
                {t('刷新 {0} 目录', 'Refresh {0}', [t(source.title, sourceEnglish[source.title])])}
              </button>
            ) : undefined
          }
        />
      ) : null}
      {source && !loading && filtered.length ? (
        <div className="candidate-list">
          {filtered.map((item) => (
            <article className="candidate-row" key={item.id}>
              <div className="candidate-main">
                <div className="candidate-title-row">
                  <h3>{item.title}</h3>
                  {typeof item.metadata?.style === 'string' &&
                  listeningStyles[item.metadata.style] ? (
                    <span className="tag">{t(...listeningStyles[item.metadata.style])}</span>
                  ) : item.difficulty ? (
                    <span className="tag">{item.difficulty}</span>
                  ) : null}
                </div>
                {item.summary || item.description || item.topic ? (
                  <p>{item.summary || item.description || item.topic}</p>
                ) : null}
                <div className="candidate-meta">
                  <span>
                    <Headphones size={14} />
                    {item.durationMs ? formatDuration(item.durationMs) : t('时长待读取')}
                  </span>
                  <span className="candidate-transcript candidate-transcript--yes">
                    {t('来源配套文字 · 导入后校对')}
                  </span>
                  {item.sourceUrl || item.url ? (
                    <PlatformExternalLink href={item.sourceUrl || item.url}>
                      {t('来源页面')}
                      <ExternalLink size={13} />
                    </PlatformExternalLink>
                  ) : null}
                </div>
              </div>
              <div className="candidate-actions">
                {item.audioUrl ? (
                  <PlatformExternalLink
                    className="icon-button candidate-listen"
                    href={item.audioUrl}
                    data-tooltip={t('试听来源音频')}
                    aria-label={t('试听来源音频')}
                  >
                    <Headphones size={16} />
                  </PlatformExternalLink>
                ) : null}
                <button
                  type="button"
                  className="button button--outline button--small"
                  onClick={() => void importItem(item.id)}
                  disabled={!!importingId}
                >
                  {importingId === item.id ? (
                    <LoaderCircle className="spin" size={15} />
                  ) : (
                    <ArrowDownToLine size={15} />
                  )}
                  {t('加入材料库')}
                </button>
              </div>
            </article>
          ))}
        </div>
      ) : null}
      <p className="curated-sources-panel__note">
        {t('原文与录音须来自同一条来源内容。导入后仍可在材料编辑器中校对版本和时间位置。')}
      </p>
    </div>
  );
}
