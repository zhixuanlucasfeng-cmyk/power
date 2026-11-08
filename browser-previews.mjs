import {createServer} from 'node:http';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {extname} from 'node:path';
import {scopedFile} from './artifacts.mjs';

// Only explicit, immutable HTML snapshots are served; this is not a directory server.
export function createBrowserPreviews(){
 const pages=new Map();let server,ready;
 return {
  async open(path,roots){
   if(!/\.html?$/i.test(extname(path)))throw Error('本地浏览器预览仅支持 HTML；完整应用请启动本机 HTTP 开发服务器');
   const file=scopedFile(path,roots),data=readFileSync(file);
   if(!data.length)throw Error('HTML 文件为空');
   if(!ready){
    server=createServer((req,res)=>{
     if(req.headers.host!==`127.0.0.1:${server.address().port}`){res.writeHead(403);return res.end();}
     if(!['GET','HEAD'].includes(req.method)){res.writeHead(405);return res.end();}
     const page=pages.get(req.url);if(!page){res.writeHead(404);return res.end();}
     res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
      'Content-Security-Policy':"sandbox allow-scripts allow-same-origin allow-forms; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"});
     res.end(req.method==='HEAD'?undefined:page);
    });
    ready=new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
   }
   await ready;const route='/'+randomUUID()+'/preview.html';
   if([...pages.values()].reduce((n,p)=>n+p.length,0)+data.length>64e6)throw Error('预览总大小达到 64MB，请关闭并重启 Power 释放旧预览');
   pages.set(route,data);
   // Bound memory without evicting pages another active task may be testing.
   if(pages.size>40){pages.delete(route);throw Error('预览数量达到上限，请重启 Power 释放旧预览');}
   return {url:`http://127.0.0.1:${server.address().port}${route}`,path:file,sha256:createHash('sha256').update(data).digest('hex'),note:'仅包含此 HTML 的快照；相对资源和网络请求被禁用。完整应用使用本机 HTTP 开发服务器。'};
  },
  async close(){if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}server=null;ready=null;pages.clear();},
 };
}
