import type { SingleFileOutlineItem } from "./utils/latexOutline.ts";
import type {
  DocumentSemanticMap,
  LatexSemanticBlock,
  PdfRectPt,
  PdfTextLatexMatch,
  SemanticElement,
  SemanticElementKind,
  SemanticElementMeta,
  SemanticFingerprint,
} from "../../sdk/latex-semantics.ts";

export type {
  DocumentSemanticMap,
  LatexSemanticBlock,
  PdfRectPt,
  PdfTextLatexMatch,
  SemanticElement,
  SemanticElementKind,
  SemanticElementMeta,
  SemanticFingerprint,
};

export type WorkspaceMode =
  | "welcome"
  | "write"
  | "read"
  | "extensions"
  | `block:${string}`;

export interface FileTreeNode {
  name: string;
  path: string;
  type: "file" | "directory";
  children?: FileTreeNode[];
}

export type OutlineItem = SingleFileOutlineItem;

export interface RecentWorkspaceEntry {
  path: string;
  name: string;
  lastOpenedAt: string;
  pinned?: boolean;
  texCount?: number;
  pdfCount?: number;
}

export interface RuntimeInfo {
  env: "dev" | "release" | "custom";
  version: string;
  releaseId: string | null;
  label: string | null;
  commit: string | null;
  branch: string | null;
  dirty: boolean | null;
  builtAt: string | null;
  note: string | null;
  port: number;
  webPort: number | null;
  gatewayPort: number;
  stateDir: string;
  appRoot: string;
}

export interface HealthResponse {
  ok: boolean;
  workspaceRoot: string | null;
  pluginsLoaded: number;
  runtime?: RuntimeInfo;
}

export interface WorkspaceInfo {
  hasWorkspace: boolean;
  workspaceRoot: string | null;
  workspaceName: string | null;
  samplePaperPath: string;
  recentWorkspaces: RecentWorkspaceEntry[];
  texEntrypoints: string[];
  activeMainFile: string;
  defaultOpenFile: string;
  bibFiles: string[];
  rootPdfs: string[];
}

export interface FsBrowseEntry {
  name: string;
  path: string;
  hasTex: boolean;
  hasPdf: boolean;
  texCount: number;
  pdfCount: number;
}

export interface FsBrowseResponse {
  currentDir: string;
  parentDir: string | null;
  quickPaths: Array<{ label: string; path: string }>;
  entries: FsBrowseEntry[];
}

export interface DiagnosticItem {
  severity: "error" | "warning" | "info";
  file: string;
  line: number;
  message: string;
  missingPackage?: string;
}

export interface CompileResult {
  ok: boolean;
  engine: string;
  mainFile: string;
  durationMs: number;
  pdfPath?: string;
  synctexPath?: string;
  diagnostics: DiagnosticItem[];
  rawLog: string;
  timestamp: string;
}

export interface RewriteBadge {
  pluginId: string;
  status: "ok" | "warn" | "error" | "info";
  label: string;
  detail?: string;
}

export interface DiffOp {
  value: string;
  added?: boolean;
  removed?: boolean;
}

export interface StatusPillContribution {
  id: string;
  pluginId: string;
  label: string;
  tone: "ok" | "warn" | "error" | "neutral";
  actionRoute?: string;
  clientAction?: "open-theme-picker" | `open-block:${string}`;
  requiresWorkspace?: boolean;
  tooltip?: string;
}

export interface SlotDefinition {
  id: string;
  ownerPluginId: string;
  description?: string;
}

export interface SlotContribution<T = Record<string, unknown>> {
  id: string;
  slotId: string;
  pluginId: string;
  priority: number;
  data: T;
}

export interface ReaderActionContribution {
  id: string;
  pluginId: string;
  label: string;
  icon?: string;
  primary?: boolean;
  kind: "ask-pi" | "route" | "panel";
  promptTemplate?: string;
  route?: string;
  panelId?: string;
  inputPlaceholder?: string;
  tooltip?: string;
  includeImage?: boolean;
}

