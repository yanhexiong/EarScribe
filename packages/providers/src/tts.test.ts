import { expect, it, vi } from 'vitest';
import { speechMp3Frames, speechWav } from '../../../tests/fixtures/speech-audio.js';
import { createOpenAICompatibleTtsProvider, resolveTtsVoice } from './tts.js';

const siliconFlow = 'https://api.siliconflow.cn/v1';
const cosyVoice = 'FunAudioLLM/CosyVoice2-0.5B';
const opaqueModel = 'gateway/voice-2026';

it('qualifies SiliconFlow short voices and preserves registered voice IDs and request precedence', () => {
  expect(resolveTtsVoice(siliconFlow, cosyVoice)).toBe(`${cosyVoice}:alex`);
  expect(resolveTtsVoice(siliconFlow, cosyVoice, 'david', '  ANNA ')).toBe(`${cosyVoice}:anna`);
  expect(resolveTtsVoice(siliconFlow, cosyVoice, 'speech:fixture-token')).toBe(
    'speech:fixture-token',
  );
  expect(resolveTtsVoice(siliconFlow, opaqueModel)).toBeUndefined();
  expect(resolveTtsVoice('https://api.siliconflow.cn.example/v1', cosyVoice)).toBe('alloy');
});

it('tries the SiliconFlow voice fallback and switches WAV to MP3 only once', async () => {
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ message: 'voice is required' }, { status: 400 }))
    .mockResolvedValueOnce(new Response(null, { status: 415 }))
    .mockResolvedValueOnce(
      new Response(speechMp3Frames(6), { headers: { 'content-type': 'application/octet-stream' } }),
    );
  const tts = createOpenAICompatibleTtsProvider({
    baseUrl: siliconFlow + '/audio/speech',
    apiKey: 'fixture-secret',
    model: opaqueModel,
    fetchImpl,
  });
  const audio = await tts.synthesize({ input: 'A listening prompt.', speed: 0.85 });
  expect(audio).toMatchObject({ format: 'mp3', contentType: 'audio/mpeg' });
  expect(fetchImpl.mock.calls.map(([, init]) => JSON.parse(init?.body as string))).toEqual([
    { model: opaqueModel, input: 'A listening prompt.', response_format: 'wav', speed: 0.85 },
    {
      model: opaqueModel,
      input: 'A listening prompt.',
      voice: `${opaqueModel}:alex`,
      response_format: 'wav',
      speed: 0.85,
    },
    {
      model: opaqueModel,
      input: 'A listening prompt.',
      voice: `${opaqueModel}:alex`,
      response_format: 'mp3',
      speed: 0.85,
    },
  ]);
  expect(fetchImpl.mock.calls[0]?.[0]).toBe(siliconFlow + '/audio/speech');
});

it('reads the actual WAV signature from a keyless local provider', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(speechWav(400)));
  const tts = createOpenAICompatibleTtsProvider({
    baseUrl: 'http://127.0.0.1:8880/v1/models',
    apiKey: '',
    model: 'kokoro',
    fetchImpl,
  });
  const result = await tts.synthesize({ input: 'Read aloud.', format: 'mp3' });
  expect(result.format).toBe('wav');
  expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://127.0.0.1:8880/v1/audio/speech');
  expect(new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).has('authorization')).toBe(false);
  expect(JSON.parse(fetchImpl.mock.calls[0]?.[1]?.body as string).voice).toBe('alloy');
});

it('rejects non-audio and leaves echoed upstream credentials out of errors', async () => {
  const apiKey = 'test-only-echoed-key';
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ error: apiKey }), { headers: { 'content-type': 'audio/wav' } }),
    )
    .mockResolvedValueOnce(Response.json({ error: apiKey }, { status: 401 }))
    .mockResolvedValueOnce(new Response(null));
  const tts = createOpenAICompatibleTtsProvider({
    baseUrl: 'https://tts.example/v1',
    apiKey,
    model: 'test-tts',
    fetchImpl,
  });
  await expect(tts.synthesize({ input: 'Test' })).rejects.toMatchObject({
    kind: 'invalid_response',
  });
  await expect(tts.synthesize({ input: 'Test' })).rejects.toMatchObject({
    message: 'Speech synthesis provider returned HTTP 401.',
  });
  await expect(tts.synthesize({ input: 'Test' })).rejects.toMatchObject({
    kind: 'invalid_response',
  });
});

it('honors an already cancelled request without contacting the service', async () => {
  const fetchImpl = vi.fn<typeof fetch>();
  const tts = createOpenAICompatibleTtsProvider({
    baseUrl: siliconFlow,
    apiKey: 'fixture-secret',
    model: cosyVoice,
    fetchImpl,
  });
  const reason = new Error('request stopped');
  await expect(tts.synthesize({ input: 'Test', signal: AbortSignal.abort(reason) })).rejects.toBe(
    reason,
  );
  expect(fetchImpl).not.toHaveBeenCalled();
});
