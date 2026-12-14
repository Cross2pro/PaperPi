import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  definePaperPiSurface,
  type DiagnosticItem,
} from "../../sdk/index.ts";
import { auditWorkspaceCitations, checkRewriteSafety } from "./guard.ts";

export interface AuditIssue {
  pluginId: string;
  severity: "error" | "warning" | "info";
  file: string;
  line: number;
  message: string;
  code?: string;
}

async function runAuditInDir(workspaceRoot: string) {
  const texFiles: Array<{ file: string; content: string }> = [];
  let bibContent = "";

  const walk = async (dirAbs: string) => {
    const entries = await fsp.readdir(dirAbs, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const abs = path.join(dirAbs, entry.name);
      const rel = path.relative(workspaceRoot, abs).split(path.sep).join("/");
      if (entry.isDirectory()) {
        await walk(abs);
      } else if (entry.isFile()) {
        if (entry.name.endsWith(".tex")) {
          texFiles.push({ file: rel, content: await fsp.readFile(abs, "utf8") });
        } else if (entry.name.endsWith(".bib")) {
          bibContent += "\n" + (await fsp.readFile(abs, "utf8"));
        }
      }
    }
  };

  if (fs.existsSync(workspaceRoot)) {
    await walk(workspaceRoot);
  }
  return auditWorkspaceCitations(texFiles, bibContent);
}

// Level 0: Standard Pi Extension
export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "verify_citations",
    label: "Verify Citations",
    description:
      "Audit all \\cite{} keys across .tex files against .bib files and report missing or unused keys.",
    parameters: Type.Object({}),
    async execute(_id, _params, _signal, _onUpdate, ctx) {
      const report = await runAuditInDir(ctx.cwd);
      return {
        content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
        details: report,
      };
    },
  });

  pi.registerCommand("verify-citations", {
    description: "Verify all \\cite{} keys in .tex files exist in .bib files",
    async handler(_args, ctx) {
      await runAuditInDir(ctx.cwd);
    },
  });
}

