import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pickGridCell,readGridInPage} from './voice-grid.js';

test('视口空白缩小但网格没动时仍是原目标；裁掉目标则不选',t=>{
  const links:Record<string,unknown>[]=Array.from({length:9},(_,i)=>{
    const left=24+i%3*240,top=90+Math.floor(i/3)*150;
    return {href:`https://example.org/${i}`,protocol:'https:',getBoundingClientRect:()=>({left,top,right:left+220,bottom:top+130,width:220,height:130}),
      checkVisibility:()=>true,closest:(selector:string)=>selector.startsWith('a,')?links[i]:null,querySelectorAll:()=>[],getAttribute:()=>null,hasAttribute:()=>false};
  });
  const doc={visibilityState:'visible',querySelectorAll:()=>links,elementFromPoint:(x:number,y:number)=>links[Math.floor((y-90)/150)*3+Math.floor((x-24)/240)]};
  for(const [key,value] of Object.entries({document:doc,innerWidth:894,innerHeight:749,getComputedStyle:()=>({direction:'ltr'})})){
    const prev=Object.getOwnPropertyDescriptor(globalThis,key);Object.defineProperty(globalThis,key,{value,writable:true,configurable:true});
    t.after(()=>{if(prev)Object.defineProperty(globalThis,key,prev);else Reflect.deleteProperty(globalThis,key)});
  }
  const before=readGridInPage(pickGridCell,3,2);assert.equal(before?.url,'https://example.org/7');
  Reflect.set(globalThis,'innerHeight',732);assert.equal(readGridInPage(pickGridCell,3,2)?.layout,before?.layout);
  Reflect.set(globalThis,'innerHeight',500);assert.equal(readGridInPage(pickGridCell,3,2),null);
});
