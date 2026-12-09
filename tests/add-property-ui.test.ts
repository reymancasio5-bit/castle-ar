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
