import { createServer, request } from 'node:http';
import { connect } from 'node:net';
// Separate origin from Power: deployed code never receives Power's UI privileges.
export async function createDeploymentProxy({port=0,target}) {
  const sockets=new Set();
  const server=createServer((req,res)=>{
    const upstreamPort=target();
    if(!upstreamPort){res.writeHead(503,{'Content-Type':'text/plain; charset=utf-8'});return res.end('应用尚未运行；请在 Power 检查部署状态。');}
    const upstream=request({host:'127.0.0.1',port:upstreamPort,method:req.method,path:req.url,headers:{...req.headers,'x-forwarded-proto':'http','x-forwarded-host':req.headers.host}},reply=>{res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);});
    upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end('应用连接失败；请查看运行日志。');});
    upstream.setTimeout(120000,()=>upstream.destroy());req.on('aborted',()=>upstream.destroy());res.on('close',()=>upstream.destroy());req.pipe(upstream);
  });
  server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));});
  server.on('upgrade',(req,socket,head)=>{
    const port=target();if(!port)return socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
    const upstream=connect(port,'127.0.0.1',()=>{upstream.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${req.rawHeaders.reduce((a,v,i)=>i%2?a+v+'\r\n':a+v+': ','')}\r\n`);if(head.length)upstream.write(head);socket.pipe(upstream);upstream.pipe(socket);});
    upstream.on('error',()=>socket.destroy());socket.on('error',()=>upstream.destroy());socket.on('close',()=>upstream.destroy());
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});
  return {port:server.address().port,close:()=>new Promise(resolve=>{for(const s of sockets)s.destroy();server.close(resolve);})};
}
