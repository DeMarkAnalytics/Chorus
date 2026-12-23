import { chromium } from '/workspace/wt-chorus-t3-after/node_modules/playwright/index.mjs';
import fs from 'fs'; import { execFileSync } from 'child_process';
export const ids = Object.fromEntries(fs.readFileSync('/tmp/t3b52c-ids','utf8').trim().split(' ').map(s=>s.split(/=(.*)/s)));
export const OUT='/tmp/t3b52c-out/';
const cookie = fs.readFileSync('/tmp/t3b52c.jar','utf8').split('\n').filter(l=>/localhost\t/.test(l)).map(l=>l.replace('#HttpOnly_','').split('\t')).map(c=>({name:c[5],value:c[6],domain:'localhost',path:'/'}));
export const cookieHeader = cookie.map(c=>`${c.name}=${c.value}`).join('; ');
export const sql = q => execFileSync('docker',['exec','-i','homer-qr-pg5435','psql','-U','postgres','-d','homer_t3_b52c0c28','-tA','-F','|','-v','ON_ERROR_STOP=1'],{input:q}).toString().trim();
export const rows = q => { const s=sql(q); return s? s.split('\n').map(l=>l.split('|')):[]; };
export const api = async (port, method, path, body) => { const r=await fetch(`http://localhost:${port}${path}`,{method,headers:{cookie:cookieHeader,'content-type':'application/json'},body:body&&JSON.stringify(body)}); return {status:r.status, json:await r.json().catch(()=>null)}; };
export async function launch(){ return chromium.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox']}); }
export async function open(b, port, {width=1440,height=900,scheme='light'}={}) {
  const ctx = await b.newContext({viewport:{width,height},colorScheme:scheme}); await ctx.addCookies(cookie);
  const page = await ctx.newPage(); const base=`http://localhost:${port}`;
  const actions=[]; // every server action response, with distinct seeded task rows in it
  // Read each server action response from inside the page, so no body is missed.
  await page.exposeFunction('__act', (id,args,t,ms)=>actions.push({id:id.slice(0,10),args:(args||'').slice(0,120),rows:new Set(t.match(/zz\d{4}zz/g)||[]).size,bytes:t.length,ms,hidden:(t.match(/"hiddenDoneCount":(\d+)/)||[])[1]??null,days:(t.match(/"doneVisibleDays":(\d+)/)||[])[1]??null}));
  await page.addInitScript(()=>{ const f=window.fetch; window.fetch=async(...a)=>{ const h=new Headers(a[1]?.headers||{}); const id=h.get('next-action'); const t0=performance.now(); const r=await f(...a); if(id) r.clone().text().then(t=>window.__act(id,typeof a[1].body==='string'?a[1].body:'',t,Math.round(performance.now()-t0))).catch(e=>window.__act(id,'ERR '+e,'',-1)); return r; }; });
  return {ctx,page,base,actions};
}
export const board = page => page.evaluate(()=>{ const o={}; for(const c of document.querySelectorAll('[data-rfd-droppable-id]')) { const col=c.parentElement; o[c.getAttribute('data-rfd-droppable-id')]={cards:[...c.querySelectorAll('[data-rfd-draggable-id]')].map(e=>e.getAttribute('data-rfd-draggable-id')), header:col.firstElementChild.innerText.replace(/\s+/g,' ')}; } return o; });
export const waitBoard = page => page.waitForFunction(()=>document.querySelectorAll('[data-rfd-draggable-id]').length>0,null,{timeout:30000});
export const active="status in ('open','assigned','in_progress','to_verify')", fin="status in ('done','closed')";
export const P=ids.P;
export const inWin = d => d===0?'true':`("completedAt" is null or "completedAt">=now()-interval '${d} days')`;
export const same=(a,b)=>{const A=new Set(a),B=new Set(b);return A.size===a.length&&A.size===B.size&&[...A].every(x=>B.has(x))};
// Compare the rendered board with the database for a window (and optional extra SQL scope).
export async function check(page,label,days,scope='true'){ const b=await board(page); const q=w=>rows(`select uuid from "Task" where "projectUuid"='${P}' and ${scope} and ${w}`).map(r=>r[0]);
  const exp={todo:q("status in ('open','assigned')"),in_progress:q("status='in_progress'"),to_verify:q("status='to_verify'"),done:q(`${fin} and ${inWin(days)}`)};
  const hid=+sql(`select count(*) from "Task" where "projectUuid"='${P}' and ${scope} and ${fin} and not ${inWin(days)}`);
  const m=b.done.header.match(/([\d,]+) older hidden/); const r={label,days,cols:Object.fromEntries(Object.keys(exp).map(k=>[k,{ui:b[k].cards.length,db:exp[k].length,sameIds:same(b[k].cards,exp[k])}])),header:b.done.header,hiddenUi:m?+m[1].replace(/,/g,''):0,hiddenDb:hid};
  r.ok=Object.values(r.cols).every(c=>c.sameIds)&&r.hiddenUi===hid; console.log(JSON.stringify(r)); return r; }
export const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export const uid=n=>sql(`select uuid from "Task" where title like 'T3-${String(n).padStart(4,'0')}%'`);
export const doneShot=async(page,name)=>{ const h=page.locator('[data-rfd-droppable-id="done"]').locator('xpath=..'); await h.scrollIntoViewIfNeeded(); const bb=await h.boundingBox(); await page.screenshot({path:OUT+name+'.png',clip:{x:Math.max(0,bb.x-12),y:Math.max(0,bb.y-12),width:Math.min(330,1440-bb.x+12),height:Math.min(420,900-bb.y)}}); };
