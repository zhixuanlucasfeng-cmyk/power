import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
const mod=await import('./teams.mjs').catch(()=>({}));
function fixture(t){assert.equal(typeof mod.createTeams,'function');const home=mkdtempSync(join(tmpdir(),'power-teams-'));let rows=[];const jobs={list:()=>structuredClone(rows),start:async x=>{const j={id:'job'+rows.length,status:'queued',team:x.team,dir:x.dir,childThread:'thread'+rows.length};rows.push(j);return [j];},cancel:id=>{rows.find(x=>x.id===id).status='cancelled';}};const opts={home,jobs:()=>jobs,characters:()=>['lead','a','b','makima'].map(id=>({id}))};const store=mod.createTeams(opts);t.after(()=>{store.close();rmSync(home,{recursive:true,force:true});});const team=store.create({name:'Demo',goal:'Build and verify',dir:home,isolate:false,lead:'lead',members:['a','b']});return {store,team,rows,opts};}
test('dependencies and claims reject invalid graphs, cross-member writes and double ownership',t=>{const {store,team}=fixture(t);const a=store.action(team.id,'lead',{action:'add',title:'A',prompt:'do A',assignee:'a'});const b=store.action(team.id,'lead',{action:'add',title:'B',prompt:'do B',dependencies:[a.id]});assert.throws(()=>store.action(team.id,'lead',{action:'update',taskId:a.id,dependencies:[b.id]}),/循环/);assert.throws(()=>store.action(team.id,'a',{action:'add',title:'bad',prompt:'bad'}),/队长/);assert.throws(()=>store.action(team.id,'b',{action:'claim',taskId:a.id}),/指定/);store.action(team.id,'a',{action:'claim',taskId:a.id});assert.throws(()=>store.action(team.id,'a',{action:'claim',taskId:a.id}),/认领/);assert.throws(()=>store.action(team.id,'b',{action:'claim',taskId:b.id}),/依赖/);assert.throws(()=>store.action(team.id,'outsider',{action:'status'}),/成员/);});
test('mailboxes deliver to recipient, deduplicate ids and reject acknowledgments by another member',t=>{const {store,team}=fixture(t);const args={action:'send',to:'b',text:'hello',requestId:'unique'};const m=store.action(team.id,'a',args);assert.equal(store.action(team.id,'a',args).id,m.id);assert.equal(store.action(team.id,'b',{action:'inbox'}).filter(x=>x.id===m.id).length,1);assert.equal(store.action(team.id,'a',{action:'inbox'}).length,0);assert.throws(()=>store.action(team.id,'a',{action:'ack',messageIds:[m.id]}),/收件人/);store.action(team.id,'b',{action:'ack',messageIds:[m.id]});assert.equal(store.action(team.id,'b',{action:'inbox'}).length,0);});
test('single service lock, pause and restart preserve state without replaying work',async t=>{const {store,team,opts,rows}=fixture(t);assert.throws(()=>mod.createTeams(opts),/占用/);store.action(team.id,'user',{action:'pause'});await store.tick();assert.equal(rows.length,0);store.action(team.id,'user',{action:'continue'});await Promise.all([store.tick(),store.tick()]);assert.equal(rows.length,1);store.close();const next=mod.createTeams(opts);t.after(()=>next.close());await next.tick();assert.equal(rows.length,1);assert.equal(next.get(team.id).status,'paused');});
test('failed validation cannot unlock dependencies; verified completion can',async t=>{const {store,team,rows}=fixture(t);store.action(team.id,'lead',{action:'add',title:'A',prompt:'A',assignee:'a'});const a=store.get(team.id).tasks[0];store.action(team.id,'lead',{action:'add',title:'B',prompt:'B',assignee:'b',dependencies:[a.id]});await store.tick();const aj=rows.find(j=>j.team.taskId===a.id);assert.ok(aj);aj.status='completed';aj.verified=false;aj.result='just text';await store.tick();assert.equal(store.get(team.id).tasks[0].status,'blocked');assert.equal(rows.some(j=>j.team.memberId==='b'),false);store.action(team.id,'user',{action:'resume',taskId:a.id});await store.tick();const aj2=rows.findLast(j=>j.team.taskId===a.id);aj2.status='completed';aj2.verified=true;aj2.result='tested';aj2.checks=[{status:'passed'}];await store.tick();assert.equal(store.get(team.id).tasks[0].status,'completed');assert.ok(rows.find(j=>j.team.memberId==='b'));});
test('crash between dispatch reservation and job binding is recoverable without duplicate start',async t=>{const {store,team,rows,opts}=fixture(t);await store.tick();store.close();const fs=await import('node:fs');const path=join(opts.home,'teams',team.id+'.json'),data=JSON.parse(fs.readFileSync(path));data.members[0].activeJob=null;data.members[0].dispatching=true;fs.writeFileSync(path,JSON.stringify(data));rows[0].status='interrupted';const next=mod.createTeams(opts);t.after(()=>next.close());await next.tick();assert.equal(next.get(team.id).members[0].lastJob,rows[0].id);assert.equal(next.get(team.id).members[0].state,'blocked');assert.equal(rows.length,1);});
test('cancelling while dispatch is awaiting a job cancels the late job',async t=>{const {store,team,rows,opts}=fixture(t);const jobs=opts.jobs(),original=jobs.start;let release;jobs.start=async args=>{await new Promise(r=>release=r);return original(args);};const tick=store.tick();store.action(team.id,'user',{action:'cancel'});release();await tick;assert.equal(rows[0].status,'cancelled');});
test('a lead answer without integration checks cannot complete an entire team',async t=>{const {store,team,rows}=fixture(t);const a=store.action(team.id,'lead',{action:'add',title:'A',prompt:'A',assignee:'a'});await store.tick();const aj=rows.find(x=>x.team.taskId===a.id);aj.status='completed';aj.verified=true;aj.checks=[{status:'passed'}];await store.tick();store.action(team.id,'lead',{action:'finish',summary:'All done'});const lead=rows.find(x=>x.team.memberId==='lead');lead.status='answered';lead.verified=true;lead.checks=[];await store.tick();assert.notEqual(store.get(team.id).status,'completed');});

