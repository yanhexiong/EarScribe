import { expect, it } from 'vitest';
import { taskDiagnosticSanitizer, taskErrorSummary, taskFailureDetails } from './task-failure.js';

it('captures a worker failure and redacts secrets from every diagnostic field', () => {
  const secret = 'bare configured key';
  const sanitize = taskDiagnosticSanitizer([secret]);
  const error = Object.assign(
    new Error(`HTTP 403: ${secret}\nSecond safe line`, {
      cause: new Error(
        'Authorization: Bearer credential-fixture\nSet-Cookie: first=one; second=two',
      ),
    }),
    {
      code: 'E_DOWNLOAD',
      stderr: Buffer.from(
        'curl https://user:pass@downloads.test/signed-resource?sig=secret-fixture\n' +
          'OPENAI_API_KEY=fixture-env-key\nX-MinerU-Token: fixture-header-value',
      ),
      stack:
        'Error: api_key="embedded credential"\n    at run (file:///C:/Users/fixture/private.js:1:2)',
    },
  );
  const at = '2026-11-27T08:00:00.000Z';
  const details = taskFailureDetails(error, { stage: 'Download audio', at }, sanitize);
  expect(details).toEqual({
    code: 'E_DOWNLOAD',
    stage: 'Download audio',
    at,
    message: 'HTTP 403: [redacted]\nSecond safe line',
    cause: 'Authorization: [redacted]\nSet-Cookie: [redacted]',
    stderr:
      'curl https://downloads.test/[redacted]\n' +
      'OPENAI_API_KEY=[redacted]\nX-MinerU-Token: [redacted]',
    stack: 'Error: api_key=[redacted]\n    at run ([redacted])',
  });
  expect(taskErrorSummary(details.message, sanitize)).toBe('HTTP 403: [redacted]');
});
