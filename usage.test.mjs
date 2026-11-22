import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {claudeRateEvent,claudeUsage,recordClaudeLimits} from './usage.mjs';
import {PARSERS} from './engines.mjs';

test('Claude CLI rejection overrides a widget snapshot, then expires or clears on newer allowance',t=>{
  const home=mkdtempSync(join(tmpdir(),'power-usage-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const resets=1800000000000, now=resets-10000;
  const cached={savedAt:now+1,fiveHour:{usedPercent:28,resetsAt:resets}};
  const info={status:'rejected',rateLimitType:'five_hour',resetsAt:resets/1000,unifiedWindows:{
    five_hour:{status:'rejected',utilization:1,resetsAt:resets/1000},
    seven_day:{status:'allowed',utilization:.21,resetsAt:(resets+60000)/1000},
  }};
  recordClaudeLimits(home,claudeRateEvent(info,now));
  const current=claudeUsage(home,cached,now+2);
  assert.equal(current.fiveHour.status,'rejected');
  assert.equal(current.fiveHour.usedPercent,100);
  assert.equal(current.fiveHour.resetsAt,resets);
  assert.equal(current.week.usedPercent,21);
  assert.equal(claudeUsage(home,cached,resets).fiveHour,null);
  recordClaudeLimits(home,claudeRateEvent({rateLimitType:'five_hour',status:'allowed',utilization:0,resetsAt:resets/1000},now+4));
  recordClaudeLimits(home,claudeRateEvent(info,now));
  assert.equal(claudeUsage(home,cached,now+5).fiveHour.status,'allowed');
});

test('Claude structured rejection is attached to a failed result even when subtype is success',()=>{
  const state={}, events=[], emit=e=>events.push(e);
  PARSERS.claude({type:'rate_limit_event',rate_limit_info:{status:'rejected',rateLimitType:'five_hour',resetsAt:1800000000}},emit,state);
  PARSERS.claude({type:'result',subtype:'success',is_error:true,result:'Quota denied'},emit,state);
  assert.equal(events[0].quota.resetsAt,1800000000000);
  assert.equal(state.error,'Quota denied');
});
