import { expect, it } from 'vitest';
import {
  detectExamPackTrack,
  examPackSections,
  groupExamPackFiles,
  resolveExamPackTrack,
} from './exam-packs.js';

it('recognizes Cambridge IELTS sections from nested folder and compact track names', () => {
  const track = { exam: 'ielts', book: 19, test: 4, part: 2, style: 'social_monologue' };
  expect(
    detectExamPackTrack('Cambridge IELTS 4–19/Cambridge IELTS 19/Test 4/Section 2/audio.mp3'),
  ).toEqual(track);
  expect(detectExamPackTrack('C19T4P2.txt')).toEqual(track);
  expect(detectExamPackTrack('Cam19/Test 4/Part 2.srt')).toEqual(track);
  expect(detectExamPackTrack('Cam19T4S2.mp3')).toEqual(track);
  expect(
    detectExamPackTrack('https://example.test/Cambridge%20IELTS%2019/Test%204/Part%202.mp3'),
  ).toEqual(track);
  expect(detectExamPackTrack('Cambridge IELTS 20/Test 4/Part 2.mp3')).toBeNull();
  expect(detectExamPackTrack('Cambridge IELTS 19/Test 5/Part 2.mp3')).toBeNull();
  expect(detectExamPackTrack('Cambridge IELTS 19/Test 4/Part 5.mp3')).toBeNull();
});

it('recognizes TOEFL conversations and lectures and rejects conflicts', () => {
  expect(detectExamPackTrack('TOEFL TPO 1–75/TPO 75/Listening/Lecture 3/Lecture.mp3')).toEqual({
    exam: 'toefl',
    tpo: 75,
    style: 'lecture',
    track: 3,
  });
  expect(detectExamPackTrack('TPO1Conversation.mp3')).toEqual({
    exam: 'toefl',
    tpo: 1,
    style: 'conversation',
    track: 1,
  });
  expect(detectExamPackTrack('TPO 76/Lecture 2.mp3')).toBeNull();
  expect(detectExamPackTrack('TPO 75/Lecture 2/Lecture 3.mp3')).toBeNull();
  expect(resolveExamPackTrack('TPO 75 Lecture 2.mp3', 'TPO 75 Lecture 3.srt')).toBeNull();
});

it('pairs original files by track and sorts groups without inventing matches', () => {
  const files = [
    'TPO12/Lecture2.mp3',
    'C04T1S4.mp3',
    'TPO2/Conversation 1.txt',
    'unrelated.mp3',
    'C04T1P4.srt',
  ];
  const plan = groupExamPackFiles(files, (path) => path);
  expect(plan.groups.map((group) => group.id)).toEqual([
    'cambridge-ielts-4-test-1',
    'toefl-tpo-2',
    'toefl-tpo-12',
  ]);
  expect(plan.groups[0].tracks[0].files).toEqual([files[1], files[4]]);
  expect(examPackSections(plan.groups[0].tracks[0].metadata)).toEqual([
    'Cambridge IELTS 4',
    'Test 1',
  ]);
  expect(plan.unmatched).toEqual(['unrelated.mp3']);
});
