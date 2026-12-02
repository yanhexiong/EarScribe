import type { LocalSpeechModelId } from '@listening/contracts';
import { DomainError } from '@listening/domain';

export interface LocalSpeechModelSpec {
  id: LocalSpeechModelId;
  repository: string;
  revision: string;
  baselineRtf: number;
  files: readonly { name: string; size: number; sha256: string }[];
}

/** Pinned upstream revisions and independently verified SHA256; never accept mutable weights. */
export const LOCAL_SPEECH_MODELS = [
  {
    id: 'small.en',
    repository: 'Systran/faster-whisper-small.en',
    revision: 'd1d751a5f8271d482d14ca55d9e2deeebbae577f',
    baselineRtf: 0.19,
    files: [
      {
        name: 'config.json',
        size: 2657,
        sha256: '666a9605530ac1f61fa8177f3702b4dacec9966749e42610839fcc32661d5fae',
      },
      {
        name: 'model.bin',
        size: 483545366,
        sha256: '62b2a45b05ee59acb4a5341b33ee35e041395d378d418a18acfe4c9e768ee37a',
      },
      {
        name: 'tokenizer.json',
        size: 2128466,
        sha256: '929c5252409436dce1b38a75d1abbcb5e132d170d8e324e4e04ed915fa2d22df',
      },
      {
        name: 'vocabulary.txt',
        size: 422309,
        sha256: 'ff77588746d3a2595d32ab5b69ffd7b95ce2441ac57533cb66fc3eb575a115cf',
      },
      {
        name: 'README.md',
        size: 1330,
        sha256: 'c87ff776137c2ecb30ee3b324b4cf5f38abf9423464613641ee45430bf580851',
      },
    ],
  },
  {
    id: 'large-v3-turbo',
    repository: 'h2oai/faster-whisper-large-v3-turbo',
    revision: '0d50161d23807098c6b7ed53bbb70c7ce02702b9',
    baselineRtf: 0.31,
    files: [
      {
        name: 'config.json',
        size: 2263,
        sha256: 'b0253ea6c0d3bea6b1e19e91a02acfd3b53f4467362efcb5a3e6b16c9b3a9b7e',
      },
      {
        name: 'model.bin',
        size: 1617884929,
        sha256: 'e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da',
      },
      {
        name: 'preprocessor_config.json',
        size: 340,
        sha256: '7ccc62c6f2765af1f3b46c00c9b5894426835a05021c8b9c01eecb6dfb542711',
      },
      {
        name: 'tokenizer.json',
        size: 2710337,
        sha256: '297b13372ac43916285644fb9687add3cc62ee2a1adb60da3dc25cc94c1871fd',
      },
      {
        name: 'vocabulary.json',
        size: 1068114,
        sha256: 'c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1',
      },
      {
        name: 'README.md',
        size: 1438,
        sha256: 'b7141e02aeda7a3c7211dc8bda4cafcef17b4f33212e8292c362927890554616',
      },
    ],
  },
] satisfies readonly LocalSpeechModelSpec[];

export function localSpeechModelSpec(id: string): LocalSpeechModelSpec {
  const model = LOCAL_SPEECH_MODELS.find((model) => model.id === id);
  if (!model) throw new DomainError('validation_error', '不支持的本地语音模型');
  return model;
}
