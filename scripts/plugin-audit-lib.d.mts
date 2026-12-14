export type AuditSeverity = "error" | "warn";

export interface PluginAuditFinding {
  ruleId: string;
  severity: AuditSeverity;
  pluginId?: string;
  file: string;
  line?: number;
  message: string;
  fixHint: string;
  inStagedScope: boolean;
}

export interface PluginAuditSummary {
  total: number;
  errors: number;
  warnings: number;
  stagedErrors: number;
  stagedWarnings: number;
  preexistingErrors: number;
  preexistingWarnings: number;
}

export interface PluginAuditResult {
  repoRoot: string;
  pluginIds: string[];
  findings: PluginAuditFinding[];
  relevantStagedFiles: string[];
  skipped: boolean;
  summary: PluginAuditSummary;
}

export interface AuditPluginsOptions {
  repoRoot: string;
  stagedOnly?: boolean;
  stagedFiles?: string[];
  readFileOverride?: (relPath: string) => string | null;
}

export const LEGACY_HOST_HARDCODE_ALLOWLIST: Record<string, string[]>;
export const STATUS_PILL_ALLOWLIST: Set<string>;
export const INTENTIONAL_LEAF_PLUGINS: Set<string>;

export function auditPlugins(options: AuditPluginsOptions): PluginAuditResult;
