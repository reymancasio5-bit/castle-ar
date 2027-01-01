import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
import {parseBankSpreadsheet} from '../src/bank-spreadsheet.ts';
import {prepareBankSheet} from '../src/bank-ai.ts';
import type {ImportSheet} from '../src/import.ts';
import type {Month} from '../src/types.ts';

const month:Month={id:'tab',month:'2026-11',label:'November 2026',properties:[]};
const checking=(...amounts:unknown[]):ImportSheet=>({
 name:'Checking (9)',
 rows:[
  ['DATE','DESCRIPTION','AMOUNT','CHECK #','STATUS'],
  ...amounts.map(amount=>['2026-12-10','Wire transfer',amount,null,'Posted'])
 ].map(row=>row.map(value=>({value})))
});

test('a checking export containing only posted debits needs no account, currency or AI',async()=>{
 const sheet=checking(-540.25,-20);
 sheet.rows.push([]);
 const prepared=await prepareBankSheet(sheet,'wire.xlsx',month);
 assert.equal(prepared.debitsOnly,true);
 assert.equal(prepared.account,'');
 assert.equal(prepared.currency,undefined);
 assert.equal(prepared.method,'automatic');
 const result=parseBankSpreadsheet([sheet],'wire.xlsx',prepared);
 assert.deepEqual(result.deposits,[]);
 assert.deepEqual(result.excluded,[]);
 assert.match(result.warnings[0],/wire.xlsx.*Checking.*only debits/i);
});

test('a credit, formula, unreadable amount or fractional cent prevents the debit-only shortcut',async()=>{
 const formula=checking(-20);
 formula.rows[1][2].formula='-10*2';
 for(const sheet of [formula,checking(-20,10),checking(-20,null),checking(-20,'?'),checking(-20,-0.003)]){
  const prepared=await prepareBankSheet(sheet,'wire.xlsx',month);
  assert.ok(!prepared.debitsOnly);
  assert.throws(()=>parseBankSpreadsheet([sheet],'wire.xlsx',prepared),/bank account/);
 }
});

test('debit-only checking sheets do not block other deposits or ask for source details',async()=>{
 const server=await createServer({cacheDir:'node_modules/.vite-bank-debit-tests',optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true,watch:null,hmr:false},appType:'custom'});
 try{
  const {default:Mapping,bankDraftReady}=await server.ssrLoadModule('/src/BankSpreadsheetMapping.tsx');
  const draft=await prepareBankSheet(checking(-50,-10),'debits.xlsx',month);
  assert.equal(bankDraftReady(draft),true);
  assert.equal(bankDraftReady({...draft,issue:'Conflicting account metadata'}),false);
  assert.equal(bankDraftReady(await prepareBankSheet(checking(100),'credit.xlsx',month)),false);
  const html=renderToStaticMarkup(createElement(Mapping,{drafts:[draft],onChange(){},disabled:false}));
  assert.match(html,/Debits Only/);
  assert.doesNotMatch(html,/Confirm Details|Bank Account Number|Choose Source Currency/);
 }finally{await server.close();}
});

test('a credited e-transfer cancellation stays in the totals and cannot become an owner payment',()=>{
 const sheet:ImportSheet={name:'Transactions',rows:[
  ['Account Number','Transaction Date','Description 1','Description 2','CAD$','USD$'],
  ['01234-0055555','2026-12-11','e-Transfer cancel','',125,null],
  ['01234-0055555','2026-12-11','e-Transfer - Autodeposit','Example Sender CAhXyBKl',125,null],
  ['01234-0055555','2026-12-11','Misc Payment','STRIPE',300,null],
  ['01234-0055555','2026-12-11','Online Banking foreign exchange','123456789',750,null],
  ['01234-0055555','2026-12-11','Payroll Deposit','Example Employer',450,null]
 ].map(row=>row.map(value=>({value})))};
 const result=parseBankSpreadsheet([sheet],'credits.xlsx');
 assert.deepEqual(result.deposits.map(d=>[d.ownerName,d.reference]),[['Example Sender','CAhXyBKl']]);
 assert.deepEqual(result.excluded.map(r=>[r.sourceRow,r.amountCents,!!r.reviewable]),[[2,12500,false],[4,30000,true],[5,75000,false],[6,45000,false]]);
 assert.match(result.excluded[0].reason,/cancel/i);
});

test('the Zelle memo preserves its source while separating a repeated sender from a property address',()=>{
 const sheet=checking(410.25);
 const description='ZELLE FROM SAMPLE ALEX ON 12/09 REF # FAKE123456 543 EXAMPLE DR ALEX SAMPLE';
 sheet.rows[1][1].value=description;
 const [row]=parseBankSpreadsheet([sheet],'checking.xlsx',{account:'1234',currency:'USD'}).deposits;
 assert.equal(row.sourceDescription,description);
 assert.equal(row.ownerName,'SAMPLE ALEX');
 assert.equal(row.propertyReference,'543 EXAMPLE DR');
 assert.equal(row.reference,'FAKE123456');
 assert.equal(row.date,'2026-12-10');
});
