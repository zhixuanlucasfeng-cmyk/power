import {test} from 'node:test';import assert from 'node:assert/strict';
import {beginTask,taskAction,reviewTask,settleTask} from './task-flow.mjs';
function fixture(){const thread={dir:'/tmp'};beginTask(thread,'Publish');thread.task.publicationRequired={account:'JaneDoe886',domain:'dryruncs.com'};return {thread,roots:[],artifacts:{},emit(){},signal:new AbortController().signal};}
test('publication cannot pass on a checked skip report or answer kind',async()=>{
 const o=fixture();o.thread.task.checks.push({attempt:1,status:'passed',name:'file readable'});
 await assert.rejects(taskAction(o,{action:'finish',summary:'Skipped, no post'}),/发布|帖子/);
 o.thread.task.checks=[];await assert.rejects(taskAction(o,{action:'finish',kind:'answer',summary:'No post'}),/发布|帖子/);
 await taskAction(o,{action:'finish',outcome:'blocked',summary:'Chrome connection pending'});
 assert.equal(reviewTask(o.thread).ok,true);settleTask(o.thread);assert.equal(o.thread.task.status,'blocked');
 beginTask(o.thread,'continue',true);assert.equal(o.thread.task.attempt,2);
});
test('publication requires same-post title, author, body and permalink assertions',async()=>{
 const o=fixture(),url='https://old.reddit.com/r/IMadeThis/comments/abc123/a_title/';
 const values={title:'A tested project update',author:'JaneDoe886',body:'I built https://dryruncs.com. This is a genuine tested example with reproducible steps and limitations.',permalink:'https://redd.it/abc123'};
 for(const [part,value] of Object.entries(values))await taskAction(o,{action:'browser_check',evidence:{name:'publication-'+part,passed:true,url,expected:value,actual:value}});
 await taskAction(o,{action:'finish',summary:'Published https://redd.it/abc123'});assert.equal(reviewTask(o.thread).ok,true);settleTask(o.thread);assert.equal(o.thread.task.status,'completed');
 o.thread.task.status='running';o.thread.task.checks[0].browserUrl='https://reddit.com/r/Other/comments/other123/title/';
 await assert.rejects(taskAction(o,{action:'finish',summary:'Published'}),/发布|帖子/);
});
