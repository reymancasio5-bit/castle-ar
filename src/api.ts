import type { Change, Snapshot } from './types.ts';
import {isMonth,readStatementReply} from './monthly-statements.ts';
import {statementAccess} from './statement-access.ts';
import type {AssistantRequest,AssistantReply} from './assistant-types.ts';
import {runProgress,type Progress,type ReportProgress} from './operation-progress.ts';
type Reply = {ok:boolean; snapshot?:Snapshot; assistant?:AssistantReply; progress?:string; saveProgress?:Progress; pending?:boolean; error?:{code:string;message:string}};
type Payload = {requestId:string; revision:string; changes:Change[]} | (AssistantRequest & {requestId:string;operation:'assistant'});
type Transport = {get:(params:Record<string,string>)=>Promise<Reply>;post:(payload:Payload)=>()=>void;pause:(ms:number)=>Promise<void>};
function isWebhook(url:URL) {
 return /\/(webhook|webhook-test)\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\/?$/.test(url.pathname);
}
export function validateEndpoint(input:string):string {
 const url=new URL(input.trim());
 const script=url.origin==='https://script.google.com' && /^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url.pathname);
 const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
 const webhook=isWebhook(url) && (url.protocol==='https:' || (local && url.protocol==='http:'));
 if(!(script||webhook) || url.username || url.password || url.search || url.hash) throw new Error('Use the n8n production webhook URL or the deployed Google Apps Script URL ending in /exec.');
 return url.origin+url.pathname;
}
function jsonp(endpoint:string, params:Record<string,string>):Promise<Reply> {
 return new Promise((resolve,reject)=>{
  const callback='castleCallback_'+crypto.randomUUID().replace(/-/g,'');
  const script=document.createElement('script');
  const globals=window as unknown as Record<string,unknown>;
  const cleanup=()=>{clearTimeout(timer);script.remove();delete globals[callback]};
  const timer=setTimeout(()=>{cleanup();reject(Object.assign(new Error('Google Sheets is taking longer than expected to respond.'),{code:'TRANSPORT_TIMEOUT'}));},60000);
  globals[callback]=(reply:Reply)=>{cleanup();resolve(reply)};
  script.onerror=()=>{cleanup();reject(Object.assign(new Error('Unable to reach Apps Script. Check your connection and deployment access.'),{code:'TRANSPORT_NETWORK'}))};
  const url=new URL(endpoint); Object.entries({...params,callback,_:String(Date.now())}).forEach(([k,v])=>url.searchParams.set(k,v));
  script.src=url.href;document.head.appendChild(script);
 });
}
function submitForm(endpoint:string,payload:Payload) {
 const frame=document.createElement('iframe');frame.name='castle_write_'+payload.requestId;frame.hidden=true;frame.title='Saving to Google Sheets';
 const form=document.createElement('form');form.action=endpoint;form.method='POST';form.target=frame.name;form.hidden=true;
 const input=document.createElement('input');input.type='hidden';input.name='payload';input.value=JSON.stringify(payload);form.appendChild(input);
 document.body.append(frame,form);form.submit();
 return ()=>{form.remove();frame.remove()};
}
function checked(reply:Reply):Snapshot {
 if(!reply.ok) throw Object.assign(new Error(reply.error?.message || 'Google Sheets could not complete this request.'),{code:reply.error?.code});
 if(!reply.snapshot || !Array.isArray(reply.snapshot.months) || !reply.snapshot.revision) throw new Error('The Google Sheets connection returned an incomplete response. Check your deployment.');
 return reply.snapshot;
}

