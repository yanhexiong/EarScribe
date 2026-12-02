// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useClipPlayer } from './use-clip-player';

interface PlayRequest {
  resolve(): void;
  reject(reason?: unknown): void;
}

type PlayerState = ReturnType<typeof useClipPlayer>;

const requests: PlayRequest[][] = [];
let players: PlayerState[] = [];
let frameCallbacks = new Map<number, FrameRequestCallback>();
let frameId = 0;
let host: HTMLDivElement;
let root: Root;

function deferredPlayRequest(): { request: PlayRequest; promise: Promise<void> } {
  let resolve!: () => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { request: { resolve, reject }, promise };
}

function TestPlayer({ index, mediaUrl = '/media.wav' }: { index: number; mediaUrl?: string }) {
  const player = useClipPlayer(mediaUrl);
  const audioRef = player.audioRef;
  players[index] = player;
  return createElement(
    'div',
    null,
    createElement('audio', {
      ref: audioRef,
      src: mediaUrl,
      'data-player': String(index),
      'data-playing': player.playingId ?? '',
    }),
    player.error ? createElement('div', { role: 'alert' }, player.error) : null,
  );
}

function DelayedPlayer() {
  const player = useClipPlayer('/media.wav');
  const [showAudio, setShowAudio] = useState(false);
  players[0] = player;
  return createElement(
    'div',
    null,
    createElement('button', { onClick: () => setShowAudio(true) }, 'Mount audio'),
    showAudio
      ? createElement('audio', {
          ref: player.audioRef,
          src: '/media.wav',
          'data-player': '0',
        })
      : null,
  );
}

function audioAt(index: number): HTMLAudioElement {
  return host.querySelector<HTMLAudioElement>(`audio[data-player="${index}"]`)!;
}

async function renderPlayers(count = 1) {
  await act(async () =>
    root.render(
      createElement(
        'main',
        null,
        ...Array.from({ length: count }, (_, index) =>
          createElement(TestPlayer, { key: index, index }),
        ),
      ),
    ),
  );
  players = Array.from({ length: count }, (_, index) => players[index]!);
}

function configureAudio(audio: HTMLAudioElement, index: number): number[] {
  const paused = { value: true };
  Object.defineProperty(audio, 'paused', { configurable: true, get: () => paused.value });
  Object.defineProperty(audio, 'currentTime', { configurable: true, writable: true, value: 0 });
  Object.defineProperty(audio, 'error', { configurable: true, value: null });
  const pauseCalls: number[] = [];
  vi.spyOn(audio, 'pause').mockImplementation(() => {
    pauseCalls.push(Date.now());
    paused.value = true;
    audio.dispatchEvent(new Event('pause'));
  });
  vi.spyOn(audio, 'play').mockImplementation(() => {
    const pending = deferredPlayRequest();
    requests[index]!.push(pending.request);
    paused.value = false;
    audio.dispatchEvent(new Event('play'));
    return pending.promise;
  });
  return pauseCalls;
}

function suppressPauseEvent(audio: HTMLAudioElement): void {
  vi.spyOn(audio, 'pause').mockImplementation(() => {
    Object.defineProperty(audio, 'paused', { configurable: true, value: true });
  });
}

async function begin(index: number, id: string, startMs: number, endMs: number) {
  await act(async () => {
    players[index]!.toggleClip(id, { startMs, endMs });
    audioAt(index).dispatchEvent(new Event('loadedmetadata'));
  });
}

