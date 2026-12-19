const SITE_HINTS: Array<{ host: string; hint: string }> = [
  {
    host: "excalidraw.com",
    hint: `Excalidraw whiteboard (canvas-rendered; js is strictly synchronous read-only in an isolated world, so never use js for async calls, React internals, localStorage or synthetic events).
To create or replace a diagram cleanly:
1. Build valid Excalidraw JSON (type "excalidraw" version 2, compatible with "excalidraw/clipboard" element objects: {type:"excalidraw",version:2,source:"https://excalidraw.com",elements:els,appState:{viewBackgroundColor:"#ffffff"},files:{}}).
2. Per box/step (x += 220): {id:"b1",type:"rectangle",x:0,y:0,width:160,height:70,boundElements:[{type:"text",id:"t1"},{type:"arrow",id:"a1"}]}, {id:"t1",type:"text",text:"Step 1",fontSize:20,containerId:"b1",textAlign:"center",verticalAlign:"middle"}, {id:"a1",type:"arrow",x:160,y:35,points:[[0,0],[60,0]],startBinding:{elementId:"b1"},endBinding:{elementId:"b2"},endArrowhead:"arrow"}. Text requires fontSize, and each shape lists its bound text and arrows in boundElements.
3. Save the JSON to "diagram.excalidraw" with artifacts, load it via upload_file (or open menu file input without OS picker), press_key "Shift+1" to fit to view, and verify visually with screenshot.`,
  },
];

export function siteHintFor(url: string | null | undefined): { host: string; text: string } | null {
  let hostname: string;

  try { hostname = new URL(url ?? "").hostname; } catch { return null; }
  const entry = SITE_HINTS.find(site => hostname === site.host || hostname.endsWith(`.${site.host}`));

  return entry ? { host: entry.host, text: `# Site hint (${entry.host})\n${entry.hint}` } : null;
}