export interface ReaderSidePanelContribution {
  id: string;
  pluginId: string;
  label: string;
  icon?: string;
  viewRoute: string;
  description?: string;
}

export interface ReaderAnnotationActionContribution {
  id: string;
  pluginId: string;
  label: string;
  kind: "route" | "panel";
  route?: string;
  panelId?: string;
  tooltip?: string;
}

export interface PreviewElementActionContribution {
  id: string;
  pluginId: string;
  priority?: number;
  label: string;
  group?: "ai" | "workbench" | "source" | "primary";
  elementKinds: SemanticElementKind[] | "*";
  kind:
    | "ask-pi"
    | "inline-rewrite"
    | "select-source"
    | "copy-latex"
    | "open-block"
    | "panel"
    | "route";
  promptTemplate?: string;
  targetBlockId?: string;
  panelId?: string;
  route?: string;
  inputPlaceholder?: string;
  tooltip?: string;
  badge?: string;
}

export interface BlockHandoffPayload {
  sourceBlock: "write";
  targetBlockId: string;
  file: string;
  page: number;
  element: SemanticElement;
  latexSource: string;
  snapshotDataUrl?: string;
  resolvedSvgPath?: string;
  actionId?: string;
  nonce: number;
}

export interface ReplaceTexRequest {
  file: string;
  startLine: number;
  endLine: number;
  expectedSnippet?: string;
  newSnippet: string;
  elementKind?: SemanticElementKind;
  fingerprint?: SemanticFingerprint;
  navigateToWrite?: boolean;
}

export interface WorkspaceBlockContribution {
  id: string;
  pluginId: string;
  label: string;
  icon?: string;
  description?: string;
  defaultPinned?: boolean;
  viewRoute: string;
  pinned: boolean;
}

export interface PluginSettingOption {
  value: string;
  label: string;
  badge?: string;
  detail?: string;
  disabled?: boolean;
}

export interface PluginSettingField {
  key: string;
  label: string;
  type: "boolean" | "string" | "select" | "radio-cards";
  defaultValue: unknown;
  description?: string;
  options?: PluginSettingOption[];
}

export interface PluginSettingsSchema {
  pluginId: string;
  title: string;
  description?: string;
  fields: PluginSettingField[];
  testAction?: { label: string; route: string };
}

export interface LocalePatternOverride {
  pattern: string;
  replace: string;
}

export interface LocaleFragment {
  messages?: Record<string, string>;
  textOverrides?: Record<string, string>;
  patternOverrides?: LocalePatternOverride[];
}

export interface LocaleFragmentContribution {
  pluginId: string;
  locale: string;
  priority: number;
  fragment: LocaleFragment;
}

export interface LocalePackContribution {
  locale: string;
  label: string;
  messages: Record<string, string>;
  textOverrides?: Record<string, string>;
  patternOverrides?: LocalePatternOverride[];
  mergePluginFragments?: boolean;
}

export type ThemeAppearance = "light" | "dark" | "hc-dark" | "hc-light";

export type ThemePdfMode = "paper" | "dim" | "invert";

export interface ThemeSyntaxColors {
  keyword: string;
  typeName: string;
  number: string;
  comment: string;
  bracket: string;
  string?: string;
}

export interface ThemeContribution {
  id: string;
  name: string;
  type: ThemeAppearance;
  description?: string;
  cssVars: Record<string, string>;
  syntax: ThemeSyntaxColors;
  vscodeColors?: Record<string, string>;
  pdfMode?: ThemePdfMode;
}

export interface ThemeCatalogEntry {
  id: string;
  name: string;
  type: ThemeAppearance;
  builtin?: boolean;
  custom?: boolean;
  preview: [string, string, string, string];
  description?: string;
}

export interface ThemePackContribution {
  activeTheme: ThemeContribution | null;
  catalog?: ThemeCatalogEntry[];
  autoDetectColorScheme?: boolean;
  preferredLightTheme?: ThemeContribution | null;
  preferredDarkTheme?: ThemeContribution | null;
  applyRoute?: string;
  themesRoute?: string;
  customizeBlockId?: string;
}

