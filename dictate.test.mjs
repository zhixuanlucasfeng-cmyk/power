import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('dictation: ffmpeg + whisper run locally and the text comes back joined', async () => {
  const bin = mkdtempSync(join(tmpdir(), 'power-dict-'));
  writeFileSync(join(bin, 'ffmpeg'), '#!/bin/sh\nfor a; do last=$a; done\ncp "$5" "$last"\n'); chmodSync(join(bin, 'ffmpeg'), 0o755);
  writeFileSync(join(bin, 'whisper'), '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = -of ] && out=$2; shift; done\nprintf "你好\\n 世界\\n" > "$out.txt"\n'); chmodSync(join(bin, 'whisper'), 0o755);
  writeFileSync(join(bin, 'm.bin'), 'x');
  Object.assign(process.env, { POWVY_FFMPEG: join(bin, 'ffmpeg'), POWVY_WHISPER_CLI: join(bin, 'whisper'), POWVY_WHISPER_MODEL: join(bin, 'm.bin') });
  try {
    const { transcribe } = await import('./dictate.mjs');
    assert.equal(await transcribe(Buffer.from('x')), '你好 世界');
    await assert.rejects(transcribe(Buffer.alloc(0)), /录音为空/);
  } finally { rmSync(bin, { recursive: true, force: true }); }
});