test('broadcast delivers once to every member and dispatch failures reach the lead',async t=>{const {store,team,opts}=fixture(t);store.action(team.id,'user',{action:'send',to:'all',text:'hello everyone',requestId:'broadcast'});store.action(team.id,'user',{action:'send',to:'all',text:'hello everyone',requestId:'broadcast'});assert.equal(store.get(team.id).messages.filter(x=>x.requestId==='broadcast').length,3);store.action(team.id,'lead',{action:'add',title:'A',prompt:'A',assignee:'a'});opts.jobs().start=async()=>{throw Error('worktree failed');};await store.tick();assert.ok(store.get(team.id).messages.some(x=>x.to==='lead'&&x.from==='system'&&x.text.includes('worktree failed')));});
test('a user message can wake a blocked member without replaying blocked work',async t=>{const {store,team,rows}=fixture(t);const task=store.action(team.id,'lead',{action:'add',title:'A',prompt:'A',assignee:'a'});await store.tick();const j=rows.find(x=>x.team.taskId===task.id);j.status='failed';await store.tick();store.action(team.id,'user',{action:'send',to:'a',text:'Explain the failure'});await store.tick();assert.equal(rows.findLast(x=>x.team.memberId==='a').team.kind,'message');assert.equal(store.get(team.id).tasks[0].status,'blocked');});
test('large queued messages are delivered in bounded batches without losing later messages',async t=>{const {store,team,opts,rows}=fixture(t);const prompts=[];const start=opts.jobs().start;opts.jobs().start=async args=>{prompts.push(args.tasks[0].prompt);return start(args);};for(let n=0;n<5;n++)store.action(team.id,'user',{action:'send',to:'b',text:String(n)+'x'.repeat(11999)});await store.tick();let saved=store.get(team.id);assert.equal(saved.messages.filter(x=>x.to==='b'&&x.status==='queued').length,3);assert.ok(prompts.every(x=>x.length<=64000));const j=rows.find(x=>x.team.memberId==='b');j.status='answered';j.verified=true;await store.tick();saved=store.get(team.id);assert.equal(saved.messages.filter(x=>x.to==='b'&&x.status==='queued').length,1);});
test('lead reassigning a blocked task restarts that member once with updated requirements',async t=>{const {store,team,rows}=fixture(t);const task=store.action(team.id,'lead',{action:'add',title:'A',prompt:'old',assignee:'a'});await store.tick();rows.find(x=>x.team.taskId===task.id).status='failed';await store.tick();store.action(team.id,'lead',{action:'update',taskId:task.id,prompt:'corrected'});await store.tick();assert.equal(rows.filter(x=>x.team.taskId===task.id).length,2);});
test('all thirteen characters fit in one team and a full job queue defers work without failure',async t=>{
 const home=mkdtempSync(join(tmpdir(),'power-crew-'));const chars=Array.from({length:13},(_,i)=>({id:'role'+i}));const rows=Array.from({length:12},(_,i)=>({id:'busy'+i,status:'running'}));let starts=0;
 const store=mod.createTeams({home,characters:()=>chars,jobs:()=>({list:()=>rows,start:async args=>{starts++;const j={id:'new',status:'queued',team:args.team};rows.push(j);return[j];}})});t.after(()=>{store.close();rmSync(home,{recursive:true,force:true});});
 const team=store.create({name:'Full cast',goal:'Review Power',dir:home,lead:chars[0].id,members:chars.slice(1).map(x=>x.id)});assert.equal(team.members.length,13);
 await store.tick();assert.equal(starts,0);assert.equal(store.get(team.id).members[0].state,'idle');assert.equal(store.get(team.id).messages[0].status,'queued');rows[0].status='completed';await store.tick();assert.equal(starts,1);
 assert.throws(()=>store.create({name:'Duplicate',goal:'x',dir:home,lead:'role0',members:['role0']}));
});
test('continuous CEO routes only registered project work and resumes safely after restart',async t=>{
 const {store,opts,rows}=fixture(t);const fs=await import('node:fs');const project=join(opts.home,'registered');fs.mkdirSync(project);
 const team=store.create({name:'Portfolio',goal:'Delegate',dir:opts.home,lead:'lead',members:['a','b'],continuous:true,projectDirs:[project]});
 assert.throws(()=>store.action(team.id,'lead',{action:'finish',summary:'done'}),/持续团队/);
 assert.throws(()=>store.action(team.id,'lead',{action:'add',title:'Bad',prompt:'work',dir:'/tmp',assignee:'a'}),/清单/);
 const task=store.action(team.id,'lead',{action:'add',title:'Project task',prompt:'work',dir:project,assignee:'a'});
 await store.tick();assert.equal(rows.find(j=>j.team.taskId===task.id).dir,fs.realpathSync(project));
 store.close();const next=mod.createTeams(opts);t.after(()=>next.close());assert.equal(next.get(team.id).status,'paused');
 next.resumeSafe();assert.equal(next.get(team.id).status,'paused');
});
test('idle continuous team resumes its queued CEO review after restart',t=>{
 const {store,opts}=fixture(t);const team=store.create({name:'Portfolio',goal:'Delegate',dir:opts.home,lead:'lead',members:['a'],continuous:true});store.close();
 const next=mod.createTeams(opts);t.after(()=>next.close());assert.equal(next.get(team.id).status,'paused');next.resumeSafe();assert.equal(next.get(team.id).status,'active');assert.equal(next.get(team.id).messages[0].status,'queued');
});
test('team status distinguishes queued jobs from work actually running',async t=>{
 const {store,team,rows}=fixture(t);const task=store.action(team.id,'lead',{action:'add',title:'A',prompt:'work',assignee:'a'});await store.tick();
 assert.equal(store.get(team.id).tasks.find(x=>x.id===task.id).status,'queued');
 assert.equal(store.get(team.id).members.find(x=>x.id==='a').state,'queued');
 rows.find(x=>x.team.taskId===task.id).status='running';
 assert.equal(store.get(team.id).tasks.find(x=>x.id===task.id).status,'running');
});
test('restart resumes CEO oversight without replaying an interrupted employee job',async t=>{
 const {store,opts,rows}=fixture(t);const team=store.create({name:'Portfolio',goal:'Delegate',dir:opts.home,lead:'lead',members:['a'],continuous:true});const task=store.action(team.id,'lead',{action:'add',title:'A',prompt:'work',assignee:'a'});await store.tick();
 rows.find(j=>j.team.taskId===task.id).status='interrupted';Object.assign(rows.find(j=>j.team.teamId===team.id&&j.team.memberId==='lead'),{status:'answered',verified:true});store.close();const next=mod.createTeams(opts);t.after(()=>next.close());next.resumeSafe();
 assert.equal(next.get(team.id).status,'active');assert.equal(next.get(team.id).tasks.find(x=>x.id===task.id).status,'interrupted');assert.equal(rows.filter(j=>j.team.taskId===task.id).length,1);
});
test('an honestly skipped coordination message is visible to the lead and does not block the employee',async t=>{
 const {store,team,rows}=fixture(t);const msg=store.action(team.id,'user',{action:'send',to:'a',text:'Review if needed'});await store.tick();
 Object.assign(rows.find(j=>j.team.memberId==='a'),{status:'skipped',verified:true,result:'No confirmed defect'});await store.tick();
 const state=store.get(team.id);assert.equal(state.members.find(m=>m.id==='a').state,'idle');assert.equal(state.messages.find(m=>m.id===msg.id).status,'processed');assert.ok(state.messages.some(m=>m.to==='lead'&&m.text.includes('No confirmed defect')));
});
test('continuous team: idle CEO is nudged once per interval and a blocked member still takes new work',async t=>{
 const {store,opts,rows}=fixture(t);const team=store.create({name:'Loop',goal:'Delegate',dir:opts.home,lead:'lead',members:['a'],continuous:true,projectDirs:[]});
 await store.tick();const finish=()=>rows.forEach(j=>{if(j.status==='queued'){j.status='answered';j.verified=true;}});finish();await store.tick();
 const wakes=()=>store.get(team.id).messages.filter(x=>x.from==='system'&&x.text.startsWith('团队当前空闲')).length;
 assert.equal(wakes(),1);await store.tick();finish();await store.tick();await store.tick();assert.equal(wakes(),1);
 const x=store.action(team.id,'lead',{action:'add',title:'A',prompt:'A',assignee:'a'});await store.tick();const aj=rows.find(j=>j.team.taskId===x.id);aj.status='failed';await store.tick();
 assert.equal(store.get(team.id).members.find(m=>m.id==='a').state,'blocked');
 const y=store.action(team.id,'lead',{action:'add',title:'B',prompt:'B',assignee:'a'});await store.tick();assert.ok(rows.some(j=>j.team.taskId===y.id));
});
test('owner enables CEO delegation scoped to one team and revokes delegated access',t=>{
 const {store,opts}=fixture(t);
 const team=store.create({name:'Company',goal:'Run projects',dir:opts.home,lead:'makima',members:['a','b'],continuous:true});
 const grant={action:'grant_tools',memberId:'a',tools:['project_inventory']};
 const actor=memberId=>({teamId:team.id,memberId});
 assert.throws(()=>store.action(team.id,'makima',grant),/未获/);
 assert.throws(()=>store.action(team.id,'makima',{action:'ceo_access',enabled:true}),/本机用户/);
 store.action(team.id,'user',{action:'ceo_access',enabled:true});
 assert.equal(store.ceoTeam().id,team.id);
 store.authorize(actor('makima'),'project_inventory');
 assert.throws(()=>store.action(team.id,'a',grant),/未获/);
 assert.throws(()=>store.action(team.id,'makima',{...grant,memberId:'lead'}),/成员/);
 assert.throws(()=>store.action(team.id,'makima',{...grant,tools:['connector']}),/可委派/);
 store.action(team.id,'makima',grant);
 store.authorize(actor('a'),'project_inventory');
 assert.throws(()=>store.authorize(actor('b'),'project_inventory'),/工具权限/);
 assert.equal(store.get(team.id).permissionHistory[0].actor,'makima');
 store.action(team.id,'makima',{...grant,action:'revoke_tools'});
 assert.throws(()=>store.authorize(actor('a'),'project_inventory'),/工具权限/);
 store.action(team.id,'makima',grant);
 store.action(team.id,'user',{action:'ceo_access',enabled:false});
 assert.equal(store.ceoTeam(),null);
 assert.throws(()=>store.authorize(actor('a'),'project_inventory'),/工具权限/);
});