export interface ResolvedThemeState {
  activeTheme: ThemeContribution | null;
  autoDetectColorScheme: boolean;
  preferredLightTheme: ThemeContribution | null;
  preferredDarkTheme: ThemeContribution | null;
  catalog: ThemeCatalogEntry[];
  contributedThemes: ThemeContribution[];
  applyRoute?: string;
  themesRoute?: string;
  customizeBlockId?: string;
}

export interface MobileNavItemContribution {
  id: string;
  label: string;
  icon?: string;
  group: "primary" | "more";
  targetMode: string;
  targetHubSection?: string;
  targetAction?: "open-library" | "open-files" | "open-pi";
  requiresWorkspace?: boolean;
  badge?: string;
}

export type ZoomIntentKind = "zoom-in" | "zoom-out" | "zoom-reset" | "zoom-scale";

export type ZoomIntentSource =
  | "wheel"
  | "keyboard"
  | "pinch-touch"
  | "gesture"
  | "iframe"
  | "programmatic";

export interface ZoomIntent {
  kind: ZoomIntentKind;
  source: ZoomIntentSource;
  scaleFactor?: number;
  clientX?: number;
  clientY?: number;
  mode?: string;
}

export interface ZoomTakeoverContribution {
  id: string;
  label?: string;
  modes?: string[] | "*";
  selector?: string;
  action: "pdf" | "surface" | "css-scale" | "event" | "block";
  eventName?: string;
  minScale?: number;
  maxScale?: number;
  step?: number;
  acceptKeyboard?: boolean;
  enabled?: boolean;
}

export interface UIContributions {
  statusPills: StatusPillContribution[];
  readerActions: ReaderActionContribution[];
  editorActions: Array<{
    id: string;
    pluginId: string;
    label: string;
    shortcut?: string;
    kind: "route" | "command";
    target: string;
  }>;
  workspaceBlocks: WorkspaceBlockContribution[];
  settingsSchemas: PluginSettingsSchema[];
  localePacks: Array<LocalePackContribution & { pluginId: string }>;
  localeFragments: LocaleFragmentContribution[];
  resolvedLocale: LocalePackContribution | null;
  themePacks?: Array<ThemePackContribution & { pluginId: string }>;
  themes?: Array<ThemeContribution & { pluginId: string }>;
  resolvedTheme?: ResolvedThemeState | null;
  slots?: Record<string, SlotContribution[]>;
  slotDefinitions?: SlotDefinition[];
}

export type PluginKind =
  | "pi-extension"
  | "pi-upgraded"
  | "sidecar-surface"
  | "paperpi-plugin";

export interface PluginInfoSnapshot {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  kind: PluginKind;
  enhances?: string;
  enhancesTargets?: string[];
  requires?: string[];
  waitingOn?: string[];
  provides?: string[];
  slotsDefined?: string[];
  slotsContributed?: string[];
  builtin: boolean;
  enabled: boolean;
  sourcePath: string;
  error?: string;
  tools: Array<{ name: string; description: string; source?: "pi" | "paperpi" }>;
  commands: Array<{ name: string; description: string; usage?: string }>;
  routes: Array<{ method: string; path: string }>;
  hooks: string[];
  piHandlers: string[];
  ui?: {
    workspaceBlocks?: WorkspaceBlockContribution[];
    settingsSchema?: PluginSettingsSchema;
    localePacks?: Array<{ locale: string; label: string }>;
    locales?: string[];
  };
}

export interface SkillItem {
  id: string;
  filename: string;
  name: string;
  description: string;
  enabled: boolean;
  scope: "write" | "read" | "both";
  content: string;
}

export interface LibraryPaper {
  id: string;
  title: string;
  authors: string;
  year: string;
  venue?: string;
  filename?: string;
  relPath?: string;
  hasPdf: boolean;
  source?: "manuscript" | "library" | "bibtex";
  arxivId?: string;
  bibtexKey?: string;
  citationCount?: number;
  status: "unread" | "reading" | "cited" | "baseline";
  tags: string[];
  note: string;
  addedAt: string;
  highlightCount: number;
}

