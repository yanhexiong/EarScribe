import type { Blank, Segment, ShelfEntryView, ShelfExportPlanPart } from '@listening/contracts';

export interface ExportSentence {
  segment: Segment;
  mediaId: string;
  entryId: string;
  sectionPath?: string[];
  unitTitle: string;
  translation: string | null;
  blanks: Blank[];
  mode: 'cloze' | 'sentence';
}

export interface ExportPart extends ShelfExportPlanPart {
  sentences: ExportSentence[];
}

export interface ExportGroup {
  key: string;
  title: string;
  path: string[];
  mode: 'cloze' | 'sentence';
  sentences: ExportSentence[];
}

export interface SelectedShelfEntry {
  entry: ShelfEntryView;
  path: ShelfEntryView[];
}

export interface ShelfExportSelection {
  selected: SelectedShelfEntry[];
  byId: Map<string, ShelfEntryView>;
  rootDepth: number;
}

export interface ShelfExportGrouping {
  groups: ExportGroup[];
  skipped: Array<{ entryId: string; title: string; reason: string }>;
}