test('owner can make a continuous lead review on request while assigned employees keep working', async t=>{
 const {store,opts,rows}=fixture(t);
 const team=store.create({name:'Projects',goal:'Review by request',dir:opts.home,lead:'makima',members:['a'],continuous:true});
 const set={action:'lead_review_on_request',enabled:true};
 assert.throws(()=>store.action(team.id,'makima',set),/用户/);
 store.action(team.id,'user',set);
 await store.tick();
 const leadJob=rows.find(j=>j.team.teamId===team.id&&j.team.memberId==='makima');
 Object.assign(leadJob,{status:'answered',verified:true});
 const work=store.action(team.id,'user',{action:'add',title:'A',prompt:'Implement A',assignee:'a'});
 await store.tick();
 const employeeJob=rows.find(j=>j.team.taskId===work.id);
 assert.ok(employeeJob);
 Object.assign(employeeJob,{status:'completed',verified:true,result:'Tested'});
 const mail=store.action(team.id,'a',{action:'send',to:'makima',text:'Weekly progress'});
 await store.tick();
 assert.equal(store.get(team.id).messages.find(m=>m.id===mail.id).status,'queued');
 assert.equal(rows.filter(j=>j.team.teamId===team.id&&j.team.memberId==='makima').length,1);
 const request=store.action(team.id,'user',{action:'send',to:'makima',text:'Review now'});
 await store.tick();
 const review=rows.findLast(j=>j.team.teamId===team.id&&j.team.memberId==='makima');
 assert.ok(review.team.messageIds.includes(request.id));
 assert.ok(review.team.messageIds.includes(mail.id));
});

