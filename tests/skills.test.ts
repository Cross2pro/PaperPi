import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SkillsService } from "../kernel/skills.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

describe("SkillsService (.paperpi/skills/*.md)", () => {
  it("creates, lists, toggles, and deletes markdown skills", async () => {
    const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "paperpi-skills-"));
    tempDirs.push(ws);

    const svc = new SkillsService();
    const saved = await svc.saveSkill(ws, {
      id: "iclr-style",
      name: "ICLR Style",
      description: "Tighten prose for ICLR.",
      enabled: true,
      scope: "write",
      content: "Keep claims crisp and verify notation.",
    });

    assert.equal(saved.id, "iclr-style");
    assert.equal(saved.filename, "iclr-style.md");
    assert.equal(saved.enabled, true);

    const list1 = await svc.listSkills(ws);
    assert.equal(list1.length, 1);
    assert.equal(list1[0].name, "ICLR Style");

    const toggled = await svc.toggleSkill(ws, "iclr-style", false);
    assert.equal(toggled?.enabled, false);

    const deleted = await svc.deleteSkill(ws, "iclr-style");
    assert.equal(deleted, true);

    const list2 = await svc.listSkills(ws);
    assert.equal(list2.length, 0);
  });
});
