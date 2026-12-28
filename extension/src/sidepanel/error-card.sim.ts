import assert from "node:assert/strict";
import test from "node:test";
import { mountErrorCards } from "./error-card.js";

class NodeStub {
  dataset: Record<string,string> = {};
  children: NodeStub[] = [];
  textContent = "";
  className = "";
  classList = {add() {}};
  isConnected = true;
  disabled = false;
  click: () => void | Promise<void> = () => {};
  setAttribute() {}
  append(...items:NodeStub[]) { this.children.push(...items); }
  replaceChildren(...items:NodeStub[]) { this.children = items; }
  addEventListener(type:string, handler: () => void | Promise<void>) { if (type === "click") this.click = handler; }
  contains(child:NodeStub):boolean { return child === this || this.children.some(item => item.contains(child)); }
  querySelector(selector:string): NodeStub | null {
    const match = selector.match(/data-act="(.+?)"/)?.[1];
    for (const item of this.children) {
      if (match && item.dataset.act === match) return item;
      const nested = item.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
}

test("换模型比稍后重试的倒计时久，不提前发送；失败后可以手动重试", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const prev = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {configurable:true, value:{createElement:()=>new NodeStub()}});
  t.after(() => { if (prev) Object.defineProperty(globalThis,"document",prev); else Reflect.deleteProperty(globalThis, "document"); });
  const results: NodeStub[] = [];
  let reject!: (error:Error)=>void;
  let retries = 0;
  const host = {
    mount:(el:NodeStub)=>results.push(el), models:()=>[{id:"b",name:"B",provider:"custom"}], currentModel:()=>"a",
    switchModel:()=>new Promise<void>((_resolve,fail)=>{reject=fail;}), retry:()=>{retries++;}, scrollToEnd(){},
  } as unknown as Parameters<typeof mountErrorCards>[0];
  const cards = mountErrorCards(host);
  cards.show({kind:"quota",title:"暂时不可用",copy:"稍后重试",detail:"quota"}, true);
  const root = results[0]!;
  const later = root.querySelector('[data-act="later"]')!;
  later.click();
  const menu = root.children.find(el=>el.className==="error-card-menu")!;
  const switching = menu.children[0]!.click();
  for(let n=0;n<10;n++) t.mock.timers.tick(1000);
  assert.equal(retries,0);
  reject(new Error("断线"));
  await switching;
  assert.equal(later.disabled,false);
  later.click();
  for(let n=0;n<9;n++) t.mock.timers.tick(1000);
  assert.equal(retries,1);
});