test('agents see a compact team status and can request one task with full logs',async t=>{
 const {store,team,rows}=fixture(t);
 const a=store.action(team.id,'lead',{action:'add',title:'A',prompt:'A long prior prompt',assignee:'a'});
 await store.tick();
 const finished=rows.find(j=>j.team.taskId===a.id);
 const output='TEST ORIGINAL OUTPUT '.repeat(700);
 Object.assign(finished,{status:'completed',verified:true,result:'Fixed it',checks:[{name:'unit',status:'passed',output}],dir:'/isolated/task-a'});
 await store.tick();
 const privateMail=store.action(team.id,'user',{action:'send',to:'b',text:'Separate message that does not belong in general status'});
 const brief=store.action(team.id,'lead',{action:'status'});
 assert.equal(brief.tasks[0].status,'completed');
 assert.equal(brief.tasks[0].worktree,'/isolated/task-a');
 assert.equal(brief.tasks[0].checkCount,1);
 assert.doesNotMatch(JSON.stringify(brief),/TEST ORIGINAL OUTPUT|Separate message|A long prior prompt/);
 assert.equal(store.action(team.id,'lead',{action:'status',taskId:a.id}).checks[0].output,output);
 assert.equal(store.get(team.id).messages.find(m=>m.id===privateMail.id).text,privateMail.text);
 assert.equal(store.get(team.id).tasks[0].checks[0].output,output);
});

