import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

export const LEGACY_HOST_HARDCODE_ALLOWLIST = {
  "kernel/server.ts": ["tectonic-compiler"],
  "web/src/App.tsx": ["tectonic-compiler", "synctex-bridge"],
  "web/src/api/client.ts": [
    "tectonic-compiler",
    "synctex-bridge",
    "literature-hub",
  ],
  "web/src/views/ExtensionsHub.tsx": ["tectonic-compiler"],
  "web/src/views/ReadStudio.tsx": ["literature-hub"],
  "web/src/views/WriteStudio.tsx": ["tectonic-compiler", "synctex-bridge"],
  "web/src/components/AnnotationPopover.tsx": ["literature-hub"],
  "web/src/components/ReaderCommentsPanel.tsx": ["literature-hub"],
};

export const STATUS_PILL_ALLOWLIST = new Set(["tectonic-compiler"]);

export const INTENTIONAL_LEAF_PLUGINS = new Set(["magpie-providers"]);

const RELEVANT_STAGED_PREFIXES = [
  "plugins/",
  "kernel/",
  "sdk/",
  "web/src/",
];

const RELEVANT_STAGED_EXACT = new Set([
  "docs/PLUGIN_DEV.md",
  "scripts/check-plugins.mjs",
  "scripts/plugin-audit-lib.mjs",
  "scripts/plugin-audit-lib.d.mts",
  ".githooks/pre-commit",
]);

const MUTATING_HTTP_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const CORE_PERMISSION_GUARDED_PLUGINS = new Set([
  "team-hub",
  "remote-access",
]);

const CORE_PIPE_HOOKS = new Set([
  "chat:before",
  "rewrite:before",
  "rewrite:after",
]);

const DIRECT_FS_WRITE_METHODS = new Set([
  "writeFile",
  "writeBinary",
  "writeFileSync",
  "mkdir",
  "mkdirSync",
  "appendFile",
  "appendFileSync",
]);

const MUTATING_SETTINGS_ROUTE_PATTERNS = new Set([
  "/config",
  "/settings",
]);

function normalizeRel(p) {
  return p.split(path.sep).join("/");
}

function getScriptKind(relPath) {
  if (relPath.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (relPath.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (relPath.endsWith(".js") || relPath.endsWith(".mjs")) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function getLine(sf, pos) {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function walkFiles(dirAbs, exts, out = []) {
  if (!fs.existsSync(dirAbs)) return out;
  const entries = fs.readdirSync(dirAbs, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const abs = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      walkFiles(abs, exts, out);
    } else if (entry.isFile() && exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(abs);
    }
  }
  return out;
}

function unwrapExpr(node) {
  let cur = node;
  while (cur) {
    if (
      ts.isAsExpression(cur) ||
      ts.isTypeAssertionExpression(cur) ||
      ts.isSatisfiesExpression(cur) ||
      ts.isParenthesizedExpression(cur) ||
      ts.isNonNullExpression(cur)
    ) {
      cur = cur.expression;
    } else {
      break;
    }
  }
  return cur;
}

function getStringValue(node) {
  const unwrapped = unwrapExpr(node);
  if (!unwrapped) return null;
  if (ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped)) {
    return unwrapped.text;
  }
  return null;
}

function getStringList(node) {
  const unwrapped = unwrapExpr(node);
  if (!unwrapped) return [];
  const single = getStringValue(unwrapped);
  if (single !== null) return single.trim() ? [single.trim()] : [];
  if (ts.isArrayLiteralExpression(unwrapped)) {
    const res = [];
    for (const el of unwrapped.elements) {
      const s = getStringValue(el);
      if (s !== null && s.trim()) res.push(s.trim());
    }
    return res;
  }
  return [];
}

function getPropName(nameNode) {
  if (!nameNode) return null;
  if (ts.isIdentifier(nameNode)) return nameNode.text;
  if (ts.isStringLiteral(nameNode) || ts.isNumericLiteral(nameNode)) return nameNode.text;
  return null;
}

function getObjectProp(objNode, propName) {
  const unwrapped = unwrapExpr(objNode);
  if (!unwrapped || !ts.isObjectLiteralExpression(unwrapped)) return null;
  for (const prop of unwrapped.properties) {
    if (ts.isPropertyAssignment(prop) && getPropName(prop.name) === propName) {
      return prop.initializer;
    }
    if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === propName) {
      return prop.name;
    }
    if (ts.isMethodDeclaration(prop) && getPropName(prop.name) === propName) {
      return prop;
    }
  }
  return null;
}

function hasObjectProp(objNode, propName) {
  const unwrapped = unwrapExpr(objNode);
  if (!unwrapped || !ts.isObjectLiteralExpression(unwrapped)) return false;
  for (const prop of unwrapped.properties) {
    if (
      (ts.isPropertyAssignment(prop) ||
        ts.isMethodDeclaration(prop) ||
        ts.isGetAccessorDeclaration(prop)) &&
      getPropName(prop.name) === propName
    ) {
      return true;
    }
    if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === propName) {
      return true;
    }
  }
  return false;
}

function getBooleanProp(objNode, propName) {
  const val = unwrapExpr(getObjectProp(objNode, propName));
  if (!val) return null;
  if (val.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (val.kind === ts.SyntaxKind.FalseKeyword) return false;
  return null;
}

function collectObjectStringKeys(objNode) {
  const keys = new Set();
  const unwrapped = unwrapExpr(objNode);
  if (!unwrapped || !ts.isObjectLiteralExpression(unwrapped)) return keys;
  for (const prop of unwrapped.properties) {
    if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
      const k = getPropName(prop.name);
      if (k !== null) keys.add(k);
    }
  }
  return keys;
}

