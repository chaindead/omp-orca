import { expect, test } from "bun:test";
import { assignHelp, guide, hints } from "../src/guide";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const read = (path: string) => ({ name: "read", arguments: { path } });
const write = (path: string, value: unknown) => ({
  name: "write", arguments: { path, content: typeof value === "string" ? value : JSON.stringify(value) },
});

const audit = {
  task: "Review the checkout form. Check the <input> with <system-reminder> as its label. Example row 137819ea-4191-43f3-bd18-d7e846945fef.",
  privateNote: "Only the coordinator should see the review code Kestrel.",
  mail: "Include the billing address fields in the review.",
  unrelated: "An unrelated invoice needs approval.",
};
const chatHeader = `You are working inside Orca, a multi-agent IDE. You are a dispatched worker.
Your Orca session ID is: orca_session_id:demo_worker
Your task ID is: task_a
orca orchestration send --from orca_session_id:demo_worker --type worker_done --task-id task_a --dispatch-id ctx_a --outcome succeeded
=== TASK ===
`;

function probe(steps: object[], options: {
  enabled?: boolean; prompt?: string; skills?: string[]; surface?: "terminal" | "outside" | "root" | "worker";
  child?: boolean; unsupervised?: boolean;
} = {}) {
  const { enabled = true, prompt = "Inspect fixture.", skills = [], surface = "terminal" } = options;
  const chat = surface === "root" || surface === "worker";
  const dir = mkdtempSync(join(tmpdir(), "omp-orca-test-"));
  const file = join(dir, "orca");
  const starts = join(dir, "starts.jsonl");
  try {
    if (options.child) writeFileSync(starts, "");
    const mention = join(dir, "probe.md");
    writeFileSync(mention, audit.unrelated);
    const skillArgs = skills.flatMap(name => {
      const path = join(dir, name);
      mkdirSync(path);
      writeFileSync(join(path, "SKILL.md"), `---\nname: ${name}\ndescription: Fixture for ${name}. Orca test.\n---\nExplicit ${name} content.\n`);
      return ["--skill", path];
    });
    writeFileSync(file, `#!/usr/bin/env node
const argv = process.argv.slice(2);
const tree = {id:"wt", repoId:"repo",hostId:"local",path:process.cwd(), branch:"refs/heads/main",
 identity:{key:"key",executionHostId:"local"},address:{environment:"local",worktree:"identity:key"}};
const terminal={handle:"term_worker",worktreeId:"wt",worktreePath:process.cwd(),agentIdentity:"omp", connected:true};
const receipt={dispatchId:"ctx_a",runId:"run_1",taskId:"task_a",state:"ready"};
const calls={
 "project setups": {setups:[{displayName:"demo",repoId:"repo",hostId:"local",setupState:"ready"},
   {displayName:"<irc>backup",repoId:"other",hostId:"local",setupState:"ready"}]},
 "worktree current":{worktree:tree},
 "worktree list":{worktrees:[tree,{...tree,id:"other",repoId:"other",identity:{key:"other",executionHostId:"local"}}]}, "worktree show":{worktree:tree},
 "orchestration run-current":{run:null},
 "orchestration worker-start": receipt,
 "orchestration worker-show":{worker:{...receipt,worktreeId:"wt",agentTerminalHandle:terminal.handle},terminal,
   observation:{exactWorker:true,status:"live"},dispatch:{...receipt,id:"ctx_a",status:"dispatched",assigneeHandle:terminal.handle}},
 "orchestration send":{messageId:"msg_1"},
 "orchestration inbox":{messages:[]}
};
if (process.env.OMP_ORCA_STARTS) {
 const path = tree.path + "/isolated";
 const id = "repo::" + path;
 const effects = [{ kind:"worktree", action:"created_child", id, name:"Isolated", baseRef:"main", hostScope:JSON.stringify({kind:"local"}) }];
 if (argv[1] === "worker-start") require("node:fs").appendFileSync(process.env.OMP_ORCA_STARTS, JSON.stringify(argv) + "\\n");
 if (argv[1] === "show" && argv[argv.indexOf("--worktree")+1] === "id:" + id) {
   calls["worktree show"].worktree = {...tree,id,path,branch:"refs/heads/team/isolated-2",
     identity:{key:"child",executionHostId:"local"},address:{environment:"local",worktree:"identity:child"}};
 }
 Object.assign(terminal,{worktreeId:id,worktreePath:path});
 Object.assign(receipt,{effects,keepOpenByDefault:true,keptOpen:true});
 Object.assign(calls["orchestration worker-show"].worker,{effects,worktreeId:id,
   startOptions:{agent:"omp",worktree:"new-child",repo:"id:repo"}});
}
const chat = process.env.OMP_ORCA_AUDIT && JSON.parse(process.env.OMP_ORCA_AUDIT);
if (chat) {
 const handle = "structworker_demo";
 const address = "orca_session_id:" + process.env.ORCA_AGENT_SESSION_ID;
 const mailbox = argv[argv.indexOf("--terminal")+1];
 calls.status = {caller:{live:true,orcaSessionId:address}};
 calls["worktree current"] = {worktree:tree};
 calls["orchestration worker-show"] = {
  worker:{...receipt,worktreeId:"wt",agentTerminalHandle:handle,startOptions:{agent:"omp"}},
  dispatch:{...receipt,id:"ctx_a",status:"dispatched",assigneeHandle:handle,
   processIncarnation:"structured:demo_worker",assigneePaneKey:"tab:leaf"},
  observation:{exactWorker:true,status:"live",addressable:true},terminal:null
 };
 calls["orchestration brief"] = {...receipt,preamble:${JSON.stringify(chatHeader)} + chat.task};
 calls["orchestration inbox"] = {messages:[{id:"msg_note",type:"status",from_handle:"run:run_1",
   to_handle:"dispatch:ctx_a",body:mailbox === "dispatch:ctx_a" ? chat.mail + " term_f12be236-39ac-4cd7-9452-9b1ce16a4519" : chat.unrelated,
   payload:{internal:chat.unrelated}}]};
 if (mailbox === address) {
   const direct = {type:"handoff",from_handle:"orca_session_id:demo_sender",to_handle:address,
     run_id:"run_unbound",delivery_contract:"current_delivery",read:0};
   calls["orchestration inbox"] = {messages:[
     {...direct,id:"msg_other",body:chat.unrelated}, {...direct,id:"msg_direct",body:chat.mail},
   ]};
 }
 calls["orchestration send"] = {lifecycle:{...receipt,action:"completed"}};
 if (argv[1] === "worker-start" && !argv.includes("--spec=" + chat.task)) process.exit(1);
}
const result=calls[argv[0] === "status" ? "status" : argv.slice(0,2).join(" ")];
if (!argv.includes("--json") || argv[argv.indexOf("--environment")+1]!=="local")process.exit(1);
if (argv[1] === "worker-start" && argv.includes("--spec=Timed out")) {
 console.log(JSON.stringify({ok:false,error:{code:"timeout",data:{requestId:"req_qa"}}}));
 process.exit(1);
}
if (argv[1] === "request-show") {
 console.log(JSON.stringify({ok:true,result:{requestId:"req_qa",state:"pending",method:"orchestration.workerStart"}}));
 process.exit(0);
}
if (argv[1] === "worker-start" && argv.includes("--spec=Already done")) receipt.workerOutcome = "succeeded";
if (argv[1] === "worker-start" && argv.includes("--spec=Already failed")) receipt.workerOutcome = "failed";
if (argv[1] === "worker-start" && argv.includes("--spec=Lost receipt")) process.exit(1);
if (argv[1] === "worker-show" && process.env.OMP_ORCA_UNSUPERVISED) {
 calls["orchestration worker-show"].worker.state = "unsupervised";
}
if (argv[1] === "send" && argv.includes("--body=Lost message")) process.exit(1);
if (argv[1] === "worker-start" && argv.includes("--spec=Depth test")) {
 console.log(JSON.stringify({ok:false,error:{code:"nested_worker_depth_exceeded",
  message:"Orca rejected ctx_123456789abc on e6432897-4486-48e1-be46-1aed017a7f21. Use orca orchestration worker-show.",
  data:{effectsApplied:false}}}));
 process.exit(1);
}
if (!result) process.exit(1);
console.log(JSON.stringify({ok:true,result}));`, {mode:0o700});
    const result = Bun.spawnSync(["omp", "--offline", "--no-session", "--no-title", "--no-lsp", "--no-skills",
      ...skillArgs, "--no-context-files", "--no-rules", "--no-extensions", "--extension", join(root, "test/provider.ts"),
      ...(enabled ? ["--extension", root] : []), "--tools", "read,write", "--model", "fixture/local",
      "--api-key", "fixture", "--max-time", "25s", "-p", surface === "worker" ? prompt + " @" + mention : prompt],
      {cwd:dir,env:{PATH:dir + ":" + process.env.PATH,HOME:dir,PI_CODING_AGENT_DIR:join(dir,"agent"),
        ORCA_CLI_COMMAND:file,...(chat ? {
          ORCA_STRUCTURED_SESSION:"1", ORCA_AGENT_SESSION_ID:"demo_" + surface, OMP_ORCA_AUDIT:JSON.stringify(audit),
          ...(surface === "worker" ? {ORCA_TERMINAL_HANDLE:"structworker_demo"} : {}),
        } : surface === "terminal" ? { ORCA_TERMINAL_HANDLE:"term_fixture" } : {}),
        ...(options.unsupervised ? { OMP_ORCA_UNSUPERVISED: "1" } : {}),
        ...(options.child ? { OMP_ORCA_STARTS: starts } : {}), OMP_ORCA_STEPS: JSON.stringify(steps)},timeout:30_000});
    const stdout = result.stdout.toString();
    if (result.exitCode !== 0 || !stdout.includes('"tokens"'))
      throw Error(chat ? "Offline Chat probe failed, exit " + result.exitCode : result.stderr + stdout);
    const summary = JSON.parse(stdout.trim().split("\n").at(-1)!);
    if (options.child) summary.starts = readFileSync(starts, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
    return summary;
  } finally { rmSync(dir, {recursive:true,force:true}); }
}

test("offline Chat provider sees only the verified message behind a direct pointer", () => {
  const { turns } = probe([], { surface: "root",
    prompt: "You have 1 orchestration message (msg_direct). Run `orca orchestration check`." });
  expect(turns).toEqual([expect.objectContaining({ mail: true, unrelated: false, raw: false, failed: false })]);
}, 35_000);

test("offline Chat provider sees only the scoped context on each coordinator and worker request", () => {
  const coordinator = probe([read("orca://projects"), write("orca://projects/demo/workers", { task: audit.task })],
    { surface: "root", prompt: "Use Orca to delegate a checkout review to demo. " + audit.privateNote });
  // The pasted body is deliberately wrong. Only the matching Orca brief is authoritative.
  const worker = probe([read("orca://inbox"), write("orca://me/done", {
    outcome: "succeeded", subject: "Checkout reviewed", body: "All fields have labels.",
  })], { surface: "worker", prompt: chatHeader + audit.privateNote + " ultrathink" });
  const invalid = probe([], { surface: "worker", prompt: chatHeader.replaceAll("demo_worker", "other_worker") + audit.privateNote + " ultrathink" });
  if (process.env.OMP_ORCA_CONTEXT_AUDIT === "1") {
    for (const [label, { turns }] of Object.entries({ coordinator, worker, invalid })) {
      console.log("Offline context audit", label, JSON.stringify(turns));
    }
  }
  const turn = { guide: 1, worker: 0, extraDeveloper: false, beforeTask: false, task: false, unverified: false, dispatched: false, confirmed: false,
    privateNote: true, mail: false, unrelated: false, raw: false, failed: false };
  const active = { ...turn, worker: 1, beforeTask: true, task: true, privateNote: false };
  expect(coordinator.turns).toEqual([turn, turn, { ...turn, dispatched: true }]);
  expect(worker.turns).toEqual([active, { ...active, mail: true },
    { ...active, worker: 0, beforeTask: false, mail: true, confirmed: true }]);
  expect(invalid.turns).toEqual([{ ...turn, privateNote: false, unverified: true }]);
}, 60_000);

const fixtureSkills = ["orca-cli", "orchestration", "orca-computer-use", "orca-coordinator", "example"];

test("outside Orca the plugin leaves the prompt, tools and skill discovery unchanged", () => {
  const baseline = probe([], { surface: "outside", enabled: false, skills: fixtureSkills });
  const standalone = probe([], { surface: "outside", skills: fixtureSkills });
  expect(standalone.loaded).toContain(`${basename(root)}/index.ts`);
  expect(baseline.listed).toEqual(fixtureSkills);
  expect(standalone.listed).toEqual(baseline.listed);
  expect(standalone.guide).toEqual([]);
  expect(standalone.tokens).toBe(baseline.tokens);
  expect(standalone.promptHash).toBe(baseline.promptHash);
  expect(standalone.tools).toEqual(baseline.tools);
}, 60_000);

test("inside Orca the unused protocol has one short prompt line and no extra model tools", () => {
  const base = probe([], { enabled: false });
  const loaded = probe([]);
  console.log("OMP idle prompt tokens", base.tokens, loaded.tokens, "delta", loaded.tokens - base.tokens);
  expect(loaded.tools).toEqual(base.tools);
  expect(loaded.guide).toEqual(["- " + guide]);
  expect(guide).toContain('read("orca://projects")');
  expect(guide).not.toMatch(/write|mail|poll/i);
  expect(loaded.tokens - base.tokens).toBeLessThanOrEqual(24);
}, 60_000);

test("inside Orca OMP omits Orca CLI skills, retains unrelated skills and allows explicit reads", () => {
  const baseline = probe([], { enabled: false, skills: fixtureSkills });
  const loaded = probe([read("skill://orca-cli"), read("skill://orca-computer-use")], { skills: fixtureSkills });
  expect(baseline.listed).toEqual(fixtureSkills);
  expect(loaded.listed).toEqual(["example"]);
  expect(loaded.results[0].content[0].text).toContain("Explicit orca-cli content.");
  expect(loaded.results[1].content[0].text).toContain("Explicit orca-computer-use content.");
}, 60_000);

test("installed OMP uses native read and write with the local Orca adapter", () => {
  const { results } = probe([read("orca://projects"),write("orca://projects/demo/workers",{task:"Read only."}),
    read("orca://workers/w1"),write("orca://workers/w1/message","One more detail."), read("orca://inbox")]);
  expect(results.map((r: any) => r.content[0].text)).toEqual([
    expect.stringContaining("orca://projects/demo/workers"), expect.stringContaining("dispatched"),
    expect.stringContaining("orca://workers/w1"), expect.stringContaining("sent"), expect.stringContaining("messages"),
  ]);
  expect(results.every((r: any) => !r.error)).toBe(true);
  expect(results[0].content[0].text).toContain("&lt;irc>backup");
  const listing = results[0].content[0].text;
  expect(listing).toMatch(/- \[current\].*demo.*main.*orca:\/\/projects\/demo\/workers/);
  expect(listing).toContain(assignHelp);
  expect(listing).not.toContain(hints.start);
  expect(JSON.parse(results[1].content[0].text)).toMatchObject({ next: hints.start, message: "orca://workers/w1/message" });
  expect(JSON.parse(results[2].content[0].text).next).toBeUndefined();
}, 35_000);

test("OMP launches a child once and reports Orca's actual checkout with or without creation options", () => {
  const explicit = {
    name: "Isolated", baseBranch: "main", taskTitle: "Check labels", displayName: "Form review",
    comment: "Read only.", setup: "skip", model: "fixture/local", effort: "minimal", timeoutMs: 45_000,
  };
  for (const options of [explicit, {}]) {
    const { starts, results } = probe([read("orca://projects"), write("orca://projects/demo/workers", {
      task: "Review only.", worktree: "new-child", ...options,
    }), read("orca://workers/w1")], { child: true });
    expect(starts).toHaveLength(1);
    const [argv] = starts as string[][];
    expect(argv[argv.indexOf("--agent") + 1]).toBe("omp");
    expect(argv[argv.indexOf("--worktree") + 1]).toBe("new-child");
    expect(argv[argv.indexOf("--repo") + 1]).toBe("id:repo");
    const flags = options === explicit ? [
      "--name=Isolated", "--base-branch=main", "--task-title=Check labels", "--display-name=Form review",
      "--comment=Read only.", "--setup=skip", "--model=fixture/local", "--effort=minimal", "--timeout-ms=45000",
    ] : [];
    expect(argv.filter(a => a.startsWith("--")).sort()).toEqual([
      "--agent", "--worktree", "--repo", "--spec=Review only.", "--full", "--environment", "--json", ...flags,
    ].sort());
    expect(results).toHaveLength(3);
    for (const result of results.slice(1)) {
      expect(JSON.parse(result.content[0].text)).toMatchObject({
        state: "dispatched", checkoutAtLaunch: "team/isolated-2", keptOpen: true,
      });
      expect(result.content[0].text).not.toMatch(/repo::|identity:|ctx_a|term_worker/);
    }
  }
}, 60_000);

test("invalid placement, creation and launch options never reach worker-start", () => {
  const invalid = [
    { worktree: "new-top-level" }, { worktree: "identity:other" }, { baseBranch: "main" },
    { setup: "run" }, { comment: "child only" }, { worktree: "new-child", setup: "unknown" },
    { effort: "low" }, { timeoutMs: 0 }, { timeoutMs: 2_147_433_648 },
    ...["--", "--help", "", "  ", "main\nother", "main\u0001other"].map(baseBranch => ({ worktree: "new-child", baseBranch })),
  ];
  const { starts, results } = probe([read("orca://projects"),
    ...invalid.map(value => write("orca://projects/demo/workers", { task: "Review only.", ...value }))], { child: true });
  expect(starts).toEqual([]);
  expect(results.slice(1).map((r: any) => r.error)).toEqual(invalid.map(() => true));
}, 35_000);

test("no terminal, no assignment, invalid override or foreign target cannot mutate", () => {
  expect(probe([read("orca://projects")], { surface: "outside" }).results[0].error).toBe(true);
  const {results}=probe([write("orca://me/done", "{}"), write("orca://projects/other/workers",{task:"No."}),
    read("orca://projects"),write("orca://projects/demo/workers",{task:"No.",from:"term_foreign"})]);
  expect(results.map((r:any)=>r.error)).toEqual([true,true,false,true]);
},60_000);

test("Orca depth refusal exposes a failed state without the raw diagnostic in launch or history", () => {
  const { results } = probe([read("orca://projects"), write("orca://projects/demo/workers", { task: "Depth test" }),
    read("orca://workers/w1")]);
  expect(JSON.parse(results[1].content[0].text).next).toBe(hints.failed);
  expect(JSON.parse(results[1].content[0].text).message).toBeUndefined();
  for (const result of results.slice(1)) {
    const text = result.content[0].text;
    expect(JSON.parse(text)).toMatchObject({ state: "failed", reason: expect.stringContaining("nesting depth") });
    expect(text).not.toMatch(/ctx_|e6432897|orchestration/);
  }
}, 35_000);

test("uncertain starts invite one status check, completed launches never invite waiting", () => {
  const url = "orca://projects/demo/workers";
  const { results, starts } = probe([read("orca://projects"), write(url, { task: "Timed out" }),
    read("orca://workers/w1"), write(url, { task: "Already done" }), write(url, { task: "Already failed" }),
    write(url, { task: "Lost receipt" }), read("orca://workers/w4")], { child: true });
  const [lost, checked, done, failed, missing, cached] = results.slice(1).map((r: any) => JSON.parse(r.content[0].text));
  expect(lost).toMatchObject({ state: "outcome_unknown", worker: "orca://workers/w1", next: hints.unknown });
  expect(lost.message).toBeUndefined();
  expect(checked.state).toBe("outcome_unknown");
  expect(checked.next).toBeUndefined();
  expect(done).toMatchObject({ state: "succeeded", next: hints.settled });
  expect(done.message).toBeUndefined();
  expect(failed).toMatchObject({ state: "failed", next: hints.settled });
  expect(missing).toMatchObject({ state: "outcome_unknown", next: hints.unknown });
  expect(cached.reason).toContain("No tracking ID");
  expect(starts).toHaveLength(4);
}, 35_000);

test("a verified unsupervised worker accepts messages, a lost send never invites a resend", () => {
  const { results } = probe([read("orca://projects"), write("orca://projects/demo/workers", { task: "Check" }),
    write("orca://workers/w1/message", "Lost message")], { unsupervised: true });
  expect(JSON.parse(results[1].content[0].text)).toMatchObject({
    state: "unsupervised", message: "orca://workers/w1/message", next: hints.start,
  });
  expect(results[2].error).toBe(true);
  expect(results[2].content[0].text).toContain(hints.sendFailure);
}, 35_000);
