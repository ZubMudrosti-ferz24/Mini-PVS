export type DiagnosticLevel = 'INFO' | 'WARN' | 'ERROR';
export interface DiagnosticEntry { timestamp: string; level: DiagnosticLevel; source: string; message: string; }
const entries: DiagnosticEntry[] = [];
const listeners = new Set<() => void>();
let installed = false;
function redact(s: string): string {
 return s.replace(/(access_token|id_token|refresh_token|client_secret|authorization|password|code_verifier|\bcode)\s*[:=]\s*[^\s&,;]+/gi,'$1=[REDACTED]').replace(/Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi,'Bearer [REDACTED]').replace(/[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/g,'[REDACTED_TOKEN]');
}
function describe(v: unknown): string {
 if(v instanceof Error) return redact([v.name,v.message,v.stack].filter(Boolean).join(' | '));
 if(typeof v==='string') return redact(v);
 try{return redact(JSON.stringify(v,(k,x)=>/token|secret|password|authorization|verifier|oauth.?code/i.test(k)?'[REDACTED]':x)??String(v));}catch{return redact(String(v));}
}
export function diagnosticLog(level: DiagnosticLevel,source: string,message: string,details?: unknown): void {
 entries.push({timestamp:new Date().toISOString(),level,source,message:redact(message+(details===undefined?'':' — '+describe(details)))});
 if(entries.length>1000) entries.splice(0,entries.length-1000);
 listeners.forEach(fn=>fn());
}
export function getDiagnosticEntries(): DiagnosticEntry[]{return [...entries];}
export function clearDiagnosticEntries(): void{entries.length=0;diagnosticLog('INFO','diagnostics','Журнал очищен');}
export function subscribeDiagnostics(fn:()=>void):()=>void{listeners.add(fn);return()=>listeners.delete(fn);}
export function installDiagnostics():void{
 if(installed||typeof window==='undefined')return; installed=true;
 diagnosticLog('INFO','startup','Диагностика запущена',{platform:navigator.platform,language:navigator.language,userAgent:navigator.userAgent,online:navigator.onLine});
 window.addEventListener('error',e=>{
  const t=e.target;
  if(t&&t!==window&&'src'in t){const el=t as HTMLImageElement|HTMLScriptElement|HTMLLinkElement;diagnosticLog('ERROR','resource','Ошибка загрузки ресурса',{tag:el.tagName,url:'src'in el?el.src:(el as HTMLLinkElement).href});return;}
  diagnosticLog('ERROR','window',e.message||'Необработанная ошибка окна',{file:e.filename,line:e.lineno,column:e.colno,error:e.error});
 },true);
 window.addEventListener('unhandledrejection',e=>diagnosticLog('ERROR','promise','Необработанное отклонение Promise',e.reason));
 window.addEventListener('online',()=>diagnosticLog('INFO','network','Сеть доступна'));
 window.addEventListener('offline',()=>diagnosticLog('WARN','network','Сеть недоступна'));
 window.addEventListener('securitypolicyviolation',e=>{
  diagnosticLog('ERROR','csp','Браузер заблокировал сетевой или ресурсный запрос по CSP',{
   directive:e.effectiveDirective,blockedURI:e.blockedURI,sourceFile:e.sourceFile,line:e.lineNumber
  });
 });
 const originalFetch=window.fetch.bind(window);
 window.fetch=async(...args:Parameters<typeof fetch>):Promise<Response>=>{
  const input=args[0];
  const rawUrl=typeof input==='string'?input:input instanceof URL?input.href:input.url;
  let safeUrl=rawUrl;
  try{const parsed=new URL(rawUrl,window.location.href);safeUrl=parsed.origin+parsed.pathname;}catch{}
  const method=args[1]?.method||(input instanceof Request?input.method:'GET');
  try{return await originalFetch(...args);}
  catch(fetchError){
   diagnosticLog('ERROR','fetch',`Сетевой запрос отклонён: ${method} ${safeUrl}`,fetchError);
   throw fetchError;
  }
 };
 const warn=console.warn.bind(console),error=console.error.bind(console);
 console.warn=(...a:unknown[])=>{diagnosticLog('WARN','console',a.map(describe).join(' '));warn(...a);};
 console.error=(...a:unknown[])=>{diagnosticLog('ERROR','console',a.map(describe).join(' '));error(...a);};
}