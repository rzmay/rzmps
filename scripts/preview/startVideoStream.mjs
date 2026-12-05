import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { encodingArguments } from './media.mjs';

/** One binary HTTP frame at a time, with FFmpeg's stdin providing bounded backpressure. */
export function startVideoStream(options) {
  const child = spawn('ffmpeg', encodingArguments(options, { stream: true, output: 'video-only' }), {
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  let stderr = '',
    failure,
    frames = 0,
    receiving = false;
  const completion = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code, signal) =>
      code === 0 ? resolve() : reject(new Error(`Video encoder failed (${signal ?? code}): ${stderr}`)),
    );
  });
  // Encoding runs concurrently with capture; report early failure at the next write or finish.
  void completion.catch(error => {
    failure = error;
  });
  child.stderr.on('data', data => {
    stderr = (stderr + data).slice(-16384);
  });
  child.stdin.on('error', error => {
    failure ??= error;
  });

  return {
    // #region webgpu-preview
    set onOperation(report) {
      let operationId = 0;
      const trace = async (operation, run) => {
        const details = { operationId: `encoder:${++operationId}`, operation, frame: frames };
        const started = performance.now();
        report({ phase: 'operation-start', ...details });
        try {
          const result = await run();
          report({ phase: 'operation-ready', ...details, durationMs: performance.now() - started });
          return result;
        } catch (error) {
          report({ phase: 'operation-failed', ...details, message: error.message });
          throw error;
        }
      };
      const write = child.stdin.write.bind(child.stdin);
      child.stdin.write = (...args) => {
        const accepted = write(...args);
        if (!accepted) void trace('encoder.stdin.drain', () => once(child.stdin, 'drain')).catch(() => {});
        return accepted;
      };
      const receive = this.receive.bind(this),
        finish = this.finish.bind(this);
      this.receive = (...args) => trace('encoder.receive', () => receive(...args));
      this.finish = () => trace('encoder.finish', finish);
    },
    // #endregion webgpu-preview
    get frames() {
      return frames;
    },
    async receive(request, response) {
      try {
        if (failure) throw failure;
        if (receiving) throw new Error('Only one video frame may be submitted at a time');
        receiving = true;
        if (request.method !== 'POST') throw new Error('Video frames require POST');
        const index = Number(new URL(request.url, 'http://localhost').searchParams.get('frame'));
        if (index !== frames || frames >= options.frames) throw new Error('Unexpected video frame index');
        const limit = options.width * options.height * 4 + 1024 * 1024;
        const poster = frames === 0 ? [] : null;
        let bytes = 0;
        for await (const chunk of request) {
          bytes += chunk.length;
          if (bytes > limit) throw new Error('Video frame exceeds configured dimensions');
          if (failure) throw failure;
          poster?.push(chunk);
          if (!child.stdin.write(chunk)) await once(child.stdin, 'drain');
        }
        if (!bytes) throw new Error('Empty video frame');
        if (poster) await fs.writeFile(path.join(options.output, 'frame-000.png'), Buffer.concat(poster));
        frames++;
        response.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok');
      } catch (error) {
        failure ??= error;
        child.kill('SIGKILL');
        response.writeHead(500, { 'Content-Type': 'text/plain' }).end(error.message);
      } finally {
        receiving = false;
      }
    },
    async finish() {
      if (failure) throw failure;
      if (frames !== options.frames) throw new Error(`Incomplete video: ${frames}/${options.frames} frames`);
      child.stdin.end();
      await completion;
    },
    async abort() {
      if (child.exitCode === null) child.kill('SIGKILL');
      await completion.catch(() => {});
    },
  };
}
