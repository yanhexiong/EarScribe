import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  defaultModelSettings,
  featureModelStatus,
  getModelSettingsView,
  ModelFeatureAssignmentError,
  parseModelSettingsValue,
  readModelSettings,
  resolveFeatureModel,
  saveModelSettings,
  validateModelFeatureAssignments,
} from './model-settings.js';
import { persistModelSettings, readModelSettingsFile } from './model-settings-persistence.js';

const directories: string[] = [];
const fakeKey = 'round37-test-only-secret-value';

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe('model settings migration and resolution', () => {
  it('reads a v2 settings file without TTS and normalizes off without inheriting text', () => {
    const dir = temporaryDirectory();
    const file = join(dir, 'secrets.json');
    const { tts: _tts, ...legacyFeatures } = defaultModelSettings().features;
    const old = { ...defaultModelSettings(), features: legacyFeatures };
    const bytes = JSON.stringify(old);
    writeFileSync(file, bytes);
    expect(readModelSettings(dir).features.tts).toBeNull();
    expect(readFileSync(file, 'utf8')).toBe(bytes);
    expect(featureModelStatus(dir, 'tts')).toMatchObject({
      configured: false,
      inherited: false,
      off: false,
    });
    expect(
      parseModelSettingsValue({ ...old, features: { ...legacyFeatures, tts: 'off' } }).features.tts,
    ).toBeNull();
  });

  it('resolves each model transport and Chat output override under one shared account', () => {
    const directory = temporaryDirectory();
    const settings = defaultModelSettings();
    const baseURL = 'http://127.0.0.1:12030/v1';
    settings.providers.push({
      id: 'mixed',
      name: 'Mixed gateway',
      protocol: 'openai-responses',
      structuredOutput: 'json_object',
      baseURL,
      apiKey: fakeKey,
      models: [
        { id: 'chat', protocol: 'openai-chat', structuredOutput: 'prompt', capabilities: ['text'] },
        { id: 'vision', protocol: 'openai-chat', capabilities: ['text', 'vision'] },
        { id: 'speech', protocol: 'openai-audio', capabilities: ['speech'] },
        { id: 'tts', protocol: 'openai-speech', capabilities: ['tts'], voice: 'coral' },
        { id: 'responses', capabilities: ['text'] },
      ],
    });
    const select = (model: string) => ({ providerId: 'mixed', model });
    settings.features.defaultText = select('chat');
    settings.features.subtitleVision = select('vision');
    settings.features.speech = select('speech');
    settings.features.tts = select('tts');
    settings.features.summary = select('responses');
    saveModelSettings(directory, settings);
    expect(readModelSettings(directory)).toEqual(settings);

    const text = resolveFeatureModel(directory, 'translation');
    const vision = resolveFeatureModel(directory, 'subtitleVision');
    const speech = resolveFeatureModel(directory, 'speech');
    const summary = resolveFeatureModel(directory, 'summary');
    expect(resolveFeatureModel(directory, 'tts')).toMatchObject({
      kind: 'tts',
      protocol: 'openai-speech',
      model: 'tts',
      voice: 'coral',
      ttsProvider: { kind: 'tts' },
    });
    expect(text).toMatchObject({
      kind: 'text',
      protocol: 'openai-chat',
      model: 'chat',
      structuredOutput: 'prompt',
      providerConfig: {
        baseUrl: baseURL,
        apiKey: fakeKey,
        protocol: 'openai-chat',
        structuredOutput: 'prompt',
      },
      legacyConfig: {
        baseURL,
        apiKey: fakeKey,
        protocol: 'openai-chat',
        structuredOutput: 'prompt',
      },
    });
    expect(vision.providerConfig).toMatchObject({
      protocol: 'openai-chat',
      model: 'vision',
      structuredOutput: 'json_object',
    });
    expect(speech).toMatchObject({
      kind: 'speech',
      protocol: 'openai-audio',
      model: 'speech',
      structuredOutput: null,
      legacyConfig: { baseURL, apiKey: fakeKey, protocol: 'openai-audio' },
    });
    expect(speech.legacyConfig).not.toHaveProperty('structuredOutput');
    expect(summary.providerConfig).toMatchObject({
      protocol: 'openai-responses',
      structuredOutput: 'json_schema',
    });
    expect(summary.legacyConfig).not.toHaveProperty('structuredOutput');
    expect(getModelSettingsView(directory).resolvedFeatures).toMatchObject({
      defaultText: { protocol: 'openai-chat', available: true },
      translation: { protocol: 'openai-chat', available: true, inherited: true },
      subtitleVision: { protocol: 'openai-chat', available: true },
      speech: { protocol: 'openai-audio', available: true },
      tts: { protocol: 'openai-speech', available: true, inherited: false },
      summary: { protocol: 'openai-responses', available: true },
    });
  });

  it('reads v1 and constructs providers without changing bytes or file metadata', () => {
    const directory = temporaryDirectory();
    const filename = join(directory, 'secrets.json');
    const bytes = Buffer.from(
      JSON.stringify({
        text: { baseURL: 'https://text.example/v1', model: 'text-model', apiKey: fakeKey },
        speech: {
          baseURL: 'https://speech.example/v1',
          model: 'speech-model',
          apiKey: fakeKey + '-speech',
        },
        ocr: {
          baseURL: 'https://mineru.example/api',
          model: 'ocr-model',
          apiKey: fakeKey + '-ocr',
        },
      }),
    );
    writeFileSync(filename, bytes, { mode: 0o600 });
    const before = statSync(filename);

    const migrated = readModelSettings(directory);
    const resolvedText = resolveFeatureModel(directory, 'translation');
    const resolvedSpeech = resolveFeatureModel(directory, 'speech');
    const view = getModelSettingsView(directory);
    const status = featureModelStatus(directory, 'subtitleVision');

    expect(migrated.documentParser).toMatchObject({
      baseURL: 'https://mineru.example/api',
      model: 'ocr-model',
      apiKey: fakeKey + '-ocr',
    });
    expect(migrated.providers.find((provider) => provider.id === 'legacy-text')).toMatchObject({
      baseURL: 'https://text.example/v1',
      apiKey: fakeKey,
      models: [{ id: 'text-model' }],
    });
    expect(migrated.providers.find((provider) => provider.id === 'legacy-speech')).toMatchObject({
      baseURL: 'https://speech.example/v1',
      apiKey: fakeKey + '-speech',
      models: [{ id: 'speech-model' }],
    });
    expect(migrated.features.translation).toBeNull();
    expect(migrated.features.cloze).toBeNull();
    expect(migrated.features.summary).toBeNull();
    expect(migrated.features.subtitleVision).toBeNull();
    expect(migrated.features.speech).toMatchObject({
      providerId: 'legacy-speech',
      model: 'speech-model',
    });
    for (const feature of [
      'defaultText',
      'translation',
      'cloze',
      'summary',
      'subtitleVision',
    ] as const) {
      const resolved = resolveFeatureModel(directory, feature);
      expect(resolved.kind).toBe('text');
      expect(resolved.providerConfig.baseUrl).toBe('https://text.example/v1');
      const status = featureModelStatus(directory, feature);
      expect(status.configured).toBe(true);
      if (feature !== 'defaultText') {
        expect(status.inherited).toBe(true);
        expect(status.reason).toBeNull();
      }
    }
    expect(
      migrated.providers.find((provider) => provider.id === 'legacy-text')?.models[0],
    ).toMatchObject({ capabilities: ['text', 'vision'] });
    expect(resolvedText.kind).toBe('text');
    expect(resolvedText.providerConfig.protocol).toBe('openai-chat');
    expect(resolvedSpeech.kind).toBe('speech');
    expect(resolvedSpeech.protocol).toBe('openai-audio');
    expect(status.configured).toBe(true);
    expect(JSON.stringify({ view, status })).not.toContain(fakeKey);
    const after = statSync(filename);
    expect(readFileSync(filename)).toEqual(bytes);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.ino).toBe(before.ino);
  });

  it('backs up exact v1 bytes on first v2 save and does not replace that backup later', () => {
    const directory = temporaryDirectory();
    const filename = join(directory, 'secrets.json');
    const bytes = Buffer.from(
      '{"text":{"baseURL":"https://text.example/v1","model":"m","apiKey":"fake-key"}}\n',
    );
    writeFileSync(filename, bytes, { mode: 0o600 });
    const settings = readModelSettings(directory);

    saveModelSettings(directory, settings);
    const backup = join(directory, 'secrets.v1.json');
    expect(readFileSync(backup)).toEqual(bytes);
    if (process.platform !== 'win32') expect(statSync(backup).mode & 0o777).toBe(0o600);
    const firstV2 = readFileSync(filename);
    saveModelSettings(directory, {
      ...settings,
      documentParser: { ...settings.documentParser, model: 'updated' },
    });
    expect(readFileSync(backup)).toEqual(bytes);
    expect(readFileSync(filename)).not.toEqual(firstV2);
  });

  it('does not rewrite an existing v2 assignment while reading it', () => {
    const directory = temporaryDirectory();
    const filename = join(directory, 'secrets.json');
    const settings = {
      version: 2,
      providers: [
        {
          id: 'text',
          name: '文本',
          protocol: 'openai-chat',
          baseURL: 'https://example.test/v1',
          apiKey: 'test-key',
          models: [{ id: 'm', capabilities: ['text', 'vision'] }],
        },
      ],
      features: {
        defaultText: { providerId: 'text', model: 'm' },
        translation: { providerId: 'text', model: 'm' },
        cloze: { providerId: 'text', model: 'm' },
        summary: { providerId: 'text', model: 'm' },
        subtitleVision: { providerId: 'text', model: 'm' },
        speech: null,
      },
      documentParser: { baseURL: '', model: '', apiKey: '' },
    };
    const original = Buffer.from(JSON.stringify(settings, null, 2));
    writeFileSync(filename, original, { mode: 0o600 });
    const before = statSync(filename);

    expect(readModelSettings(directory).features.translation).toEqual({
      providerId: 'text',
      model: 'm',
    });
    expect(readFileSync(filename)).toEqual(original);
    expect(statSync(filename).mtimeMs).toBe(before.mtimeMs);
  });

  it('redacts a key echoed by another provider in legacy and feature status views', () => {
    const directory = temporaryDirectory();
    const crossProviderKey = 'cross-provider-secret';
    writeFileSync(
      join(directory, 'secrets.json'),
      JSON.stringify({
        text: {
          baseURL: 'https://text.example/' + crossProviderKey,
          model: crossProviderKey,
          apiKey: 'text-provider-secret',
        },
        speech: {
          baseURL: 'https://speech.example/v1',
          model: 'speech-model',
          apiKey: crossProviderKey,
        },
      }),
      { mode: 0o600 },
    );

    const exposed = JSON.stringify({
      view: getModelSettingsView(directory),
      status: featureModelStatus(directory, 'translation'),
    });
    expect(exposed).not.toContain(crossProviderKey);
    expect(exposed).not.toContain('text-provider-secret');
  });

  it('does not overwrite v1 when the required backup path is not a regular file', () => {
    const directory = temporaryDirectory();
    const filename = join(directory, 'secrets.json');
    const bytes = Buffer.from('{"text":{"model":"legacy"}}');
    writeFileSync(filename, bytes, { mode: 0o600 });
    mkdirSync(join(directory, 'secrets.v1.json'));

    expect(() => saveModelSettings(directory, readModelSettings(directory))).toThrow(
      '旧模型配置备份失败',
    );
    expect(readFileSync(filename)).toEqual(bytes);
  });

  it('does not replace an existing regular v1 backup', () => {
    const directory = temporaryDirectory();
    const filename = join(directory, 'secrets.json');
    const backup = join(directory, 'secrets.v1.json');
    const original = Buffer.from('{"text":{"model":"legacy"}}');
    const previousBackup = Buffer.from('preserve this existing backup');
    writeFileSync(filename, original, { mode: 0o600 });
    writeFileSync(backup, previousBackup, { mode: 0o600 });

    saveModelSettings(directory, readModelSettings(directory));

    expect(readFileSync(filename)).not.toEqual(original);
    expect(readFileSync(backup)).toEqual(previousBackup);
  });

  it('keeps the source bytes, timestamp and temp directory clean when atomic replacement fails', () => {
    const directory = temporaryDirectory();
    const filename = join(directory, 'secrets.json');
    const original = Buffer.from('{"text":{"model":"legacy"}}');
    writeFileSync(filename, original, { mode: 0o600 });
    const fixedTime = new Date('2000-01-01T00:00:00.000Z');
    utimesSync(filename, fixedTime, fixedTime);
    const before = statSync(filename);
    const settings = readModelSettings(directory);

    expect(() =>
      persistModelSettings(directory, settings, readModelSettingsFile(directory), {
        rename: () => {
          throw new Error('injected rename failure');
        },
      }),
    ).toThrow('保存模型配置失败');

    const after = statSync(filename);
    expect(readFileSync(filename)).toEqual(original);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.ino).toBe(before.ino);
    expect(readdirSync(directory).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('replaces existing credentials atomically and permits retry after a failed rename', () => {
    const directory = temporaryDirectory();
    const filename = join(directory, 'secrets.json');
    const original = defaultModelSettings();
    original.documentParser.apiKey = '\r\nprevious-fake-key\t ';
    saveModelSettings(directory, original);
    const previous = readModelSettingsFile(directory);
    const before = readFileSync(filename);
    expect(previous.settings.documentParser.apiKey).toBe('previous-fake-key');

    const next = structuredClone(previous.settings);
    next.documentParser.apiKey = ' \r\nreplacement-fake-key\r\n';
    expect(() =>
      persistModelSettings(directory, next, previous, {
        rename: () => {
          throw Object.assign(new Error('simulated sharing violation'), { code: 'EPERM' });
        },
      }),
    ).toThrow('保存模型配置失败');
    expect(readFileSync(filename)).toEqual(before);
    expect(readdirSync(directory)).toEqual(['secrets.json']);

    saveModelSettings(directory, next);
    expect(readModelSettings(directory).documentParser.apiKey).toBe('replacement-fake-key');
    expect(readdirSync(directory)).toEqual(['secrets.json']);
  });

  it('uses defaults for partial legacy settings and never writes malformed files', () => {
    const directory = temporaryDirectory();
    const filename = join(directory, 'secrets.json');
    const partial = Buffer.from('{"text":{"model":"partial"}}');
    writeFileSync(filename, partial, { mode: 0o600 });
    const partialBefore = statSync(filename);
    const partialSettings = readModelSettings(directory);
    expect(partialSettings.features.defaultText).toEqual({
      providerId: 'legacy-text',
      model: 'partial',
    });
    expect(partialSettings.features.speech).toEqual({
      providerId: 'legacy-speech',
      model: 'whisper-1',
    });
    expect(partialSettings.documentParser).toEqual({
      baseURL: 'https://mineru.net/api/v4',
      model: 'vlm',
      apiKey: '',
    });
    expect(readModelSettings(directory)).toEqual(partialSettings);
    expect(statSync(filename).mtimeMs).toBe(partialBefore.mtimeMs);

    const malformed = Buffer.from('{broken');
    writeFileSync(filename, malformed);
    const before = statSync(filename);
    expect(readModelSettings(directory).providers).toEqual([]);
    expect(() => saveModelSettings(directory, readModelSettings(directory))).toThrow(
      '现有模型配置无法安全读取',
    );
    expect(readFileSync(filename)).toEqual(malformed);
    expect(statSync(filename).mtimeMs).toBe(before.mtimeMs);
    expect(() => parseModelSettingsValue({ version: 2 })).toThrow('模型配置文件格式无效');
  });

  it('keeps empty v1 text configuration unassigned and allows v2 settings save', () => {
    const directory = temporaryDirectory();
    const filename = join(directory, 'secrets.json');
    const original = Buffer.from(
      '{"text":{"baseURL":"https://text.example/v1","model":"","apiKey":""}}',
    );
    writeFileSync(filename, original, { mode: 0o600 });

    const settings = readModelSettings(directory);
    expect(settings.features.defaultText).toBeNull();
    expect(settings.features.translation).toBeNull();
    expect(settings.features.cloze).toBeNull();
    expect(settings.features.summary).toBeNull();
    expect(settings.features.subtitleVision).toBeNull();
    expect(settings.providers.find((provider) => provider.id === 'legacy-text')?.models).toEqual(
      [],
    );
    expect(() => validateModelFeatureAssignments(settings)).not.toThrow();

    saveModelSettings(directory, settings);

    expect(JSON.parse(readFileSync(filename, 'utf8'))).toMatchObject({
      version: 2,
      features: {
        defaultText: null,
        translation: null,
        cloze: null,
        summary: null,
        subtitleVision: null,
      },
    });
    expect(readFileSync(join(directory, 'secrets.v1.json'))).toEqual(original);
  });

  it('allows unset features and saves assignments with currently unavailable capabilities', () => {
    const directory = temporaryDirectory();
    let settings = readModelSettings(directory);
    settings.providers = [
      {
        id: 'text',
        name: '文本',
        protocol: 'openai-chat',
        baseURL: 'https://example.test/v1',
        apiKey: 'test-key',
        models: [{ id: 'm', capabilities: ['text', 'vision'] }],
      },
    ];
    settings.features.defaultText = { providerId: 'text', model: 'm' };
    settings.features.subtitleVision = { providerId: 'text', model: 'm' };
    expect(() => validateModelFeatureAssignments(settings)).not.toThrow();

    settings.providers[0]!.models[0]!.capabilities = ['text'];
    expect(() => validateModelFeatureAssignments(settings)).not.toThrow();
    saveModelSettings(directory, settings);
    expect(featureModelStatus(directory, 'subtitleVision')).toMatchObject({
      configured: false,
      reason: '画面字幕识别所选模型未声明图片能力',
      inherited: false,
      off: false,
    });
    settings = readModelSettings(directory);
    settings.features.translation = { providerId: 'text', model: 'm' };
    expect(() => validateModelFeatureAssignments(settings)).not.toThrow();
  });

  it('reads and saves off for inheritable features without resolving their providers', () => {
    const directory = temporaryDirectory();
    const settings = readModelSettings(directory);
    settings.features.translation = 'off';
    settings.features.cloze = 'off';
    settings.features.summary = 'off';
    settings.features.subtitleVision = 'off';

    saveModelSettings(directory, settings);

    const view = getModelSettingsView(directory);
    for (const feature of ['translation', 'cloze', 'summary', 'subtitleVision'] as const) {
      expect(view.features[feature]).toBe('off');
      const reasons = {
        translation: '句子翻译未启用',
        cloze: 'AI 挖空未启用',
        summary: '学习总结未启用',
        subtitleVision: '画面字幕识别未启用',
      };
      expect(view.resolvedFeatures[feature]).toMatchObject({
        assigned: 'off',
        inherited: false,
        off: true,
        available: false,
        providerId: null,
        model: null,
        reason: reasons[feature],
      });
      expect(() => resolveFeatureModel(directory, feature)).toThrow(
        view.resolvedFeatures[feature].reason!,
      );
      expect(featureModelStatus(directory, feature).off).toBe(true);
    }
    const saved = JSON.parse(readFileSync(join(directory, 'secrets.json'), 'utf8'));
    expect(parseModelSettingsValue(saved).features.subtitleVision).toBe('off');
    expect(saved.features).toMatchObject({
      translation: 'off',
      cloze: 'off',
      summary: 'off',
      subtitleVision: 'off',
    });
  });

  it('normalizes off on defaultText and speech to unassigned null on read and save', () => {
    const directory = temporaryDirectory();
    const settings = readModelSettings(directory);
    settings.features.defaultText = 'off';
    settings.features.speech = 'off';
    const raw = { ...settings, features: { ...settings.features } };
    const filename = join(directory, 'secrets.json');
    const original = Buffer.from(JSON.stringify(raw));
    writeFileSync(filename, original, { mode: 0o600 });
    const before = statSync(filename);
    expect(readModelSettings(directory).features.defaultText).toBeNull();
    expect(readModelSettings(directory).features.speech).toBeNull();
    expect(readFileSync(filename)).toEqual(original);
    expect(statSync(filename).mtimeMs).toBe(before.mtimeMs);

    const parsed = parseModelSettingsValue(raw);
    expect(parsed.features.defaultText).toBeNull();
    expect(parsed.features.speech).toBeNull();
    saveModelSettings(directory, settings);
    expect(readModelSettings(directory).features.defaultText).toBeNull();
    expect(readModelSettings(directory).features.speech).toBeNull();
    expect(JSON.parse(readFileSync(filename, 'utf8')).features).toMatchObject({
      defaultText: null,
      speech: null,
    });
  });

  it('reports only direct and inherited features that reference a removed model', () => {
    const settings = readModelSettings(temporaryDirectory());
    settings.providers = [
      {
        id: 'text',
        name: '文本',
        protocol: 'openai-chat',
        baseURL: 'https://example.test/v1',
        apiKey: '',
        models: [],
      },
    ];
    settings.features.defaultText = { providerId: 'text', model: 'removed' };
    settings.features.translation = null;
    settings.features.cloze = 'off';
    settings.features.summary = null;
    settings.features.subtitleVision = null;
    let thrown: unknown;
    try {
      validateModelFeatureAssignments(settings);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ModelFeatureAssignmentError);
    if (!(thrown instanceof ModelFeatureAssignmentError)) throw new Error('Expected model error');
    expect(thrown.referenceKind).toBe('model');
    expect(thrown.message).toBe('模型仍被功能使用');
    expect(thrown.references.map(({ feature, inherited }) => ({ feature, inherited }))).toEqual([
      { feature: 'defaultText', inherited: false },
      { feature: 'translation', inherited: true },
      { feature: 'summary', inherited: true },
      { feature: 'subtitleVision', inherited: true },
    ]);
  });

  it('reports only active feature references when a provider is missing', () => {
    const settings = readModelSettings(temporaryDirectory());
    settings.features.defaultText = { providerId: 'removed', model: 'm' };
    settings.features.translation = null;
    settings.features.cloze = 'off';
    settings.features.summary = { providerId: 'other', model: 'm' };

    let thrown: unknown;
    try {
      validateModelFeatureAssignments(settings);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ModelFeatureAssignmentError);
    if (!(thrown instanceof ModelFeatureAssignmentError))
      throw new Error('Expected provider assignment error');
    expect(thrown.referenceKind).toBe('provider');
    expect(thrown.message).toBe('服务商仍被功能使用');
    expect(thrown.references.map(({ feature, inherited }) => ({ feature, inherited }))).toEqual([
      { feature: 'defaultText', inherited: false },
      { feature: 'translation', inherited: true },
      { feature: 'subtitleVision', inherited: true },
    ]);
  });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'listening-model-settings-'));
  directories.push(directory);
  return directory;
}
