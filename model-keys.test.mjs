import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, statSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModelKeys } from './model-keys.mjs';

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'power-keys-'));
  const bin = join(home, 'codex-stub');
  writeFileSync(bin, `#!/usr/bin/env node\nconst fs=require('fs');const path=require('path');const home=process.env.CODEX_HOME;const data=fs.readFileSync(0,'utf8');if(process.argv.includes('--with-api-key')){if(data.includes('bad'))process.exit(1);fs.writeFileSync(path.join(home,'auth.json'),JSON.stringify({key:data.trim()}));}else if(process.argv.includes('exec')){if(!fs.existsSync(path.join(home,'auth.json')))process.exit(1);process.stdout.write('ok\\n');}else process.exit(1);`, {mode:0o700});
  return {home, bin, keys:createModelKeys({home,findBin:()=>bin}), close:()=>rmSync(home,{recursive:true,force:true})};
}

test('Codex key is isolated and failed replacement retains old key', async()=>{
  const f=fixture();try {
    await f.keys.save('openai','sk-good-1');
    assert.equal(f.keys.status().openai,true);
    const dir=join(f.home,'model-auth','codex-api');
    assert.equal(readFileSync(join(dir,'auth.json'),'utf8').includes('sk-good-1'),true);
    assert.equal(statSync(join(dir,'auth.json')).mode & 0o077,0);
    assert.match(readFileSync(join(dir,'config.toml'),'utf8'),/cli_auth_credentials_store = "file"/);
    await assert.rejects(f.keys.save('openai','sk-bad-2'));
    assert.match(readFileSync(join(dir,'auth.json'),'utf8'),/sk-good-1/);
    assert.equal(f.keys.environment('codex','api').CODEX_HOME,dir);
    assert.equal(f.keys.environment('codex','login').CODEX_HOME,undefined);
    const codexEnv=f.keys.environment('codex','api',{OPENAI_BASE_URL:'https://example.invalid',ANTHROPIC_API_KEY:'other'});
    assert.equal(codexEnv.OPENAI_BASE_URL,undefined);assert.equal(codexEnv.ANTHROPIC_API_KEY,undefined);
    assert.equal(await f.keys.test('openai'),true);
    f.keys.remove('openai');assert.equal(f.keys.status().openai,false);
  } finally {f.close();}
});

test('Anthropic key is private, replaceable, removed, and only selected for API mode', async()=>{
  const f=fixture();try {
    await f.keys.save('anthropic','sk-ant-one');
    const file=join(f.home,'model-auth','anthropic.key');
    assert.equal(statSync(file).mode & 0o077,0);
    assert.equal(f.keys.environment('claude','api').ANTHROPIC_API_KEY,'sk-ant-one');
    assert.equal(f.keys.environment('claude','login').ANTHROPIC_API_KEY,undefined);
    const claudeEnv=f.keys.environment('claude','api',{ANTHROPIC_BASE_URL:'https://example.invalid',OPENAI_API_KEY:'other'});
    assert.equal(claudeEnv.ANTHROPIC_BASE_URL,undefined);assert.equal(claudeEnv.OPENAI_API_KEY,undefined);
    await f.keys.save('anthropic','sk-ant-two');
    assert.equal(readFileSync(file,'utf8'),'sk-ant-two');
    await assert.rejects(f.keys.save('anthropic','bad\nkey'));
    assert.equal(readFileSync(file,'utf8'),'sk-ant-two');
    f.keys.remove('anthropic');assert.equal(existsSync(file),false);
    assert.throws(()=>f.keys.environment('claude','api'),/未配置/);
  } finally {f.close();}
});
