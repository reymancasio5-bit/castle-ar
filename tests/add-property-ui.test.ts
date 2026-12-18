import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import TestRenderer,{act} from 'react-test-renderer';
import {createServer} from 'vite';

test('adding a future monthly property fills its manager, allows override, and saves the target month',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const previous=(globalThis as any).document;
 (globalThis as any).document={body:{style:{}},activeElement:null,addEventListener(){},removeEventListener(){}};
 const server=await createServer({cacheDir:'node_modules/.vite-add-property-tests',optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true,watch:null,hmr:false},appType:'custom'});
 let root:any,saved:any;
 try{
  const {AddProperty}=await server.ssrLoadModule('/src/App.tsx');
  const {ConfirmationProvider}=await server.ssrLoadModule('/src/Confirmation.tsx');
  const managers=['Old Manager','New Manager'].map((name,i)=>({id:String(i),name,active:true,email:'',notes:''}));
  await act(async()=>{root=TestRenderer.create(React.createElement(ConfirmationProvider,null,React.createElement(AddProperty,{month:{id:'future',month:'2030-01',label:'January 2030',properties:[]},managers,propertyCatalog:[{name:'Castle House',manager:'Old Manager'}],onManageManagers(){},onClose(){},onSave:async(value:any)=>{saved=value;}})));});
  const name=()=>root.root.findByProps({list:'existing-property-names'});
  await act(async()=>name().props.onChange({target:{value:'  CASTLE   house  '}}));
  assert.equal(root.root.findByType('select').props.value,'Old Manager');
  await act(async()=>root.root.findByType('select').props.onChange({target:{value:'New Manager'}}));
  await act(async()=>root.root.findByProps({inputMode:'decimal'}).props.onChange({target:{value:'100'}}));
  await act(async()=>root.root.findByType('form').props.onSubmit({preventDefault(){}}));
  assert.equal(saved[0].monthId,'future');assert.equal(saved[0].manager,'New Manager');
  await act(async()=>name().props.onChange({target:{value:'Unrelated Property'}}));
  assert.equal(root.root.findByType('select').props.value,'');
 }finally{if(root)await act(async()=>root.unmount());await server.close();(globalThis as any).document=previous;delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;}
});

test('landlord fields work on zero-AR listings, clear independently, and stay hidden on bundle-only records',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const previous=(globalThis as any).document;
 (globalThis as any).document={body:{style:{}},activeElement:null,addEventListener(){},removeEventListener(){}};
 const server=await createServer({cacheDir:'node_modules/.vite-add-property-tests',optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true,watch:null,hmr:false},appType:'custom'});
 let root:any,saved:any;
 try{
  const {AddProperty,PropertyDrawer}=await server.ssrLoadModule('/src/App.tsx');
  const {ConfirmationProvider}=await server.ssrLoadModule('/src/Confirmation.tsx');
  const managers=[{id:'manager',name:'Team A',active:true,email:'',notes:''}];
  const props={landlordSupported:true,managers,onClose(){},onSave:async(value:any)=>{saved=value;}};
  const wrap=(form:any)=>React.createElement(ConfirmationProvider,null,form);
  const submit=async()=>act(async()=>root.root.findByType('form').props.onSubmit({preventDefault(){}}));
  const landlord=()=>root.root.findByProps({className:'landlord-field'}).findByType('input');
  const change=async(input:any,value:string)=>act(async()=>input.props.onChange({target:{value}}));
  await act(async()=>{root=TestRenderer.create(wrap(React.createElement(AddProperty,{...props,month:{id:'m',month:'2026-10',label:'October 2026',properties:[]},propertyCatalog:[{name:'Pine',manager:'Team A'}],onManageManagers(){}})));});
  await change(root.root.findByProps({list:'existing-property-names'}),'Pine');
  await change(root.root.findByProps({inputMode:'decimal',required:true}),'0');
  await change(landlord(),'-15');
  await submit();
  assert.equal(saved,undefined);
  assert.match(root.root.findByProps({role:'alert'}).children[0],/zero or more/);
  await change(landlord(),'1,234.56');
  await submit();
  assert.deepEqual(saved,[{kind:'addProperty',monthId:'m',name:'Pine',manager:'Team A',totalCents:0,payToLandlordCents:123456}]);
  const property={id:'p',name:'Pine',manager:'Team A',totalCents:0,payToLandlordCents:123456,payments:[]};
  const drawer=(bundleOnly:boolean)=>wrap(React.createElement(PropertyDrawer,{...props,key:String(bundleOnly),property:{...property,bundleOnly},monthLabel:'October 2026',configured:false,editingSupported:true}));
  await act(async()=>root.update(drawer(false)));
  assert.equal(landlord().props.value,'1234.56');
  await change(landlord(),'');
  await submit();
  assert.deepEqual(saved,[{kind:'setPayToLandlord',propertyId:'p',amountCents:0}]);
  await act(async()=>root.update(drawer(true)));
  assert.equal(root.root.findAllByProps({className:'landlord-field'}).length,0);
 }finally{if(root)await act(async()=>root.unmount());await server.close();(globalThis as any).document=previous;delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;}
});
