export type IeltsListeningStyle =
  'social_conversation' | 'social_monologue' | 'academic_conversation' | 'academic_monologue';

export type ExamPackTrack =
  | { exam: 'ielts'; book: number; test: number; part: number; style: IeltsListeningStyle }
  | { exam: 'toefl'; tpo: number; style: 'conversation' | 'lecture'; track: number };

export const ieltsListeningStyles = [
  'social_conversation',
  'social_monologue',
  'academic_conversation',
  'academic_monologue',
] as const;

const ieltsName =
  /(?:^|[^a-z0-9])(?:cambridge[\s._-]*(?:ielts)?|ielts|cam|c)[\s._-]*0?(\d{1,2})(?!\d|\s*[-–—]\s*\d)/gi;
const testName = /(?:^|[^a-z0-9])(?:test|t)[\s._-]*0?([1-4])(?!\d)/gi;
const partName = /(?:^|[^a-z0-9])(?:section|part|s|p)[\s._-]*0?([1-4])(?!\d)/gi;
const tpoName = /(?:^|[^a-z0-9])tpo[\s._-]*0?(\d{1,2})(?!\d|\s*[-–—]\s*\d)/gi;
const toeflTrackName =
  /(?:^|[^a-z0-9])(conversation|conv|lecture|lec)(?:[\s._-]*0?([1-9]\d?))?(?![a-z0-9])/gi;

function uniqueMatch(value: string, pattern: RegExp, group = 1): string | null {
  const matches = new Set(Array.from(value.matchAll(pattern), (match) => match[group]));
  return matches.size === 1 ? matches.values().next().value! : null;
}

export function detectExamPackTrack(input: string): ExamPackTrack | null {
  let path = input;
  if (/^https?:\/\//i.test(path)) {
    try {
      path = decodeURIComponent(new URL(path).pathname);
    } catch {
      return null;
    }
  }
  const name = path.normalize('NFKC').toLowerCase();
  const normalized = name
    .replace(/\b((?:c|cam)\d{1,2})(t[1-4])([sp][1-4])\b/g, '$1 $2 $3')
    .replace(/\b(tpo\d{1,2})(conversation|conv|lecture|lec)/g, '$1 $2');
  const book = Number(uniqueMatch(normalized, ieltsName));
  const tpo = Number(uniqueMatch(normalized, tpoName));
  if (book && tpo) return null;
  if (book >= 4 && book <= 19) {
    const test = Number(uniqueMatch(normalized, testName));
    const part = Number(uniqueMatch(normalized, partName));
    const style = ieltsListeningStyles[part - 1];
    if (test && style) return { exam: 'ielts', book, test, part, style };
  }
  if (tpo >= 1 && tpo <= 75) {
    const matches = [...normalized.matchAll(toeflTrackName)];
    const styles = new Set(
      matches.map((match) =>
        match[1].startsWith('conv') ? ('conversation' as const) : ('lecture' as const),
      ),
    );
    const indices = new Set(matches.flatMap((match) => (match[2] ? [Number(match[2])] : [])));
    const style = styles.values().next().value;
    if (styles.size === 1 && indices.size <= 1 && style)
      return { exam: 'toefl', tpo, style, track: indices.values().next().value ?? 1 };
  }
  return null;
}

export function examPackGroup(track: ExamPackTrack) {
  return track.exam === 'ielts'
    ? {
        id: `cambridge-ielts-${track.book}-test-${track.test}`,
        title: `Cambridge IELTS ${track.book} · Test ${track.test}`,
      }
    : { id: `toefl-tpo-${track.tpo}`, title: `TOEFL TPO ${track.tpo}` };
}

export function examPackChannel(path: string | undefined): 'cambridge' | 'toefl' | null {
  const exam = path ? detectExamPackTrack(path)?.exam : undefined;
  return exam === 'ielts' ? 'cambridge' : (exam ?? null);
}

export function examPackTrackId(track: ExamPackTrack): string {
  return track.exam === 'ielts' ? `part-${track.part}` : `${track.style}-${track.track}`;
}

export function examPackTrackTitle(track: ExamPackTrack): string {
  return track.exam === 'ielts'
    ? `Part ${track.part}`
    : `${track.style === 'conversation' ? 'Conversation' : 'Lecture'} ${track.track}`;
}

export function examPackSections(track: ExamPackTrack): string[] {
  return track.exam === 'ielts'
    ? [`Cambridge IELTS ${track.book}`, `Test ${track.test}`]
    : [`TOEFL TPO ${track.tpo}`, track.style === 'conversation' ? 'Conversation' : 'Lecture'];
}

export function resolveExamPackTrack(
  ...names: (string | null | undefined)[]
): ExamPackTrack | null {
  const tracks = new Map<string, ExamPackTrack>();
  for (const name of names) {
    const track = name ? detectExamPackTrack(name) : null;
    if (track) tracks.set(examPackGroup(track).id + ':' + examPackTrackId(track), track);
  }
  return tracks.size === 1 ? tracks.values().next().value! : null;
}
export function groupExamPackFiles<T>(files: readonly T[], getName: (file: T) => string) {
  const groups = new Map<
    string,
    {
      id: string;
      title: string;
      tracks: Map<string, { metadata: ExamPackTrack; files: T[] }>;
    }
  >();
  const unmatched: T[] = [];
  for (const file of files) {
    const metadata = detectExamPackTrack(getName(file));
    if (!metadata) {
      unmatched.push(file);
      continue;
    }
    const groupIdentity = examPackGroup(metadata);
    const group = groups.get(groupIdentity.id) ?? { ...groupIdentity, tracks: new Map() };
    groups.set(group.id, group);
    const id = examPackTrackId(metadata);
    const track = group.tracks.get(id) ?? { metadata, files: [] };
    group.tracks.set(id, track);
    track.files.push(file);
  }
  return {
    groups: [...groups.values()]
      .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))
      .map((group) => ({
        ...group,
        tracks: [...group.tracks]
          .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
          .map(([id, track]) => ({ id, ...track })),
      })),
    unmatched,
  };
}
