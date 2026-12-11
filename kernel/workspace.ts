import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import chokidar, { type FSWatcher } from "chokidar";
import {
  parseLatexFileOutline,
  type SingleFileOutlineItem,
} from "../web/src/utils/latexOutline.ts";
import type { EventBus } from "./event-bus.ts";

export interface FileTreeNode {
  name: string;
  path: string;
  type: "file" | "directory";
  children?: FileTreeNode[];
}

export type OutlineItem = SingleFileOutlineItem;

export interface ProjectMetadata {
  texEntrypoints: string[];
  activeMainFile: string;
  defaultOpenFile: string;
  bibFiles: string[];
  rootPdfs: string[];
}

const IGNORED_NAMES = new Set([".git", "node_modules", ".DS_Store"]);

function isIgnoredRelPath(relPath: string): boolean {
  const normalized = relPath.split(path.sep).join("/");
  if (
    normalized === ".paperpi/build" ||
    normalized.startsWith(".paperpi/build/") ||
    normalized === ".paperpi/sessions" ||
    normalized.startsWith(".paperpi/sessions/") ||
    normalized === ".paperpi/history" ||
    normalized.startsWith(".paperpi/history/")
  ) {
    return true;
  }
  const parts = normalized.split("/");
  return parts.some((p) => IGNORED_NAMES.has(p));
}