test('review-on-request CEO still wakes after a long idle and only Codex employees are suggested',async t=>{
 const {store,opts,rows}=fixture(t);const chars=opts.characters;opts.characters=()=>[...chars(),{id:'a',engine:'codex'}];
 const team=store.create({name:'Co',goal:'Run projects',dir:opts.home,lead:'makima',members:['a','b'],continuous:true});
 store.action(team.id,'user',{action:'lead_review_on_request',enabled:true});
 await store.tick();rows.forEach(j=>Object.assign(j,{status:'answered',verified:true}));await store.tick();
 store.action(team.id,'a',{action:'send',to:'makima',text:'old notice'});
 const wakes=()=>store.get(team.id).messages.filter(x=>String(x.requestId||'').startsWith('idle-wake:'));
 await store.tick();assert.equal(wakes().length,0,'no wake before 3h');
 const fs=await import('node:fs');const path=join(opts.home,'teams',team.id+'.json');store.close();
 const data=JSON.parse(fs.readFileSync(path));data.lastIdleWake=Date.now()-4*3600e3;fs.writeFileSync(path,JSON.stringify(data));
 const again=mod.createTeams(opts);t.after(()=>again.close());again.resumeSafe();await again.tick();
 const w=again.get(team.id).messages.filter(x=>String(x.requestId||'').startsWith('idle-wake:'));
 assert.equal(w.length,1);assert.match(w[0].text,/Codex 员工：a。/);assert.doesNotMatch(w[0].text,/b、|、b/);
 const lead=rows.findLast(j=>j.team.memberId==='makima');assert.ok(lead.team.messageIds.includes(w[0].id),'wake reaches the lead');
});