// Level 1A: PaperPi incremental surface (rewrite:after badge hook + REST endpoint)
export const paperpi = definePaperPiSurface({
  manifest: {
    id: "citation-guard",
    name: "Citation & Equation Guard",
    version: "0.2.0",
    description:
      "Preserves \\cite, \\ref, \\label, and math expressions across inline rewrites and audits BibTeX keys.",
    builtin: true,
  },
  enhances: ["tectonic-compiler", "version-hub"],

  setup(api, ctx) {
    const runUnifiedAudit = async (workspaceRoot: string) => {
      if (!workspaceRoot) {
        return {
          ok: true,
          citedKeys: [] as string[],
          bibKeys: [] as string[],
          missingInBib: [] as Array<{ key: string; file: string; line: number }>,
          unusedInBib: [] as string[],
          issues: [] as AuditIssue[],
          extraReports: {} as Record<string, unknown>,
        };
      }
      const base = await runAuditInDir(workspaceRoot);
      const issues: AuditIssue[] = base.missingInBib.map((m) => ({
        pluginId: "citation-guard",
        severity: "warning",
        file: m.file,
        line: m.line,
        message: `Missing BibTeX key \\cite{${m.key}}`,
        code: "missing-citation",
      }));

      const piped = await ctx.runPipe("audit:run", {
        workspaceRoot,
        ...base,
        issues,
        extraReports: {} as Record<string, unknown>,
      });

      const ok =
        piped.ok &&
        piped.missingInBib.length === 0 &&
        !piped.issues.some((i) => i.severity === "error");

      const result = {
        ok,
        citedKeys: piped.citedKeys,
        bibKeys: piped.bibKeys,
        missingInBib: piped.missingInBib,
        unusedInBib: piped.unusedInBib,
        issues: piped.issues,
        extraReports: piped.extraReports,
      };
      await ctx.emitEvent("audit:completed", result);
      return result;
    };

    api.registerUI({
      i18n: {
        "zh-CN": {
          textOverrides: {
            "Citation & Equation Guard": "引用与公式守卫",
            "Preserves \\cite, \\ref, \\label, and math expressions across inline rewrites and audits BibTeX keys.":
              "在行内改写过程中保护 \\cite、\\ref、\\label 与数学公式，并校验 BibTeX 引用键。",
            "Verify all \\cite{} keys in .tex files exist in .bib files":
              "核查 .tex 中的所有 \\cite{} 引用键是否均存在于 .bib 文件中",
            "Run citation & manuscript audits": "运行引用与稿件规范体检",
            "✓ Safe LaTeX rewrite": "✓ 安全 LaTeX 改写",
          },
          patternOverrides: [
            {
              pattern:
                "^✓ (\\d+) \\\\cite preserved & (\\d+) equations? preserved$",
              replace: "✓ 已保留 $1 处 \\cite 与 $2 个公式",
            },
            {
              pattern: "^✓ (\\d+) \\\\cite preserved$",
              replace: "✓ 已保留 $1 处 \\cite",
            },
            {
              pattern: "^✓ (\\d+) equations? preserved$",
              replace: "✓ 已保留 $1 个公式",
            },
            { pattern: "Missing \\\\cite:", replace: "缺失 \\cite：" },
            { pattern: "Missing \\\\ref:", replace: "缺失 \\ref：" },
            { pattern: "Missing \\\\label:", replace: "缺失 \\label：" },
            {
              pattern: "Math mismatch \\((\\d+)/(\\d+)\\)",
              replace: "公式数量不一致（$1/$2）",
            },
            {
              pattern: "Equations dropped from (\\d+) to (\\d+)",
              replace: "数学公式数量从 $1 减少为 $2",
            },
            {
              pattern: "^Citation Guard: missing BibTeX key (.+)$",
              replace: "引用守卫：缺失 BibTeX 引用键 $1",
            },
          ],
        },
      },
    });

    api.pipe<{
      workspaceRoot: string;
      mainFile: string;
      engine: string;
      ok: boolean;
      diagnostics: DiagnosticItem[];
      meta: Record<string, unknown>;
    }>("compile:after", async (payload) => {
      if (!ctx.workspaceRoot) return payload;
      const report = await runAuditInDir(ctx.workspaceRoot);
      const existing = new Set(
        payload.diagnostics.map((d) => `${d.file}:${d.line}:${d.message}`),
      );
      for (const m of report.missingInBib) {
        const message = `Citation Guard: missing BibTeX key \\cite{${m.key}}`;
        const key = `${m.file}:${m.line}:${message}`;
        if (!existing.has(key)) {
          existing.add(key);
          payload.diagnostics.push({
            severity: "warning",
            file: m.file,
            line: m.line,
            message,
          });
        }
      }
      if (payload.meta && typeof payload.meta === "object") {
        payload.meta.citationAudit = report;
      }
      return payload;
    });

    api.provideService("citation.guard", {
      auditWorkspace: () => runUnifiedAudit(ctx.workspaceRoot),
      checkRewriteSafety,
    });

    api.pipe<{
      kind?: string;
      tagName?: string;
      warnings?: string[];
    }>("version:before-save", async (payload) => {
      if (payload.kind !== "tag" || !ctx.workspaceRoot) return payload;
      const report = await runAuditInDir(ctx.workspaceRoot);
      if (report.missingInBib.length > 0) {
        const missingKeys = [...new Set(report.missingInBib.map((m) => m.key))];
        const preview = missingKeys.slice(0, 5).join(", ");
        const suffix = missingKeys.length > 5 ? ", …" : "";
        payload.warnings = payload.warnings || [];
        payload.warnings.push(
          `Citation Guard: ${report.missingInBib.length} missing BibTeX citation(s) (${preview}${suffix})`,
        );
      }
      return payload;
    });

    api.pipe("rewrite:after", (payload) => {
      const report = checkRewriteSafety(
        payload.originalText,
        payload.rewrittenText,
      );
      payload.badges.push({
        pluginId: "citation-guard",
        status: report.ok ? "ok" : "warn",
        label: report.summary,
        detail: report.ok
          ? undefined
          : [
              report.missingCitations.length
                ? `Missing citations: ${report.missingCitations.join(", ")}`
                : "",
              report.missingRefs.length
                ? `Missing refs: ${report.missingRefs.join(", ")}`
                : "",
              !report.equationsPreserved
                ? `Equations dropped from ${report.originalEquationsCount} to ${report.rewrittenEquationsCount}`
                : "",
            ]
              .filter(Boolean)
              .join("; "),
      });
      payload.meta.citationGuard = report;
      return payload;
    });

    api.registerCommand({
      name: "verify-citations",
      description: "Verify all \\cite{} keys in .tex files exist in .bib files",
      async run() {
        return runUnifiedAudit(ctx.workspaceRoot);
      },
    });

    api.contribute("team.permissions", {
      id: "citation-audit",
      priority: 50,
      data: {
        id: "citation.audit",
        label: "Run citation & manuscript audits",
        group: "Read",
        defaultRoles: ["owner", "editor", "reviewer"],
        routes: [{ method: "POST", pattern: "/api/p/citation-guard/verify" }],
      },
    });

    api.registerRoute("GET", "/verify", async () =>
      runUnifiedAudit(ctx.workspaceRoot),
    );
    api.registerRoute("POST", "/verify", async () =>
      runUnifiedAudit(ctx.workspaceRoot),
    );
  },
});
