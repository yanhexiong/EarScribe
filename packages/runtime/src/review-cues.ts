import { buildReviewCues, resolveReviewAlignment } from '@listening/materials';
import type { Runtime } from './runtime.js';
import { readMaterialProcessingOptionsForRevisions } from './material-processing-options.js';
import { runtimeRecordDecoders } from './record-codecs/index.js';

/** The queue is selected in SQL first; all playback evidence is loaded once for that batch. */
export function dueReviewsWithCues(runtime: Runtime, limit: number, cardIds?: string[]) {
  return runtime.store.readTransaction(() => {
    const items = runtime.app.getDueReviews(limit, cardIds);
    const state = runtime.store.read({
      aggregate: 'reviewBatch',
      learnerId: 'local',
      cardIds: items.map((item) => item.card.id),
    });
    const learningItems = new Map(state.learningItems.map((item) => [item.id, item]));
    const versions = new Map(state.exerciseVersions.map((version) => [version.id, version]));
    const exercises = new Map(state.exercises.map((exercise) => [exercise.id, exercise]));
    const materials = new Map(state.materials.map((material) => [material.id, material]));
    const segments = new Map(state.segments.map((segment) => [segment.id, segment]));
    const blanks = new Map(state.blanks.map((blank) => [blank.id, blank]));
    const revisionIds = [
      ...new Set(
        items.flatMap((item) => {
          const segment = segments.get(item.segment.id);
          return segment ? [segment.revisionId] : [];
        }),
      ),
    ];
    const evidence = runtime.store.read({ aggregate: 'revisions', ids: revisionIds });
    const options = readMaterialProcessingOptionsForRevisions(runtime, revisionIds);
    const alignments = new Map(
      evidence.materialRevisions
        .map((revision) => revision.id)
        .map((id) => [id, runtime.store.get('alignments', id, runtimeRecordDecoders.alignments)]),
    );
    return items.map((item) => {
      const learningItem = learningItems.get(item.learningItemId);
      const version = learningItem ? versions.get(learningItem.exerciseVersionId) : undefined;
      const exercise = version ? exercises.get(version.exerciseId) : undefined;
      const segment = segments.get(item.segment.id);
      const blank = blanks.get(item.targetBlank.id);
      const resolvedAlignment = segment
        ? resolveReviewAlignment({
            segment,
            revisions: evidence.materialRevisions,
            segments: evidence.segments,
            alignmentForRevision: (id) => alignments.get(id),
          })
        : { words: [], expired: false };
      return {
        ...item,
        cues:
          segment && blank
            ? buildReviewCues({
                segment,
                blank,
                words: resolvedAlignment.words,
                segmentation: options.get(segment.revisionId),
              }).map((cue) =>
                resolvedAlignment.expired ? { ...cue, alignmentExpired: true } : cue,
              )
            : [],
        materialId: exercise?.materialId,
        mediaId: exercise ? materials.get(exercise.materialId)?.mediaId : undefined,
      };
    });
  });
}
