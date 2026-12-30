const listeners=[], event={addListener(){},removeListener(){}},area={get:async()=>({}),set:async()=>{},remove:async()=>{},onChanged:event};
window.receive=x=>listeners.forEach(fn=>fn(structuredClone(x)));
const port={onMessage:{addListener(fn){listeners.push(fn)}},onDisconnect:event,disconnect(){},postMessage(m){
 if(m.kind==='client'&&m.msg.type==='follow_up_action')parent.followControl(structuredClone(m.msg));
 if(m.kind==='ping')queueMicrotask(()=>window.receive({kind:'pong'}));
 if(m.kind==='client'&&m.msg.type==='task_action')parent.sendInput(structuredClone(m.msg.request))
}};
Object.assign(window.chrome??={}, {storage:{local:area,session:area,sync:area,onChanged:event},windows:{onRemoved:event,onFocusChanged:event,getLastFocused:async()=>({id:1,focused:true}),getCurrent:async()=>({id:1})},tabs:{onUpdated:event,onActivated:event,onCreated:event,onRemoved:event,query:async options=>options?.lastFocusedWindow&&options?.active?[{id:1,title:"合成页",url:"https://example.invalid/"}]:[],get:async()=>({status:'complete'})},i18n:{getUILanguage:()=>'zh-CN'},commands:{getAll:async()=>[]},runtime:{ContextType:{SIDE_PANEL:'SIDE_PANEL',TAB:'TAB'},getContexts:async()=>[{contextType:'SIDE_PANEL'}],getURL:s=>location.origin+'/'+s,getManifest:()=>({version:'1'}),connect:()=>port,onMessage:event,sendMessage:async()=>null}});