test('a redispatched task resumes in its own worktree, not the member\'s latest other job',async t=>{
 const {store,team,opts,rows}=fixture(t);const seen=[];const jobs=opts.jobs(),start=jobs.start;jobs.start=async a=>{seen.push(a);const r=await start(a);r[0].repo=a.dir;return r;};
 const first=store.action(team.id,'lead',{action:'add',title:'A',prompt:'A',assignee:'a'});await store.tick();
 const aj=rows.find(j=>j.team.taskId===first.id);aj.status='failed';await store.tick();
 const other=store.action(team.id,'lead',{action:'add',title:'B',prompt:'B',assignee:'a'});await store.tick();
 const bj=rows.find(j=>j.team.taskId===other.id);Object.assign(bj,{status:'completed',verified:true,checks:[{status:'passed'}]});await store.tick();
 store.action(team.id,'lead',{action:'update',taskId:first.id,prompt:'A again'});await store.tick();
 assert.equal(seen.at(-1).reuse?.id,aj.id);
});

test('a blocked task reassigned to another member starts fresh instead of reusing the first member\'s worktree',async t=>{
 const {store,team,opts,rows}=fixture(t);const seen=[];const jobs=opts.jobs(),start=jobs.start;jobs.start=async a=>{seen.push(a);const r=await start(a);r[0].repo=a.dir;return r;};
 const task=store.action(team.id,'lead',{action:'add',title:'A',prompt:'A',assignee:'a'});await store.tick();
 rows.find(j=>j.team.taskId===task.id).status='failed';await store.tick();
 store.action(team.id,'lead',{action:'update',taskId:task.id,assignee:'b',prompt:'A by b'});await store.tick();
 const last=seen.at(-1);assert.equal(last.team.memberId,'b');assert.equal(last.reuse??null,null);
});
