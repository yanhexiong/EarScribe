import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { watchBrowserApp } from './watch-browser-app.mjs';

it('closes on the original app target after navigation, while ignoring other tabs', () => {
  const commands = new PassThrough();
  const events = new PassThrough();
  const onClose = vi.fn();
  const location = 'http://127.0.0.1:4405/?platform=windows';
  watchBrowserApp(commands, events, location, onClose);
  expect(commands.read().toString()).toContain('Target.setDiscoverTargets');

  const send = (method: string, params: object) =>
    events.write(JSON.stringify({ method, params }) + '\0');
  send('Target.targetCreated', { targetInfo: { targetId: 'app', type: 'page', url: '' } });
  send('Target.targetCreated', {
    targetInfo: { targetId: 'tab', type: 'page', url: 'https://example.test' },
  });
  const initial = JSON.stringify({
    method: 'Target.targetInfoChanged',
    params: { targetInfo: { targetId: 'app', type: 'page', url: location } },
  });
  events.write(initial.slice(0, 25));
  events.write(initial.slice(25) + '\0');
  send('Target.targetInfoChanged', {
    targetInfo: { targetId: 'app', type: 'page', url: 'http://127.0.0.1:4405/plan' },
  });
  send('Target.targetDestroyed', { targetId: 'tab' });
  expect(onClose).not.toHaveBeenCalled();
  send('Target.targetDestroyed', { targetId: 'app' });
  send('Target.targetDestroyed', { targetId: 'app' });
  expect(onClose).toHaveBeenCalledOnce();
});
