import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { buildPlan, parseArgs, executePlan, defaultDeps, getScenario } from "../scripts/agent/film-flow-lib.mjs";
const scenario = getScenario("page-loading");
scenario.actions = [
  { type: "wait", ms: 1200, label: "settle" },
  { type: "rpc", method: "new_tab", params: { url: "$fixture.url", background: false }, label: "open" },
  { type: "wait", ms: 1200, label: "loaded" },
  { type: "rpc", method: "workspace", params: {usage:true}, label: "terminate" },
  { type: "wait", ms: 3400, label: "recovery", capture: "recovery" },
];
scenario.keyframes = [{label:"recovery",atSec:7}];
const plan = buildPlan(parseArgs(["--scenario", scenario.name, "--before", "target/before/Ardia.app", "--after", "target/after/Ardia.app", "--out", "target/film/renderer.mp4"]));
const deps = defaultDeps();
let copy, url, loads;
const results = [];
await executePlan(plan, {
  async startFixture() {
    loads = 0;
    const server = createServer((req,res) => {
      if(req.url !== "/") return res.writeHead(404).end();
      loads++;
      console.log("Test page request", loads);
      res.writeHead(200,{"Content-Type":"text/html","Cache-Control":"no-store"});
      res.end("<!doctype html><title>Renderer test - load "+loads+"</title><body style='font:24px system-ui;padding:3em'>Test page, load "+loads+"</body>");
    });
    await new Promise(done=>server.listen(0,"127.0.0.1",done));
    url = "http://127.0.0.1:"+server.address().port+"/";
    return {url, close(){ results.push(loads); server.closeAllConnections(); server.close(); }};
  },
  async launchApp(opts) {
    copy = opts.appCopy;
    return deps.launchApp(opts);
  },
  async connectSocket(path) {
    const client = await deps.connectSocket(path);
    return {...client, async request(id,method,...args) {
      const result = await client.request(id,method,...args);
      if (method === "workspace") {
        const tabs = result.windows.flatMap(w=>w.spaces.flatMap(s=>s.tabs));
        console.log(JSON.stringify(tabs));
        const pid = tabs.find(t=>t.url===url && t.active)?.pid;
        if(!Number.isSafeInteger(pid) || pid < 2 || loads!==1) throw Error("Missing live fixture tab");
        const cmd = execFileSync("ps",["-ww","-o","ppid=,command=","-p",String(pid)],{encoding:"utf8"}).trim();
        const parent = Number(cmd.split(/\s+/)[0]);
        if(!deps.listPids(copy).includes(parent) || !cmd.includes("--type=renderer")) throw Error("Wrong process for test copy "+copy+" "+cmd);
        console.log("Sending SIGTERM to disposable test renderer",pid);
        process.kill(pid,"SIGTERM");
      }
      return result;
    }};
  }
});
console.log("Page loads",results);
if(results.join()!=="1,2") throw Error("Unexpected page loads");
