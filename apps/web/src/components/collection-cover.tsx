import { AudioLines, BookOpen, GraduationCap, Layers3, LibraryBig, Video } from 'lucide-react';
import type { CollectionCategory, CollectionCover as Cover } from '@listening/contracts';
import { useApi } from '../api/context';
import { useCopy } from '../i18n/context';
import './collection-cover.css';

export const collectionCategories = {
  corpus: { zh: '语料库 / 专项语料', en: 'Corpus & Drills', icon: LibraryBig },
  creator_video: { zh: '视频博主 / 频道', en: 'Creator Videos', icon: Video },
  book: { zh: '书籍与有声书', en: 'Books & Audiobooks', icon: BookOpen },
  exam_course: { zh: '考试与教材', en: 'Exams & Courses', icon: GraduationCap },
  podcast: { zh: '播客与节目', en: 'Podcasts & Shows', icon: AudioLines },
  custom: { zh: '其他合集', en: 'Other Collections', icon: Layers3 },
} satisfies Record<CollectionCategory, { zh: string; en: string; icon: typeof Layers3 }>;

export function CollectionCategoryLabel({
  category,
  icon = false,
}: {
  category: CollectionCategory;
  icon?: boolean;
}) {
  const t = useCopy();
  const { zh, en, icon: Icon } = collectionCategories[category];
  return (
    <>
      {icon ? <Icon size={15} aria-hidden="true" /> : null}
      {t(zh, en)}
    </>
  );
}

export function CollectionCover({
  title,
  category,
  cover,
  previewUrl,
}: {
  title: string;
  category: CollectionCategory;
  cover?: Cover;
  previewUrl?: string;
}) {
  const api = useApi();
  const t = useCopy();
  const image = previewUrl || (cover?.mode === 'custom' ? api.getMediaUrl(cover.mediaId) : null);
  if (image) return <img className="collection-cover" src={image} alt="" />;
  const label = title.trim() || t('合集名称', 'Collection title');
  const slug = Array.from(label).reduce(
    (hash, character) => (Math.imul(hash, 31) + character.codePointAt(0)!) >>> 0,
    0,
  );
  const selection = cover?.mode === 'generated' ? cover.style : 'auto';
  const pattern =
    selection === 'auto' ? (['lines', 'blocks', 'type'] as const)[slug % 3] : selection;
  return (
    <svg
      className="collection-cover"
      data-category={category}
      data-style={pattern}
      viewBox="0 0 200 256"
      aria-hidden="true"
    >
      <rect className="collection-cover__background" width="200" height="256" />
      <rect className="collection-cover__spine" width="8" height="256" />
      {pattern === 'lines' ? (
        <path
          className="collection-cover__pattern"
          d="M81 255l119-119M99 255l101-101M117 255l83-83M135 255l65-65M153 255l47-47"
        />
      ) : null}
      {pattern === 'blocks' ? (
        <path
          className="collection-cover__blocks"
          d="M106 179H200V256H106ZM146 141H200V178H146ZM66 219H105V256H66Z"
        />
      ) : null}
      {pattern === 'type' ? (
        <path className="collection-cover__pattern" d="M23 211H178M23 225H148M23 239H116" />
      ) : null}
      <foreignObject x="23" y="23" width="154" height="154">
        <div className="collection-cover__copy">
          <span>
            <CollectionCategoryLabel category={category} />
          </span>
          <strong>{label}</strong>
        </div>
      </foreignObject>
    </svg>
  );
}
