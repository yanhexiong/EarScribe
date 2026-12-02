/** Observe the app target via Chromium's private, NUL-delimited DevTools pipe. */
export function watchBrowserApp(commands, events, location, onClose) {
  const appUrl = new URL(location).href;
  let targetId;
  let pending = '';
  events.setEncoding('utf8');
  function receive(chunk) {
    const messages = (pending + chunk).split('\0');
    pending = messages.pop();
    for (const message of messages) {
      let event;
      try {
        event = JSON.parse(message);
      } catch {
        continue;
      }
      if (event.method === 'Target.targetCreated' || event.method === 'Target.targetInfoChanged') {
        const info = event.params?.targetInfo;
        if (!targetId && info?.type === 'page' && info.url === appUrl) targetId = info.targetId;
      } else if (
        targetId &&
        event.method === 'Target.targetDestroyed' &&
        event.params?.targetId === targetId
      ) {
        events.off('data', receive);
        onClose();
        return;
      }
    }
  }
  // A closing browser may destroy its pipe before the discovery request is delivered.
  commands.on('error', () => undefined);
  events.on('error', () => undefined);
  events.on('data', receive);
  commands.write(
    JSON.stringify({ id: 1, method: 'Target.setDiscoverTargets', params: { discover: true } }) +
      '\0',
  );
}
