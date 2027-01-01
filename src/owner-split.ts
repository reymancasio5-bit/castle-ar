// Count distinct subsets (capped at two); never choose arbitrarily between exact matches.
export function exactOwnerSplit(candidates:{propertyId:string;amountCents:number}[],target:number){
 type Match={count:number;items:typeof candidates};
 const sums=new Map<number,Match>([[0,{count:1,items:[]}]]);
 if(!Number.isSafeInteger(target)||target<=0||target>999999999999)return {status:'Needs manual allocation',items:[]};
 if(candidates.length>200)return {status:'Too many balances to compare automatically — allocate manually',items:[]};
 for(const candidate of candidates){
  for(const [sum,match] of [...sums]){
   const next=sum+candidate.amountCents;if(next>target)continue;
   const existing=sums.get(next);
   sums.set(next,{count:Math.min(2,(existing?.count??0)+match.count),items:existing?.items??[...match.items,candidate]});
   // Bound work for large portfolios; incomplete searches must never suggest a match.
   if(sums.size>50000)return {status:'Too many combinations to compare automatically — allocate manually',items:[]};
  }
 }
 const match=sums.get(target);
 return match?.count===1?{status:'Ready',items:match.items}:{status:match?'Multiple exact combinations — allocate manually':'No exact balance combination — allocate manually',items:[]};
}
