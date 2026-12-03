if (process.env.ELECTRON_RUN_AS_NODE) {
  const { spawn } = require('node:child_process');
  const child = spawn(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } });
  child.on('exit', (code) => process.exit(code ?? 0));
  if (process.platform !== 'win32') process.on('SIGTERM', () => child.kill('SIGTERM'));
  process.on('SIGINT', () => {});
  return;
}

const { app, BrowserWindow, session } = require('electron');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

const APP_NAME = 'MultiAgentNovelAssistant';
// Test escape hatches (license skip, renderer root override) must never be
// reachable in a packaged build: anyone who can launch the binary with
// environment variables would otherwise bypass license verification.
const isAutomatedTest = !app.isPackaged
  && (process.argv.some((argument) => String(argument).startsWith('--test-')) || process.env.MANA_AUTOMATED_TEST === '1');
if (isAutomatedTest) {
  process.env.MANA_AUTOMATED_TEST = '1';
  process.on('uncaughtException', (error) => {
    console.error('TEST_FAIL main_uncaught_exception:', error?.stack || error?.message || String(error));
    app.exit(1);
  });
  process.on('unhandledRejection', (error) => {
    console.error('TEST_FAIL main_unhandled_rejection:', error?.stack || error?.message || String(error));
    app.exit(1);
  });
  if (process.platform === 'darwin') app.setActivationPolicy('accessory');
  app.commandLine.appendSwitch('mute-audio');
  app.on('web-contents-created', (_event, contents) => contents.setAudioMuted(true));
}

const backend = require('./src/main/index.js');
const { verifyLicense } = require('./src/main/license/authVerifier.js');
const { showAuthDialog } = require('./src/main/license/authDialog.js');
const { ensureDevAuthRelayConfig } = require('./src/main/license/devAuthBootstrap.js');
const { getSessionManager } = require('./src/main/license/sessionManager.js');
const { getRendererDevOrigin } = require('./src/main/lan/rendererDevOrigin.js');

const isNativeUiTest = process.argv.includes('--test-codex-native-ui');
const isResponsesConfigUiTest = process.argv.includes('--test-responses-config-v6');
const isCodexSubscriptionUiTest = process.argv.includes('--test-codex-subscription-ui');
const isLunaFiftyKUiTest = process.argv.includes('--test-luna-50k-ui');
const isDeepSeekLiveProviderTest = process.argv.includes('--test-deepseek-live-provider');
const isDeepSeekLiveNovelTest = process.argv.includes('--test-deepseek-live-novel');
const rendererRoot = isAutomatedTest && process.env.MANA_TEST_RENDERER_ROOT ? path.resolve(process.env.MANA_TEST_RENDERER_ROOT) : path.join(__dirname, 'dist');

function isTrustedRendererTarget(targetUrl, currentUrl = '') {
  try {
    const target = new URL(targetUrl);
    if (target.protocol === 'file:') {
      const distRoot = rendererRoot + path.sep;
      const targetPath = path.resolve(fileURLToPath(target));
      return targetPath === path.join(rendererRoot, 'index.html') || targetPath.startsWith(distRoot);
    }
    if (!currentUrl) return false;
    const current = new URL(currentUrl);
    return ['http:', 'https:'].includes(target.protocol) && target.origin === current.origin;
  } catch { return false; }
}

const isDevMode = process.env.NODE_ENV !== 'production' && !app.isPackaged;
const effectiveName = isDevMode ? `${APP_NAME}-dev` : APP_NAME;
app.setName(effectiveName);
try {
  const configured = String(process.env.MANA_USER_DATA_ROOT || '').trim();
  const userDataRoot = configured ? path.resolve(configured) : path.join(app.getPath('appData'), effectiveName);
  app.setPath('userData', userDataRoot);
  app.setPath('sessionData', path.join(userDataRoot, 'session-data'));
} catch (error) {
  console.warn('[main] failed to pin userData/sessionData path:', error.message || String(error));
}

