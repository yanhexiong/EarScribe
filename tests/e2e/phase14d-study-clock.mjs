import { mock } from 'node:test';

mock.timers.enable({ apis: ['Date'], now: Date.parse(process.env.LISTENING_E2E_START_TIME) });

process.on('message', (message) => {
  if (message?.type !== 'e2e-study-time') return;
  mock.timers.setTime(Date.parse(message.at));
  process.send?.({ type: 'e2e-study-time', at: message.at });
});
