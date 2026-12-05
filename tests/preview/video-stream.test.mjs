import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseOptions } from '../../scripts/preview/capture.mjs';
import { startVideoStream } from '../../scripts/preview/startVideoStream.mjs';
import { encodeVideo, finishStreamedVideo } from '../../scripts/preview/media.mjs';

const available = ['ffmpeg', 'ffprobe'].every(tool => spawnSync(tool, ['-version']).status === 0);
function response() {
  return {
    status: null,
    message: '',
    writeHead(status) {
      this.status = status;
      return this;
    },
    end(message) {
      this.message = message;
    },
  };
}
for (const format of ['mp4', 'webm']) {
  test(
    `${format}: binary PNG stream preserves exact decoded frames, audio, timestamps and poster`,
    { skip: !available },
    async () => {
      const output = await fs.mkdtemp(path.join(os.tmpdir(), 'rzmps-video-stream-'));
      let stream;
      try {
        const reference = path.join(output, 'reference');
        await fs.mkdir(reference);
        execFileSync('ffmpeg', [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          'testsrc=size=64x48:rate=6',
          '-frames:v',
          '6',
          '-start_number',
          '0',
          path.join(reference, 'frame-%03d.png'),
        ]);
        execFileSync('ffmpeg', [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:duration=1',
          path.join(reference, 'audio.wav'),
        ]);
        await fs.copyFile(path.join(reference, 'audio.wav'), path.join(output, 'audio.wav'));
        const options = parseOptions([
          '--format',
          format,
          '--frames',
          '6',
          '--fps',
          '6',
          '--crf',
          '18',
          '--width',
          '64',
          '--height',
          '48',
          '--output',
          output,
        ]);
        stream = startVideoStream(options);
        const operations = [];
        stream.onOperation = event => operations.push(event);
        for (let index = 0; index < 6; index++) {
          const bytes = await fs.readFile(path.join(reference, `frame-${String(index).padStart(3, '0')}.png`));
          const request = Readable.from([bytes.subarray(0, 7), bytes.subarray(7)]);
          request.url = `/frames?frame=${index}`;
          request.method = 'POST';
          const result = response();
          await stream.receive(request, result);
          assert.equal(result.status, 200, result.message);
        }
        assert.equal(stream.frames, 6);
        assert.ok(operations.some(event => event.operation === 'encoder.receive' && event.phase === 'operation-ready'));
        await stream.finish();
        await finishStreamedVideo({ ...options, audio: true });
        await encodeVideo({ ...options, output: reference, audio: true });
        const decode = directory =>
          execFileSync('ffmpeg', [
            '-v',
            'error',
            '-i',
            path.join(directory, `preview.${format}`),
            '-f',
            'rawvideo',
            '-pix_fmt',
            'rgb24',
            '-',
          ]);
        assert.deepEqual(decode(output), decode(reference));
        const probe = directory =>
          JSON.parse(
            execFileSync('ffprobe', [
              '-v',
              'error',
              '-select_streams',
              'v',
              '-show_frames',
              '-show_entries',
              'frame=best_effort_timestamp_time',
              '-of',
              'json',
              path.join(directory, `preview.${format}`),
            ]),
          );
        assert.equal(probe(output).frames.length, 6);
        assert.deepEqual(probe(output).frames, probe(reference).frames);
        const poster = directory =>
          execFileSync('ffmpeg', [
            '-v',
            'error',
            '-i',
            path.join(directory, 'poster.png'),
            '-f',
            'rawvideo',
            '-pix_fmt',
            'rgb24',
            '-',
          ]);
        assert.deepEqual(poster(output), poster(reference));
        assert.deepEqual(
          (await fs.readdir(output)).filter(name => /^frame-/.test(name)),
          [],
        );
      } finally {
        await stream?.abort();
        await fs.rm(output, { recursive: true, force: true });
      }
    },
  );
}

test(
  'stream rejects out-of-order frames and incomplete video instead of publishing partial output',
  { skip: !available },
  async () => {
    const output = await fs.mkdtemp(path.join(os.tmpdir(), 'rzmps-video-reject-'));
    const options = parseOptions([
      '--format',
      'mp4',
      '--frames',
      '2',
      '--width',
      '64',
      '--height',
      '48',
      '--output',
      output,
    ]);
    const stream = startVideoStream(options);
    try {
      await assert.rejects(stream.finish(), /Incomplete video/);
      const request = Readable.from([Buffer.from('invalid')]);
      request.url = '/frames?frame=1';
      request.method = 'POST';
      const result = response();
      await stream.receive(request, result);
      assert.equal(result.status, 500);
      assert.match(result.message, /Unexpected video frame index/);
      await assert.rejects(stream.finish(), /Unexpected video frame index/);
    } finally {
      await stream.abort();
      await fs.rm(output, { recursive: true, force: true });
    }
  },
);
