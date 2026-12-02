import fs from "node:fs";
import { chromium } from "playwright-core";

const candidates = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

const executablePath = candidates.find((candidate) => fs.existsSync(candidate));
if (!executablePath) {
  console.error("No Chrome/Edge executable found. Set CHROME_PATH.");
  process.exit(2);
}

const baseUrl = process.env.APP_URL || "http://127.0.0.1:8787";
const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const consoleErrors = [];
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});

fs.mkdirSync("screenshots", { recursive: true });

try {
  await page.goto(baseUrl, { waitUntil: "networkidle", timeout: 20_000 });
  // Since v0.3 the app opens on a local login screen. Sign in with the QA user
  // (login = registration) so the smoke run exercises the real shell.
  const loginInput = page.locator(".login-card input");
  if ((await loginInput.count()) > 0) {
    await loginInput.fill(process.env.UI_USER || "demo-user");
    await page.locator(".login-card button").first().click();
    await page.waitForSelector(".app-shell", { timeout: 15_000 });
  }
  await page.waitForSelector(".app-shell", { timeout: 15_000 });
  // A brand-new account gets the onboarding conversation; skip it so the rest of
  // the walk exercises the shell instead.
  const onboardingSkip = page.locator("button", { hasText: "整个先跳过" });
  if ((await onboardingSkip.count()) > 0) {
    await onboardingSkip.first().click();
    await page.waitForTimeout(600);
  }
  await page.waitForTimeout(1200);
  await page.screenshot({ path: "screenshots/ui-home.png" });

  const groupEdit = page.locator(".rail-group-action", { hasText: "✎" }).first();
  if ((await groupEdit.count()) > 0) {
    await groupEdit.click();
    await page.waitForTimeout(350);
    await page.screenshot({ path: "screenshots/ui-group-intent.png" });
    const cancelGroupIntent = page.locator(".rail-group-intent .text-btn", { hasText: "取消" });
    if ((await cancelGroupIntent.count()) > 0) {
      await cancelGroupIntent.click();
      await page.waitForTimeout(200);
    }
  }

  const globalSearch = page.locator(".topbar-search");
  if ((await globalSearch.count()) > 0) {
    await globalSearch.fill("agent");
    await page.waitForTimeout(900);
    await page.screenshot({ path: "screenshots/ui-search.png" });
    await globalSearch.fill("");
    await page.waitForTimeout(300);
  }

  const taskCount = await page.locator(".task-card").count();
  const headerText = await page.locator(".topbar").innerText();
  const statusText = await page.locator(".statusbar").innerText();

  await page.locator(".rail-toggle").first().click();
  await page.waitForTimeout(250);
  await page.screenshot({ path: "screenshots/ui-rail-collapsed.png" });
  await page.locator(".rail-toggle").first().click();
  await page.waitForTimeout(200);

  await page.locator('.rail-add[aria-label="新建关注任务"]').click();
  await page.waitForSelector(".monitors-modal");
  await page.waitForTimeout(350);
  await page.screenshot({ path: "screenshots/ui-monitors.png" });

  const historyButton = page.locator(".intent-history .text-btn").last();
  if ((await historyButton.count()) > 0) {
    await historyButton.click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: "screenshots/ui-monitor-history.png" });
    const diffToggle = page.locator(".intent-diff-toggle").first();
    if ((await diffToggle.count()) > 0) {
      await diffToggle.click();
      await page.waitForTimeout(300);
      await page.screenshot({ path: "screenshots/ui-monitor-diff.png" });
    }
    await historyButton.click();
    await page.waitForTimeout(200);
  }

  const templateGrid = page.locator(".template-grid");
  if ((await templateGrid.count()) > 0) {
    await templateGrid.scrollIntoViewIfNeeded();
    await page.waitForTimeout(350);
    await page.screenshot({ path: "screenshots/ui-templates.png" });
    await page.locator(".monitor-list").scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
  }
  const importCard = page.locator(".import-card");
  if ((await importCard.count()) > 0) {
    await importCard.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.screenshot({ path: "screenshots/ui-import.png" });
    await page.locator(".monitor-list").scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
  }

  const sourceRows = await page.locator(".source-row").count();
  const sourceAddSummaries = page.locator(".source-add summary");
  await sourceAddSummaries.nth(0).click();
  await page.waitForTimeout(200);
  await page.screenshot({ path: "screenshots/ui-source-add.png" });
  await sourceAddSummaries.nth(1).click();
  await page.waitForTimeout(200);
  await page.screenshot({ path: "screenshots/ui-calendar.png" });
  await sourceAddSummaries.nth(1).click();
  await sourceAddSummaries.nth(2).click();
  await page.locator(".webhook-platform").scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  await page.screenshot({ path: "screenshots/ui-webhook.png" });
  const webhookPlatforms = await page
    .locator(".webhook-platform option")
    .evaluateAll((options) => options.map((option) => option.value));

  // Regression guard for P0-1: creating a platform webhook (Feishu) must show
  // its callback URL. The webhook list used to filter on `type === "webhook"`,
  // so Feishu/Slack/WeCom/Email sources were created but never displayed.
  let webhookUrlVisible = false;
  const webhookDetails = page.locator(".source-add").nth(2);
  await page.locator(".webhook-platform").selectOption("feishu");
  await webhookDetails.locator(".form-row input").first().fill("ui-smoke 飞书入口");
  await webhookDetails.locator(".form-row button.primary-btn").click();
  await page.waitForTimeout(900);
  const feishuRow = page.locator(".webhook-row", { hasText: "ui-smoke 飞书入口" });
  if ((await feishuRow.count()) === 0 && !(await page.locator(".webhook-platform").isVisible())) {
    // A bootstrap refresh can re-render (and collapse) the <details> element.
    await sourceAddSummaries.nth(2).click();
    await page.waitForTimeout(300);
  }
  if ((await feishuRow.count()) > 0) {
    const url = (await feishuRow.first().locator(".webhook-url").textContent()) ?? "";
    webhookUrlVisible = url.includes("/api/hooks/");
    await feishuRow.first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: "screenshots/ui-webhook-feishu-url.png" });
  }
  if (!webhookUrlVisible) {
    console.error("ui-smoke: platform webhook (Feishu) callback URL is not visible after creation");
  }

  await sourceAddSummaries.nth(0).click();
  await sourceAddSummaries.nth(2).click();

  const monitorConfigCount = await page.locator(".monitor-list .monitor-config").count();
  let configEditorTested = false;
  let configError = "";
  const editButtons = page.locator(".monitor-card .monitor-actions .text-btn").first();
  if (monitorConfigCount >= 0 && (await page.locator(".monitor-card").count()) > 0) {
    await editButtons.click();
    await page.waitForSelector(".monitor-editor");
    await page.waitForTimeout(300);
    await page.screenshot({ path: "screenshots/ui-monitor-edit.png" });
    await page.locator(".monitor-editor .secondary-btn").click();
    await page.waitForSelector(".monitor-editor", { state: "detached" });
    configEditorTested = true;
  }

  await page.locator(".modal-head .icon-btn").click();
  await page.waitForSelector(".monitors-modal", { state: "detached" });

  await page.locator(".rail-foot .rail-item", { hasText: "今日摘要" }).click();
  await page.waitForSelector(".digest-modal");
  await page.waitForTimeout(700);
  const prevDay = page.locator(".digest-day-nav button", { hasText: "前一天" });
  if ((await prevDay.count()) > 0) {
    await prevDay.first().click();
    await page.waitForTimeout(600);
  }
  await page.screenshot({ path: "screenshots/ui-digest.png" });
  const weeklyTab = page.locator(".digest-modes .filter-chip", { hasText: "周报" });
  if ((await weeklyTab.count()) > 0) {
    await weeklyTab.first().click();
    await page.waitForTimeout(700);
    const latestWeek = page.locator(".digest-day-nav .text-btn", { hasText: "最近" });
    if ((await latestWeek.count()) > 0) {
      await latestWeek.first().click();
      await page.waitForTimeout(600);
    }
    await page.screenshot({ path: "screenshots/ui-weekly.png" });
  }
  await page.locator(".digest-modal .modal-foot .primary-btn").click();
  await page.waitForTimeout(300);

  await page.locator(".rail-foot .rail-item", { hasText: "运行台" }).click();
  await page.waitForSelector(".ops-embedded");
  await page.waitForTimeout(400);
  await page.screenshot({ path: "screenshots/ui-ops.png" });
  await page.getByRole("tab", { name: /待审批/ }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: "screenshots/ui-ops-approvals.png" });
  await page.getByRole("tab", { name: "来源" }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: "screenshots/ui-source-health.png" });
  await page.locator(".ops-embedded .modal-head .icon-btn").click();
  await page.waitForSelector(".ops-embedded", { state: "detached" });

  // Plugin manager: every capability is a hot-pluggable plugin. The catalog
  // must render for a real account (this is the "插件" button in the rail).
  await page.locator(".rail-foot .rail-item", { hasText: "插件" }).click();
  await page.waitForSelector(".plugins-view", { timeout: 10_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: "screenshots/ui-plugins.png", fullPage: true });
  const pluginCards = await page.locator(".plugins-view .plugin-card").count();
  const pluginSections = await page.locator(".plugins-view .plugin-group").count();
  if (pluginCards < 5) console.error(`ui-smoke: plugin catalog rendered only ${pluginCards} cards`);
  await page.locator(".evolution-view").count();

  // Self-evolution: the always-on RSI loop and its review queue.
  await page.locator(".rail-foot .rail-item", { hasText: "自进化" }).click();
  await page.waitForSelector(".evolution-view", { timeout: 10_000 });
  await page.waitForTimeout(700);
  await page.screenshot({ path: "screenshots/ui-evolution.png", fullPage: true });
  const evolutionProposals = await page.locator(".evolution-view .evo-card").count();

  await page.locator(".rail-item", { hasText: "收件箱" }).click();
  await page.waitForSelector(".inbox-body");
  const routedChip = page.locator(".inbox-chips .filter-chip", { hasText: "已分派" });
  if ((await routedChip.count()) > 0) {
    await routedChip.first().click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: "screenshots/ui-inbox-filter.png" });
    await page.locator(".inbox-chips .filter-chip", { hasText: "全部" }).click();
    await page.waitForTimeout(300);
  }
  // A brand-new instance has an empty inbox; the smoke run must still pass,
  // because "first run looks sane" is exactly what CI exercises.
  const firstCheck = page.locator(".inbox-row .inbox-check").first();
  if ((await firstCheck.count()) > 0) {
    await firstCheck.check();
    await page.waitForTimeout(250);
    await page.screenshot({ path: "screenshots/ui-inbox-bulk.png" });
    await firstCheck.uncheck();
    await page.locator(".inbox-open").first().click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: "screenshots/ui-inbox.png" });
  }

  await page.locator(".rail-item", { hasText: "全部结果" }).click();
  await page.waitForSelector(".results-view");
  await page.waitForTimeout(400);
  await page.screenshot({ path: "screenshots/ui-results.png" });
  const clusterToggle = page.locator(".results-view .thread-toolbar .ghost-btn", { hasText: "按主题合并" });
  if ((await clusterToggle.count()) > 0) {
    await clusterToggle.first().click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: "screenshots/ui-results-cluster.png" });
  }
  const star = page.locator(".results-view .bookmark-btn").first();
  if ((await star.count()) > 0) {
    const alreadyBookmarked = await star.first().evaluate((element) => element.classList.contains("on"));
    if (!alreadyBookmarked) {
      await star.click();
      await page.waitForTimeout(500);
    }
    const bookmarkedFilter = page.locator(".results-view .thread-toolbar .ghost-btn", { hasText: "只看收藏" });
    if ((await bookmarkedFilter.count()) > 0) {
      await bookmarkedFilter.first().click();
      await page.waitForTimeout(300);
      await page.screenshot({ path: "screenshots/ui-results-bookmarked.png" });
      await bookmarkedFilter.first().click();
    }
  }
  const askButton = page.locator(".results-view .ask-btn").first();
  if ((await askButton.count()) > 0) {
    await askButton.click();
    await page.waitForTimeout(3000);
    await page.screenshot({ path: "screenshots/ui-chat-result-link.png" });
  }

  // Saved is only reachable (and only meaningful) when something was bookmarked
  // by the step above; with an empty account the row does not exist.
  const savedEntry = page.locator(".rail-item", { hasText: "收藏" });
  if ((await savedEntry.count()) > 0) {
    await savedEntry.first().click();
    await page.waitForSelector(".saved-view");
    await page.waitForTimeout(400);
    await page.screenshot({ path: "screenshots/ui-saved.png" });
    const savedCluster = page.locator(".saved-view .thread-toolbar .ghost-btn", { hasText: "按主题合并" });
    if ((await savedCluster.count()) > 0) {
      await savedCluster.first().click();
      await page.waitForTimeout(400);
      await page.screenshot({ path: "screenshots/ui-saved-cluster.png" });
    }
  }

  // "对话" is a collapsible section header, not a nav row: open the newest
  // conversation instead, or fall back to the home composer.
  const firstChatRow = page.locator(".rail-chat-row .rail-chat").first();
  if ((await firstChatRow.count()) > 0) await firstChatRow.click();
  await page.waitForSelector(".chat-panel");

  let exportName = "";
  const monitorRow = page.locator(".rail-monitor").first();
  if ((await monitorRow.count()) > 0) {
    await monitorRow.click();
    await page.waitForSelector(".workspace-view .view-head");
    await page.waitForTimeout(300);
    await page.screenshot({ path: "screenshots/ui-monitor.png" });

    const exportButton = page.getByRole("button", { name: "导出 Markdown" }).first();
    if ((await exportButton.count()) > 0) {
      try {
        const [download] = await Promise.all([
          page.waitForEvent("download", { timeout: 5000 }),
          exportButton.click(),
        ]);
        exportName = download.suggestedFilename();
      } catch {
        // the button is wired through fetch + blob; a missing download event is not a failure
      }
    }

  const incidentMonitor = page.locator(".rail-monitor", { hasText: "事故" });
  if ((await incidentMonitor.count()) > 0) {
    await incidentMonitor.first().click();
    await page.waitForTimeout(400);
    const search = page.locator(".thread-search");
    if ((await search.count()) > 0) {
      await search.fill("checkout");
      await page.waitForTimeout(300);
      await page.screenshot({ path: "screenshots/ui-monitor-search.png" });
      await search.fill("");
      await page.waitForTimeout(200);
    }
    const relatedButton = page.locator(".thread-actions .text-btn").first();
    if ((await relatedButton.count()) > 0) {
      await relatedButton.click();
      await page.waitForTimeout(700);
      await page.screenshot({ path: "screenshots/ui-monitor-related.png" });
    }
    const unreadToggle = page.locator(".view-actions .ghost-btn", { hasText: "只看未读" });
    if ((await unreadToggle.count()) > 0) {
      await unreadToggle.first().click();
      await page.waitForTimeout(300);
      await page.screenshot({ path: "screenshots/ui-monitor-unread.png" });
      await unreadToggle.first().click();
    }
  }
  }

  await page.locator(".rail-foot .rail-item", { hasText: "设置" }).click();
  await page.waitForSelector(".settings-embedded");
  await page.waitForTimeout(250);
  const probeSettings = await page.locator(".settings-embedded").getByText("画像询问").count();
  await page.screenshot({ path: "screenshots/ui-settings.png" });
  await page.locator(".settings-embedded .modal-head .icon-btn").click();
  await page.waitForSelector(".settings-embedded", { state: "detached" });

  const demoMode = (await page.locator(".banner.demo").count()) > 0;
  const runChat = demoMode && process.env.UI_SKIP_CHAT !== "1";
  let chatReply = "";
  let thinkingBlocks = 0;
  let toolCalls = 0;
  let toolDone = 0;
  let runningToolCalls = 0;
  if (runChat) {
    await page.locator(".composer textarea").fill(process.env.UI_CHAT_MESSAGE || "帮我监控 arXiv 的 agent 论文");
    await page.locator(".send-btn").click();
    const running = await page
      .waitForSelector(".message-agent .tool-call-running", { timeout: 6000 })
      .catch(() => null);
    if (running) {
      runningToolCalls = await page.locator(".message-agent .tool-call-running").count();
      await page.screenshot({ path: "screenshots/ui-chat-tool-running.png" });
    }
    await page.waitForSelector(".composer.is-busy", { state: "detached", timeout: 15000 });
    await page.waitForTimeout(500);
    chatReply = await page.locator(".message-agent").last().innerText();
    thinkingBlocks = await page.locator(".message-agent .thinking-block").count();
    toolCalls = await page.locator(".message-agent .tool-call").count();
    toolDone = await page.locator(".message-agent .tool-call-done").count();
    await page.screenshot({ path: "screenshots/ui-chat-after.png" });
  }

  const result = {
    ok: consoleErrors.length === 0 && webhookUrlVisible && pluginCards >= 5 && probeSettings > 0,
    taskCount,
    monitorConfigCount,
    sourceRows,
    webhookPlatforms,
    webhookUrlVisible,
    pluginCards,
    pluginSections,
    evolutionProposals,
    probeSettings,
    configEditorTested,
    configError,
    exportName,
    demoMode,
    chatTested: runChat,
    thinkingBlocks,
    toolCalls,
    toolDone,
    runningToolCalls,
    header: headerText.replace(/\n/g, " | "),
    status: statusText.replace(/\n/g, " | "),
    chatReply: chatReply.slice(0, 160),
    consoleErrors,
  };
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
} finally {
  await browser.close();
}