async function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    show: !isAutomatedTest,
    skipTaskbar: isAutomatedTest,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: !isAutomatedTest },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isTrustedRendererTarget(targetUrl, win.webContents.getURL())) event.preventDefault();
  });
  if (isDevMode && !isAutomatedTest) {
    const origin = getRendererDevOrigin();
    if (origin) await win.loadURL(origin);
    else await win.loadURL('data:text/html;charset=utf-8,<h2>Editor dev server is not configured</h2><p>Please start this project with npm run dev.</p>');
    win.webContents.openDevTools();
  } else {
    await win.loadFile(path.join(rendererRoot, 'index.html'));
  }
  if (process.argv.includes('--test-custom-skills-ui')) {
    try { const result = await require('./test/custom-skills-ui-e2e').runCustomSkillsUi(win); app.exit(result.failed ? 1 : 0); }
    catch (error) { console.error('TEST_FAIL custom_skills_ui:', error.stack || String(error)); app.exit(1); }
  }
  if (process.argv.includes('--test-character-view-layout-ui')) {
    try { const result = await require('./test/character-view-layout-ui.cjs').runCharacterViewLayoutUi(win); app.exit(result.failed ? 1 : 0); }
    catch (error) { console.error('TEST_FAIL character_view_layout_ui:', error.stack || String(error)); app.exit(1); }
  }
  if (process.argv.includes('--test-character-layout-ui')) {
    try { const result = await require('./test/character-layout-ui.cjs').runCharacterLayoutUi(win); app.exit(result.failed ? 1 : 0); }
    catch (error) { console.error('TEST_FAIL character_layout_ui:', error.stack || String(error)); app.exit(1); }
  }
  if (process.argv.includes('--test-style-live-ui')) {
    try { const result = await require('./test/style-live-ui.cjs')(win); app.exit(result.failed ? 1 : 0); }
    catch (error) { console.error('TEST_FAIL style_live_ui:', error.stack || String(error)); app.exit(1); }
  }
  if (process.argv.includes('--test-style-workflow-ui')) {
    try { const result = await require('./test/style-workflow-ui.cjs')(win); app.exit(result.failed ? 1 : 0); }
    catch (error) { console.error('TEST_FAIL style_workflow_ui:', error.stack || String(error)); app.exit(1); }
  }
  if (process.argv.includes('--test-manual-drafts-ui')) {
    try { const result = await require('./test/manual-drafts-ui-e2e').runManualDraftsUi(win); app.exit(result.failed ? 1 : 0); }
    catch (error) { console.error('TEST_FAIL manual_drafts_ui:', error.stack || String(error)); app.exit(1); }
  }
  if (process.argv.includes('--test-structure-search-ui')) {
    try { const result = await require('./test/structure-search-ui-e2e').runStructureSearchUi(win); app.exit(result.failed ? 1 : 0); }
    catch (error) { console.error('TEST_FAIL structure_search_ui:', error.stack || String(error)); app.exit(1); }
  }
  if (process.argv.includes('--test-source-authority-live-ui')) {
    try { const result = await require('./test/source-authority-live-ui').runSourceAuthorityLiveUi(win); app.exit(result.failed ? 1 : 0); }
    catch (error) { console.error('TEST_FAIL source_authority_live_ui:', error.stack || String(error)); app.exit(1); }
  }
  if (process.argv.includes('--test-source-authority-ui')) {
    try { const result = await require('./test/source-authority-ui-e2e').runSourceAuthorityUi(win); app.exit(result.failed ? 1 : 0); }
    catch (error) { console.error('TEST_FAIL source_authority_ui:', error.stack || String(error)); app.exit(1); }
  }
  if (process.argv.includes('--test-import-enrichment-live')) {
    try { const result = await require('./test/import-enrichment-live-ui').runImportEnrichmentLiveUi(win); app.exit(result.failed ? 1 : 0); }
    catch (error) { console.error('TEST_FAIL import_enrichment_live:', error.stack || String(error)); app.exit(1); }
  }
  if (process.argv.includes('--test-import-saga-ui-regression')) {
    try {
      const result = await require('./test/import-saga-ui-e2e.js').runImportSagaUiRegressionTest(win);
      app.exit(result.failed ? 1 : 0);
    } catch (error) {
      console.error('TEST_FAIL import_saga_ui:', error.stack || String(error));
      app.exit(1);
    }
  }
  if (process.argv.includes('--test-chat-feedback-ui-regression')) {
    try {
      const result = await require('./test/chat-feedback-ui-e2e.js').runChatFeedbackUiRegressionTest(win);
      app.exit(result.failed ? 1 : 0);
    } catch (error) {
      console.error('TEST_FAIL feedback_ui:', error.stack || String(error));
      app.exit(1);
    }
  }
  if (process.argv.includes('--test-editor-workflow-ui')) {
    try {
      const result = await require('./test/editor-workflow-ui-e2e.js').runEditorWorkflowUiE2E(win);
      app.exit(result.failed ? 1 : 0);
    } catch (error) {
      console.error('TEST_FAIL editor_workflow_ui:', error.stack || String(error));
      app.exit(1);
    }
  }
  if (isNativeUiTest) {
    try {
      const result = await require('./test/codex-native-ui-e2e.js').runCodexNativeUiE2E(win);
      app.exit(result.failed ? 1 : 0);
    } catch (error) {
      console.error('TEST_FAIL codex_native_ui:', error.stack || error.message || String(error));
      app.exit(1);
    }
  }
  if (isResponsesConfigUiTest) {
    try {
      const result = await require('./test/responses-config-v6-ui-e2e.js').runResponsesConfigV6UiE2E(win);
      app.exit(result.failed ? 1 : 0);
    } catch (error) {
      console.error('TEST_FAIL responses_config_v6_ui:', error.stack || error.message || String(error));
      app.exit(1);
    }
  }
  if (isCodexSubscriptionUiTest) {
    try {
      const result = await require('./test/codex-subscription-ui-e2e.js').runCodexSubscriptionUiE2E(win);
      app.exit(result.failed ? 1 : 0);
    } catch (error) {
      console.error('TEST_FAIL codex_subscription_ui:', error.stack || error.message || String(error));
      app.exit(1);
    }
  }
  if (isLunaFiftyKUiTest) {
    try {
      const result = await require('./test/luna-50k-ui-e2e.js').runLunaFiftyKUiE2E(win);
      app.exit(result.failed ? 1 : 0);
    } catch (error) {
      console.error('TEST_FAIL luna_50k_ui:', error.stack || error.message || String(error));
      app.exit(1);
    }
  }
  if (isDeepSeekLiveProviderTest) {
    try {
      const result = await require('./test/deepseek-live-provider-ui-e2e.js').runDeepSeekLiveProviderUiE2E(win);
      app.exit(result.failed ? 1 : 0);
    } catch (error) {
      console.error('TEST_FAIL deepseek_live_provider_ui:', error.stack || error.message || String(error));
      app.exit(1);
    }
  }
  if (isDeepSeekLiveNovelTest) {
    try {
      const result = await require('./test/deepseek-live-novel-ui-e2e.js').runDeepSeekLiveNovelUiE2E(win);
      app.exit(result.failed ? 1 : 0);
    } catch (error) {
      console.error('TEST_FAIL deepseek_live_novel_ui:', error.stack || error.message || String(error));
      app.exit(1);
    }
  }
  return win;
}

