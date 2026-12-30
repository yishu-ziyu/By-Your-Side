import assert from "node:assert/strict";
import test from "node:test";
import {createBrowserTools} from "./tools.js";

test("保存成功但超过自动附件容量时保留结果，不要求重新下载", async () => {
  const download={completed:true,bytes:48*1024*1024,downloadId:"a",url:"https://example.invalid/a",tabId:2,suggestedFilename:"a.csv",attachmentError:"文件已保存，超过 47 MiB 的自动传输上限。请在侧栏选择文件后再分析。"};
  const tools = createBrowserTools({call:async (name:string)=>name==="download_url"?download:{download}} as never);
  for (const name of ["download_url","wait_event"]) {
    const tool=tools.find(item=>item.name===name)!;
    assert.match(tool.description,/47 MiB/);
    assert.match(tool.description,/50 MiB/);
    const result=await tool.execute("run",{url:download.url,token:"event"} as never,undefined,undefined,undefined as never);
    const text=result.content.map(item=>item.type==="text"?item.text:"").join("");
    assert.match(text,/Download complete/);
    assert.match(text,/选择文件/);
    assert.match(text,/do not (?:repeat|retry|download)/i);
    assert.doesNotMatch(text,/not saved|failed/i);
  }
});

test("下载完成时说的是实际保存的文件名，不带它在电脑上的位置", async () => {
  const download={completed:true,bytes:4,downloadId:"b",url:"https://example.invalid/b",tabId:2,suggestedFilename:"b.csv",filename:"b (1).csv"};
  const tools = createBrowserTools({call:async (name:string)=>name==="download_url"?download:{download}} as never);
  for (const name of ["download_url","wait_event"]) {
    const result=await tools.find(item=>item.name===name)!.execute("run",{url:download.url,token:"event"} as never,undefined,undefined,undefined as never);
    assert.match(JSON.stringify(result.content),/b \(1\)\.csv/);
  }
});
