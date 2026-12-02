import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { extensionsDirectory } from '@listening/platform';
import type {
  AcceleratedSpeechFormat,
  AcceleratedSpeechModelView,
  LocalSpeechModelId,
} from '@listening/contracts';
import { activeLocalModelDownloads } from './local-model-jobs.js';
import { installedRuntimePath } from './inference-runtimes.js';
import type { Runtime } from './runtime.js';

interface ModelSpec {
  format: AcceleratedSpeechFormat;
  modelId: LocalSpeechModelId;
  repo: string;
  revision: string;
  files: readonly (readonly [name: string, size: number, sha256: string])[];
}
const catalog: ModelSpec[] = [
  {
    format: 'openvino-ir',
    modelId: 'small.en',
    repo: 'OpenVINO/whisper-small.en-int8-ov',
    revision: 'cc80452e452a46978219a7069ed96a6e47cabe44',
    files: [
      ['config.json', 1277, '99bab42bf2040dc12c4f905fa98d8891ad783db26e7b2221a8fcc730c5fe5c90'],
      [
        'generation_config.json',
        1926,
        '18ac89af389de6a5d999b412bcd25dbae257a896269fbd27053800a507f1ec5b',
      ],
      [
        'openvino_decoder_model.bin',
        154571184,
        'd7746da91edc40f2762dbe8c7c47ebfd4bdd7adf54b238efe12396cf79f7c944',
      ],
      [
        'openvino_decoder_model.xml',
        1092851,
        '3fd6724d9d5bfe28370d1f0aa3e62ceb9db4016777daffa0aade87988a861da4',
      ],
      [
        'openvino_detokenizer.bin',
        749930,
        '7045e2ab69c216fa4ef1d129fcce4d36bcf5583f01b823279278b52626238e0c',
      ],
      [
        'openvino_detokenizer.xml',
        9699,
        '6b6e686c29b3b0475c6f3a4e8bc9e64356da058a1d00d86788790ff3ae7ed36c',
      ],
      [
        'openvino_encoder_model.bin',
        92204656,
        '32461654628c8a3c2a6279234cedb436844d130e4d9ce062e28b6cc2e432ec07',
      ],
      [
        'openvino_encoder_model.xml',
        574964,
        '778225a033690a0661cfdfd79352c569e34943754ef394234df8ffb507049430',
      ],
      [
        'openvino_tokenizer.bin',
        1926439,
        '8c9def49b61ff1cdd929b1c4b035e6714f69157587ada9cbb61cb15d6248ea2b',
      ],
      [
        'openvino_tokenizer.xml',
        27011,
        'c7528b7f29f3c425c9b3a8d75a617766d1acfe66e67472fddfdad8cb8702a55b',
      ],
      [
        'preprocessor_config.json',
        356,
        '994838f1fa6462c8b9b3c90edada831f11f3dd8b4664634e18f4694d005c9dbf',
      ],
    ],
  },
  {
    format: 'openvino-ir',
    modelId: 'large-v3-turbo',
    repo: 'OpenVINO/whisper-large-v3-turbo-int8-ov',
    revision: 'b568445dd5dc8c695bde596f8acbb4694fd6ba64',
    files: [
      ['config.json', 1192, 'bfd92c097547ab12cb42abae8008be5a59a91fdc5ab39acce24489eb8a3e8a86'],
      [
        'generation_config.json',
        3767,
        '4617fcca458af3b91a103143aaac919c1ab6680b552d7abd10811b7248bd77b4',
      ],
      [
        'openvino_decoder_model.bin',
        172534710,
        'c064991cbafc4381567d29972b7013dc24026de9c326d03eb1e6e4fc44aa959f',
      ],
      [
        'openvino_decoder_model.xml',
        391642,
        'aeb09fafbf1c0cbf84baf30f46763436005822faf3b365359b8de0aa04f03047',
      ],
      [
        'openvino_detokenizer.bin',
        736198,
        'f2b3c47825a1089525ff65c0c8e49271e1dee69a401a04fc827ac2de5b7766e4',
      ],
      [
        'openvino_detokenizer.xml',
        9779,
        '6e106a14f14b0771b46b7948a99b1d819ff93b2455b7da8f47761ab9dba9dc56',
      ],
      [
        'openvino_encoder_model.bin',
        645332592,
        '0590a8f35f96d57801c55990028d917821ac721026e34b7f3f59d7561fc908e6',
      ],
      [
        'openvino_encoder_model.xml',
        1518660,
        '60713d4ed3a8ac8ee020e11c4737ec276d14cabc6a082537bddf2c00ba6ce070',
      ],
      [
        'openvino_tokenizer.bin',
        1898973,
        'adfa3d9a2920d0f314121270a960ab331ec0f05838544bb8ecaaa422282a6fd4',
      ],
      [
        'openvino_tokenizer.xml',
        27091,
        'cba304e7bad54773b9d2cbccfbc8501117ecf2e3c0f4f5331742a0a3c9feed93',
      ],
      [
        'preprocessor_config.json',
        357,
        '654cf18d3e163b948ceaf9766da56ce0b52de265d58673cf61c9376f126bd499',
      ],
    ],
  },
  {
    format: 'ggml-vulkan',
    modelId: 'small.en',
    repo: 'ggerganov/whisper.cpp',
    revision: '5359861c739e955e79d9a303bcbc70fb988958b1',
    files: [
      [
        'ggml-small.en-q5_1.bin',
        190098681,
        'bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30',
      ],
    ],
  },
  {
    format: 'ggml-vulkan',
    modelId: 'large-v3-turbo',
    repo: 'ggerganov/whisper.cpp',
    revision: '5359861c739e955e79d9a303bcbc70fb988958b1',
    files: [
      [
        'ggml-large-v3-turbo-q5_0.bin',
        574041195,
        '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
      ],
    ],
  },
];

