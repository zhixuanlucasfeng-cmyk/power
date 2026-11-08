// Dictation (like Orca's): the page records the microphone, this transcribes it locally with whisper.cpp + ffmpeg.
// Audio never leaves the Mac; the temp files are removed afterwards.
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';

const which = (names) => { for (const d of (process.env.PATH || '').split(':').concat(['/usr/local/bin', '/opt/homebrew/bin'])) for (const n of names) if (existsSync(join(d, n))) return join(d, n); return null; };
const run = (bin, args) => new Promise((resolve, reject) => execFile(bin, args, { timeout: 120000, maxBuffer: 8 << 20 }, (e, out, err) => e ? reject(new Error((err || e.message).trim().split('\n').slice(-1)[0])) : resolve(out)));

export function tools() {
  const whisper = process.env.POWVY_WHISPER_CLI || which(['whisper-cli']), ffmpeg = process.env.POWVY_FFMPEG || which(['ffmpeg']);
  let model = process.env.POWVY_WHISPER_MODEL || null;
  if (!model && whisper) { try { model = join(dirname(dirname(realpathSync(whisper))), 'share', 'whisper-cpp', 'ggml-base.bin'); } catch {} }
  return { whisper, ffmpeg, model: model && existsSync(model) ? model : null };
}

export async function transcribe(audio, lang = 'auto') {
  const t = tools();
  if (!t.whisper || !t.ffmpeg) throw new Error('听写需要 whisper-cli 和 ffmpeg（brew install whisper-cpp ffmpeg）');
  if (!t.model) throw new Error('找不到 Whisper 模型（ggml-base.bin）');
  if (!audio?.length || audio.length > 25 << 20) throw new Error('录音为空或太长');
  if (!/^(auto|zh|en|ja)$/.test(lang)) lang = 'auto';
  const dir = mkdtempSync(join(tmpdir(), 'powvy-dictate-'));
  try {
    writeFileSync(join(dir, 'in.audio'), audio);
    await run(t.ffmpeg, ['-y', '-loglevel', 'error', '-i', join(dir, 'in.audio'), '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', join(dir, 'in.wav')]);
    await run(t.whisper, ['-m', t.model, '-l', lang, '-nt', '-otxt', '-of', join(dir, 'out'), '-f', join(dir, 'in.wav')]);
    return readFileSync(join(dir, 'out.txt'), 'utf8').replace(/\s*\n\s*/g, ' ').trim();
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
