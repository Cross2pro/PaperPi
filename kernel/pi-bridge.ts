import os from "node:os";
import path from "node:path";
import type { Provider } from "@earendil-works/pi-ai";
import {
  createEventBus,
  DefaultResourceLoader,
  getAgentDir,
  ModelRuntime,
  ModelRegistry,
  SessionManager,
  SettingsManager,
  type EventBus as PiInternalEventBus,
  type Extension,
  type ExtensionCommandContext,
  type ExtensionFactory,
  type ExtensionRuntime,
  type ExtensionToolContext,
  type ExtensionUIContext,
  type ProviderConfig,
  type RegisteredCommand,
  type RegisteredTool,
} from "@earendil-works/pi-coding-agent";

export interface LoadedPiExtensionRecord {
  id: string;
  sourcePath: string;
  factory: ExtensionFactory;
  extension: Extension;
  runtime: ExtensionRuntime;
  tools: Map<string, RegisteredTool>;
  commands: Map<string, RegisteredCommand>;
  providerRegistrations: Array<{ name: string; config: ProviderConfig }>;
  nativeProviderRegistrations: Array<{ provider: Provider }>;
  flags: string[];
  handlers: string[];
  dispose(): void;
}

function createNoopUIContext(): ExtensionUIContext {
  return {
    select: async () => undefined,
    confirm: async () => false,
    input: async () => undefined,
    notify: () => {},
    onTerminalInput: () => () => {},
    setStatus: () => {},
    setWorkingMessage: () => {},
    setWorkingVisible: () => {},
    setWorkingIndicator: () => {},
    setHiddenThinkingLabel: () => {},
    setWidget: () => {},
    setFooter: () => {},
    setHeader: () => {},
    setTitle: () => {},
    custom: async () => undefined as never,
    pasteToEditor: () => {},
    setEditorText: () => {},
    getEditorText: () => "",
    editor: async () => undefined,
    addAutocompleteProvider: () => {},
    setEditorComponent: () => {},
    getEditorComponent: () => undefined,
    theme: {} as never,
    getAllThemes: () => [],
    getTheme: () => undefined,
    setTheme: () => ({ success: false }),
    getToolsExpanded: () => false,
    setToolsExpanded: () => {},
  };
}

export class PiExtensionBridge {
  private sharedEventBus: PiInternalEventBus = createEventBus();
  private records = new Map<string, LoadedPiExtensionRecord>();
  private stubRegistryPromise: Promise<ModelRegistry> | null = null;

  private async getStubModelRegistry(): Promise<ModelRegistry> {
    if (!this.stubRegistryPromise) {
      this.stubRegistryPromise = ModelRuntime.create({
        allowModelNetwork: false,
        refreshOnCreate: false,
      }).then((mr) => new ModelRegistry(mr));
    }
    return this.stubRegistryPromise;
  }

  async loadFactory(opts: {
    id: string;
    sourcePath: string;
    factory: ExtensionFactory;
    cwd: string;
  }): Promise<LoadedPiExtensionRecord> {
    const effectiveCwd = opts.cwd || os.homedir();
    const loader = new DefaultResourceLoader({
      cwd: effectiveCwd,
      agentDir: getAgentDir(),
      settingsManager: SettingsManager.inMemory(),
      eventBus: this.sharedEventBus,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      extensionFactories: [{ name: opts.id, factory: opts.factory }],
    });
    await loader.reload();

    const loadResult = loader.getExtensions();
    if (loadResult.errors.length > 0) {
      throw new Error(loadResult.errors[0].error);
    }

    const extension = loadResult.extensions[0];
    if (!extension) {
      throw new Error(`Pi extension "${opts.id}" did not initialize.`);
    }

    const providerRegistrations = loadResult.runtime.pendingProviderRegistrations.map(
      ({ name, config }) => ({ name, config }),
    );
    const nativeProviderRegistrations =
      loadResult.runtime.pendingNativeProviderRegistrations.map(({ provider }) => ({
        provider,
      }));

    const record: LoadedPiExtensionRecord = {
      id: opts.id,
      sourcePath: opts.sourcePath,
      factory: opts.factory,
      extension,
      runtime: loadResult.runtime,
      tools: extension.tools,
      commands: extension.commands,
      providerRegistrations,
      nativeProviderRegistrations,
      flags: [...extension.flags.keys()],
      handlers: [...extension.handlers.keys()],
      dispose: () => {
        loadResult.runtime.invalidate(`Extension "${opts.id}" unloaded`);
      },
    };

    this.records.set(opts.id, record);
    return record;
  }

  remove(id: string): void {
    const rec = this.records.get(id);
    if (!rec) return;
    rec.dispose();
    this.records.delete(id);
  }

