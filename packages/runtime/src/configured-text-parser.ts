import type { TextProcessingConfig } from '@listening/contracts';
import { processTextDocument, type TextParserPort } from '@listening/materials';
import { readTextProcessingConfig } from './text-processing-config.js';
import type { Runtime } from './runtime.js';

/** All ingestion formats share cleanup; finer audio boundaries are applied after alignment. */
export function configuredTextParser(
  runtime: Runtime,
  parser: TextParserPort,
  snapshot?: TextProcessingConfig,
): TextParserPort {
  return {
    parse: async (input) =>
      processTextDocument(
        await parser.parse(input),
        snapshot ?? readTextProcessingConfig(runtime),
        { split: false },
      ),
  };
}
