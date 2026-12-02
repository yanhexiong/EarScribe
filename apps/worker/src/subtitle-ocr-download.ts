import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { managedComponentPath } from '@listening/runtime';
import { downloadComponentAsset } from './ffmpeg-download.js';
import type { JobContext } from './job-context.js';

const modelRoot = 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.4.0/onnx/';

// RapidOCR 3.4.1 names these four assets in default_models.yaml.
export const subtitleOcrModelAssets = [
  {
    filename: 'ch_PP-OCRv4_det_infer.onnx',
    folder: 'PP-OCRv4/det',
    bytes: 4745517,
    sha256: 'd2a7720d45a54257208b1e13e36a8479894cb74155a5efe29462512d42f49da9',
  },
  {
    filename: 'ch_PP-OCRv4_rec_infer.onnx',
    folder: 'PP-OCRv4/rec',
    bytes: 10857958,
    sha256: '48fc40f24f6d2a207a2b1091d3437eb3cc3eb6b676dc3ef9c37384005483683b',
  },
  {
    filename: 'ch_ppocr_mobile_v2.0_cls_infer.onnx',
    folder: 'PP-OCRv4/cls',
    bytes: 585532,
    sha256: 'e47acedf663230f8863ff1ab0e64dd2d82b838fceb5957146dab185a89d6215c',
  },
  {
    filename: 'en_PP-OCRv5_rec_mobile_infer.onnx',
    folder: 'PP-OCRv5/rec',
    bytes: 7872351,
    sha256: 'c3461add59bb4323ecba96a492ab75e06dda42467c9e3d0c18db5d1d21924be8',
  },
].map((asset) => ({
  ...asset,
  url: new URL(`${asset.folder}/${asset.filename}`, modelRoot),
}));

export async function prefetchSubtitleOcrModels(
  dataDir: string,
  directory: string,
  request: typeof fetch,
  signal: AbortSignal,
  progress: JobContext['progress'],
) {
  const totalUnits = subtitleOcrModelAssets.reduce((sum, asset) => sum + asset.bytes, 0);
  let completedUnits = 0;
  for (const asset of subtitleOcrModelAssets) {
    signal.throwIfAborted();
    const destination = await managedComponentPath(dataDir, join(directory, asset.filename));
    if (!(await modelMatches(destination, asset, signal))) {
      const marker = await managedComponentPath(dataDir, join(directory, '.ready'));
      await rm(marker, { force: true });
      const part = await managedComponentPath(dataDir, destination + '.part');
      await downloadComponentAsset({
        url: asset.url,
        part,
        bytes: asset.bytes,
        maxBytes: asset.bytes,
        sha256: asset.sha256,
        source: asset.filename,
        assetLabel: 'RapidOCR',
        request,
        signal,
        progress: (_key, _label, patch) =>
          progress('subtitle-models', '下载并校验字幕 OCR 模型', {
            ...patch,
            completedUnits: completedUnits + (patch?.completedUnits ?? 0),
            totalUnits,
          }),
      });
      signal.throwIfAborted();
      await rename(part, destination);
    }
    completedUnits += asset.bytes;
    progress('subtitle-models', '下载并校验字幕 OCR 模型', {
      detail: asset.filename,
      completedUnits,
      totalUnits,
      unit: 'bytes',
    });
  }
}

async function modelMatches(
  destination: string,
  asset: { bytes: number; sha256: string },
  signal: AbortSignal,
) {
  try {
    const file = await stat(destination);
    if (!file.isFile() || file.size !== asset.bytes) return false;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(destination, { signal })) hash.update(chunk);
    return hash.digest('hex') === asset.sha256;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
