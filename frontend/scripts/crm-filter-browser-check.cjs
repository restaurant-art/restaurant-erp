const {createRequire}=require('module');
const esbuild=createRequire(require.resolve('vite'))('esbuild');
const {chromium}=require('C:/Users/aswin/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const assert=require('node:assert/strict');
(async()=>{
const built=await esbuild.build({stdin:{contents:`import React from 'react'; import {createRoot} from 'react-dom/client'; import {CrmCustomerList} from './src/lib/crm-customer-list.jsx'; import './src/lib/crm-customers.css'; const rows=[Object.assign(['Alex','9876543210','Town','9','Rice','Retail'],{recordId:'a'}),Object.assign(['Sam','Not provided','City','100','Tea','Wholesale'],{recordId:'b'})]; function Table({rows}){return <table><tbody>{rows.map(r=><tr key={r.recordId}>{r.map((v,i)=><td key={i}>{v}</td>)}</tr>)}</tbody></table>}; createRoot(document.getElementById('root')).render(<CrmCustomerList rows={rows} onRowsChange={()=>{}} notify={()=>{}} Table={Table}/>);`,resolveDir:process.cwd(),loader:'jsx'},bundle:true,write:false,outdir:'out',format:'iife'});
const js=built.outputFiles.find(f=>f.path.endsWith('.js')).text; const css=built.outputFiles.find(f=>f.path.endsWith('.css')).text;
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
try{const page=await browser.newPage({viewport:{width:1280,height:900}});const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('http://qa.local/**',r=>r.fulfill({contentType:'text/html',body:`<style>${css}</style><div id="root"></div><script>${js}</script>`}));await page.goto('http://qa.local');
await page.getByRole('button',{name:'Filter',exact:true}).click();await page.locator('.product-master-filters select').nth(0).selectOption('location');await page.locator('.product-master-filters select').nth(1).selectOption('Town');assert.equal(await page.locator('tbody tr').count(),1);assert.match(await page.locator('tbody').innerText(),/Alex/);
await page.locator('.product-master-filters select').nth(0).selectOption('mobileStatus');await page.locator('.product-master-filters select').nth(1).selectOption('Provided');await page.getByRole('button',{name:'Done',exact:true}).click();assert.equal(await page.locator('.master-filter-chip').count(),2);
await page.getByRole('button',{name:'Clear all',exact:true}).click();assert.equal(await page.locator('tbody tr').count(),2);await page.getByRole('button',{name:/Sort customers:/}).click();await page.getByRole('menuitemradio',{name:'Name: A–Z',exact:true}).click();assert.match(await page.locator('tbody tr').first().innerText(),/Alex/);
await page.getByRole('button',{name:'Reset',exact:true}).click();assert.match(await page.locator('tbody tr').first().innerText(),/Sam/);assert.deepEqual(errors,[]);console.log('PASS: CRM Filter type/value, combined chips, Clear all, Sort and Reset.');
}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
