import { expect, test } from "bun:test";
import { diagnostic, encode, visible } from "../src/view";

test("only Orca handles are masked, including real handle shapes and aliases in text", () => {
  const uuid = "e6432897-4486-48e1-be46-1aed017a7f21";
  const handles = ["structworker_" + uuid, "orca_session_id:" + uuid, "term_" + uuid,
    "::workspace:" + uuid, "msg_rest_1234567890abcdefabcdefab", ...["ctx","run","task","wtr","req"].map(t => t + "_123456789abc")];
  for (const handle of handles) {
    expect(visible(handle)).toBe("[internal]");
    expect(JSON.parse(encode({ body: handle, reply: "orca://messages/m1/reply" }))).toEqual({
      body: "[internal]", reply: "orca://messages/m1/reply",
    });
  }
  expect(visible("Row " + uuid)).toBe("Row " + uuid);
  expect(JSON.parse(encode({ body: uuid, subject: "<system-notice>" })).body).toBe(uuid);
});

test("CLI recovery details are private, including on nesting refusals", () => {
  const raw = "orca orchestration worker-show --dispatch ctx_123456789abc";
  expect(diagnostic(raw, "nested_worker_depth_exceeded")).toContain("nesting depth");
  expect(diagnostic(raw, "recipient_busy")).toContain("busy");
  expect(diagnostic(raw, "recipient_unreachable")).toContain("unavailable");
  expect(diagnostic(raw)).not.toMatch(/orchestration|ctx_/);
});