// A webhook answers the original POST directly. A dropped save response can
// only be followed by read-only receipt lookups, never a repeat submission.
function webhookApi(endpoint:string) {
 const access=statementAccess(endpoint);
 async function request(body:Payload|{action:'read'}|{action:'monthlyStatements';month:string;statementToken?:string}|{action:'status';requestId:string},timeout=60000):Promise<Reply>{
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeout);
  try{
   const response=await fetch(endpoint,{
    method:'POST',body:new URLSearchParams({payload:JSON.stringify(body)}),
    cache:'no-store',credentials:'omit',redirect:'error',signal:controller.signal
   });
   if(!response.ok)throw new Error();
   const reply=await response.json();
   if(typeof reply?.ok!=='boolean')throw new Error();
   return reply;
  }catch{
   throw new Error('Unable to confirm a response from the n8n workflow. Check the webhook and connection.');
  }finally{clearTimeout(timer);}
 }
 return {
  read:async()=>checked(await request({action:'read'})),
  monthlyStatements:async(month:string,accessCode?:string)=>{
   if(!isMonth(month))throw new Error('Choose a valid reporting month.');
   const statementToken=await access.token(accessCode);
   const reply=await request({action:'monthlyStatements',month,statementToken});
   if(!reply.ok){
    const code=reply.error?.code;
    if(code==='STATEMENT_ACCESS_REQUIRED')access.reject(statementToken);
    throw Object.assign(new Error('The monthly statement lookup failed.'),{code});
   }
   const statements=readStatementReply(reply,month);
   if(statementToken)access.remember(statementToken);
   return statements;
  },
  save:async(revision:string,changes:Change[],onProgress?:ReportProgress)=>runProgress('Saving To Google Sheets',async report=>{
   report({label:'Waiting for server confirmation.'});
   const requestId=crypto.randomUUID(),deadline=Date.now()+7*60*1000;
   let reply=await request({requestId,revision,changes}).catch(()=>undefined);
   for(let attempt=0;(!reply||reply.pending||reply.error?.code==='WRITE_UNCONFIRMED') && Date.now()<deadline;attempt++){
    report({label:'Checking whether the server saved your changes.'});
    await new Promise(resolve=>setTimeout(resolve,Math.min(1500*(attempt+1),15000)));
    reply=await request({action:'status',requestId}).catch(()=>undefined);
   }
   if(!reply||reply.pending)throw new Error('Save was not confirmed. It may have completed. Check Google Sheets before retrying.');
   const snapshot=checked(reply);
   report({label:'Save Confirmed',completed:3,total:3,unit:'steps'});
   return snapshot;
  },onProgress,'save'),
  assistant:async(requestBody:AssistantRequest,onProgress?:(label:string)=>void):Promise<AssistantReply>=>{
   const send=async(report:ReportProgress)=>{
    const label='Waiting For Castle Assistant';
    report({label});onProgress?.(label);
    const reply=await request({...requestBody,requestId:crypto.randomUUID(),operation:'assistant'},180000);
    if(!reply.ok||typeof reply.assistant?.text!=='string')throw new Error(reply.error?.message||'Castle Assistant could not respond. Check the n8n deployment.');
    return reply.assistant;
   };
   return requestBody.attachment?runProgress(`Sending Attachment: ${requestBody.attachment.name}`,send):send(()=>{});
  }
 };
}
export function createApi(input:string, transport?:Transport) {
 const endpoint=validateEndpoint(input);
 if(isWebhook(new URL(endpoint)))return webhookApi(endpoint);
 const io=transport??{get:(p:Record<string,string>)=>jsonp(endpoint,p),post:(p:Payload)=>submitForm(endpoint,p),pause:(ms:number)=>new Promise<void>(r=>setTimeout(r,ms))};
 return {
  read:async()=>checked(await io.get({action:'read'})),
  assistant:async(request:AssistantRequest,onProgress?:(label:string)=>void):Promise<AssistantReply>=>{
   const send=async(report:ReportProgress):Promise<AssistantReply>=>{
   report({label:'Sending Attachment · Waiting For Server'});
   const requestId=crypto.randomUUID();const cleanup=io.post({...request,requestId,operation:'assistant'});
   try {
    for(let attempt=0;attempt<90;attempt++) {
     await io.pause(2000);
     const reply=await io.get({action:'assistantStatus',requestId});
     if(reply.pending){if(reply.progress){onProgress?.(reply.progress);report({label:reply.progress});}continue;}
     if(!reply.ok)throw new Error(reply.error?.message||'The assistant could not respond.');
     if(!reply.assistant || typeof reply.assistant.text!=='string')throw new Error('Update your Apps Script deployment to enable Castle Assistant.');
     return reply.assistant;
    }
    throw new Error('The assistant timed out. No record changes were applied. Check your Apps Script deployment before retrying.');
   } finally {cleanup()}
   };
   return request.attachment?runProgress(`Sending Attachment: ${request.attachment.name}`,send):send(()=>{});
  },
  save:async(revision:string,changes:Change[],onProgress?:ReportProgress)=>runProgress('Saving To Google Sheets',async report=>{
   const update=report;
   update({label:'Waiting for server confirmation.'});
   const requestId=crypto.randomUUID();const cleanup=io.post({requestId,revision,changes});
   try {
    const deadline=Date.now()+7*60*1000;
    for(let attempt=0;attempt<180&&Date.now()<deadline;attempt++) {
     await io.pause(attempt===0?700:1500);
     let reply:Reply;
     try {reply=await io.get({action:'status',requestId});}
     catch(error){
      if(!['TRANSPORT_TIMEOUT','TRANSPORT_NETWORK'].includes((error as {code?:string})?.code??''))throw error;
      update({label:'Checking whether the server saved your changes.'});continue;
     }
     if(reply.pending&&reply.saveProgress)update(reply.saveProgress);
     if(!reply.pending){const snapshot=checked(reply);update({label:'Save Confirmed',completed:3,total:3,unit:'steps'});return snapshot;}
    }
    throw new Error('Save was not confirmed. It may have completed; refresh Google Sheets before trying again.');
   } finally {cleanup()}
  },onProgress,'save')
 };
}
