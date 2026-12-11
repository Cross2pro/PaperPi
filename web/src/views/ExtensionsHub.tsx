import { useEffect, useState } from "react";
import {
  Blocks,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  FolderGit2,
  KeyRound,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  SlidersHorizontal,
  Terminal,
  Trash2,
  UserCheck,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { useLayout } from "../layout/LayoutContext";
import type {
  CompileResult,
  PiLoginRequest,
  PiStatus,
  PluginInfoSnapshot,
  PluginSettingsSchema,
  ProviderSummary,
  PublicConfig,
  SkillItem,
} from "../types";

export type HubSection = "skills" | "plugins" | "compiler" | "models" | "workspace";

interface ExtensionsHubProps {
  initialSection?: HubSection;
  skills: SkillItem[];
  plugins: PluginInfoSnapshot[];
  settingsSchemas: PluginSettingsSchema[];
  config: PublicConfig | null;
  piStatus: PiStatus | null;
  onRefreshAll: () => Promise<void>;
  onOpenLoginModal?: (opts?: PiLoginRequest) => void;
  onCompileResult: (res: CompileResult) => void;
}

function Toggle({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors cursor-pointer disabled:opacity-40 ${
        checked
          ? "bg-[#2B4C7E] border-[#2B4C7E]"
          : "bg-[#E7E5E0] border-[#D6D3CC]"
      }`}
    >
      <span
        data-keep-white=""
        className={`inline-block h-4 w-4 rounded-full bg-white transition-transform mt-[1px] ${
          checked ? "translate-x-[17px]" : "translate-x-[1px]"
        }`}
      />
    </button>
  );
}

export function ExtensionsHub({
  initialSection = "skills",
  skills,
  plugins,
  settingsSchemas,
  config,
  piStatus,
  onRefreshAll,
  onOpenLoginModal,
  onCompileResult,
}: ExtensionsHubProps) {
  const { t, tx } = useI18n();
  const { isMobile } = useLayout();
  const [section, setSection] = useState<HubSection>(initialSection);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  // Skills editor state
  const [editingSkill, setEditingSkill] = useState<Partial<SkillItem> | null>(null);
  const [savingSkill, setSavingSkill] = useState(false);

  // Plugins state
  const [reloadingPlugins, setReloadingPlugins] = useState(false);
  const [newPluginName, setNewPluginName] = useState("");
  const [showNewPluginInput, setShowNewPluginInput] = useState(false);
  const [pluginToast, setPluginToast] = useState<string | null>(null);
  const [toolOutput, setToolOutput] = useState<string | null>(null);

  // Compiler settings & test compile
  const [testCompiling, setTestCompiling] = useState(false);
  const [testCompileRes, setTestCompileRes] = useState<CompileResult | null>(null);
  const [expandedSettingsPluginId, setExpandedSettingsPluginId] = useState<
    string | null
  >(null);
  const [stringFieldDrafts, setStringFieldDrafts] = useState<
    Record<string, Record<string, string>>
  >({});
  const [pluginActionMsg, setPluginActionMsg] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});

  // Models (Pi unified state) form state
  const [provider, setProvider] = useState(piStatus?.activeProvider || "anthropic");
  const [model, setModel] = useState(piStatus?.activeModel || "claude-opus-5-5");
  const [rewriteModel, setRewriteModel] = useState(
    piStatus?.rewriteModel || config?.rewriteModel || "",
  );
  const [baseUrl, setBaseUrl] = useState(piStatus?.baseUrl || "");
  const [thinkingLevel, setThinkingLevel] = useState(
    piStatus?.thinkingLevel || "",
  );
  const [httpProxy, setHttpProxy] = useState(piStatus?.httpProxy || "");
  const [showAdvancedBaseUrl, setShowAdvancedBaseUrl] = useState(false);
  const [providerSearch, setProviderSearch] = useState("");
  const [providerFilter, setProviderFilter] = useState<
    "all" | "configured" | "oauth" | "api_key"
  >("all");
  const [reloadingCatalog, setReloadingCatalog] = useState(false);
  const [providerActionToast, setProviderActionToast] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [testConnResult, setTestConnResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Workspace switcher
  const [wsPathInput, setWsPathInput] = useState(config?.workspaceRoot || "");
  const [wsMessage, setWsMessage] = useState<string | null>(null);

  useEffect(() => {
    if (piStatus) {
      setProvider(piStatus.activeProvider);
      setModel(piStatus.activeModel);
      setRewriteModel(piStatus.rewriteModel);
      setBaseUrl(piStatus.baseUrl);
      setThinkingLevel(piStatus.thinkingLevel || "");
      setHttpProxy(piStatus.httpProxy || "");
    }
    if (config) {
      setWsPathInput(config.workspaceRoot || "");
    }
  }, [
    piStatus?.activeProvider,
    piStatus?.activeModel,
    piStatus?.rewriteModel,
    piStatus?.baseUrl,
    piStatus?.thinkingLevel,
    piStatus?.httpProxy,
    config?.workspaceRoot,
  ]);

  const compilerSchema = settingsSchemas.find(
    (s) => s.pluginId === "tectonic-compiler",
  );
  const otherSettingsSchemas = settingsSchemas.filter(
    (s) => s.pluginId !== "tectonic-compiler",
  );

  const selectedProviderModels =
    piStatus?.providers.find((p) => p.id === provider)?.models || [];

  const handleSaveSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSkill?.name?.trim()) return;
    setSavingSkill(true);
    try {
      await api.saveSkill({
        id: editingSkill.id,
        name: editingSkill.name,
        description: editingSkill.description || "",
        enabled: editingSkill.enabled ?? true,
        scope: editingSkill.scope || "both",
        content: editingSkill.content || "",
      });
      setEditingSkill(null);
      await onRefreshAll();
    } finally {
      setSavingSkill(false);
    }
  };

  const handleReloadPlugins = async () => {
    setReloadingPlugins(true);
    setPluginToast(null);
    try {
      await api.reloadPlugins();
      await onRefreshAll();
      setPluginToast(t("hub.plugins.reloadedToast"));
    } finally {
      setReloadingPlugins(false);
    }
  };

  const handleScaffoldPlugin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPluginName.trim()) return;
    setPluginToast(null);
    try {
      const res = await api.scaffoldPlugin(newPluginName.trim());
      setNewPluginName("");
      setShowNewPluginInput(false);
      await onRefreshAll();
      setPluginToast(t("hub.plugins.createdToast", { relPath: res.relPath }));
    } catch (err) {
      setPluginToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunTestCompile = async () => {
    setTestCompiling(true);
    try {
      const res = await api.compilePaper();
      setTestCompileRes(res);
      onCompileResult(res);
      await onRefreshAll();
    } finally {
      setTestCompiling(false);
    }
  };

  const handleSaveModels = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    setTestConnResult(null);
    try {
      await api.updateConfig({
        provider,
        model,
        rewriteModel,
        baseUrl,
        httpProxy,
        ...(thinkingLevel ? { thinkingLevel } : {}),
      });
      await onRefreshAll();
      setTestConnResult({
        ok: true,
        message: t("hub.models.savedToast", {
          dir: piStatus?.agentDir || "~/.pi/agent",
        }),
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleTestConnection = async () => {
    setTestConnResult(null);
    try {
      const res = await api.testPiConnection({
        providerId: provider,
        modelId: model,
      });
      setTestConnResult(res);
    } catch (err) {
      setTestConnResult({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleRefreshCatalog = async () => {
    setReloadingCatalog(true);
    setProviderActionToast(null);
    try {
      await api.reloadPiRuntime({ allowNetwork: true });
      await onRefreshAll();
    } finally {
      setReloadingCatalog(false);
    }
  };

  const handleUseProvider = async (
    targetProviderId: string,
    defaultModelId?: string,
  ) => {
    setProviderActionToast(null);
    try {
      await api.updateConfig({
        provider: targetProviderId,
        ...(defaultModelId ? { model: defaultModelId } : {}),
      });
      await onRefreshAll();
    } catch (err) {
      setProviderActionToast({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleLogoutProvider = async (targetProviderId: string) => {
    setProviderActionToast(null);
    try {
      const res = await api.logoutPiProvider(targetProviderId);
      await onRefreshAll();
      setProviderActionToast({ ok: true, message: res.message });
    } catch (err) {
      setProviderActionToast({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const renderSchemaBody = (schema: PluginSettingsSchema) => {
    const pluginId = schema.pluginId;
    const currentSettings = config?.pluginSettings?.[pluginId] || {};
    const booleanFields = schema.fields.filter((f) => f.type === "boolean");
    const nonBooleanFields = schema.fields.filter((f) => f.type !== "boolean");
    const isCompiler = pluginId === "tectonic-compiler";
    const actionFeedback = pluginActionMsg[pluginId];

    return (
      <div className="space-y-4">
        {nonBooleanFields.map((field) => {
          const val =
            currentSettings[field.key] !== undefined
              ? currentSettings[field.key]
              : field.defaultValue;

          if (field.type === "radio-cards" && field.options) {
            return (
              <div
                key={field.key}
                className={
                  isMobile
                    ? "grid grid-cols-1 gap-2.5"
                    : "grid grid-cols-1 md:grid-cols-2 gap-3"
                }
              >
                {field.options.map((opt) => {
                  const selected = val === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={opt.disabled}
                      onClick={async () => {
                        await api.updatePluginSettings(pluginId, {
                          [field.key]: opt.value,
                        });
                        await onRefreshAll();
                      }}
                      className={`text-left p-4 rounded-lg border transition-colors cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed ${
                        selected
                          ? "border-[1.5px] border-[#2B4C7E] bg-[#FDFEFE]"
                          : "border border-[#E7E5E0] bg-[#FAF9F7]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-[13px] font-semibold text-[#1A1A1A] truncate">
                            {tx(opt.label)}
                          </span>
                          {opt.badge && (
                            <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[#EEF3F9] text-[#2B4C7E] shrink-0">
                              {tx(opt.badge)}
                            </span>
                          )}
                        </div>
                        <span
                          className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                            selected ? "border-[#2B4C7E]" : "border-[#D6D3CC]"
                          }`}
                        >
                          {selected && (
                            <span className="w-2 h-2 rounded-full bg-[#2B4C7E]" />
                          )}
                        </span>
                      </div>
                      {opt.detail && (
                        <p className="text-[12px] text-[#6B6862] leading-relaxed">
                          {tx(opt.detail)}
                        </p>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          }

          if (field.type === "select" && field.options) {
            return (
              <label key={field.key} className="block space-y-1">
                <span className="text-[12px] font-medium text-[#1A1A1A]">
                  {tx(field.label)}
                </span>
                {field.description && (
                  <p className="text-[11.5px] text-[#6B6862]">
                    {tx(field.description)}
                  </p>
                )}
                <select
                  value={String(val ?? "")}
                  onChange={async (e) => {
                    await api.updatePluginSettings(pluginId, {
                      [field.key]: e.target.value,
                    });
                    await onRefreshAll();
                  }}
                  className="w-full max-w-xs px-2.5 py-1.5 rounded border border-[#D6D3CC] bg-white text-[12.5px] outline-none focus:border-[#2B4C7E]"
                >
                  {field.options.map((opt) => (
                    <option
                      key={opt.value}
                      value={opt.value}
                      disabled={opt.disabled}
                    >
                      {tx(opt.label)}
                    </option>
                  ))}
                </select>
              </label>
            );
          }

          if (field.type === "string") {
            const draftVal =
              stringFieldDrafts[pluginId]?.[field.key] ?? String(val ?? "");
            return (
              <div key={field.key} className="space-y-1">
                <div className="text-[12px] font-medium text-[#1A1A1A]">
                  {tx(field.label)}
                </div>
                {field.description && (
                  <p className="text-[11.5px] text-[#6B6862]">
                    {tx(field.description)}
                  </p>
                )}
                <div className="flex items-center gap-2 max-w-md">
                  <input
                    value={draftVal}
                    onChange={(e) =>
                      setStringFieldDrafts((prev) => ({
                        ...prev,
                        [pluginId]: {
                          ...(prev[pluginId] || {}),
                          [field.key]: e.target.value,
                        },
                      }))
                    }
                    className="flex-1 px-2.5 py-1.5 rounded border border-[#D6D3CC] bg-white font-mono-code text-[12px] outline-none focus:border-[#2B4C7E]"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      await api.updatePluginSettings(pluginId, {
                        [field.key]: draftVal,
                      });
                      await onRefreshAll();
                    }}
                    className="px-2.5 py-1.5 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[12px] text-[#1A1A1A] cursor-pointer"
                  >
                    {t("hub.plugins.saveField")}
                  </button>
                </div>
              </div>
            );
          }

          return null;
        })}

        {(booleanFields.length > 0 || schema.testAction) && (
          <div className="pt-2 flex flex-wrap items-center justify-between gap-4 border-t border-[#E7E5E0]">
            <div className="flex flex-wrap items-center gap-5">
              {booleanFields.map((f) => {
                const checked =
                  currentSettings[f.key] !== undefined
                    ? Boolean(currentSettings[f.key])
                    : Boolean(f.defaultValue);
                return (
                  <label
                    key={f.key}
                    className="inline-flex items-center gap-2 text-[12.5px] text-[#1A1A1A] cursor-pointer"
                  >
                    <Toggle
                      checked={checked}
                      onChange={async (next) => {
                        await api.updatePluginSettings(pluginId, {
                          [f.key]: next,
                        });
                        await onRefreshAll();
                      }}
                    />
                    <span>{tx(f.label)}</span>
                  </label>
                );
              })}
            </div>

            {schema.testAction && isCompiler && (
              <button
                type="button"
                onClick={() => void handleRunTestCompile()}
                disabled={testCompiling}
                className={
                  isMobile
                    ? "w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#2B4C7E] hover:bg-[#223D66] text-[12px] font-medium text-white cursor-pointer disabled:opacity-50"
                    : "inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[12px] font-medium text-[#1A1A1A] cursor-pointer disabled:opacity-50"
                }
              >
                <Play className={`w-3.5 h-3.5 ${isMobile ? "text-white" : "text-[#2B4C7E]"}`} />
                {testCompiling
                  ? t("hub.compiler.compiling")
                  : tx(schema.testAction.label)}
              </button>
            )}

            {schema.testAction && !isCompiler && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await api.callPluginRoute<Record<string, unknown>>(
                      schema.testAction!.route,
                      "POST",
                      {},
                    );
                    await onRefreshAll();
                    setPluginActionMsg((prev) => ({
                      ...prev,
                      [pluginId]: {
                        ok: true,
                        text: JSON.stringify(res),
                      },
                    }));
                  } catch (err) {
                    setPluginActionMsg((prev) => ({
                      ...prev,
                      [pluginId]: {
                        ok: false,
                        text: err instanceof Error ? err.message : String(err),
                      },
                    }));
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[12px] font-medium text-[#1A1A1A] cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 text-[#2B4C7E]" />
                {tx(schema.testAction.label)}
              </button>
            )}
          </div>
        )}

        {isCompiler && testCompileRes && (
          <div
            className={`rounded border px-3 py-2 text-[12px] ${
              testCompileRes.ok
                ? "border-[#BBF7D0] bg-[#ECFDF3] text-[#166534]"
                : "border-[#F5C2C0] bg-[#FDECEC] text-[#B42318]"
            }`}
          >
            <div className="font-medium flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {testCompileRes.ok
                ? t("hub.compiler.compileOk", {
                    mainFile: testCompileRes.mainFile,
                    engine: testCompileRes.engine,
                    durationMs: testCompileRes.durationMs,
                  })
                : t("hub.compiler.compileFail", {
                    count: testCompileRes.diagnostics.length,
                  })}
            </div>
          </div>
        )}

        {!isCompiler && actionFeedback && (
          <div
            className={`rounded border px-3 py-2 text-[12px] font-mono-code ${
              actionFeedback.ok
                ? "border-[#BBF7D0] bg-[#ECFDF3] text-[#166534]"
                : "border-[#F5C2C0] bg-[#FDECEC] text-[#B42318]"
            }`}
          >
            {actionFeedback.text}
          </div>
        )}
      </div>
    );
  };

  const navItems: Array<{ id: HubSection; label: string; icon: React.ReactNode }> = [
    { id: "skills", label: t("hub.nav.skills"), icon: <Brain className="w-4 h-4" /> },
    { id: "plugins", label: t("hub.nav.plugins"), icon: <Blocks className="w-4 h-4" /> },
    {
      id: "compiler",
      label: t("hub.nav.compiler"),
      icon: <Terminal className="w-4 h-4" />,
    },
    { id: "models", label: t("hub.nav.models"), icon: <Cpu className="w-4 h-4" /> },
    {
      id: "workspace",
      label: t("hub.nav.workspace"),
      icon: <FolderGit2 className="w-4 h-4" />,
    },
  ];

  return (
    <div className="flex-1 overflow-y-auto bg-[#F9F8F6]">
      {/* Stitch 06 Mobile Horizontal Scrollable Pill Tab Bar */}
      {isMobile && (
        <nav
          aria-label={t("hub.settings")}
          className="sticky top-0 z-20 flex items-center gap-1.5 px-3 py-2 overflow-x-auto no-scrollbar bg-[#F9F8F6]/95 backdrop-blur-sm border-b border-[#E7E5E0]/70"
        >
          {navItems.map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`shrink-0 px-3 py-1 rounded-full text-[12px] font-medium transition-colors cursor-pointer ${
                  active
                    ? "bg-[#2B4C7E] text-white"
                    : "bg-[#EAE7E0]/80 text-[#6B6862] hover:bg-[#E2DFD7] hover:text-[#1A1A1A]"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      )}

      <div
        className={
          isMobile
            ? "w-full max-w-lg mx-auto px-3 pt-3 pb-6 flex flex-col gap-4"
            : "w-full max-w-[1060px] mx-auto px-6 py-8 flex flex-col md:flex-row gap-8"
        }
      >
        {/* Left Navigation Rail (200px) matching Stitch 03-extensions-hub (hidden on mobile) */}
        {!isMobile && (
          <aside className="w-full md:w-[200px] shrink-0 space-y-1">
            <div className="px-2.5 pb-3 mb-2 border-b border-[#E7E5E0]">
              <h1 className="text-[14px] font-semibold text-[#1A1A1A]">
                {t("hub.settings")}
              </h1>
              <p className="text-[12px] text-[#6B6862] mt-0.5">
                {t("hub.subtitle")}
              </p>
            </div>
            <nav className="space-y-0.5">
              {navItems.map((item) => {
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSection(item.id)}
                    className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded text-[13px] transition-colors cursor-pointer ${
                      active
                        ? "bg-[#F3F1EC] text-[#2B4C7E] font-medium"
                        : "text-[#6B6862] hover:bg-[#F3F1EC] hover:text-[#1A1A1A]"
                    }`}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </aside>
        )}

        {/* Right Main Column */}
        <div className={isMobile ? "flex-1 min-w-0 space-y-4" : "flex-1 min-w-0 space-y-6"}>
          {/* 1. Academic Skills (.paperpi/skills/) */}
          {(section === "skills" || section === "plugins") && (
            <section className="bg-white border border-[#E7E5E0] rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-[#E7E5E0] flex items-center justify-between gap-4">
                <div>
                  <h2 className="text-[14px] font-semibold text-[#1A1A1A]">
                    {t("hub.skills.title")}{" "}
                    <span className="font-mono-code font-normal text-[12px] text-[#6B6862]">
                      (.paperpi/skills/)
                    </span>
                  </h2>
                  <p className="text-[12px] text-[#6B6862] mt-0.5">
                    {t("hub.skills.desc")}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setEditingSkill({
                      id: "",
                      name: "",
                      description: "",
                      enabled: true,
                      scope: "both",
                      content: "",
                    })
                  }
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[12px] font-medium text-[#1A1A1A] shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {t("hub.skills.new")}
                </button>
              </div>

              {editingSkill && (
                <form
                  onSubmit={(e) => void handleSaveSkill(e)}
                  className="p-4 bg-[#FAF9F7] border-b border-[#E7E5E0] space-y-3"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <input
                      value={editingSkill.name || ""}
                      onChange={(e) =>
                        setEditingSkill((p) => ({ ...p, name: e.target.value }))
                      }
                      placeholder={t("hub.skills.namePlaceholder")}
                      className="px-2.5 py-1.5 rounded border border-[#D6D3CC] bg-white text-[12.5px] outline-none focus:border-[#2B4C7E]"
                      required
                    />
                    <input
                      value={editingSkill.description || ""}
                      onChange={(e) =>
                        setEditingSkill((p) => ({
                          ...p,
                          description: e.target.value,
                        }))
                      }
                      placeholder={t("hub.skills.descPlaceholder")}
                      className="px-2.5 py-1.5 rounded border border-[#D6D3CC] bg-white text-[12.5px] outline-none focus:border-[#2B4C7E]"
                    />
                    <select
                      value={editingSkill.scope || "both"}
                      onChange={(e) =>
                        setEditingSkill((p) => ({
                          ...p,
                          scope: e.target.value as "write" | "read" | "both",
                        }))
                      }
                      className="px-2.5 py-1.5 rounded border border-[#D6D3CC] bg-white text-[12.5px] outline-none"
                    >
                      <option value="both">{t("hub.skills.scopeBoth")}</option>
                      <option value="write">{t("hub.skills.scopeWrite")}</option>
                      <option value="read">{t("hub.skills.scopeRead")}</option>
                    </select>
                  </div>
                  <textarea
                    rows={4}
                    value={editingSkill.content || ""}
                    onChange={(e) =>
                      setEditingSkill((p) => ({ ...p, content: e.target.value }))
                    }
                    placeholder={t("hub.skills.contentPlaceholder")}
                    className="w-full px-2.5 py-2 rounded border border-[#D6D3CC] bg-white font-mono-code text-[12px] outline-none focus:border-[#2B4C7E]"
                  />
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingSkill(null)}
                      className="px-3 py-1 rounded border border-[#E7E5E0] bg-white text-[12px] text-[#6B6862] cursor-pointer"
                    >
                      {t("hub.skills.cancel")}
                    </button>
                    <button
                      type="submit"
                      disabled={savingSkill}
                      className="inline-flex items-center gap-1 px-3 py-1 rounded bg-[#2B4C7E] text-white text-[12px] font-medium cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {t("hub.skills.save")}
                    </button>
                  </div>
                </form>
              )}

              <div className="divide-y divide-[#E7E5E0]">
                {skills.map((skill) => (
                  <div
                    key={skill.id}
                    className="px-5 py-3 flex items-center justify-between gap-4 hover:bg-[#FAF9F7]"
                  >
                    <div
                      onClick={() => setEditingSkill(skill)}
                      className="min-w-0 flex-1 cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <span className="text-[13px] font-medium text-[#1A1A1A]">
                          {skill.name}
                        </span>
                        <span className="font-mono-code text-[11px] px-2 py-0.5 rounded bg-[#F3F1EC] text-[#6B6862] border border-[#E7E5E0]">
                          {skill.filename}
                        </span>
                      </div>
                      {skill.description && (
                        <p className="text-[12px] text-[#6B6862] mt-0.5 truncate">
                          {skill.description}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <button
                        type="button"
                        onClick={async () => {
                          await api.deleteSkill(skill.id);
                          await onRefreshAll();
                        }}
                        title={t("hub.skills.deleteTitle")}
                        className="p-1 text-[#8A867E] hover:text-[#B42318] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                      <Toggle
                        checked={skill.enabled}
                        onChange={async (next) => {
                          await api.toggleSkill(skill.id, next);
                          await onRefreshAll();
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 2. Decoupled Plugins (.paperpi/plugins/ & plugins/) */}
          {(section === "skills" || section === "plugins") && (
            <section className="bg-white border border-[#E7E5E0] rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-[#E7E5E0] flex items-center justify-between gap-4">
                <div>
                  <h2 className="text-[14px] font-semibold text-[#1A1A1A]">
                    {t("hub.plugins.title")}{" "}
                    <span className="font-mono-code font-normal text-[12px] text-[#6B6862]">
                      (.paperpi/plugins/)
                    </span>
                  </h2>
                  <p className="text-[12px] text-[#6B6862] mt-0.5">
                    {t("hub.plugins.descBefore")}
                    <code className="font-mono-code">paperpi/sdk</code>
                    {t("hub.plugins.descAfter")}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleReloadPlugins()}
                    disabled={reloadingPlugins}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[12px] text-[#1A1A1A] cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${reloadingPlugins ? "animate-spin" : ""}`}
                    />
                    {t("hub.plugins.reload")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowNewPluginInput((v) => !v)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[12px] font-medium text-[#1A1A1A] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {t("hub.plugins.new")}
                  </button>
                </div>
              </div>

              {showNewPluginInput && (
                <form
                  onSubmit={(e) => void handleScaffoldPlugin(e)}
                  className="px-5 py-3 bg-[#FAF9F7] border-b border-[#E7E5E0] flex items-center gap-2"
                >
                  <input
                    autoFocus
                    value={newPluginName}
                    onChange={(e) => setNewPluginName(e.target.value)}
                    placeholder={t("hub.plugins.newPlaceholder")}
                    className="flex-1 px-2.5 py-1.5 rounded border border-[#D6D3CC] bg-white text-[12.5px] outline-none focus:border-[#2B4C7E]"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1.5 rounded bg-[#2B4C7E] text-white text-[12px] font-medium cursor-pointer"
                  >
                    {t("hub.plugins.scaffoldSubmit")}
                  </button>
                </form>
              )}

              {pluginToast && (
                <div className="px-5 py-2 bg-[#EEF3F9] border-b border-[#D4DFEE] text-[12px] text-[#2B4C7E]">
                  {pluginToast}
                </div>
              )}

              {toolOutput && (
                <div className="px-5 py-2.5 bg-[#FAF9F7] border-b border-[#E7E5E0] space-y-1">
                  <div className="flex items-center justify-between text-[11px] font-medium text-[#6B6862]">
                    <span>{t("hub.plugins.toolResult")}</span>
                    <button
                      type="button"
                      onClick={() => setToolOutput(null)}
                      className="text-[#1A1A1A] hover:underline cursor-pointer"
                    >
                      {t("hub.plugins.close")}
                    </button>
                  </div>
                  <pre className="font-mono-code text-[11px] text-[#1A1A1A] max-h-40 overflow-auto whitespace-pre-wrap">
                    {toolOutput}
                  </pre>
                </div>
              )}

              <div className="divide-y divide-[#E7E5E0]">
                {plugins.map((plugin) => {
                  const kindLabel =
                    plugin.kind === "pi-extension"
                      ? t("hub.plugins.kind.piExtension")
                      : plugin.kind === "pi-upgraded"
                        ? t("hub.plugins.kind.piUpgraded")
                        : plugin.kind === "sidecar-surface"
                          ? t("hub.plugins.kind.sidecar")
                          : t("hub.plugins.kind.paperpi");
                  const blocks = plugin.ui?.workspaceBlocks || [];
                  const pluginSchema = settingsSchemas.find(
                    (s) => s.pluginId === plugin.id,
                  );
                  const isInlineOpen =
                    plugin.enabled &&
                    plugin.id !== "tectonic-compiler" &&
                    expandedSettingsPluginId === plugin.id &&
                    Boolean(pluginSchema);
                  return (
                    <div key={plugin.id} className="px-5 py-3.5 space-y-3">
                      <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono-code text-[13px] font-medium text-[#1A1A1A]">
                              {plugin.id}
                            </span>
                            {plugin.name && plugin.name !== plugin.id && (
                              <span className="text-[12px] font-medium text-[#6B6862]">
                                {tx(plugin.name)}
                              </span>
                            )}
                            <span
                              className={`text-[11px] px-1.5 py-0.5 rounded border ${
                                plugin.kind === "pi-extension"
                                  ? "bg-[#ECFDF3] border-[#BBF7D0] text-[#166534]"
                                  : plugin.kind === "pi-upgraded" ||
                                      plugin.kind === "sidecar-surface"
                                    ? "bg-[#EEF3F9] border-[#D4DFEE] text-[#2B4C7E]"
                                    : "bg-[#F3F1EC] border-[#E7E5E0] text-[#6B6862]"
                              }`}
                            >
                              {kindLabel}
                            </span>
                            {plugin.enhances && (
                              <span className="text-[11px] font-mono-code px-1.5 py-0.5 rounded bg-[#FEF6E7] text-[#9A5B13]">
                                {t("hub.plugins.enhances", {
                                  target:
                                    plugin.enhancesTargets?.join(", ") || plugin.enhances,
                                })}
                              </span>
                            )}
                            {plugin.requires && plugin.requires.length > 0 && (
                              <span className="text-[11px] font-mono-code px-1.5 py-0.5 rounded bg-[#F3F1EC] text-[#6B6862]">
                                {t("hub.plugins.requires", {
                                  target: plugin.requires.join(", "),
                                })}
                              </span>
                            )}
                            {plugin.waitingOn && plugin.waitingOn.length > 0 ? (
                              <span className="text-[11px] font-mono-code px-1.5 py-0.5 rounded bg-[#FEF6E7] border border-[#F3D9A4] text-[#9A5B13]">
                                {t("hub.plugins.waiting", {
                                  target: plugin.waitingOn.join(", "),
                                })}
                              </span>
                            ) : plugin.enabled ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#166534]">
                                <span className="w-1.5 h-1.5 rounded-full bg-[#166534]" />
                                {t("hub.plugins.active")}
                              </span>
                            ) : (
                              <span className="text-[11px] text-[#8A867E]">
                                {t("hub.plugins.disabled")}
                              </span>
                            )}
                          </div>

                          <p className="text-[12px] text-[#6B6862]">
                            {tx(plugin.description)}
                          </p>

                          {plugin.error && (
                            <div className="text-[11.5px] text-[#B42318] font-mono-code">
                              {t("hub.plugins.errorPrefix", { error: plugin.error })}
                            </div>
                          )}

                          {plugin.enabled && (
                            <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                              {plugin.tools.map((tItem) => (
                                <button
                                  key={tItem.name}
                                  type="button"
                                  title={t("hub.plugins.testRunTitle", { name: tItem.name })}
                                  onClick={async () => {
                                    try {
                                      const res = await api.invokePiTool(tItem.name, {});
                                      setToolOutput(
                                        `${tItem.name} -> ${JSON.stringify(res.result, null, 2)}`,
                                      );
                                    } catch (err) {
                                      setToolOutput(
                                        `${tItem.name} error: ${err instanceof Error ? err.message : String(err)}`,
                                      );
                                    }
                                  }}
                                  className="font-mono-code text-[11px] px-1.5 py-0.5 rounded bg-[#FAF9F7] hover:bg-[#EEF3F9] border border-[#E7E5E0] text-[#1A1A1A] cursor-pointer"
                                >
                                  {tItem.source === "pi" ? "pi:" : "tool:"}
                                  {tItem.name}
                                </button>
                              ))}
                              {plugin.hooks.map((h) => (
                                <span
                                  key={h}
                                  className="font-mono-code text-[11px] px-1.5 py-0.5 rounded bg-[#EEF3F9] text-[#2B4C7E]"
                                >
                                  {h}
                                </span>
                              ))}
                              {plugin.piHandlers.map((h) => (
                                <span
                                  key={`pi-${h}`}
                                  className="font-mono-code text-[11px] px-1.5 py-0.5 rounded bg-[#ECFDF3] text-[#166534]"
                                >
                                  pi.on:{h}
                                </span>
                              ))}
                              {plugin.routes.map((r) => (
                                <span
                                  key={`${r.method}:${r.path}`}
                                  className="font-mono-code text-[11px] px-1.5 py-0.5 rounded bg-[#F3F1EC] text-[#6B6862]"
                                >
                                  {r.method} {r.path}
                                </span>
                              ))}
                              {blocks.map((b) => (
                                <span
                                  key={b.id}
                                  className="font-mono-code text-[11px] px-1.5 py-0.5 rounded bg-[#FEF6E7] text-[#9A5B13]"
                                >
                                  block:{tx(b.label)}
                                </span>
                              ))}
                              {plugin.provides?.map((svc) => (
                                <span
                                  key={`svc:${svc}`}
                                  className="font-mono-code text-[11px] px-1.5 py-0.5 rounded bg-[#ECFDF3] text-[#166534]"
                                >
                                  service:{svc}
                                </span>
                              ))}
                              {plugin.slotsDefined?.map((slotId) => (
                                <span
                                  key={`slot:${slotId}`}
                                  className="font-mono-code text-[11px] px-1.5 py-0.5 rounded bg-[#EEF3F9] text-[#2B4C7E]"
                                >
                                  slot:{slotId}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="pt-0.5 shrink-0 flex items-center gap-2">
                          {plugin.enabled && pluginSchema && (
                            <button
                              type="button"
                              onClick={() => {
                                if (plugin.id === "tectonic-compiler") {
                                  setSection("compiler");
                                } else {
                                  setExpandedSettingsPluginId((cur) =>
                                    cur === plugin.id ? null : plugin.id,
                                  );
                                }
                              }}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[11.5px] font-medium text-[#1A1A1A] cursor-pointer"
                            >
                              <SlidersHorizontal className="w-3 h-3 text-[#2B4C7E]" />
                              {isInlineOpen
                                ? t("hub.plugins.hideSettings")
                                : t("hub.plugins.settings")}
                            </button>
                          )}
                          {plugin.kind === "pi-extension" && plugin.enabled && (
                            <button
                              type="button"
                              onClick={async () => {
                                setPluginToast(null);
                                try {
                                  const res = await api.scaffoldSidecar(plugin.id);
                                  await onRefreshAll();
                                  setPluginToast(
                                    t("hub.plugins.sidecarToast", {
                                      id: plugin.id,
                                      relPath: res.relPath,
                                    }),
                                  );
                                } catch (err) {
                                  setPluginToast(
                                    err instanceof Error ? err.message : String(err),
                                  );
                                }
                              }}
                              className="px-2.5 py-1 rounded border border-[#D4DFEE] bg-[#EEF3F9] hover:bg-[#DCE7F5] text-[11.5px] font-medium text-[#2B4C7E] cursor-pointer"
                            >
                              {t("hub.plugins.upgradeWithUi")}
                            </button>
                          )}
                          <Toggle
                            checked={plugin.enabled}
                            onChange={async (next) => {
                              await api.togglePlugin(plugin.id, next);
                              await onRefreshAll();
                            }}
                          />
                        </div>
                      </div>

                      {isInlineOpen && pluginSchema && (
                        <div className="rounded-lg border border-[#E7E5E0] bg-[#FAF9F7] p-4">
                          <div className="mb-3">
                            <div className="text-[13px] font-semibold text-[#1A1A1A]">
                              {tx(pluginSchema.title)}
                            </div>
                            {pluginSchema.description && (
                              <p className="text-[12px] text-[#6B6862] mt-0.5">
                                {tx(pluginSchema.description)}
                              </p>
                            )}
                          </div>
                          {renderSchemaBody(pluginSchema)}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* 2b. Non-compiler Plugin Settings Cards when viewing Plugins (.ts) */}
          {section === "plugins" &&
            otherSettingsSchemas
              .filter((s) => s.pluginId !== expandedSettingsPluginId)
              .map((schema) => (
                <section
                  key={schema.pluginId}
                  className="bg-white border border-[#E7E5E0] rounded-lg overflow-hidden"
                >
                  <div className="px-5 py-4 border-b border-[#E7E5E0]">
                    <h2 className="text-[14px] font-semibold text-[#1A1A1A]">
                      {tx(schema.title)}
                    </h2>
                    {schema.description && (
                      <p className="text-[12px] text-[#6B6862] mt-0.5">
                        {tx(schema.description)}
                      </p>
                    )}
                  </div>
                  <div className="p-5">{renderSchemaBody(schema)}</div>
                </section>
              ))}

          {/* 3. Lightweight LaTeX Compiler (Plugin-driven settings schema) */}
          {(section === "skills" || section === "compiler") && compilerSchema && (
            <section className="bg-white border border-[#E7E5E0] rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-[#E7E5E0]">
                <h2 className="text-[14px] font-semibold text-[#1A1A1A]">
                  {tx(compilerSchema.title)}
                </h2>
                {compilerSchema.description && (
                  <p className="text-[12px] text-[#6B6862] mt-0.5">
                    {tx(compilerSchema.description)}
                  </p>
                )}
              </div>

              <div className="p-5">{renderSchemaBody(compilerSchema)}</div>
            </section>
          )}

          {/* 4. Models & Auth — Full Pi CLI Provider & Account Runtime */}
          {section === "models" && (() => {
            const allProviders = piStatus?.providers || [];
            const isProvConfigured = (p: ProviderSummary) =>
              Boolean(p.configured ?? p.hasKey);
            const connectedProviders = allProviders.filter(isProvConfigured);
            const availableProviders = allProviders.filter(
              (p) => !isProvConfigured(p),
            );
            const selectedMeta = allProviders.find((p) => p.id === provider);

            const describeAuthBadge = (p: ProviderSummary) => {
              if (!isProvConfigured(p)) return t("hub.models.notSignedIn");
              if (p.isUsingSubscription) return t("hub.models.authOAuthSub");
              if (p.isUsingOAuth) return t("hub.models.authOAuth");
              if (p.hasStoredCredential) return t("hub.models.authStoredKey");
              return p.authLabel || p.authSource || t("hub.models.authConfigured");
            };

            const q = providerSearch.trim().toLowerCase();
            const filteredProviders = allProviders.filter((p) => {
              if (providerFilter === "configured" && !isProvConfigured(p)) {
                return false;
              }
              if (providerFilter === "oauth" && !p.authMethods?.oauth) return false;
              if (providerFilter === "api_key" && !p.authMethods?.apiKey) {
                return false;
              }
              if (!q) return true;
              return (
                p.id.toLowerCase().includes(q) ||
                p.name.toLowerCase().includes(q) ||
                (p.authMethods?.oauth?.name || "").toLowerCase().includes(q)
              );
            });

            return (
              <div className="space-y-6">
                {/* Card 1: Active Model & Pi Defaults */}
                <section className="bg-white border border-[#E7E5E0] rounded-lg overflow-hidden">
                  <div className="px-5 py-4 border-b border-[#E7E5E0] flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-[14px] font-semibold text-[#1A1A1A]">
                        {t("hub.models.title")}{" "}
                        <span className="font-mono-code font-normal text-[12px] text-[#6B6862]">
                          (@earendil-works/pi-coding-agent)
                        </span>
                      </h2>
                      <p className="text-[12px] text-[#6B6862] mt-0.5">
                        {t("hub.models.descBefore")}
                        <code className="font-mono-code">
                          {piStatus?.agentDir || "~/.pi/agent"}
                        </code>
                        {t("hub.models.descAfter")}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {onOpenLoginModal && (
                        <button
                          type="button"
                          onClick={() => onOpenLoginModal({ mode: "login" })}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#2B4C7E] hover:bg-[#223D66] text-[12px] font-medium text-white cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          {t("hub.models.signInButton")}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleRefreshCatalog()}
                        disabled={reloadingCatalog}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[12px] font-medium text-[#1A1A1A] cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${
                            reloadingCatalog ? "animate-spin" : ""
                          }`}
                        />
                        {t("hub.models.reloadPi")}
                      </button>
                    </div>
                  </div>

                  <form
                    onSubmit={(e) => void handleSaveModels(e)}
                    className="p-5 space-y-4"
                  >
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <label className="block space-y-1">
                        <span className="text-[12px] font-medium text-[#1A1A1A]">
                          {t("hub.models.provider")}
                        </span>
                        <select
                          value={provider}
                          onChange={(e) => {
                            const nextProv = e.target.value;
                            setProvider(nextProv);
                            const meta = allProviders.find(
                              (p) => p.id === nextProv,
                            );
                            setBaseUrl(meta?.baseUrl || "");
                            const first = meta?.models[0];
                            if (first) setModel(first.id);
                          }}
                          className="w-full px-3 py-1.5 rounded border border-[#D6D3CC] bg-white text-[13px] outline-none focus:border-[#2B4C7E]"
                        >
                          {connectedProviders.length > 0 && (
                            <optgroup label={t("hub.models.groupConnected")}>
                              {connectedProviders.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name} ({p.id}) · {describeAuthBadge(p)}
                                </option>
                              ))}
                            </optgroup>
                          )}
                          <optgroup label={t("hub.models.groupAvailable")}>
                            {availableProviders.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name} ({p.id})
                              </option>
                            ))}
                          </optgroup>
                        </select>
                      </label>

                      <div className="space-y-1">
                        <span className="text-[12px] font-medium text-[#1A1A1A] block">
                          {t("hub.models.primaryModel")}
                        </span>
                        <select
                          value={model}
                          onChange={(e) => setModel(e.target.value)}
                          className="w-full px-3 py-1.5 rounded border border-[#D6D3CC] bg-white text-[13px] font-mono-code outline-none focus:border-[#2B4C7E]"
                        >
                          {selectedProviderModels.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.id}
                              {m.vision ? t("hub.models.visionSuffix") : ""}
                            </option>
                          ))}
                          {!selectedProviderModels.some(
                            (m) => m.id === model,
                          ) && <option value={model}>{model}</option>}
                        </select>
                        <input
                          value={model}
                          onChange={(e) => setModel(e.target.value)}
                          placeholder={t("hub.models.customModelPlaceholder")}
                          className="w-full mt-1.5 px-3 py-1 rounded border border-[#E7E5E0] bg-[#FAF9F7] text-[12px] font-mono-code outline-none focus:border-[#2B4C7E]"
                        />
                      </div>

                      <label className="block space-y-1">
                        <span className="text-[12px] font-medium text-[#1A1A1A]">
                          {t("hub.models.rewriteModel")}
                        </span>
                        <input
                          value={rewriteModel}
                          onChange={(e) => setRewriteModel(e.target.value)}
                          placeholder={t("hub.models.rewritePlaceholder")}
                          className="w-full px-3 py-1.5 rounded border border-[#D6D3CC] bg-white text-[13px] font-mono-code outline-none focus:border-[#2B4C7E]"
                        />
                      </label>

                      <label className="block space-y-1">
                        <span className="text-[12px] font-medium text-[#1A1A1A]">
                          {t("hub.models.thinkingLevel")}
                        </span>
                        <select
                          value={thinkingLevel}
                          onChange={(e) => setThinkingLevel(e.target.value)}
                          className="w-full px-3 py-1.5 rounded border border-[#D6D3CC] bg-white text-[13px] outline-none focus:border-[#2B4C7E]"
                        >
                          <option value="">
                            {t("hub.models.thinkingDefault")}
                          </option>
                          <option value="off">off</option>
                          <option value="minimal">minimal</option>
                          <option value="low">low</option>
                          <option value="medium">medium</option>
                          <option value="high">high</option>
                          <option value="xhigh">xhigh</option>
                        </select>
                      </label>
                    </div>

                    {/* Active Provider Auth Status Summary + Quick Actions */}
                    {selectedMeta && (
                      <div className="rounded-lg border border-[#E7E5E0] bg-[#FAF9F7] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                        <div className="space-y-0.5 min-w-0">
                          <div className="text-[12px] font-medium text-[#1A1A1A] flex items-center gap-2 flex-wrap">
                            <span>
                              {selectedMeta.name} ({selectedMeta.id})
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium ${
                                isProvConfigured(selectedMeta)
                                  ? "bg-[#ECFDF3] border border-[#BBF7D0] text-[#166534]"
                                  : "bg-[#FEF6E7] border border-[#F3D9A4] text-[#9A5B13]"
                              }`}
                            >
                              {isProvConfigured(selectedMeta) && (
                                <Check className="w-3 h-3" />
                              )}
                              {describeAuthBadge(selectedMeta)}
                            </span>
                          </div>
                          {selectedMeta.baseUrl && (
                            <div className="text-[11px] font-mono-code text-[#6B6862] truncate">
                              {selectedMeta.baseUrl}
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {onOpenLoginModal && selectedMeta.authMethods?.oauth && (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenLoginModal({
                                  mode: "login",
                                  providerId: selectedMeta.id,
                                  authType: "oauth",
                                })
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#D4DFEE] bg-[#EEF3F9] hover:bg-[#DCE7F5] text-[11.5px] font-medium text-[#2B4C7E] cursor-pointer"
                            >
                              <UserCheck className="w-3 h-3" />
                              {selectedMeta.authMethods.oauth.loginLabel ||
                                t("hub.models.signInOAuth")}
                            </button>
                          )}
                          {onOpenLoginModal && selectedMeta.authMethods?.apiKey && (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenLoginModal({
                                  mode: "login",
                                  providerId: selectedMeta.id,
                                  authType: "api_key",
                                })
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[11.5px] font-medium text-[#1A1A1A] cursor-pointer"
                            >
                              <KeyRound className="w-3 h-3 text-[#6B6862]" />
                              {selectedMeta.hasStoredCredential
                                ? t("hub.models.updateApiKey")
                                : t("hub.models.setApiKey")}
                            </button>
                          )}
                          {selectedMeta.hasStoredCredential && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleLogoutProvider(selectedMeta.id)
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#F5C2C0] bg-[#FDECEC] hover:bg-[#FAD9D8] text-[11.5px] font-medium text-[#B42318] cursor-pointer"
                            >
                              <LogOut className="w-3 h-3" />
                              {t("hub.models.signOut")}
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Collapsible Advanced Overrides (models.json & settings.json httpProxy) */}
                    <div>
                      <button
                        type="button"
                        onClick={() => setShowAdvancedBaseUrl((v) => !v)}
                        className="inline-flex items-center gap-1 text-[11.5px] text-[#6B6862] hover:text-[#1A1A1A] cursor-pointer"
                      >
                        {showAdvancedBaseUrl ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )}
                        {t("hub.models.advancedBaseUrl")}
                      </button>

                      {showAdvancedBaseUrl && (
                        <div className="mt-2 space-y-3">
                          <label className="block space-y-1">
                            <span className="text-[12px] font-medium text-[#1A1A1A]">
                              {t("hub.models.baseUrl")}
                            </span>
                            <input
                              value={baseUrl}
                              onChange={(e) => setBaseUrl(e.target.value)}
                              placeholder={
                                selectedMeta?.baseUrl ||
                                t("hub.models.baseUrlPlaceholder")
                              }
                              className="w-full px-3 py-1.5 rounded border border-[#D6D3CC] bg-white text-[13px] font-mono-code outline-none focus:border-[#2B4C7E]"
                            />
                          </label>

                          <label className="block space-y-1">
                            <span className="text-[12px] font-medium text-[#1A1A1A]">
                              {t("hub.models.httpProxy")}
                            </span>
                            <input
                              value={httpProxy}
                              onChange={(e) => setHttpProxy(e.target.value)}
                              placeholder={t("hub.models.httpProxyPlaceholder")}
                              className="w-full px-3 py-1.5 rounded border border-[#D6D3CC] bg-white text-[13px] font-mono-code outline-none focus:border-[#2B4C7E]"
                            />
                            <div className="text-[11px] font-mono-code text-[#6B6862]">
                              {piStatus?.effectiveProxy?.url
                                ? t("hub.models.proxyActive", {
                                    url: piStatus.effectiveProxy.url,
                                    source:
                                      piStatus.effectiveProxy.source ===
                                      "settings"
                                        ? t("hub.models.proxySource.settings")
                                        : piStatus.effectiveProxy.source ===
                                            "env"
                                          ? t("hub.models.proxySource.env")
                                          : t("hub.models.proxySource.system"),
                                  })
                                : t("hub.models.proxyDirect")}
                            </div>
                          </label>
                        </div>
                      )}
                    </div>

                    {testConnResult && (
                      <div
                        className={`rounded border px-3 py-2 text-[12px] ${
                          testConnResult.ok
                            ? "border-[#BBF7D0] bg-[#ECFDF3] text-[#166534]"
                            : "border-[#F5C2C0] bg-[#FDECEC] text-[#B42318]"
                        }`}
                      >
                        {testConnResult.message}
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => void handleTestConnection()}
                        className="px-3 py-1.5 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[12px] font-medium text-[#1A1A1A] cursor-pointer"
                      >
                        {t("hub.models.testConnection")}
                      </button>
                      <button
                        type="submit"
                        disabled={savingConfig}
                        className="px-4 py-1.5 rounded bg-[#2B4C7E] text-white text-[12px] font-medium hover:bg-[#223D66] cursor-pointer disabled:opacity-50"
                      >
                        {t("hub.models.saveSettings")}
                      </button>
                    </div>
                  </form>
                </section>

                {/* Card 2: All Pi Providers & Accounts */}
                <section className="bg-white border border-[#E7E5E0] rounded-lg overflow-hidden">
                  <div className="px-5 py-4 border-b border-[#E7E5E0] space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-[14px] font-semibold text-[#1A1A1A]">
                          {t("hub.models.providersTitle")}{" "}
                          <span className="font-mono-code font-normal text-[12px] text-[#6B6862]">
                            ({allProviders.length})
                          </span>
                        </h3>
                        <p className="text-[12px] text-[#6B6862] mt-0.5">
                          {t("hub.models.providersDesc")}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-col sm:flex-row gap-2">
                      <div className="relative flex-1">
                        <Search className="w-3.5 h-3.5 text-[#8A867E] absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          value={providerSearch}
                          onChange={(e) => setProviderSearch(e.target.value)}
                          placeholder={t("hub.models.searchProviders")}
                          className="w-full pl-8 pr-3 py-1.5 rounded border border-[#D6D3CC] bg-white text-[12.5px] outline-none focus:border-[#2B4C7E]"
                        />
                      </div>
                      <div className="inline-flex rounded border border-[#E7E5E0] bg-[#FAF9F7] p-0.5 shrink-0">
                        {(
                          [
                            { id: "all", label: t("hub.models.filterAll") },
                            {
                              id: "configured",
                              label: t("hub.models.filterConnected"),
                            },
                            { id: "oauth", label: t("hub.models.filterOAuth") },
                            {
                              id: "api_key",
                              label: t("hub.models.filterApiKey"),
                            },
                          ] as const
                        ).map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setProviderFilter(tab.id)}
                            className={`px-2.5 py-1 rounded text-[11.5px] font-medium cursor-pointer transition-colors ${
                              providerFilter === tab.id
                                ? "bg-[#2B4C7E] text-white"
                                : "text-[#6B6862] hover:text-[#1A1A1A]"
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {providerActionToast && (
                    <div
                      className={`px-5 py-2.5 border-b text-[12px] ${
                        providerActionToast.ok
                          ? "bg-[#ECFDF3] border-[#BBF7D0] text-[#166534]"
                          : "bg-[#FDECEC] border-[#F5C2C0] text-[#B42318]"
                      }`}
                    >
                      {providerActionToast.message}
                    </div>
                  )}

                  <div className="divide-y divide-[#F3F1EC] max-h-[440px] overflow-y-auto">
                    {filteredProviders.map((p) => {
                      const isActive = p.id === piStatus?.activeProvider;
                      return (
                        <div
                          key={p.id}
                          className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-[#FAF9F7]"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-[13px] font-semibold text-[#1A1A1A]">
                                {p.name}
                              </span>
                              <span className="font-mono-code text-[11px] text-[#8A867E]">
                                {p.id}
                              </span>
                              {isActive && (
                                <span className="px-1.5 py-0.5 rounded bg-[#2B4C7E] text-white text-[10px] font-medium">
                                  {t("hub.models.activeBadge")}
                                </span>
                              )}
                              {isProvConfigured(p) && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#ECFDF3] border border-[#BBF7D0] text-[10.5px] font-medium text-[#166534]">
                                  <Check className="w-2.5 h-2.5" />
                                  {describeAuthBadge(p)}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[#6B6862] flex items-center gap-2 flex-wrap">
                              <span>
                                {t("hub.models.modelsCount", {
                                  count: p.models.length,
                                })}
                              </span>
                              {p.authMethods?.oauth && (
                                <span>
                                  ·{" "}
                                  {p.authMethods.oauth.loginLabel ||
                                    p.authMethods.oauth.name}
                                </span>
                              )}
                              {p.authMethods?.apiKey && (
                                <span>· {p.authMethods.apiKey.name}</span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                            {isProvConfigured(p) && !isActive && (
                              <button
                                type="button"
                                onClick={() => void handleUseProvider(p.id)}
                                className="px-2.5 py-1 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[11.5px] font-medium text-[#1A1A1A] cursor-pointer"
                              >
                                {t("hub.models.useProvider")}
                              </button>
                            )}
                            {onOpenLoginModal && p.authMethods?.oauth && (
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenLoginModal({
                                    mode: "login",
                                    providerId: p.id,
                                    authType: "oauth",
                                  })
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#D4DFEE] bg-[#EEF3F9] hover:bg-[#DCE7F5] text-[11.5px] font-medium text-[#2B4C7E] cursor-pointer"
                              >
                                <UserCheck className="w-3 h-3" />
                                {p.authMethods.oauth.loginLabel ||
                                  t("hub.models.signInOAuth")}
                              </button>
                            )}
                            {onOpenLoginModal && p.authMethods?.apiKey && (
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenLoginModal({
                                    mode: "login",
                                    providerId: p.id,
                                    authType: "api_key",
                                  })
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[11.5px] font-medium text-[#1A1A1A] cursor-pointer"
                              >
                                <KeyRound className="w-3 h-3 text-[#6B6862]" />
                                {p.hasStoredCredential
                                  ? t("hub.models.updateApiKey")
                                  : t("hub.models.setApiKey")}
                              </button>
                            )}
                            {p.hasStoredCredential && (
                              <button
                                type="button"
                                onClick={() => void handleLogoutProvider(p.id)}
                                title={t("hub.models.signOut")}
                                className="p-1.5 rounded border border-[#F5C2C0] bg-[#FDECEC] hover:bg-[#FAD9D8] text-[#B42318] cursor-pointer"
                              >
                                <LogOut className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              </div>
            );
          })()}

          {/* 5. Workspace & Git */}
          {section === "workspace" && (
            <section className="bg-white border border-[#E7E5E0] rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-[#E7E5E0]">
                <h2 className="text-[14px] font-semibold text-[#1A1A1A]">
                  {t("hub.workspace.title")}
                </h2>
                <p className="text-[12px] text-[#6B6862] mt-0.5">
                  {t("hub.workspace.desc")}
                </p>
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setWsMessage(null);
                  try {
                    const res = await api.switchWorkspace(wsPathInput);
                    await onRefreshAll();
                    setWsMessage(
                      t("hub.workspace.switched", {
                        path: res.workspaceRoot || "",
                      }),
                    );
                  } catch (err) {
                    setWsMessage(
                      err instanceof Error ? err.message : String(err),
                    );
                  }
                }}
                className="p-5 space-y-3"
              >
                <div className="flex items-center gap-2">
                  <input
                    value={wsPathInput}
                    onChange={(e) => setWsPathInput(e.target.value)}
                    className="flex-1 px-3 py-1.5 rounded border border-[#D6D3CC] bg-white font-mono-code text-[12.5px] outline-none focus:border-[#2B4C7E]"
                  />
                  <button
                    type="submit"
                    className="px-3.5 py-1.5 rounded bg-[#2B4C7E] text-white text-[12px] font-medium hover:bg-[#223D66] cursor-pointer"
                  >
                    {t("hub.workspace.openFolder")}
                  </button>
                </div>
                {wsMessage && (
                  <div className="text-[12px] text-[#2B4C7E]">{wsMessage}</div>
                )}
              </form>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
