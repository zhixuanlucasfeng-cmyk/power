import { test } from 'node:test';
import assert from 'node:assert/strict';
import { processIdentity, runnerAlive } from './process-identity.mjs';
test('matching live process blocks resume, reused PID identity does not',()=>{
 const identity=processIdentity(process.pid);assert.ok(identity);
 assert.equal(runnerAlive({pid:process.pid,identity}),true);
 assert.equal(runnerAlive({pid:process.pid,identity:'old boot / another process'}),false);
 assert.equal(runnerAlive(null),false);
});