function collectDirectBodyWriteCalls(fnNode, sf, relFile, out) {
  const body = fnNode?.body;
  if (!body || !ts.isBlock(body)) return;

  const visitStmt = (node) => {
    if (
      node !== fnNode &&
      (ts.isArrowFunction(node) ||
        ts.isFunctionExpression(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isMethodDeclaration(node))
    ) {
      return;
    }
    if (ts.isCallExpression(node)) {
      const callee = unwrapExpr(node.expression);
      if (ts.isPropertyAccessExpression(callee)) {
        const methodName = callee.name.text;
        if (DIRECT_FS_WRITE_METHODS.has(methodName)) {
          const receiverText = callee.expression.getText(sf);
          const firstArgText = node.arguments[0] ? node.arguments[0].getText(sf) : "";
          const looksLikeWorkspaceOrDirect =
            receiverText === "ctx" ||
            receiverText === "rctx" ||
            receiverText === "callCtx" ||
            /workspace|\.paperpi/i.test(firstArgText) ||
            !/cfgPath|getTranslatorConfigPath|getStateDir|homedir/i.test(firstArgText);
          if (looksLikeWorkspaceOrDirect) {
            out.push({
              file: relFile,
              line: getLine(sf, node.getStart(sf)),
              callText: `${receiverText}.${methodName}`,
            });
          }
        }
      }
    }
    ts.forEachChild(node, visitStmt);
  };

  ts.forEachChild(body, visitStmt);
}

function isRelevantStagedPath(relPath) {
  if (RELEVANT_STAGED_EXACT.has(relPath)) return true;
  return RELEVANT_STAGED_PREFIXES.some((prefix) => relPath.startsWith(prefix));
}

function readText(repoRoot, relPath, readFileOverride) {
  if (typeof readFileOverride === "function") {
    const overridden = readFileOverride(relPath);
    if (typeof overridden === "string") return overridden;
  }
  const abs = path.join(repoRoot, relPath);
  if (!fs.existsSync(abs)) return null;
  return fs.readFileSync(abs, "utf8");
}

function collectPluginFiles(repoRoot, stagedFiles) {
  const pluginsRoot = path.join(repoRoot, "plugins");
  const pluginDirs = new Set();
  if (fs.existsSync(pluginsRoot)) {
    for (const e of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
      if (e.isDirectory() && !e.name.startsWith(".")) {
        pluginDirs.add(e.name);
      }
    }
  }
  for (const sf of stagedFiles) {
    if (sf.startsWith("plugins/")) {
      const parts = sf.split("/");
      if (parts.length >= 3 && parts[1]) {
        pluginDirs.add(parts[1]);
      }
    }
  }
  return [...pluginDirs].sort();
}

function collectFilesInGroup(repoRoot, subDir, exts, stagedFiles, readFileOverride) {
  const diskAbs = walkFiles(path.join(repoRoot, subDir), exts);
  const relSet = new Set(diskAbs.map((abs) => normalizeRel(path.relative(repoRoot, abs))));
  const prefix = `${subDir}/`;
  for (const sf of stagedFiles) {
    if (sf.startsWith(prefix) && exts.some((ext) => sf.endsWith(ext))) {
      if (readText(repoRoot, sf, readFileOverride) !== null) {
        relSet.add(sf);
      }
    }
  }
  return [...relSet].sort();
}

function analyzePluginTsFile(repoRoot, pluginId, relFile, content, pluginState) {
  const sf = ts.createSourceFile(
    relFile,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(relFile),
  );
  const fileDir = path.dirname(path.join(repoRoot, relFile));

  const checkImportSpecifier = (spec, node) => {
    if (!spec || !spec.startsWith(".")) return;
    const resolved = path.resolve(fileDir, spec);
    const relTarget = normalizeRel(path.relative(repoRoot, resolved));
    const line = getLine(sf, node.getStart(sf));
    if (relTarget === "kernel" || relTarget.startsWith("kernel/")) {
      pluginState.kernelImports.push({ file: relFile, line, spec });
    } else if (relTarget.startsWith("plugins/")) {
      const targetPlugin = relTarget.split("/")[1];
      if (targetPlugin && targetPlugin !== pluginId) {
        pluginState.crossPluginImports.push({
          file: relFile,
          line,
          spec,
          targetPlugin,
        });
      }
    }
  };

  const inspectSurfaceSpec = (specNode) => {
    const obj = unwrapExpr(specNode);
    if (!obj || !ts.isObjectLiteralExpression(obj)) return;
    pluginState.hasSurfaceSpec = true;

    const manifestNode = getObjectProp(obj, "manifest");
    if (manifestNode) {
      const manifestObj = unwrapExpr(manifestNode);
      if (manifestObj && ts.isObjectLiteralExpression(manifestObj)) {
        const idVal = getStringValue(getObjectProp(manifestObj, "id"));
        const nameVal = getStringValue(getObjectProp(manifestObj, "name"));
        const versionVal = getStringValue(getObjectProp(manifestObj, "version"));
        const descVal = getStringValue(getObjectProp(manifestObj, "description"));
        const builtinVal = getBooleanProp(manifestObj, "builtin");

        pluginState.manifest = {
          file: relFile,
          line: getLine(sf, manifestObj.getStart(sf)),
          id: idVal,
          name: nameVal,
          version: versionVal,
          description: descVal,
          builtin: builtinVal,
        };

        const mReq = getObjectProp(manifestObj, "requires");
        if (mReq) {
          for (const target of getStringList(mReq)) {
            pluginState.requires.push({
              target,
              file: relFile,
              line: getLine(sf, mReq.getStart(sf)),
            });
          }
        }
      }
    }

    const reqNode = getObjectProp(obj, "requires");
    if (reqNode) {
      for (const target of getStringList(reqNode)) {
        pluginState.requires.push({
          target,
          file: relFile,
          line: getLine(sf, reqNode.getStart(sf)),
        });
      }
    }

    const enhNode = getObjectProp(obj, "enhances");
    if (enhNode) {
      for (const target of getStringList(enhNode)) {
        pluginState.enhances.push({
          target,
          file: relFile,
          line: getLine(sf, enhNode.getStart(sf)),
        });
      }
    }

    if (hasObjectProp(obj, "block")) {
      pluginState.hasBlock = true;
    }

    const setupNode = getObjectProp(obj, "setup");
    if (
      setupNode &&
      (ts.isArrowFunction(setupNode) ||
        ts.isFunctionExpression(setupNode) ||
        ts.isMethodDeclaration(setupNode))
    ) {
      collectDirectBodyWriteCalls(
        setupNode,
        sf,
        relFile,
        pluginState.directSetupWrites,
      );
    }
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node) && node.moduleSpecifier) {
      const spec = getStringValue(node.moduleSpecifier);
      if (spec) checkImportSpecifier(spec, node.moduleSpecifier);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const spec = getStringValue(node.moduleSpecifier);
      if (spec) checkImportSpecifier(spec, node.moduleSpecifier);
    } else if (ts.isCallExpression(node)) {
      const expr = unwrapExpr(node.expression);

      if (expr.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0]) {
        const spec = getStringValue(node.arguments[0]);
        if (spec) checkImportSpecifier(spec, node.arguments[0]);
      } else if (ts.isIdentifier(expr)) {
        const fnName = expr.text;
        if (fnName === "require" && node.arguments[0]) {
          const spec = getStringValue(node.arguments[0]);
          if (spec) checkImportSpecifier(spec, node.arguments[0]);
        } else if (
          (fnName === "definePaperPiSurface" || fnName === "definePlugin") &&
          node.arguments[0]
        ) {
          inspectSurfaceSpec(node.arguments[0]);
        } else if (fnName === "setInterval") {
          pluginState.timersOrServers.push({
            kind: "setInterval",
            file: relFile,
            line: getLine(sf, node.getStart(sf)),
          });
        } else if (fnName === "route" && node.arguments.length >= 3) {
          const method = getStringValue(node.arguments[0])?.toUpperCase();
          const pattern = getStringValue(node.arguments[1]);
          if (method && pattern && pattern.startsWith("/")) {
            const line = getLine(sf, node.getStart(sf));
            pluginState.routes.push({ method, pattern, file: relFile, line });
            if (method === "GET") {
              const handler = unwrapExpr(node.arguments[2]);
              if (
                handler &&
                (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler))
              ) {
                collectDirectBodyWriteCalls(
                  handler,
                  sf,
                  relFile,
                  pluginState.directGetWrites,
                );
              }
            }
          }
        }
      } else if (ts.isPropertyAccessExpression(expr)) {
        const methodName = expr.name.text;
        const line = getLine(sf, node.getStart(sf));
        const receiverText = expr.expression.getText(sf);

        if (methodName === "createServer" && /\bhttps?$/.test(receiverText)) {
          pluginState.timersOrServers.push({
            kind: "http.createServer",
            file: relFile,
            line,
          });
        } else if (methodName === "setInterval") {
          pluginState.timersOrServers.push({
            kind: "setInterval",
            file: relFile,
            line,
          });
        } else if (methodName === "defineSlot" && node.arguments[0]) {
          const slotId = getStringValue(node.arguments[0]);
          if (slotId) {
            pluginState.slotsDefined.push({ slotId, file: relFile, line });
          }
        } else if (methodName === "contribute" && node.arguments[0]) {
          const slotId = getStringValue(node.arguments[0]);
          if (slotId) {
            pluginState.slotsContributed.push({ slotId, file: relFile, line });
            if (
              (slotId === "reader.side-panels" || slotId === "write.side-panels") &&
              node.arguments[1]
            ) {
              const itemObj = unwrapExpr(node.arguments[1]);
              const dataObj = itemObj ? getObjectProp(itemObj, "data") : null;
              const panelId =
                (dataObj && getStringValue(getObjectProp(dataObj, "id"))) ||
                (itemObj && getStringValue(getObjectProp(itemObj, "id")));
              if (panelId) {
                pluginState.panelIds.add(panelId);
              }
            }
          }
        } else if (methodName === "getSlotContributions" && node.arguments[0]) {
          const slotId = getStringValue(node.arguments[0]);
          if (slotId) {
            pluginState.slotsConsumed.add(slotId);
          }
        } else if (methodName === "pipe" && node.arguments[0]) {
          const hook = getStringValue(node.arguments[0]);
          if (hook) {
            pluginState.pipesRegistered.push({ hook, file: relFile, line });
          }
        } else if (methodName === "runPipe" && node.arguments[0]) {
          const hook = getStringValue(node.arguments[0]);
          if (hook) {
            pluginState.pipesRun.push({ hook, file: relFile, line });
          }
        } else if (methodName === "provideService" && node.arguments[0]) {
          const serviceId = getStringValue(node.arguments[0]);
          if (serviceId) {
            pluginState.servicesProvided.push({ serviceId, file: relFile, line });
          }
        } else if (
          (methodName === "getService" || methodName === "hasService") &&
          node.arguments[0]
        ) {
          const serviceId = getStringValue(node.arguments[0]);
          if (serviceId) {
            pluginState.servicesConsumed.push({ serviceId, file: relFile, line });
          }
        } else if (methodName === "on" && node.arguments[0]) {
          const eventName = getStringValue(node.arguments[0]);
          if (eventName && eventName.includes(":")) {
            pluginState.eventsSubscribed.push({ eventName, file: relFile, line });
          }
        } else if (methodName === "emitEvent" && node.arguments[0]) {
          const eventName = getStringValue(node.arguments[0]);
          if (eventName) {
            pluginState.eventsEmitted.push({ eventName, file: relFile, line });
          }
        } else if (methodName === "pushClientEvent" && node.arguments[0]) {
          const eventName = getStringValue(node.arguments[0]);
          if (eventName) {
            pluginState.clientEventsPushed.push({ eventName, file: relFile, line });
          }
        } else if (methodName === "registerView") {
          pluginState.hasView = true;
        } else if (methodName === "registerUI" && node.arguments[0]) {
          const uiObj = unwrapExpr(node.arguments[0]);
          if (uiObj && ts.isObjectLiteralExpression(uiObj)) {
            if (hasObjectProp(uiObj, "statusPills")) {
              pluginState.statusPills.push({ file: relFile, line });
            }
            if (hasObjectProp(uiObj, "settingsSchema")) {
              pluginState.hasSettingsSchema = true;
              pluginState.settingsSchemaLine = line;
              pluginState.settingsSchemaFile = relFile;
            }
            if (hasObjectProp(uiObj, "localePacks")) {
              pluginState.hasLocalePacks = true;
            }
            if (hasObjectProp(uiObj, "i18n")) {
              pluginState.hasI18n = true;
            }
          }
        } else if (methodName === "updateStatusPill") {
          pluginState.statusPills.push({ file: relFile, line });
        } else if (methodName === "onDispose") {
          pluginState.hasOnDispose = true;
        } else if (methodName === "onSettingsChange") {
          pluginState.hasOnSettingsChange = true;
        } else if (methodName === "setPluginSettings") {
          pluginState.callsSetPluginSettings = true;
        } else if (methodName === "registerRoute" && node.arguments.length >= 2) {
          const method = getStringValue(node.arguments[0])?.toUpperCase();
          const pattern = getStringValue(node.arguments[1]);
          if (method && pattern) {
            pluginState.routes.push({ method, pattern, file: relFile, line });
            if (method === "GET" && node.arguments[2]) {
              const handler = unwrapExpr(node.arguments[2]);
              if (
                handler &&
                (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler))
              ) {
                collectDirectBodyWriteCalls(
                  handler,
                  sf,
                  relFile,
                  pluginState.directGetWrites,
                );
              }
            }
          }
        } else if (
          (methodName === "callPiTool" ||
            (methodName === "callTool" && /\.pi$/.test(receiverText))) &&
          node.arguments[0]
        ) {
          const toolName = getStringValue(node.arguments[0]);
          if (toolName) {
            pluginState.piToolsCalled.push(toolName);
          }
        } else if (methodName === "registerTool" && node.arguments[0]) {
          const toolObj = unwrapExpr(node.arguments[0]);
          if (toolObj && ts.isObjectLiteralExpression(toolObj)) {
            const nameVal = getStringValue(getObjectProp(toolObj, "name"));
            if (nameVal) pluginState.toolsRegistered.push(nameVal);
          }
        }
      }
    }

    if (
      pluginId === "locale-zh-cn" &&
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "ZH_CN_CORE_TEXT_OVERRIDES" &&
      node.initializer
    ) {
      const keys = collectObjectStringKeys(node.initializer);
      for (const k of keys) {
        pluginState.centralCoreTextKeys.push({
          key: k,
          file: relFile,
          line: getLine(sf, node.initializer.getStart(sf)),
        });
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
}

function stripCssRootAndComments(cssText) {
  const withoutComments = cssText.replace(/\/\*[\s\S]*?\*\//g, (m) =>
    m.replace(/[^\n]/g, " "),
  );
  // Mask `:root { ... }` blocks while preserving newline offsets
  return withoutComments.replace(/:root\s*\{[\s\S]*?\}/g, (m) =>
    m.replace(/[^\n]/g, " "),
  );
}

function analyzePluginHtmlFile(relFile, content, definedSlots, pluginState) {
  const missing = [];
  if (!content.includes("/api/surface-i18n.js")) missing.push("/api/surface-i18n.js");
  if (!content.includes("/api/surface-theme.js")) missing.push("/api/surface-theme.js");
  if (!content.includes("/api/surface-zoom.js")) missing.push("/api/surface-zoom.js");

  const viewportMatch = content.match(
    /<meta\b[^>]*\bname\s*=\s*["']viewport["'][^>]*>/i,
  );
  const hasUserScalableNo = Boolean(
    viewportMatch && /user-scalable\s*=\s*no/i.test(viewportMatch[0]),
  );

  if (missing.length > 0 || !hasUserScalableNo) {
    pluginState.htmlContractIssues.push({
      file: relFile,
      line: 1,
      missing,
      missingUserScalableNo: !hasUserScalableNo,
    });
  }

  // Slot consumption inside HTML
  for (const m of content.matchAll(/\/api\/slots\/([a-z0-9._-]+)/gi)) {
    pluginState.slotsConsumed.add(m[1]);
  }
  if (content.includes("/api/slots/")) {
    for (const m of content.matchAll(/['"]([a-z0-9-]+\.[a-z0-9-]+)['"]/gi)) {
      if (definedSlots.has(m[1])) {
        pluginState.slotsConsumed.add(m[1]);
      }
    }
  }

  // SSE event consumption inside HTML
  if (
    content.includes("EventSource") ||
    content.includes("/api/events") ||
    content.includes("PaperPiEvents") ||
    content.includes("/api/surface-events.js")
  ) {
    for (const m of content.matchAll(/['"]([a-z0-9-]+(?::[a-z0-9_-]+)+)['"]/gi)) {
      pluginState.clientEventsListened.add(m[1]);
    }
  }

  // Hardcoded light backgrounds in <style> blocks
  for (const styleMatch of content.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    const styleStartLine = content.slice(0, styleMatch.index).split("\n").length;
    const masked = stripCssRootAndComments(styleMatch[1]);
    for (const ruleMatch of masked.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      const selector = ruleMatch[1].trim();
      if (/(?:thumb|artboard|pdf-frame|swatch|canvas|qr-img)/i.test(selector)) continue;
      const body = ruleMatch[2];
      const declMatch = body.match(
        /(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/i,
      );
      if (!declMatch) continue;
      const val = declMatch[1];
      if (/var\s*\(/i.test(val)) continue;
      if (/#(?:fff|ffffff)\b/i.test(val)) {
        const offsetInStyle = (ruleMatch.index || 0) + ruleMatch[1].length + (declMatch.index || 0);
        const line =
          styleStartLine + masked.slice(0, offsetInStyle).split("\n").length - 1;
        pluginState.hardcodedLightCss.push({
          file: relFile,
          line,
          selector: selector.replace(/\s+/g, " ").slice(0, 60),
          value: val.trim(),
        });
      }
    }
  }
}

function analyzeHostFile(
  relFile,
  content,
  builtinPluginIds,
  panelOwnerMap,
  hostInfo,
) {
  const sf = ts.createSourceFile(
    relFile,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(relFile),
  );
  const listensEvents =
    content.includes("EventSource") ||
    content.includes("/api/events") ||
    content.includes("subscribeSse");

  const checkLiteral = (text, node) => {
    if (!text) return;
    const line = getLine(sf, node.getStart(sf));

    if (listensEvents && /^[a-z0-9-]+(?::[a-z0-9_-]+)+$/i.test(text)) {
      hostInfo.clientEventsListened.add(text);
    }

    if (relFile.startsWith("web/src/i18n/")) return;

    const matchedIds = new Set();
    if (builtinPluginIds.has(text)) {
      matchedIds.add(text);
    }
    const panelOwner = panelOwnerMap.get(text);
    if (panelOwner) {
      matchedIds.add(panelOwner);
    }
    for (const m of text.matchAll(/\/api\/p\/([a-z0-9_-]+)(?:\/|\?|$)/g)) {
      if (builtinPluginIds.has(m[1])) {
        matchedIds.add(m[1]);
      }
    }

    if (matchedIds.size > 0) {
      const allowed = new Set(LEGACY_HOST_HARDCODE_ALLOWLIST[relFile] || []);
      for (const pid of matchedIds) {
        if (!allowed.has(pid)) {
          hostInfo.disallowedPluginRefs.push({
            file: relFile,
            line,
            pluginId: pid,
            literal: text.slice(0, 80),
          });
        }
      }
    }
  };

  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      checkLiteral(node.text, node);
    } else if (
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      checkLiteral(node.text, node);
    } else if (ts.isElementAccessExpression(node) && node.argumentExpression) {
      const propText = node.expression.getText(sf);
      if (/\.slots\??$/.test(propText) || propText === "slots") {
        const slotId = getStringValue(node.argumentExpression);
        if (slotId) hostInfo.slotsConsumed.add(slotId);
      }
    } else if (ts.isCallExpression(node)) {
      const expr = unwrapExpr(node.expression);
      if (ts.isPropertyAccessExpression(expr)) {
        if (expr.name.text === "getSlotContributions" && node.arguments[0]) {
          const slotId = getStringValue(node.arguments[0]);
          if (slotId) hostInfo.slotsConsumed.add(slotId);
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
}

function parsePluginChainMapFromDocs(docsContent) {
  const documented = new Set();
  const lines = docsContent.split(/\r?\n/);
  let inSection = false;
  let inTable = false;
  for (const line of lines) {
    if (/^###\s+内置插件链式能力地图/.test(line)) {
      inSection = true;
      continue;
    }
    if (!inSection) continue;
    if (/^(?:---|\s*##\s+)/.test(line)) break;
    if (line.trim().startsWith("|")) {
      inTable = true;
      const m = line.match(/^\|\s*`([a-z0-9-]+)`\s*\|/i);
      if (m) documented.add(m[1]);
    } else if (inTable && line.trim() === "") {
      break;
    }
  }
  return documented;
}

function findDependencyCycles(pluginMap) {
  const visited = new Set();
  const visiting = new Set();
  const stack = [];
  const seenCanon = new Set();
  const cycles = [];

  const canonicalize = (cycleList) => {
    // cycleList starts and ends with same node, e.g. [A, B, A]
    const ring = cycleList.slice(0, -1);
    let best = ring;
    for (let i = 1; i < ring.length; i++) {
      const rot = [...ring.slice(i), ...ring.slice(0, i)];
      if (rot.join("|") < best.join("|")) best = rot;
    }
    return best.join("->");
  };

  const dfs = (id) => {
    visited.add(id);
    visiting.add(id);
    stack.push(id);
    const st = pluginMap.get(id);
    const edges = st
      ? [...st.requires.map((x) => x.target), ...st.enhances.map((x) => x.target)]
      : [];
    for (const target of edges) {
      if (!pluginMap.has(target)) continue;
      if (visiting.has(target)) {
        const idx = stack.indexOf(target);
        const cycle = [...stack.slice(idx), target];
        const canon = canonicalize(cycle);
        if (!seenCanon.has(canon)) {
          seenCanon.add(canon);
          cycles.push(cycle);
        }
      } else if (!visited.has(target)) {
        dfs(target);
      }
    }
    stack.pop();
    visiting.delete(id);
  };

  for (const id of pluginMap.keys()) {
    if (!visited.has(id)) dfs(id);
  }
  return cycles;
}

function hasPluginInteraction(sourcePlugin, targetPlugin) {
  const targetSlots = new Set(targetPlugin.slotsDefined.map((s) => s.slotId));
  for (const c of sourcePlugin.slotsContributed) {
    if (targetSlots.has(c.slotId)) return true;
  }

  const targetPipes = new Set(targetPlugin.pipesRun.map((p) => p.hook));
  for (const p of sourcePlugin.pipesRegistered) {
    if (targetPipes.has(p.hook)) return true;
  }

  const targetEvents = new Set(targetPlugin.eventsEmitted.map((e) => e.eventName));
  for (const e of sourcePlugin.eventsSubscribed) {
    if (targetEvents.has(e.eventName)) return true;
  }

  const targetServices = new Set(
    targetPlugin.servicesProvided.map((s) => s.serviceId),
  );
  for (const s of sourcePlugin.servicesConsumed) {
    if (targetServices.has(s.serviceId)) return true;
  }

  const targetTools = new Set(targetPlugin.toolsRegistered);
  for (const t of sourcePlugin.piToolsCalled) {
    if (targetTools.has(t)) return true;
  }

  return false;
}

export function auditPlugins(options) {
  const repoRoot = path.resolve(options?.repoRoot || process.cwd());
  const stagedOnly = Boolean(options?.stagedOnly);
  const stagedFiles = (options?.stagedFiles || []).map(normalizeRel);
  const readFileOverride = options?.readFileOverride;

  const relevantStagedFiles = stagedFiles.filter(isRelevantStagedPath);
  if (stagedOnly && relevantStagedFiles.length === 0) {
    return {
      repoRoot,
      pluginIds: [],
      findings: [],
      relevantStagedFiles: [],
      skipped: true,
      summary: {
        total: 0,
        errors: 0,
        warnings: 0,
        stagedErrors: 0,
        stagedWarnings: 0,
        preexistingErrors: 0,
        preexistingWarnings: 0,
      },
    };
  }

  const stagedFileSet = new Set(stagedFiles);
  const stagedPluginIds = new Set();
  for (const sf of stagedFiles) {
    if (sf.startsWith("plugins/")) {
      const pid = sf.split("/")[1];
      if (pid) stagedPluginIds.add(pid);
    }
  }

  const pluginIds = collectPluginFiles(repoRoot, stagedFiles);
  const pluginMap = new Map();

  for (const pid of pluginIds) {
    const state = {
      id: pid,
      indexFile: `plugins/${pid}/index.ts`,
      kernelImports: [],
      crossPluginImports: [],
      hasSurfaceSpec: false,
      manifest: null,
      requires: [],
      enhances: [],
      hasBlock: false,
      hasView: false,
      hasSettingsSchema: false,
      settingsSchemaFile: null,
      settingsSchemaLine: 1,
      hasLocalePacks: false,
      hasI18n: false,
      hasOnDispose: false,
      hasOnSettingsChange: false,
      callsSetPluginSettings: false,
      slotsDefined: [],
      slotsContributed: [],
      slotsConsumed: new Set(),
      pipesRegistered: [],
      pipesRun: [],
      servicesProvided: [],
      servicesConsumed: [],
      eventsSubscribed: [],
      eventsEmitted: [],
      clientEventsPushed: [],
      clientEventsListened: new Set(),
      statusPills: [],
      routes: [],
      timersOrServers: [],
      directSetupWrites: [],
      directGetWrites: [],
      piToolsCalled: [],
      toolsRegistered: [],
      panelIds: new Set(),
      htmlContractIssues: [],
      hardcodedLightCss: [],
      centralCoreTextKeys: [],
    };

    const tsFiles = collectFilesInGroup(
      repoRoot,
      `plugins/${pid}`,
      [".ts", ".js", ".mts", ".mjs"],
      stagedFiles,
      readFileOverride,
    );
    for (const relFile of tsFiles) {
      const content = readText(repoRoot, relFile, readFileOverride);
      if (content !== null) {
        analyzePluginTsFile(repoRoot, pid, relFile, content, state);
      }
    }
    pluginMap.set(pid, state);
  }

  // Pass 2: HTML files (needs all definedSlots first)
  const definedSlotOwners = new Map();
  const panelOwnerMap = new Map();
  const allClientEventsListened = new Set();

  for (const st of pluginMap.values()) {
    for (const s of st.slotsDefined) {
      definedSlotOwners.set(s.slotId, st.id);
    }
    for (const panelId of st.panelIds) {
      panelOwnerMap.set(panelId, st.id);
    }
  }

  for (const st of pluginMap.values()) {
    const htmlFiles = collectFilesInGroup(
      repoRoot,
      `plugins/${st.id}`,
      [".html"],
      stagedFiles,
      readFileOverride,
    );
    for (const relFile of htmlFiles) {
      const content = readText(repoRoot, relFile, readFileOverride);
      if (content !== null) {
        analyzePluginHtmlFile(relFile, content, definedSlotOwners, st);
      }
    }
    for (const ev of st.clientEventsListened) {
      allClientEventsListened.add(ev);
    }
  }

  // Pass 3: Kernel & Web shell analysis
  const hostInfo = {
    slotsConsumed: new Set(),
    clientEventsListened: new Set(),
    disallowedPluginRefs: [],
  };
  const builtinIdSet = new Set(pluginIds);
  const kernelFiles = collectFilesInGroup(
    repoRoot,
    "kernel",
    [".ts", ".js", ".mts", ".mjs"],
    stagedFiles,
    readFileOverride,
  );
  const webFiles = collectFilesInGroup(
    repoRoot,
    "web/src",
    [".ts", ".tsx", ".js", ".jsx"],
    stagedFiles,
    readFileOverride,
  );
  for (const relFile of [...kernelFiles, ...webFiles]) {
    const content = readText(repoRoot, relFile, readFileOverride);
    if (content !== null) {
      analyzeHostFile(relFile, content, builtinIdSet, panelOwnerMap, hostInfo);
    }
  }
  for (const ev of hostInfo.clientEventsListened) {
    allClientEventsListened.add(ev);
  }

  const allConsumedSlots = new Set(hostInfo.slotsConsumed);
  for (const st of pluginMap.values()) {
    for (const s of st.slotsConsumed) {
      allConsumedSlots.add(s);
    }
  }

  const findings = [];
  const addFinding = (f) => {
    const related = f.relatedPluginIds || (f.pluginId ? [f.pluginId] : []);
    let inStagedScope = false;
    if (stagedOnly) {
      if (f.file && stagedFileSet.has(f.file)) inStagedScope = true;
      else if (related.some((pid) => stagedPluginIds.has(pid))) inStagedScope = true;
      else if (f.ruleId === "no-new-host-plugin-hardcode" && stagedFileSet.has(f.file)) {
        inStagedScope = true;
      } else if (
        f.ruleId === "docs-chain-map-sync" &&
        stagedFileSet.has("docs/PLUGIN_DEV.md")
      ) {
        inStagedScope = true;
      } else if (
        relevantStagedFiles.some((sf) =>
          sf.startsWith("scripts/") || sf.startsWith(".githooks/"),
        )
      ) {
        inStagedScope = true;
      }
    }
    findings.push({
      ruleId: f.ruleId,
      severity: f.severity,
      ...(f.pluginId ? { pluginId: f.pluginId } : {}),
      file: f.file,
      ...(f.line ? { line: f.line } : {}),
      message: f.message,
      fixHint: f.fixHint,
      inStagedScope,
    });
  };

  // --- Evaluate Plugin Rules ---
  for (const st of pluginMap.values()) {
    for (const imp of st.kernelImports) {
      addFinding({
        ruleId: "no-kernel-import",
        severity: "error",
        pluginId: st.id,
        file: imp.file,
        line: imp.line,
        message: `Plugin "${st.id}" must not import kernel module "${imp.spec}".`,
        fixHint:
          'Import public types/helpers from "../../sdk/index.ts" (or "paperpi/sdk") and interact via slots, pipes, services, or events.',
      });
    }

    for (const imp of st.crossPluginImports) {
      addFinding({
        ruleId: "no-cross-plugin-import",
        severity: "error",
        pluginId: st.id,
        file: imp.file,
        line: imp.line,
        message: `Plugin "${st.id}" must not directly import another plugin "${imp.targetPlugin}" (${imp.spec}).`,
        fixHint:
          "Use api.contribute / ctx.getService / api.pipe / api.on instead of source-level cross-plugin imports.",
      });
    }

    if (!st.manifest) {
      addFinding({
        ruleId: "manifest-id-matches-dir",
        severity: "error",
        pluginId: st.id,
        file: st.indexFile,
        line: 1,
        message: `Plugin "${st.id}" is missing a valid definePaperPiSurface/definePlugin manifest.`,
        fixHint: `Export paperpi = definePaperPiSurface({ manifest: { id: "${st.id}", name: "...", version: "0.1.0", description: "...", builtin: true }, ... }).`,
      });
    } else {
      const m = st.manifest;
      if (m.id !== st.id) {
        addFinding({
          ruleId: "manifest-id-matches-dir",
          severity: "error",
          pluginId: st.id,
          file: m.file,
          line: m.line,
          message: `manifest.id "${m.id}" does not match directory name "${st.id}".`,
          fixHint: `Set manifest.id to "${st.id}".`,
        });
      }
      if (!m.name || !m.version || !m.description) {
        addFinding({
          ruleId: "manifest-id-matches-dir",
          severity: "error",
          pluginId: st.id,
          file: m.file,
          line: m.line,
          message: `Plugin "${st.id}" manifest must include non-empty name, version, and description.`,
          fixHint: "Fill in manifest.name, manifest.version, and manifest.description.",
        });
      }
      if (m.builtin !== true) {
        addFinding({
          ruleId: "manifest-id-matches-dir",
          severity: "error",
          pluginId: st.id,
          file: m.file,
          line: m.line,
          message: `Built-in plugin "${st.id}" must set manifest.builtin: true.`,
          fixHint: "Add `builtin: true` to manifest.",
        });
      }
    }

    for (const r of st.requires) {
      if (!pluginMap.has(r.target)) {
        addFinding({
          ruleId: "no-dependency-cycle",
          severity: "error",
          pluginId: st.id,
          file: r.file,
          line: r.line,
          message: `Plugin "${st.id}" declares requires on unknown built-in plugin "${r.target}".`,
          fixHint: "Remove or fix the unknown plugin ID in `requires`.",
        });
      }
      addFinding({
        ruleId: "prefer-enhances-over-requires",
        severity: "warn",
        pluginId: st.id,
        file: r.file,
        line: r.line,
        message: `Built-in plugin "${st.id}" uses hard requires: "${r.target}".`,
        fixHint:
          "Prefer soft `enhances` with graceful null checks on getService() so plugins remain data-independent and individually toggleable.",
      });
    }

    for (const e of st.enhances) {
      const targetState = pluginMap.get(e.target);
      if (!targetState) {
        addFinding({
          ruleId: "no-dependency-cycle",
          severity: "error",
          pluginId: st.id,
          file: e.file,
          line: e.line,
          message: `Plugin "${st.id}" declares enhances on unknown built-in plugin "${e.target}".`,
          fixHint: "Check spelling or remove the non-existent plugin ID from `enhances`.",
        });
      } else {
        const isI18nOnlySidecar =
          st.hasI18n &&
          !st.hasView &&
          !st.hasBlock &&
          !st.hasSettingsSchema &&
          st.routes.length === 0 &&
          st.toolsRegistered.length === 0 &&
          st.slotsContributed.length === 0 &&
          st.pipesRegistered.length === 0 &&
          st.eventsSubscribed.length === 0 &&
          st.servicesConsumed.length === 0;
        if (!isI18nOnlySidecar && !hasPluginInteraction(st, targetState)) {
          addFinding({
            ruleId: "no-decorative-enhances",
            severity: "warn",
            pluginId: st.id,
            file: e.file,
            line: e.line,
            message: `Plugin "${st.id}" declares enhances: "${e.target}" without consuming any of its slots, pipes, events, services, or Pi tools.`,
            fixHint: `Remove "${e.target}" from enhances or actually hook into its exported extension contracts.`,
          });
        }
      }
    }

    for (const c of st.slotsContributed) {
      if (!definedSlotOwners.has(c.slotId) && !hostInfo.slotsConsumed.has(c.slotId)) {
        addFinding({
          ruleId: "no-undefined-slot-contribution",
          severity: "error",
          pluginId: st.id,
          file: c.file,
          line: c.line,
          message: `Plugin "${st.id}" contributes to undefined/unconsumed slot "${c.slotId}".`,
          fixHint: `Define "${c.slotId}" with api.defineSlot() on the upstream plugin (and render it), or remove this dead contribution.`,
        });
      }
    }

    for (const d of st.slotsDefined) {
      if (!allConsumedSlots.has(d.slotId)) {
        addFinding({
          ruleId: "no-unconsumed-slot-definition",
          severity: "error",
          pluginId: st.id,
          file: d.file,
          line: d.line,
          message: `Slot "${d.slotId}" defined by "${st.id}" has zero consumers across plugins, kernel, and web UI.`,
          fixHint: `Render/read "${d.slotId}" via getSlotContributions() or /api/slots/${d.slotId}, or remove the dead slot.`,
        });
      }
    }

    if (st.statusPills.length > 0 && !STATUS_PILL_ALLOWLIST.has(st.id)) {
      const first = st.statusPills[0];
      addFinding({
        ruleId: "no-unauthorized-status-pill",
        severity: "error",
        pluginId: st.id,
        file: first.file,
        line: first.line,
        message: `Plugin "${st.id}" registers or updates statusPills, violating the top-bar restraint rule.`,
        fixHint:
          "Use workspaceBlocks, settingsSchema, commands, or open slots instead of adding a top-bar statusPill.",
      });
    }

    for (const h of st.htmlContractIssues) {
      const parts = [];
      if (h.missing.length > 0) parts.push(`missing ${h.missing.join(", ")}`);
      if (h.missingUserScalableNo) parts.push("viewport meta missing user-scalable=no");
      addFinding({
        ruleId: "surface-html-runtime-scripts",
        severity: "error",
        pluginId: st.id,
        file: h.file,
        line: h.line,
        message: `Plugin HTML surface ${h.file} violates runtime shell contract (${parts.join("; ")}).`,
        fixHint:
          "Include /api/surface-i18n.js, /api/surface-theme.js, /api/surface-zoom.js and user-scalable=no in <head>.",
      });
    }

    for (const css of st.hardcodedLightCss) {
      addFinding({
        ruleId: "no-hardcoded-light-bg-in-surface-css",
        severity: "warn",
        pluginId: st.id,
        file: css.file,
        line: css.line,
        message: `Surface CSS selector "${css.selector}" hardcodes light background (${css.value}) instead of theme CSS variables.`,
        fixHint: "Use CSS variables like var(--bg-card) or var(--bg-chrome) with theme fallback in :root.",
      });
    }

    const contributesUi =
      st.hasBlock ||
      st.hasView ||
      st.hasSettingsSchema ||
      st.slotsContributed.length > 0 ||
      st.statusPills.length > 0;
    if (contributesUi && !st.hasLocalePacks && !st.hasI18n) {
      addFinding({
        ruleId: "plugin-i18n-self-contained",
        severity: "error",
        pluginId: st.id,
        file: st.indexFile,
        line: 1,
        message: `UI-contributing plugin "${st.id}" must register its own i18n fragment via api.registerUI({ i18n: ... }).`,
        fixHint: "Add an i18n fragment (e.g. ./i18n.ts) inside this plugin directory instead of centralizing strings.",
      });
    }

    for (const w of st.directSetupWrites) {
      addFinding({
        ruleId: "no-readonly-setup-writes",
        severity: "error",
        pluginId: st.id,
        file: w.file,
        line: w.line,
        message: `Direct write call "${w.callText}" inside setup() violates read-only initialization.`,
        fixHint: "Defer directory/file creation until a user or Agent mutation action actually runs.",
      });
    }

    for (const w of st.directGetWrites) {
      addFinding({
        ruleId: "no-readonly-setup-writes",
        severity: "error",
        pluginId: st.id,
        file: w.file,
        line: w.line,
        message: `Direct write call "${w.callText}" inside a GET route violates read-only browsing.`,
        fixHint: "GET endpoints must be strictly read-only and never create .paperpi/ files.",
      });
    }

    for (const ev of st.clientEventsPushed) {
      if (!allClientEventsListened.has(ev.eventName)) {
        addFinding({
          ruleId: "no-orphan-client-event",
          severity: "warn",
          pluginId: st.id,
          file: ev.file,
          line: ev.line,
          message: `Client SSE event "${ev.eventName}" pushed by "${st.id}" has no listener in web/src or plugin HTML.`,
          fixHint:
            "Subscribe to this SSE event in the UI or remove the unused pushClientEvent() call (keep emitEvent() for backend plugins).",
        });
      }
    }

    if (
      (st.hasView || st.hasBlock) &&
      !INTENTIONAL_LEAF_PLUGINS.has(st.id) &&
      st.slotsDefined.length === 0 &&
      st.pipesRun.length === 0 &&
      st.eventsEmitted.length === 0 &&
      st.servicesProvided.length === 0
    ) {
      addFinding({
        ruleId: "chain-link-check",
        severity: "warn",
        pluginId: st.id,
        file: st.indexFile,
        line: 1,
        message: `Surface plugin "${st.id}" defines no downstream slots, pipes, events, or services (leaf rather than link).`,
        fixHint:
          "Expose reusable extension points via defineSlot / runPipe / emitEvent / provideService, or add to INTENTIONAL_LEAF_PLUGINS if it is strictly a terminal adapter.",
      });
    }

    const hasMutatingRoute = st.routes.some((r) => MUTATING_HTTP_METHODS.has(r.method));
    const declaresTeamPermissions = st.slotsContributed.some(
      (c) => c.slotId === "team.permissions",
    );
    if (
      hasMutatingRoute &&
      !declaresTeamPermissions &&
      !CORE_PERMISSION_GUARDED_PLUGINS.has(st.id)
    ) {
      const firstMut = st.routes.find((r) => MUTATING_HTTP_METHODS.has(r.method));
      addFinding({
        ruleId: "chain-link-check",
        severity: "warn",
        pluginId: st.id,
        file: firstMut?.file || st.indexFile,
        line: firstMut?.line || 1,
        message: `Plugin "${st.id}" exposes mutating HTTP routes without contributing to "team.permissions".`,
        fixHint: `Declare granular capabilities in slot "team.permissions" (otherwise Team Hub falls back to plugin:${st.id}:write).`,
      });
    }

    if (st.timersOrServers.length > 0 && !st.hasOnDispose) {
      const firstRes = st.timersOrServers[0];
      addFinding({
        ruleId: "chain-link-check",
        severity: "warn",
        pluginId: st.id,
        file: firstRes.file,
        line: firstRes.line,
        message: `Plugin "${st.id}" creates ${firstRes.kind} without registering api.onDispose().`,
        fixHint: "Register api.onDispose() to clean up timers/servers on disable or reload.",
      });
    }

    const hasMutatingSettingsRoute = st.routes.some(
      (r) =>
        (r.method === "PUT" || r.method === "PATCH") &&
        MUTATING_SETTINGS_ROUTE_PATTERNS.has(r.pattern),
    );
    if (st.hasSettingsSchema && hasMutatingSettingsRoute && !st.callsSetPluginSettings) {
      addFinding({
        ruleId: "settings-sync-check",
        severity: "warn",
        pluginId: st.id,
        file: st.settingsSchemaFile || st.indexFile,
        line: st.settingsSchemaLine || 1,
        message: `Plugin "${st.id}" defines settingsSchema and a PUT/PATCH config route without syncing back via ctx.setPluginSettings().`,
        fixHint:
          "Sync shared non-secret settings via ctx.setPluginSettings() so Extensions settings and the plugin UI do not diverge.",
      });
    }
  }

  // Dependency cycles
  const cycles = findDependencyCycles(pluginMap);
  for (const cycle of cycles) {
    const firstId = cycle[0];
    const uniqueInCycle = [...new Set(cycle)];
    const firstState = pluginMap.get(firstId);
    addFinding({
      ruleId: "no-dependency-cycle",
      severity: "error",
      pluginId: firstId,
      relatedPluginIds: uniqueInCycle,
      file: firstState?.indexFile || `plugins/${firstId}/index.ts`,
      line: 1,
      message: `Dependency cycle detected in requires/enhances graph: ${cycle.join(" -> ")}.`,
      fixHint:
        "Keep requires/enhances strictly acyclic (DAG): only the downstream consumer should declare enhances/requires on its upstream.",
    });
  }

  // Centralized i18n check in locale-zh-cn
  const localeState = pluginMap.get("locale-zh-cn");
  if (localeState && localeState.centralCoreTextKeys.length > 0) {
    const otherPluginStrings = new Map();
    for (const st of pluginMap.values()) {
      if (st.id === "locale-zh-cn" || !st.manifest) continue;
      if (st.manifest.name) otherPluginStrings.set(st.manifest.name, st.id);
      if (st.manifest.description) {
        otherPluginStrings.set(st.manifest.description, st.id);
      }
    }
    for (const entry of localeState.centralCoreTextKeys) {
      const owner = otherPluginStrings.get(entry.key);
      if (owner) {
        addFinding({
          ruleId: "no-centralized-plugin-i18n",
          severity: "error",
          pluginId: "locale-zh-cn",
          relatedPluginIds: ["locale-zh-cn", owner],
          file: entry.file,
          line: entry.line,
          message: `locale-zh-cn centralizes text from plugin "${owner}" ("${entry.key.slice(0, 50)}").`,
          fixHint: `Move "${owner}" translations into plugins/${owner}/ via api.registerUI({ i18n: ... }).`,
        });
      }
    }
  }

  // Host hardcode references
  for (const ref of hostInfo.disallowedPluginRefs) {
    addFinding({
      ruleId: "no-new-host-plugin-hardcode",
      severity: "error",
      pluginId: ref.pluginId,
      file: ref.file,
      line: ref.line,
      message: `Host/shell file ${ref.file} hardcodes plugin/panel ID "${ref.pluginId}" (${ref.literal}).`,
      fixHint:
        "Drive host behavior via declarative slot metadata, capabilities, or postMessage contracts instead of plugin ID branches.",
    });
  }

  // Docs Chain Map sync check
  const docsRel = "docs/PLUGIN_DEV.md";
  const docsContent = readText(repoRoot, docsRel, readFileOverride);
  if (docsContent !== null) {
    const documentedIds = parsePluginChainMapFromDocs(docsContent);
    for (const pid of pluginIds) {
      if (!documentedIds.has(pid)) {
        addFinding({
          ruleId: "docs-chain-map-sync",
          severity: "warn",
          pluginId: pid,
          file: docsRel,
          line: 1,
          message: `Built-in plugin "${pid}" is missing from the Built-in Plugin Chain Map in ${docsRel}.`,
          fixHint: `Add a row for \`${pid}\` to the Built-in Plugin Chain Map table in docs/PLUGIN_DEV.md.`,
        });
      }
    }
  }

  // Keep unused-set reference clean for future rules if extended
  void CORE_PIPE_HOOKS;

  findings.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "error" ? -1 : 1;
    if (a.file !== b.file) return a.file.localeCompare(b.file);
    return (a.line || 0) - (b.line || 0);
  });

  const errors = findings.filter((f) => f.severity === "error").length;
  const warnings = findings.filter((f) => f.severity === "warn").length;
  const stagedErrors = findings.filter(
    (f) => f.severity === "error" && f.inStagedScope,
  ).length;
  const stagedWarnings = findings.filter(
    (f) => f.severity === "warn" && f.inStagedScope,
  ).length;

  return {
    repoRoot,
    pluginIds,
    findings,
    relevantStagedFiles,
    skipped: false,
    summary: {
      total: findings.length,
      errors,
      warnings,
      stagedErrors,
      stagedWarnings,
      preexistingErrors: errors - stagedErrors,
      preexistingWarnings: warnings - stagedWarnings,
    },
  };
}
