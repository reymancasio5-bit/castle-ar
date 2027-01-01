// Derive an endpoint-specific bearer token. The team code itself never goes
// over the wire, into a URL, or into browser storage.
export async function statementToken(endpoint:string,code:string){
 const input=new TextEncoder().encode('Castle Monthly AR lookup v1\n'+endpoint+'\n'+code.trim());
 const digest=await crypto.subtle.digest('SHA-256',input);
 return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}

export function statementAccess(endpoint:string){
 const key='castle-statement-access-v1:'+endpoint;
 let current:string|undefined;
 function trusted(){
  return typeof window!=='undefined'&&endpoint.startsWith('https://')&&
   new URL(endpoint).pathname.includes('/webhook/')&&window.CASTLE_CONFIG?.n8nWebhookUrl?.trim()===endpoint;
 }
 function required(){
  return Object.assign(new Error('Enter the monthly statement access code.'),{code:'STATEMENT_ACCESS_REQUIRED'});
 }
 return {
  async token(code?:string){
   if(!trusted()){
    if(code!==undefined)throw new Error('Check the configured production webhook.');
    return;
   }
   if(code!==undefined){
    if(!/^[A-Za-z0-9_-]{43}$/.test(code.trim()))throw required();
    return statementToken(endpoint,code);
   }
   if(current)return current;
   try{
    const stored=localStorage.getItem(key);
    if(stored&&/^[a-f0-9]{64}$/.test(stored))return stored;
   }catch{/* Private mode can disable storage. */}
  },
  remember(token:string){
   if(!trusted())return;
   current=token;
   try{localStorage.setItem(key,token);}catch{/* The current page still has access. */}
  },
  reject(token?:string):never{
   if(!trusted())throw new Error('Check the configured production webhook.');
   if(token){
    if(current===token)current=undefined;
    try{if(localStorage.getItem(key)===token)localStorage.removeItem(key);}catch{/* Storage unavailable. */}
   }
   throw required();
  }
 };
}