  clearAll(): void {
    for (const id of [...this.records.keys()]) {
      this.remove(id);
    }
  }

  getRecord(id: string): LoadedPiExtensionRecord | undefined {
    return this.records.get(id);
  }

  getAllRecords(): LoadedPiExtensionRecord[] {
    return [...this.records.values()];
  }

  getAllFactories(): ExtensionFactory[] {
    return [...this.records.values()].map((r) => r.factory);
  }

  getAllToolNames(): Set<string> {
    const names = new Set<string>();
    for (const rec of this.records.values()) {
      for (const name of rec.tools.keys()) names.add(name);
    }
    return names;
  }

  getAllProviderRegistrations(): Array<{ name: string; config: ProviderConfig }> {
    const out: Array<{ name: string; config: ProviderConfig }> = [];
    for (const rec of this.records.values()) {
      out.push(...rec.providerRegistrations);
    }
    return out;
  }

  getAllNativeProviderRegistrations(): Array<{ provider: Provider }> {
    const out: Array<{ provider: Provider }> = [];
    for (const rec of this.records.values()) {
      out.push(...rec.nativeProviderRegistrations);
    }
    return out;
  }

  private async buildToolContext(cwd: string): Promise<ExtensionToolContext> {
    const effectiveCwd = cwd || os.homedir();
    const modelRegistry = await this.getStubModelRegistry();
    const sm = SessionManager.inMemory(effectiveCwd);
    const ui = createNoopUIContext();
    return {
      ui,
      mode: "rpc",
      hasUI: false,
      cwd: effectiveCwd,
      sessionManager: sm,
      modelRegistry,
      model: undefined,
      scopedModels: [],
      isIdle: () => true,
      isProjectTrusted: () => true,
      signal: undefined,
      abort: () => {},
      hasPendingMessages: () => false,
      shutdown: () => {},
      getContextUsage: () => undefined,
      compact: () => {},
      getSystemPrompt: () => "",
      tools: [],
      executeTool: async (name, args) => {
        const callId = `nested_${Date.now()}`;
        const safeArgs = (args && typeof args === "object" ? args : {}) as Record<
          string,
          unknown
        >;
        try {
          const out = await this.invokeTool(name, safeArgs, cwd);
          return {
            toolCall: {
              type: "toolCall",
              id: callId,
              name,
              arguments: safeArgs as never,
            },
            result: {
              content: [
                {
                  type: "text",
                  text: typeof out === "string" ? out : JSON.stringify(out),
                },
              ],
              details: out,
            },
            isError: false,
          };
        } catch (err) {
          return {
            toolCall: {
              type: "toolCall",
              id: callId,
              name,
              arguments: safeArgs as never,
            },
            result: {
              content: [
                {
                  type: "text",
                  text: err instanceof Error ? err.message : String(err),
                },
              ],
              details: undefined,
            },
            isError: true,
          };
        }
      },
    };
  }

  async invokeTool(
    toolName: string,
    args: Record<string, unknown>,
    cwd: string,
  ): Promise<unknown> {
    let target: RegisteredTool | undefined;
    for (const rec of this.records.values()) {
      const found = rec.tools.get(toolName);
      if (found) {
        target = found;
        break;
      }
    }
    if (!target) {
      throw new Error(`Pi tool "${toolName}" not found in any active extension.`);
    }

    const ctx = await this.buildToolContext(cwd);
    const res = await target.definition.execute(
      `call_${Date.now()}`,
      args,
      undefined,
      undefined,
      ctx,
    );

    if (res.details !== undefined) {
      return res.details;
    }
    const textParts = (res.content || [])
      .filter((c): c is { type: "text"; text: string } => c.type === "text")
      .map((c) => c.text)
      .join("\n");
    try {
      return JSON.parse(textParts);
    } catch {
      return textParts;
    }
  }

  async invokeCommand(
    commandName: string,
    args: string,
    cwd: string,
  ): Promise<unknown> {
    const clean = commandName.replace(/^\//, "").trim();
    let target: RegisteredCommand | undefined;
    for (const rec of this.records.values()) {
      const found = rec.commands.get(clean);
      if (found) {
        target = found;
        break;
      }
    }
    if (!target) {
      throw new Error(`Pi command "/${clean}" not found.`);
    }

    const baseCtx = await this.buildToolContext(cwd);
    const cmdCtx: ExtensionCommandContext = {
      ...baseCtx,
      getSystemPromptOptions: () => ({} as never),
      waitForIdle: async () => {},
      newSession: async () => ({ cancelled: false }),
      fork: async () => ({ cancelled: false }),
      navigateTree: async () => ({ cancelled: false }),
      switchSession: async () => ({ cancelled: false }),
      reload: async () => {},
    };
    await target.handler(args, cmdCtx);
    return { ok: true, command: clean };
  }
}