export function acceleratedSpeechModelSpec(
  model: LocalSpeechModelId,
  format: AcceleratedSpeechFormat,
) {
  return catalog.find((entry) => entry.format === format && entry.modelId === model)!;
}

export function acceleratedSpeechModelFolder(
  model: LocalSpeechModelId,
  format: AcceleratedSpeechFormat,
) {
  return join(extensionsDirectory(), 'models', format, model);
}

export function acceleratedSpeechModelStamp(spec: ModelSpec) {
  const folder = acceleratedSpeechModelFolder(spec.modelId, spec.format);
  const files = spec.files.map(([name, bytes]) => {
    const stamp = statSync(join(folder, name));
    if (!stamp.isFile() || stamp.size !== bytes)
      throw new Error('Accelerated speech model size differs from its manifest.');
    return [name, bytes, stamp.mtimeMs];
  });
  return JSON.stringify({ revision: spec.revision, files });
}

export function installedAcceleratedSpeechModel(
  model: LocalSpeechModelId,
  format: AcceleratedSpeechFormat,
) {
  const spec = acceleratedSpeechModelSpec(model, format);
  const folder = acceleratedSpeechModelFolder(model, format);
  try {
    if (readFileSync(join(folder, '.ready.json'), 'utf8') !== acceleratedSpeechModelStamp(spec))
      return undefined;
    return format === 'ggml-vulkan' ? join(folder, spec.files[0]![0]) : folder;
  } catch {
    return undefined;
  }
}

export function acceleratedSpeechModelAvailable(model: LocalSpeechModelId) {
  return (
    (installedRuntimePath('openvino') && installedAcceleratedSpeechModel(model, 'openvino-ir')) ||
    (installedRuntimePath('directml') && installedAcceleratedSpeechModel(model, 'ggml-vulkan'))
  );
}

export function acceleratedSpeechViews(runtime: Runtime): AcceleratedSpeechModelView[] {
  const jobs = activeLocalModelDownloads(runtime);
  return catalog.map(({ modelId, format, files }) => ({
    modelId,
    format,
    sizeBytes: files.reduce((total, file) => total + file[1], 0),
    ready: Boolean(installedAcceleratedSpeechModel(modelId, format)),
    jobId: jobs.find((job) => job.modelId === modelId && job.format === format)?.id ?? null,
  }));
}