export function resolveWorkspacePath(workspaceRoot: string, relPath: string): string {
  const cleanRel = relPath.replace(/^\/+/, "");
  const resolvedRoot = path.resolve(workspaceRoot);
  const target = path.resolve(resolvedRoot, cleanRel);
  if (target !== resolvedRoot && !target.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Access outside workspace denied: ${relPath}`);
  }
  return target;
}

export function toRelWorkspacePath(workspaceRoot: string, absPath: string): string {
  return path.relative(path.resolve(workspaceRoot), path.resolve(absPath)).split(path.sep).join("/");
}

export class WorkspaceService {
  private workspaceRoot: string | null;
  private eventBus: EventBus;
  private pushClientEvent: (type: string, payload: unknown) => void;
  private watcher: FSWatcher | null = null;
  private watchEnabled = false;

  constructor(
    workspaceRoot: string | null,
    eventBus: EventBus,
    pushClientEvent: (type: string, payload: unknown) => void,
  ) {
    this.workspaceRoot = workspaceRoot ? path.resolve(workspaceRoot) : null;
    this.eventBus = eventBus;
    this.pushClientEvent = pushClientEvent;
  }

  getRoot(): string | null {
    return this.workspaceRoot;
  }

  setRoot(nextRoot: string | null): void {
    this.workspaceRoot = nextRoot ? path.resolve(nextRoot) : null;
    if (this.watchEnabled) {
      this.restartWatcher();
    } else if (!this.workspaceRoot) {
      void this.stopWatcher();
    }
  }

  startWatcher(): void {
    this.watchEnabled = true;
    if (this.watcher || !this.workspaceRoot) return;
    const activeRoot = this.workspaceRoot;
    this.watcher = chokidar.watch(activeRoot, {
      ignored: (p) => {
        const rel = toRelWorkspacePath(activeRoot, p);
        if (!rel || rel === ".") return false;
        return isIgnoredRelPath(rel);
      },
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 },
    });

    const emitChange = (kind: "add" | "change" | "unlink", absPath: string) => {
      const rel = toRelWorkspacePath(activeRoot, absPath);
      if (!rel || isIgnoredRelPath(rel)) return;
      void this.eventBus.emit("file:changed", { path: rel, kind });
      this.pushClientEvent("file:changed", { path: rel, kind });
    };

    this.watcher.on("add", (p) => emitChange("add", p));
    this.watcher.on("change", (p) => emitChange("change", p));
    this.watcher.on("unlink", (p) => emitChange("unlink", p));
  }

  restartWatcher(): void {
    void this.stopWatcher().then(() => {
      if (this.watchEnabled && this.workspaceRoot) {
        this.startWatcher();
      }
    });
  }

  async stopWatcher(): Promise<void> {
    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
    }
  }

  private requireRoot(): string {
    if (!this.workspaceRoot) {
      throw new Error("No workspace folder is open.");
    }
    return this.workspaceRoot;
  }

  async listTree(): Promise<FileTreeNode[]> {
    const rootAbs = this.workspaceRoot;
    if (!rootAbs) return [];
    const walk = async (dirAbs: string, relPrefix: string): Promise<FileTreeNode[]> => {
      const entries = await fsp.readdir(dirAbs, { withFileTypes: true });
      const nodes: FileTreeNode[] = [];

      const sorted = [...entries].sort((a, b) => {
        if (a.isDirectory() && !b.isDirectory()) return -1;
        if (!a.isDirectory() && b.isDirectory()) return 1;
        return a.name.localeCompare(b.name);
      });

      for (const entry of sorted) {
        if (IGNORED_NAMES.has(entry.name)) continue;
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (isIgnoredRelPath(rel)) continue;
        if (entry.name.startsWith(".") && entry.name !== ".paperpi") continue;

        const abs = path.join(dirAbs, entry.name);
        if (entry.isDirectory()) {
          const children = await walk(abs, rel);
          nodes.push({ name: entry.name, path: rel, type: "directory", children });
        } else if (entry.isFile()) {
          nodes.push({ name: entry.name, path: rel, type: "file" });
        }
      }
      return nodes;
    };

    return walk(rootAbs, "");
  }

  async listFiles(subDir?: string): Promise<string[]> {
    const rootWs = this.workspaceRoot;
    if (!rootWs) return [];
    const rootAbs = subDir
      ? resolveWorkspacePath(rootWs, subDir)
      : rootWs;
    if (!fs.existsSync(rootAbs)) return [];
    const results: string[] = [];

    const walk = async (dirAbs: string) => {
      const entries = await fsp.readdir(dirAbs, { withFileTypes: true });
      for (const entry of entries) {
        if (IGNORED_NAMES.has(entry.name)) continue;
        const abs = path.join(dirAbs, entry.name);
        const rel = toRelWorkspacePath(rootWs, abs);
        if (isIgnoredRelPath(rel)) continue;
        if (entry.isDirectory()) {
          await walk(abs);
        } else if (entry.isFile()) {
          results.push(rel);
        }
      }
    };
    await walk(rootAbs);
    return results.sort();
  }

  async readFile(relPath: string): Promise<string> {
    const abs = resolveWorkspacePath(this.requireRoot(), relPath);
    return fsp.readFile(abs, "utf8");
  }

  async readBinary(relPath: string): Promise<Uint8Array> {
    const abs = resolveWorkspacePath(this.requireRoot(), relPath);
    const buf = await fsp.readFile(abs);
    return new Uint8Array(buf);
  }

  async writeFile(
    relPath: string,
    content: string,
    options?: { silent?: boolean },
  ): Promise<void> {
    const rootWs = this.requireRoot();
    const abs = resolveWorkspacePath(rootWs, relPath);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, content, "utf8");
    const cleanRel = toRelWorkspacePath(rootWs, abs);
    if (!options?.silent) {
      await this.eventBus.emit("file:saved", { path: cleanRel, content });
      this.pushClientEvent("file:saved", { path: cleanRel });
    }
  }

  async writeBinary(relPath: string, data: Uint8Array): Promise<void> {
    const abs = resolveWorkspacePath(this.requireRoot(), relPath);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, data);
  }

  async createFile(relPath: string, initialContent = ""): Promise<void> {
    const abs = resolveWorkspacePath(this.requireRoot(), relPath);
    if (fs.existsSync(abs)) {
      throw new Error(`File already exists: ${relPath}`);
    }
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, initialContent, "utf8");
  }

  async renamePath(oldRelPath: string, newRelPath: string): Promise<void> {
    const rootWs = this.requireRoot();
    const oldAbs = resolveWorkspacePath(rootWs, oldRelPath);
    const newAbs = resolveWorkspacePath(rootWs, newRelPath);
    await fsp.mkdir(path.dirname(newAbs), { recursive: true });
    await fsp.rename(oldAbs, newAbs);
  }

  async deletePath(relPath: string): Promise<void> {
    const abs = resolveWorkspacePath(this.requireRoot(), relPath);
    await fsp.rm(abs, { recursive: true, force: true });
  }

  async detectProjectMetadata(preferredMainFile?: string): Promise<ProjectMetadata> {
    const rootAbs = this.workspaceRoot;
    if (!rootAbs) {
      return {
        texEntrypoints: [],
        activeMainFile: "main.tex",
        defaultOpenFile: "main.tex",
        bibFiles: [],
        rootPdfs: [],
      };
    }
    let rootEntries: fs.Dirent[] = [];
    try {
      rootEntries = await fsp.readdir(rootAbs, { withFileTypes: true });
    } catch {
      return {
        texEntrypoints: [],
        activeMainFile: "main.tex",
        defaultOpenFile: "main.tex",
        bibFiles: [],
        rootPdfs: [],
      };
    }

    const rootTexFiles = rootEntries
      .filter((e) => e.isFile() && /\.tex$/i.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => {
        if (a === "main.tex") return -1;
        if (b === "main.tex") return 1;
        return a.localeCompare(b);
      });

    const texEntrypoints: string[] = [];
    for (const rel of rootTexFiles) {
      try {
        const text = await this.readFile(rel);
        if (/\\documentclass\b/.test(text)) {
          texEntrypoints.push(rel);
        }
      } catch {
        // ignore
      }
    }

    if (texEntrypoints.length === 0 && rootTexFiles.includes("main.tex")) {
      texEntrypoints.push("main.tex");
    }

    const bibFiles = rootEntries
      .filter((e) => e.isFile() && /\.bib$/i.test(e.name))
      .map((e) => e.name)
      .sort();

    const rootPdfs = rootEntries
      .filter((e) => e.isFile() && /\.pdf$/i.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => {
        if (a === "main.pdf") return -1;
        if (b === "main.pdf") return 1;
        return a.localeCompare(b);
      });

    let activeMainFile = preferredMainFile?.trim() || "";
    if (!activeMainFile || !fs.existsSync(resolveWorkspacePath(rootAbs, activeMainFile))) {
      activeMainFile = texEntrypoints[0] || rootTexFiles[0] || "";
    }

    if (!activeMainFile) {
      const allTex = (await this.listFiles()).filter((f) => f.endsWith(".tex"));
      activeMainFile = allTex[0] || "main.tex";
    }

    let defaultOpenFile = activeMainFile;
    if (fs.existsSync(resolveWorkspacePath(rootAbs, activeMainFile))) {
      try {
        const mainText = await this.readFile(activeMainFile);
        const directSections = parseLatexFileOutline(mainText, activeMainFile, {
          includeInputs: false,
          includeParagraphs: false,
        });
        if (directSections.length === 0) {
          const inputs = parseLatexFileOutline(mainText, activeMainFile, {
            includeInputs: true,
            includeParagraphs: false,
          }).filter((i) => i.kind === "input" && i.targetFile);
          for (const inp of inputs) {
            const candidate = inp.targetFile!;
            try {
              const abs = resolveWorkspacePath(rootAbs, candidate);
              if (fs.existsSync(abs)) {
                defaultOpenFile = candidate;
                break;
              }
            } catch {
              // ignore invalid input path
            }
          }
        }
      } catch {
        // keep activeMainFile
      }
    }

    return {
      texEntrypoints,
      activeMainFile,
      defaultOpenFile,
      bibFiles,
      rootPdfs,
    };
  }

  async extractFileOutline(
    relFile: string,
    opts?: { includeInputs?: boolean; includeParagraphs?: boolean },
  ): Promise<OutlineItem[]> {
    if (!this.workspaceRoot) return [];
    const normalized = relFile.endsWith(".tex") ? relFile : `${relFile}.tex`;
    let content: string;
    try {
      content = await this.readFile(normalized);
    } catch {
      return [];
    }
    return parseLatexFileOutline(content, normalized, {
      includeInputs: opts?.includeInputs ?? false,
      includeParagraphs: opts?.includeParagraphs ?? true,
    });
  }

  async extractOutline(mainFile = "main.tex"): Promise<OutlineItem[]> {
    if (!this.workspaceRoot) return [];
    const visited = new Set<string>();
    const items: OutlineItem[] = [];

    const scanFile = async (relFile: string) => {
      const normalized = relFile.endsWith(".tex") ? relFile : `${relFile}.tex`;
      if (visited.has(normalized)) return;
      visited.add(normalized);

      let content: string;
      try {
        content = await this.readFile(normalized);
      } catch {
        return;
      }

      const parsed = parseLatexFileOutline(content, normalized, {
        includeInputs: true,
        includeParagraphs: false,
      });

      for (const item of parsed) {
        if (item.kind === "input" && item.targetFile) {
          await scanFile(item.targetFile);
        } else {
          items.push(item);
        }
      }
    };

    await scanFile(mainFile);
    return items;
  }
}
