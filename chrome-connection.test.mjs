import {test} from 'node:test';import assert from 'node:assert/strict';import * as chrome from './chrome-connection.mjs';
test('extension timeout releases caller, reuses one handshake and accepts delayed connection',async()=>{
 assert.equal(typeof chrome.createChromeConnector,'function');
 let openCount=0,resolve,closed=0;const connector=chrome.createChromeConnector({timeoutMs:15,open:()=>{openCount++;return new Promise(r=>resolve=r);}});
 await assert.rejects(connector.connect('out','Profile 4'),/扩展.*连接/);
 await assert.rejects(connector.connect('out','Profile 4'),/扩展.*连接/);assert.equal(openCount,1);
 const connected={context:{},disconnect:async()=>{closed++;}};resolve(connected);
 assert.equal(await connector.connect('out','Profile 4'),connected);assert.equal(connector.status(),'connected');
 await connector.close();assert.equal(closed,1);assert.equal(connector.status(),'disconnected');
});
test('cancelled caller does not poison other waiters; closing during handshake rejects a late attachment',async()=>{
 assert.equal(typeof chrome.createChromeConnector,'function');
 let resolve,closed=0;const connector=chrome.createChromeConnector({timeoutMs:100,open:()=>new Promise(r=>resolve=r)}),ac=new AbortController();
 const waiting=connector.connect('out','Profile 4',ac.signal);ac.abort();await assert.rejects(waiting,/abort/i);
 await connector.close();resolve({context:{},disconnect:async()=>{closed++;}});await new Promise(r=>setImmediate(r));assert.equal(closed,1);assert.equal(connector.status(),'disconnected');
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrowser } from './browser.mjs';
test('browser connection choice persists and rejects unknown modes',async()=>{
 const home=mkdtempSync(join(tmpdir(),'power-chrome-'));const b=createBrowser({home});
 try {
  assert.equal(b.status().mode,'managed');
  await b.panel('configure',{mode:'extension'});
  assert.equal(b.status().mode,'extension');
  assert.equal(createBrowser({home}).status().mode,'extension');
  await assert.rejects(b.panel('configure',{mode:'anything'}),/模式/);
  await b.panel('configure',{mode:'managed'});
  assert.equal(b.status().mode,'managed');
 } finally {await b.close();rmSync(home,{recursive:true,force:true});}
});
