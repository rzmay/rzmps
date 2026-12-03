import path from 'node:path';

const shorten = value => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 320);

/** Keep CI output bounded while Node's parallel TAP reporter retains complete diagnostics. */
export default async function* conciseReporter(events) {
  const stderr = new Map();
  let passed = 0;
  for await (const { type, data } of events) {
    const file = data.entryFile ?? data.file;
    if (type === 'test:stderr') {
      const error = data.message?.split(/\r?\n/).find(line => /(?:Error|Exception):|Device Lost:/.test(line));
      if (error) stderr.set(file, shorten(error));
    } else if (type === 'test:pass') {
      if (data.details?.type === 'suite') continue;
      if (++passed % 25 === 0) yield `[tests] ${passed} checks passed so far\n`;
    } else if (type === 'test:fail') {
      const error = data.details?.error;
      if (error?.failureType === 'subtestsFailed') continue;
      const location = data.file ? `${path.relative(process.cwd(), data.file)}:${data.line ?? 1}` : '';
      const message = shorten(error?.cause?.message ?? error?.message ?? 'Test failed');
      yield `FAIL ${shorten(data.name)}${location ? ` (${location})` : ''}\n  ${message}\n`;
      // Child stderr can arrive before earlier tests' completion events; keep the latest file context.
      const context = stderr.get(file);
      if (context && !message.includes(context)) yield `  Recent stderr: ${context}\n`;
      stderr.delete(file);
    } else if (type === 'test:summary' && !data.file) {
      const counts = data.counts;
      yield `[tests] ${counts.passed} passed, ${counts.failed} failed, ${counts.cancelled} cancelled, ` +
        `${counts.skipped} skipped (${(data.duration_ms / 1000).toFixed(2)}s)\n`;
    }
  }
}
