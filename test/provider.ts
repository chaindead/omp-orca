import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { createMockModel } from "@oh-my-pi/pi-ai/providers/mock";
import { isLocalAgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session-handle";
import { Tokenizer } from "@oh-my-pi/pi-agent-core";
import { guide, workerGuide } from "../src/guide";

// Offline fixture. Exercise the installed host including routing and permission checks.
export default function fixture(api: ExtensionAPI) {
  let loaded: string[] = [];
  api.on("session_start", (_, ctx) => {
    const host = api.pi.AgentRegistry.global().get(ctx.agent.id)?.session;
    if (host && isLocalAgentSession(host)) loaded = host.extensionRunner?.getExtensionPaths().map((p: string) => p.split("/").slice(-2).join("/")) ?? [];
  });
  const steps = JSON.parse(process.env.OMP_ORCA_STEPS ?? "[]");
  const audit = process.env.OMP_ORCA_AUDIT && JSON.parse(process.env.OMP_ORCA_AUDIT);
  const turns: object[] = [];
  let next = 0;
  const mock = createMockModel({
    id: "local", provider: "fixture",
    handler: ({ systemPrompt, messages, tools }) => {
      const prompt = [systemPrompt].flat().join("\n");
      if (audit) {
        // Inspect exactly what reached the provider. Keep only counts and
        // booleans, never a prompt dump, a message body or a tool payload.
        const all = JSON.stringify([prompt, messages]);
        const block = JSON.stringify(workerGuide).slice(1, -1);
        const worker = messages.findIndex(m => m.role === "developer" && m.attribution === "agent" &&
          JSON.stringify(m.content).includes(block));
        // OMP prepends its own environment header to the first user turn.
        const assignments = messages.filter(m => m.role === "user" && m.attribution === "agent" &&
          (typeof m.content === "string" ? m.content : m.content.map(b => b.type === "text" ? b.text : "").join("")).endsWith(audit.task.replace("<system-", "&lt;system-")));
        const results = JSON.stringify(messages.filter(m => m.role === "toolResult").map(m => m.content));
        turns.push({
          guide: all.split(JSON.stringify(guide).slice(1, -1)).length - 1, worker: all.split(block).length - 1,
          extraDeveloper: messages.some((m, i) => m.role === "developer" && i !== worker),
          beforeTask: worker >= 0 && assignments.length === 1 && messages[worker + 1] === assignments[0],
          unverified: all.includes("Unverified Orca assignment."), task: assignments.length === 1,
          privateNote: all.includes(audit.privateNote), mail: all.includes(audit.mail),
          unrelated: all.includes(audit.unrelated), raw: /orca orchestration|=== TASK ===|dispatched worker|orca_session_id:|structworker_demo|msg_direct\b|ctx_a\b|task_a\b|run_1\b|f12be236-39ac-4cd7-9452-9b1ce16a4519/.test(all),
          dispatched: results.includes("dispatched"), confirmed: results.includes("confirmed"),
          failed: messages.some(m => m.role === "toolResult" && m.isError),
        });
      }
      const step = steps[next++];
      if (step) return { content: [{ type: "toolCall", ...step }] };
      const tokens = new Tokenizer().countTokens(prompt, "strict");
      if (audit) return { content: [{ type: "text", text: JSON.stringify({ tokens, turns }) }] };
      const summary = {
        loaded, tools: tools?.map(t => t.name), tokens, promptHash: Bun.SHA256.hash(prompt, "hex"),
        listed: ["orca-cli", "orchestration", "orca-computer-use", "orca-coordinator", "example"].filter(s => prompt.includes("Fixture for " + s + ".")),
        guide: prompt.split("\n").filter(l => l.includes("orca://")),
        results: messages.filter(m => m.role === "toolResult").map(m => ({error:m.isError,content:m.content})),
      };
      return {content:[{type:"text",text: JSON.stringify(summary)}]};
    },
  });
  api.registerProvider("fixture", {
    api:"mock",apiKey:"fixture",baseUrl:mock.baseUrl,models:[mock],streamSimple:mock.stream,
  });
}
