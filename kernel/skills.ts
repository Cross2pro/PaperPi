import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { resolveWorkspacePath } from "./workspace.ts";

export interface SkillItem {
  id: string;
  filename: string;
  name: string;
  description: string;
  enabled: boolean;
  scope: "write" | "read" | "both";
  content: string;
  rawMarkdown: string;
}

const SKILLS_DIR_REL = ".paperpi/skills";

function parseSkillMarkdown(filename: string, raw: string): SkillItem {
  const id = filename.replace(/\.md$/i, "");
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!fmMatch) {
    return {
      id,
      filename,
      name: id,
      description: "",
      enabled: true,
      scope: "both",
      content: raw.trim(),
      rawMarkdown: raw,
    };
  }

  let meta: Record<string, unknown> = {};
  try {
    meta = (YAML.parse(fmMatch[1]) as Record<string, unknown>) || {};
  } catch {
    meta = {};
  }

  const scopeVal = String(meta.scope || "both");
  const scope: "write" | "read" | "both" =
    scopeVal === "write" || scopeVal === "read" ? scopeVal : "both";

  return {
    id,
    filename,
    name: typeof meta.name === "string" && meta.name.trim() ? meta.name.trim() : id,
    description: typeof meta.description === "string" ? meta.description.trim() : "",
    enabled: meta.enabled === undefined ? true : Boolean(meta.enabled),
    scope,
    content: fmMatch[2].trim(),
    rawMarkdown: raw,
  };
}

function serializeSkillMarkdown(skill: {
  name: string;
  description: string;
  enabled: boolean;
  scope: "write" | "read" | "both";
  content: string;
}): string {
  const fm = YAML.stringify({
    name: skill.name,
    description: skill.description,
    enabled: skill.enabled,
    scope: skill.scope,
  }).trimEnd();
  return `---\n${fm}\n---\n${skill.content.trim()}\n`;
}

export function sanitizeSkillId(rawId: string): string {
  return rawId
    .trim()
    .toLowerCase()
    .replace(/\.md$/i, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export class SkillsService {
  private getSkillsDir(workspaceRoot: string): string {
    return resolveWorkspacePath(workspaceRoot, SKILLS_DIR_REL);
  }

  async listSkills(workspaceRoot: string | null): Promise<SkillItem[]> {
    if (!workspaceRoot) return [];
    const dir = this.getSkillsDir(workspaceRoot);
    if (!fs.existsSync(dir)) return [];

    const entries = await fsp.readdir(dir, { withFileTypes: true });
    const skills: SkillItem[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      const raw = await fsp.readFile(path.join(dir, entry.name), "utf8");
      skills.push(parseSkillMarkdown(entry.name, raw));
    }

    return skills.sort((a, b) => a.name.localeCompare(b.name));
  }

  async getSkill(workspaceRoot: string, id: string): Promise<SkillItem | null> {
    const safeId = sanitizeSkillId(id);
    if (!safeId) return null;
    const filename = `${safeId}.md`;
    const abs = path.join(this.getSkillsDir(workspaceRoot), filename);
    if (!fs.existsSync(abs)) return null;
    const raw = await fsp.readFile(abs, "utf8");
    return parseSkillMarkdown(filename, raw);
  }

  async saveSkill(
    workspaceRoot: string,
    input: {
      id: string;
      name: string;
      description?: string;
      enabled?: boolean;
      scope?: "write" | "read" | "both";
      content: string;
    },
  ): Promise<SkillItem> {
    const safeId = sanitizeSkillId(input.id || input.name);
    if (!safeId) throw new Error("Invalid skill identifier");

    const dir = this.getSkillsDir(workspaceRoot);
    await fsp.mkdir(dir, { recursive: true });
    const filename = `${safeId}.md`;
    const raw = serializeSkillMarkdown({
      name: input.name.trim() || safeId,
      description: input.description?.trim() ?? "",
      enabled: input.enabled ?? true,
      scope: input.scope ?? "both",
      content: input.content,
    });
    await fsp.writeFile(path.join(dir, filename), raw, "utf8");
    return parseSkillMarkdown(filename, raw);
  }

  async toggleSkill(
    workspaceRoot: string,
    id: string,
    enabled: boolean,
  ): Promise<SkillItem | null> {
    const existing = await this.getSkill(workspaceRoot, id);
    if (!existing) return null;
    return this.saveSkill(workspaceRoot, {
      id: existing.id,
      name: existing.name,
      description: existing.description,
      enabled,
      scope: existing.scope,
      content: existing.content,
    });
  }

  async deleteSkill(workspaceRoot: string, id: string): Promise<boolean> {
    const safeId = sanitizeSkillId(id);
    if (!safeId) return false;
    const abs = path.join(this.getSkillsDir(workspaceRoot), `${safeId}.md`);
    if (!fs.existsSync(abs)) return false;
    await fsp.rm(abs, { force: true });
    return true;
  }
}