app.whenReady().then(async () => {
  try { await getSessionManager().prepareSecureState(); }
  catch (error) { console.error('[main] secure credential migration failed:', error?.code || 'secure_storage_unavailable'); }
  try { await backend.initBackend(); }
  catch (error) { console.error('[main] backend init failed', error); }
  try { await ensureDevAuthRelayConfig(); }
  catch (error) { console.error('[main] dev auth bootstrap failed', error); }

  if (!isAutomatedTest) {
    try {
      let result = await verifyLicense({ silent: true });
      if (!result.valid) result = await showAuthDialog();
      if (!result?.valid) return app.quit();
    } catch (error) {
      console.error('[main] license verification error:', error);
      return app.quit();
    }
    setTimeout(() => verifyLicense({ silent: true, forceOnline: true }).catch((error) => console.error('[main] background license verify error:', error.message)), 1500);
    const { checkForUpdates } = require('./src/main/updater/versionChecker');
    setTimeout(() => checkForUpdates({ silent: true }).catch((error) => console.error('[main] update check failed:', error.message)), 5000);
  }

  await createWindow();
  backend.startDeferredStartup?.().catch((error) => console.error('[main] deferred startup scheduling failed', error));
  app.on('activate', async () => { if (BrowserWindow.getAllWindows().length === 0) await createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  if (typeof session.defaultSession.setDevicePermissionHandler === 'function') session.defaultSession.setDevicePermissionHandler(() => false);
});
app.on('before-quit', () => { require('./src/main/codex-runtime').disposeCodexSessionService().catch(() => {}); });