export type AnnotationKind = "highlight" | "region" | "paragraph" | "text" | "pin";
export type AnnotationColor = "amber" | "blue" | "green" | "rose" | "violet";
export type AnnotationTag = "comment" | "question" | "key" | "critique" | "todo";

export interface AnnotationReply {
  id: string;
  body: string;
  author?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface PaperAnnotation {
  id: string;
  paperId: string;
  page: number;
  kind: AnnotationKind;
  rects: Array<{ x: number; y: number; width: number; height: number }>;
  text?: string;
  note?: string;
  color?: string;
  tag?: string;
  anchorLabel?: string;
  imageAsset?: string;
  replies?: AnnotationReply[];
  resolved?: boolean;
  createdAt: string;
  updatedAt?: string;
}

export type PaperAnnotationPatch = Partial<
  Pick<
    PaperAnnotation,
    "note" | "text" | "color" | "anchorLabel" | "resolved" | "rects"
  >
> & { tag?: string | null };

export interface SyncTexMatch {
  page: number;
  xPt: number;
  yPt: number;
  widthPt: number;
  heightPt: number;
  file: string;
  line: number;
  rects?: PdfRectPt[];
  elementId?: string;
  elementKind?: SemanticElementKind;
  startLine?: number;
  endLine?: number;
  fromOffset?: number;
  toOffset?: number;
  fingerprint?: SemanticFingerprint;
}

export interface SyncTexInverseMatch {
  file: string;
  line: number;
  page: number;
  elementId?: string;
  elementKind?: SemanticElementKind;
  startLine?: number;
  endLine?: number;
  fromOffset?: number;
  toOffset?: number;
  rects?: PdfRectPt[];
  fingerprint?: SemanticFingerprint;
}

export interface SourceJumpTarget {
  file: string;
  line: number;
  startLine?: number;
  endLine?: number;
  fromOffset?: number;
  toOffset?: number;
  select?: boolean;
  exactOffsets?: boolean;
  openRewrite?: boolean;
  elementId?: string;
  elementKind?: SemanticElementKind;
  fingerprint?: SemanticFingerprint;
  nonce: number;
}

export interface PreviewTextSelection {
  page: number;
  pages: number[];
  rects: Array<{ x: number; y: number; width: number; height: number }>;
  anchorRect: { x: number; y: number; width: number; height: number };
  text: string;
  overlappingElements: SemanticElement[];
}

export interface PublicConfig {
  hasWorkspace: boolean;
  workspaceRoot: string | null;
  workspaceName: string | null;
  rewriteModel: string;
  enabledPlugins: Record<string, boolean>;
  pluginSettings: Record<string, Record<string, unknown>>;
  pinnedBlocks: Record<string, boolean>;
  recentWorkspaces: RecentWorkspaceEntry[];
}

export type PiThinkingLevel =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh";

export interface ProviderSummary {
  id: string;
  name: string;
  hasKey: boolean;
  configured: boolean;
  hasStoredCredential: boolean;
  storedCredentialType?: "api_key" | "oauth";
  isUsingOAuth: boolean;
  isUsingSubscription: boolean;
  authSource?: string;
  authLabel?: string;
  authMethods: {
    oauth?: {
      name: string;
      loginLabel?: string;
      signedInLabel?: string;
      isSubscription: boolean;
    };
    apiKey?: {
      name: string;
      interactive: boolean;
    };
  };
  api?: string;
  baseUrl?: string;
  models: Array<{
    id: string;
    name: string;
    reasoning: boolean;
    vision: boolean;
    contextWindow?: number;
  }>;
}

export interface PiStatus {
  ready: boolean;
  agentDir: string;
  activeProvider: string;
  activeModel: string;
  rewriteModel: string;
  baseUrl: string;
  thinkingLevel: string;
  httpProxy?: string;
  effectiveProxy?: {
    url: string;
    source: "settings" | "env" | "system" | "none";
  };
  activeAuthSource?: string;
  storedCredentials: Array<{
    providerId: string;
    name: string;
    type: "api_key" | "oauth";
  }>;
  providers: ProviderSummary[];
}

export interface PiLoginPromptPayload {
  promptId: string;
  promptType: "text" | "secret" | "select" | "manual_code";
  message: string;
  placeholder?: string;
  options?: ReadonlyArray<{ id: string; label: string; description?: string }>;
}

export type PiLoginEvent =
  | {
      seq: number;
      ts: number;
      type: "started";
      providerId: string;
      providerName: string;
      authType: "oauth" | "api_key";
      title: string;
    }
  | { seq: number; ts: number; type: "auth_url"; url: string; instructions?: string }
  | {
      seq: number;
      ts: number;
      type: "device_code";
      userCode: string;
      verificationUri: string;
      openBrowserOnConfirm?: boolean;
      copyCodeOnConfirm?: boolean;
      intervalSeconds?: number;
      expiresInSeconds?: number;
    }
  | {
      seq: number;
      ts: number;
      type: "info";
      message: string;
      links?: ReadonlyArray<{ url: string; label?: string }>;
    }
  | { seq: number; ts: number; type: "progress"; message: string }
  | { seq: number; ts: number; type: "prompt"; prompt: PiLoginPromptPayload }
  | { seq: number; ts: number; type: "prompt_answered"; promptId: string }
  | { seq: number; ts: number; type: "prompt_dismissed"; promptId: string }
  | {
      seq: number;
      ts: number;
      type: "done";
      ok: boolean;
      cancelled?: boolean;
      ambient?: boolean;
      providerId: string;
      providerName: string;
      authType: "oauth" | "api_key";
      message: string;
      warning?: string;
      selectedProvider?: string;
      selectedModel?: string;
      authPath?: string;
    };

export interface PiLoginSessionSnapshot {
  sessionId: string;
  providerId: string;
  providerName: string;
  authType: "oauth" | "api_key";
  title: string;
  done: boolean;
  events: PiLoginEvent[];
  pendingPrompt: PiLoginPromptPayload | null;
}

export type PiLoginSessionStart = PiLoginSessionSnapshot;

export interface PiLoginRequest {
  mode?: "login" | "logout";
  providerId?: string;
  authType?: "oauth" | "api_key";
  query?: string;
}

export interface SessionBranchInfo {
  leafId: string;
  label: string;
  messageCount: number;
  preview: string;
  active: boolean;
}

export type ChatContextRefKind =
  | "selection"
  | "element"
  | "annotation"
  | "region"
  | "page"
  | "latex"
  | "diagnostics";

export interface ChatContextRef {
  id: string;
  kind: ChatContextRefKind;
  label: string;
  location?: string;
  text?: string;
  note?: string;
  imageBase64?: string;
  paperId?: string;
  paperTitle?: string;
  bibtexKey?: string;
  page?: number;
  file?: string;
  startLine?: number;
  endLine?: number;
  annotationId?: string;
  elementId?: string;
}

export interface QueuedPiAsk {
  nonce: number;
  prompt?: string;
  references?: ChatContextRef[];
  regionImageBase64?: string;
  regionLabel?: string;
  sourceSnippet?: string;
}

export interface PdfAskPiPayload {
  prompt?: string;
  reference: Omit<ChatContextRef, "id">;
  imageAsset?: string;
}

export interface SessionSummaryItem {
  id: string;
  name: string;
  messageCount: number;
  modified: string;
  preview: string;
}

export interface RenderedChatMessage {
  id: string;
  parentId: string | null;
  role: "user" | "assistant";
  text: string;
  imagePreview?: string;
  images?: string[];
  references?: ChatContextRef[];
  toolCalls?: Array<{
    id: string;
    name: string;
    args: unknown;
    result?: string;
    isError?: boolean;
  }>;
  timestamp: number;
}

export interface SessionStateSnapshot {
  id: string;
  name: string;
  activeLeafId: string | null;
  branches: SessionBranchInfo[];
  messages: RenderedChatMessage[];
}

export interface ActiveSelection {
  file: string;
  from: number;
  to: number;
  startLine: number;
  endLine: number;
  selectedText: string;
  beforeContext: string;
  afterContext: string;
}