async function resolvePlay(index: number, requestIndex: number) {
  await act(async () => {
    requests[index]![requestIndex]!.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function flushFrame() {
  const callback = [...frameCallbacks.entries()][0];
  expect(callback).toBeDefined();
  frameCallbacks.delete(callback![0]);
  await act(async () => callback![1](0));
}

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  requests.length = 0;
  players = [];
  frameCallbacks = new Map();
  frameId = 0;
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((callback: FrameRequestCallback) => {
      const id = ++frameId;
      frameCallbacks.set(id, callback);
      return id;
    }),
  );
  vi.stubGlobal(
    'cancelAnimationFrame',
    vi.fn((id: number) => {
      frameCallbacks.delete(id);
    }),
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
});

describe('useClipPlayer', () => {
  it('stops on the animation frame at the exact sentence boundary', async () => {
    await renderPlayers();
    const audio = audioAt(0);
    configureAudio(audio, 0);
    requests[0] = [];
    await begin(0, 'sentence-1', 1000, 2000);
    expect(audio.currentTime).toBe(1);
    expect(players[0]!.playingId).toBe('sentence-1');

    await resolvePlay(0, 0);
    audio.currentTime = 2;
    await flushFrame();

    expect(audio.paused).toBe(true);
    expect(players[0]!.playingId).toBeNull();
  });

  it('keeps a replacement clip playing when an older play promise resolves late', async () => {
    await renderPlayers();
    const audio = audioAt(0);
    const pauseCalls = configureAudio(audio, 0);
    requests[0] = [];
    await begin(0, 'sentence-1', 1000, 2000);
    await begin(0, 'sentence-3', 3000, 4000);
    expect(audio.currentTime).toBe(3);
    expect(players[0]!.playingId).toBe('sentence-3');

    const pausesBeforeLateResolve = pauseCalls.length;
    await resolvePlay(0, 0);
    expect(audio.currentTime).toBe(3);
    expect(pauseCalls).toHaveLength(pausesBeforeLateResolve);
    expect(players[0]!.playingId).toBe('sentence-3');

    await resolvePlay(0, 1);
    expect(players[0]!.playingId).toBe('sentence-3');
  });

  it('does not revive playback when its play promise resolves after Stop', async () => {
    await renderPlayers();
    const audio = audioAt(0);
    const pauseCalls = configureAudio(audio, 0);
    requests[0] = [];
    await begin(0, 'sentence-1', 1000, 2000);
    await act(async () => players[0]!.stop());
    const pausedOnStop = pauseCalls.length;

    await resolvePlay(0, 0);

    expect(audio.paused).toBe(true);
    expect(pauseCalls.length).toBeGreaterThan(pausedOnStop);
    expect(players[0]!.playingId).toBeNull();
  });

  it('stops clips in the other mounted hook when a clip starts', async () => {
    await renderPlayers(2);
    const firstAudio = audioAt(0);
    const firstPauses = configureAudio(firstAudio, 0);
    const secondAudio = audioAt(1);
    configureAudio(secondAudio, 1);
    requests[0] = [];
    requests[1] = [];

    await begin(0, 'sentence-1', 1000, 2000);
    expect(players[0]!.playingId).toBe('sentence-1');
    await begin(1, 'sentence-2', 2000, 3000);

    expect(firstAudio.paused).toBe(true);
    expect(firstPauses.length).toBeGreaterThan(0);
    expect(players[0]!.playingId).toBeNull();
    expect(players[1]!.playingId).toBe('sentence-2');
  });

  it('does not revive stale metadata or cancel the newer pending clip across hooks', async () => {
    await renderPlayers(2);
    const firstAudio = audioAt(0);
    configureAudio(firstAudio, 0);
    suppressPauseEvent(firstAudio);
    const secondAudio = audioAt(1);
    configureAudio(secondAudio, 1);
    requests[0] = [];
    requests[1] = [];

    await act(async () => players[0]!.toggleClip('first', { startMs: 1000, endMs: 2000 }));
    await act(async () => players[1]!.toggleClip('second', { startMs: 2000, endMs: 3000 }));

    await act(async () => firstAudio.dispatchEvent(new Event('loadedmetadata')));
    expect(firstAudio.play).not.toHaveBeenCalled();
    expect(players[1]!.playingId).toBe('second');

    await act(async () => secondAudio.dispatchEvent(new Event('loadedmetadata')));
    expect(secondAudio.play).toHaveBeenCalledOnce();
    expect(players[1]!.playingId).toBe('second');
  });

  it('stops the clip when the media URL changes', async () => {
    await act(async () =>
      root.render(createElement(TestPlayer, { index: 0, mediaUrl: '/old.wav' })),
    );
    const audio = audioAt(0);
    const pauseCalls = configureAudio(audio, 0);
    requests[0] = [];
    await begin(0, 'sentence-1', 1000, 2000);
    expect(players[0]!.playingId).toBe('sentence-1');

    await act(async () =>
      root.render(createElement(TestPlayer, { index: 0, mediaUrl: '/new.wav' })),
    );

    expect(audio.paused).toBe(true);
    expect(pauseCalls.length).toBeGreaterThan(0);
    expect(players[0]!.playingId).toBeNull();
  });

  it('stops when another audio or video element starts', async () => {
    await renderPlayers();
    const audio = audioAt(0);
    configureAudio(audio, 0);
    requests[0] = [];
    await begin(0, 'sentence-2', 2000, 3000);
    expect(players[0]!.playingId).toBe('sentence-2');
    const otherMedia = document.createElement('video');
    host.append(otherMedia);

    await act(async () => otherMedia.dispatchEvent(new Event('play', { bubbles: true })));

    expect(audio.paused).toBe(true);
    expect(players[0]!.playingId).toBeNull();
  });

  it('recognizes its own audio when the hidden audio mounts after the hook effect', async () => {
    await act(async () => root.render(createElement(DelayedPlayer)));
    expect(host.querySelector('audio')).toBeNull();
    await act(async () => host.querySelector('button')!.click());
    const audio = audioAt(0);
    configureAudio(audio, 0);
    requests[0] = [];

    await begin(0, 'sentence-1', 1000, 2000);

    expect(players[0]!.playingId).toBe('sentence-1');
    expect(audio.paused).toBe(false);
  });

  it('shows one accessible Chinese error when play rejects', async () => {
    await renderPlayers();
    const audio = audioAt(0);
    configureAudio(audio, 0);
    vi.spyOn(audio, 'play').mockImplementation(() => {
      const pending = deferredPlayRequest();
      requests[0]!.push(pending.request);
      return pending.promise;
    });
    requests[0] = [];
    await begin(0, 'sentence-1', 1000, 2000);
    await act(async () => {
      requests[0]![0]!.reject(new DOMException('Autoplay denied', 'NotAllowedError'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(players[0]!.error).toBe('音频暂时无法播放，请重试。');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      '音频暂时无法播放，请重试。',
    );
    expect(players[0]!.playingId).toBeNull();
  });

  it('retries an audio source that had already failed during preload', async () => {
    await renderPlayers();
    const audio = audioAt(0);
    configureAudio(audio, 0);
    requests[0] = [];
    const mediaError = { code: 2, message: 'Network error' } as MediaError;
    let currentError: MediaError | null = mediaError;
    Object.defineProperty(audio, 'error', { configurable: true, get: () => currentError });
    const readyState = { value: 0 };
    Object.defineProperty(audio, 'readyState', {
      configurable: true,
      get: () => readyState.value,
    });
    const reload = vi.spyOn(audio, 'load').mockImplementation(() => undefined);

    await act(async () => players[0]!.toggleClip('sentence-1', { startMs: 1000, endMs: 2000 }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(audio.play).not.toHaveBeenCalled();
    await act(async () => audio.dispatchEvent(new Event('error')));
    expect(players[0]!.error).toBe('音频暂时无法播放，请重试。');

    await act(async () => players[0]!.toggleClip('sentence-1', { startMs: 1000, endMs: 2000 }));
    expect(reload).toHaveBeenCalledTimes(2);
    await act(async () => audio.dispatchEvent(new Event('error')));
    expect(players[0]!.error).toBe('音频暂时无法播放，请重试。');

    currentError = null;
    readyState.value = HTMLMediaElement.HAVE_METADATA;
    await act(async () => players[0]!.toggleClip('sentence-1', { startMs: 1000, endMs: 2000 }));
    expect(audio.play).toHaveBeenCalledOnce();
    await resolvePlay(0, 0);
    expect(players[0]!.playingId).toBe('sentence-1');
    expect(players[0]!.error).toBe('');
  });

  it('clears a clip when the hook unmounts', async () => {
    await renderPlayers();
    const audio = audioAt(0);
    const pauseCalls = configureAudio(audio, 0);
    requests[0] = [];
    await begin(0, 'sentence-1', 1000, 2000);

    await act(async () => root.unmount());

    expect(audio.paused).toBe(true);
    expect(pauseCalls.length).toBeGreaterThan(0);
  });
});
