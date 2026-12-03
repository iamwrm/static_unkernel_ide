chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;
  const url = tab.url || "";
  const isVscodeWeb =
    url.startsWith("https://vscode.dev") ||
    url.startsWith("https://insiders.vscode.dev") ||
    url.startsWith("https://github.dev");

  if (isVscodeWeb) {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "UNKERNEL_TOGGLE_DOCK" });
      return;
    } catch {
      // Fall back to side panel if content script not ready
    }
  }

  if (chrome.sidePanel && tab.windowId) {
    await chrome.sidePanel.open({ windowId: tab.windowId });
  }
});
