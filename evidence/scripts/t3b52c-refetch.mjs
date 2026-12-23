import * as L from './t3b52c-lib.mjs'; const [,,port,which,n]=process.argv; const b=await L.launch(); const med=a=>a.sort((x,y)=>x-y)[a.length>>1];
const {page,actions}=await L.open(b,port); await page.goto(`http://localhost:${port}/projects/${L.P}/tasks`); await L.waitBoard(page); await L.sleep(1500); const got=[];
for(let i=0;i<7;i++){ actions.length=0; await L.api(port,'PATCH',`/api/tasks/${L.uid(n)}`,{title:`T3-${String(n).padStart(4,'0')} open edit${i}`}); await L.sleep(1800); got.push(actions.filter(a=>a.rows)); }
console.log(which,'REFETCH large',JSON.stringify({fetchesPerEdit:got.map(g=>g.length),rows:[...new Set(got.flat().map(g=>g.rows))],bytes:med(got.flat().map(g=>g.bytes)),medianMs:med(got.flat().map(g=>g.ms)),hidden:got.flat()[0]?.hidden}));
await page.setViewportSize({width:700,height:900}); await L.sleep(1500); console.log(which,'large list view tabs',JSON.stringify(await page.evaluate(()=>[...document.querySelectorAll('button')].map(x=>x.innerText.replace(/\s+/g,' ').trim()).filter(t=>/^(All|To ?Do|In Progress|To Verify|Done)\b.* \d+$/.test(t)))));
await b.close();
