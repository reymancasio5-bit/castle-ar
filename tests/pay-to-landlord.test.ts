import test from 'node:test';
import assert from 'node:assert/strict';
import {balance,collected} from '../src/domain.ts';
import {createExportSheets} from '../src/excel.ts';
import {createPreviewApi} from '../src/preview-api.ts';
import {prepareRecordChanges,RecordConflict} from '../src/record-save.ts';

test('a landlord amount can be entered, corrected and cleared without adding a receipt',async()=>{
 const api=createPreviewApi(true);
 const initial=await api.read();
 assert.equal(initial.payToLandlordSchema,1);
 const month=initial.months[0],manager=initial.managers!.find(m=>m.active)!.name;
 const created=await api.save(initial.revision,[{kind:'addProperty',monthId:month.id,name:'Pine',manager,totalCents:0,payToLandlordCents:11223}]);
 const property=created.months[0].properties.find(p=>p.name==='Pine')!;
 assert.equal(property.payToLandlordCents,11223);
 assert.equal(balance(property),0);
 assert.equal(collected(property),0);
 assert.deepEqual(property.payments,[]);
 const exported=createExportSheets(created,month.id);
 assert.equal(exported.records.find(r=>r.Property==='Pine')?.['Pay To Landlord'],112.23);
 const edit={kind:'setPayToLandlord',propertyId:property.id,amountCents:14534} as const;
 const updated=await api.save(created.revision,[edit]);
 assert.equal(updated.months[0].properties.at(-1)?.payToLandlordCents,14534);
 const cleared=await api.save(updated.revision,[{...edit,amountCents:0}]);
 assert.equal(cleared.months[0].properties.at(-1)?.payToLandlordCents,undefined);
 await assert.rejects(api.save(cleared.revision,[{...edit,amountCents:-1}]),/landlord amount/);
});

test('landlord payments are exported once per property and preserve all receipt evidence',async()=>{
 const api=createPreviewApi();
 const before=await api.read();
 const month=before.months.find(m=>m.properties.some(p=>!p.bundleOnly&&p.payments.length>1))!;
 const property=month.properties.find(p=>!p.bundleOnly&&p.payments.length>1)!;
 const after=await api.save(before.revision,[{kind:'setPayToLandlord',propertyId:property.id,amountCents:12010}]);
 const updated=after.months.flatMap(m=>m.properties).find(p=>p.id===property.id)!;
 assert.deepEqual(updated,{...property,payToLandlordCents:12010});
 assert.equal(balance(updated),balance(property));
 assert.equal(collected(updated),collected(property));
 const output=createExportSheets(after,month.id);
 assert.deepEqual(output.records.filter(r=>r.Property===property.name&&r['Pay To Landlord']!==undefined).map(r=>r['Pay To Landlord']),[120.10]);
 assert.deepEqual(output.summary.slice(0,5),createExportSheets(before,month.id).summary.slice(0,5));
});

test('landlord fields are excluded from bundle-only imports and edits',async()=>{
 const api=createPreviewApi(true);
 const initial=await api.read();
 const add={kind:'addProperty',monthId:initial.months[0].id,name:'Pine',manager:initial.managers!.find(m=>m.active)!.name,totalCents:0,bundleOnly:true} as const;
 await assert.rejects(api.save(initial.revision,[{...add,payToLandlordCents:400}]),/regular monthly/);
 const created=await api.save(initial.revision,[add]);
 const property=created.months[0].properties.find(p=>p.bundleOnly)!;
 await assert.rejects(api.save(created.revision,[{kind:'setPayToLandlord',propertyId:property.id,amountCents:400}]),/regular monthly/);
});

test('landlord edits follow moved rows and detect concurrent changes and older backends',async()=>{
 const initial=await createPreviewApi(true).read(),latest=structuredClone(initial);
 const original=initial.months[0].properties[0],remote=latest.months[0].properties[0];
 const edit={kind:'setPayToLandlord',propertyId:original.id,amountCents:12000} as const;
 remote.id='moved';remote.totalCents=400;
 assert.deepEqual(prepareRecordChanges(initial,[edit],latest),[{...edit,propertyId:remote.id}]);
 remote.payToLandlordCents=45000;
 assert.throws(()=>prepareRecordChanges(initial,[edit],latest),RecordConflict);
 assert.throws(()=>prepareRecordChanges(initial,[{kind:'deleteProperty',propertyId:original.id}],latest),RecordConflict);
 remote.payToLandlordCents=12000;
 assert.deepEqual(prepareRecordChanges(initial,[edit],latest),[]);
 delete latest.payToLandlordSchema;
 assert.throws(()=>prepareRecordChanges(initial,[edit],latest),/AR backend/);
});
