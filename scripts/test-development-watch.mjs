/** Real Vite/Tailwind watcher regression. All writes are in a disposable fixture,
 * never in the user's source tree; no CI, deployment or model API is invoked. */
import {mkdtemp,mkdir,writeFile,symlink,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {createServer} from 'vite';
import {chromium} from '@playwright/test';
const repository=fileURLToPath(new URL('..',import.meta.url));
const root=await mkdtemp(join(tmpdir(),'claudia-watch-'));
let server,browser;
try{
 await mkdir(join(root,'src'));await mkdir(join(root,'docs'));
 await symlink(resolve(repository,'node_modules'),join(root,'node_modules'),'dir');
 await writeFile(join(root,'package.json'),'{"type":"module"}');
 await writeFile(join(root,'index.html'),'<div id="app"></div><script type="module" src="/src/main.ts"></script>');
 await writeFile(join(root,'src/style.css'),'@import "tailwindcss";');
 await writeFile(join(root,'src/runtime.ts'),'export const value=1;');
 await writeFile(join(root,'src/main.ts'),'import "./style.css";import {value} from "./runtime";document.querySelector("#app").textContent="source "+value;');
 await writeFile(join(root,'docs/report.md'),'# Audit report\n');
 server=await createServer({configFile:resolve(repository,'vite.config.ts'),root,cacheDir:join(root,'cache'),server:{host:'127.0.0.1',port:5187,strictPort:true},clearScreen:false});await server.listen();
 browser=await chromium.launch({headless:true});const page=await browser.newPage();let documents=0;const reloads=[];
 page.on('domcontentloaded',()=>documents++);page.on('websocket',socket=>socket.on('framereceived',frame=>{try{const data=JSON.parse(String(frame.payload));if(data.type==='full-reload')reloads.push(data.path);}catch{}}));
 await page.goto('http://127.0.0.1:5187/');await page.waitForFunction(()=>document.querySelector('#app')?.textContent==='source 1');await page.waitForTimeout(300);
 const before=documents;await writeFile(join(root,'docs/report.md'),'# Audit report\nNew synthetic utility bg-[#bada55]\n');await page.waitForTimeout(1000);
 console.log('DEVELOPMENT_WATCH',JSON.stringify({before,documents,reloads}));assert.equal(documents,before,'Non-runtime audit edits destroyed the application document');assert.equal(reloads.length,0,'Audit reports caused an HMR full reload');
 const changed=page.waitForEvent('domcontentloaded');await writeFile(join(root,'src/runtime.ts'),'export const value=2;');await changed;await page.waitForFunction(()=>document.querySelector('#app')?.textContent==='source 2');assert.ok(reloads.length>0,'Actual source changes must retain normal reload support');
 console.log('DEVELOPMENT_WATCH_PASS',JSON.stringify({reportStable:true,sourceUpdates:true}));
}finally{await browser?.close();await server?.close();await rm(root,{recursive:true,force:true});}
