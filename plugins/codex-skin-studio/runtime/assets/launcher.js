(() => {
  const version = "__LAUNCHER_VERSION__";
  if (window.__codexSkinStudioManagerLauncher?.version === version) {
    window.__codexSkinStudioManagerLauncher.ensure();
    return true;
  }

  window.__codexSkinStudioManagerLauncher?.dispose?.();

  const managerUrl = "__MANAGER_URL__";
  let button = null;
  let timer = null;
  let resizeHandler = null;
  let opening = false;

  const sleep = (milliseconds) => new Promise((resolve) => window.setTimeout(resolve, milliseconds));
  const isVisible = (element) => Boolean(element && element.getClientRects().length > 0);

  function findLabeledButton(labels) {
    return [...document.querySelectorAll("button[aria-label],button[title]")].find((element) => {
      const label = (element.getAttribute("aria-label") || element.getAttribute("title") || "").trim();
      return labels.includes(label) && isVisible(element);
    });
  }

  function findManagerTab() {
    return [...document.querySelectorAll('[role="tab"]')].find((element) => {
      const label = (element.getAttribute("aria-label") || element.innerText || "").trim();
      return label === "Codex Skin Studio 主题管理" || label.toLowerCase() === "codex skin studio";
    });
  }

  async function openManagerInNewTab() {
    const newTabButton =
      findLabeledButton(["New tab", "新标签页", "新建标签页"]) ||
      [...document.querySelectorAll("button")].find((element) => {
        const label = (element.getAttribute("aria-label") || element.getAttribute("title") || "").trim();
        return (label === "New tab" || label === "新标签页") && isVisible(element);
      });
    if (!newTabButton) return false;
    newTabButton.click();
    await sleep(260);
    const addressInput = [...document.querySelectorAll('input[role="combobox"]')].find((input) => {
      const label = `${input.getAttribute("aria-label") || ""} ${input.getAttribute("placeholder") || ""}`;
      return isVisible(input) && /url|search|地址|搜索/i.test(label);
    });
    if (!addressInput) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    addressInput.focus();
    if (setter) setter.call(addressInput, managerUrl);
    else addressInput.value = managerUrl;
    addressInput.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText", data: managerUrl })
    );
    await sleep(90);
    addressInput.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
      })
    );
    return true;
  }

  async function openManager() {
    if (opening) return;
    opening = true;
    try {
      let tab = findManagerTab();
      if (!tab) {
        const showTabs = findLabeledButton(["Show tabs", "显示标签页", "显示标签"]);
        if (showTabs) {
          showTabs.click();
          await sleep(160);
          tab = findManagerTab();
        }
      }
      if (tab) {
        tab.click();
        return;
      }
      const showTabs = findLabeledButton(["Show tabs", "显示标签页", "显示标签"]);
      if (showTabs) {
        showTabs.click();
        await sleep(140);
      }
      await openManagerInNewTab();
    } finally {
      opening = false;
    }
  }

  function findPluginsButton() {
    return [...document.querySelectorAll("button")].find((element) => {
      const label = (element.innerText || element.getAttribute("aria-label") || "").trim();
      return label === "Plugins" || label === "插件";
    });
  }

  function createButton(pluginsButton) {
    const element = pluginsButton.cloneNode(false);
    element.id = "codex-skin-studio-launcher";
    element.removeAttribute("data-sidebar-destination");
    element.removeAttribute("data-sidebar-cycle-item");
    element.removeAttribute("data-state");
    element.removeAttribute("aria-current");
    element.removeAttribute("aria-controls");
    element.setAttribute("aria-label", "Codex Skin Studio 主题管理");
    element.setAttribute("title", "Codex Skin Studio 主题管理");
    element.style.position = "relative";
    element.innerHTML = `
      <div style="display:flex;align-items:center;gap:clamp(8px,var(--spacing-nav-row-content,8px),10px);min-width:0;flex:1;font-size:14px;line-height:20px">
        <span style="display:flex;width:20px;height:20px;flex:0 0 20px;align-items:center;justify-content:center">
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true" style="width:20px;height:20px;display:block">
            <path d="M10 2.2a7.8 7.8 0 1 0 0 15.6c1.45 0 2.45-1.02 2.45-2.25 0-.68-.27-1.22-.7-1.65a2.25 2.25 0 0 1 1.6-3.84h1.02A3.43 3.43 0 0 0 17.8 6.6C17.8 4.02 14.3 2.2 10 2.2Z" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round"/>
            <circle cx="6.35" cy="7.6" r="1.05" fill="currentColor"/>
            <circle cx="10" cy="5.85" r="1.05" fill="currentColor"/>
            <circle cx="13.55" cy="7.55" r="1.05" fill="currentColor"/>
          </svg>
        </span>
        <span style="min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">主题管理</span>
      </div>`;
    element.addEventListener(
      "click",
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        openManager();
      },
      true
    );
    return element;
  }

  function ensure() {
    try {
      if (button?.isConnected) return;
      const current = document.getElementById("codex-skin-studio-launcher");
      if (current?.isConnected) {
        button = current;
        return;
      }
      const pluginsButton = findPluginsButton();
      if (!pluginsButton?.parentElement || !document.body) return;
      button = createButton(pluginsButton);
      pluginsButton.parentElement.insertBefore(button, pluginsButton.nextSibling);
    } catch {}
  }

  function dispose() {
    if (timer) window.clearInterval(timer);
    if (resizeHandler) window.removeEventListener("resize", resizeHandler);
    button?.remove();
    button = null;
  }

  resizeHandler = ensure;
  window.addEventListener("resize", resizeHandler, { passive: true });
  timer = window.setInterval(ensure, 1000);

  window.__codexSkinStudioManagerLauncher = {
    version,
    ensure,
    open: openManager,
    dispose,
  };
  ensure();
  return true;
})();
