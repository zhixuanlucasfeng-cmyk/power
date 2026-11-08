// Adapter to the extension bridge shipped with our lockfile-pinned Playwright.
// Keep this dependency in one place: it shares the approved tab group, not cookies.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export const extensionInstallURL = 'https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm';
export async function connectExistingChrome(outputDir,profileDirName) {
  const { tools } = require('playwright-core/lib/coreBundle');
  const options = { extension: true, browser: 'chrome', outputDir, profileDirName };
  const config = await tools.resolveCLIConfigForMCP(options, {});
  const { browser } = await tools.createBrowserWithInfo(config,
    {clientName:'Power',clientVersion:'1.0.0',cwd:outputDir},options,
    {title:'Power',workspaceDir:outputDir});
  const context = browser.contexts()[0];
  if (!context) { await browser.close(); throw new Error('Chrome 没有提供可连接的标签页'); }
  // Closing an attached Playwright browser disconnects the CDP transport.
  return {context, disconnect:()=>browser.close()};
}

// The official extension waits indefinitely for its browser-side connection. Bound
// each caller without launching another consent page on every retry. A late
// connection remains reusable; closing this connector discards a late attachment.
export function createChromeConnector({open=connectExistingChrome,timeoutMs=25000}={}) {
  let pending=null,attached=null;
  return {
    status:()=>attached?'connected':pending?'connecting':'disconnected',
    async connect(outputDir,profileDirName,signal){
      signal?.throwIfAborted();
      if(!pending){
        const attempt=Promise.resolve().then(()=>open(outputDir,profileDirName));pending=attempt;
        void attempt.then(value=>{if(pending===attempt)attached=value;else return value.disconnect();},()=>{if(pending===attempt)pending=null;}).catch(()=>{});
      }
      const current=pending;
      return new Promise((resolve,reject)=>{
        const finish=(fn,value)=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);fn(value);};
        const abort=()=>finish(reject,signal.reason||Error('Connection aborted'));
        const timer=setTimeout(()=>finish(reject,Error('Chrome 扩展尚未连接。已保留同一个连接请求，未打开新标签页；这不是 Reddit 登录或验证码错误。')),timeoutMs);
        signal?.addEventListener('abort',abort,{once:true});
        current.then(value=>pending===current?finish(resolve,value):finish(reject,Error('Chrome 连接已取消')),error=>finish(reject,error));
        if(signal?.aborted)abort();
      });
    },
    async close(){const old=attached;pending=null;attached=null;await old?.disconnect();},
  };
}
