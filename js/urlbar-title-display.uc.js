// ==UserScript==
// @name           Zen Washi URL Bar Page Title Display
// @description    地址栏平时显示当前网页/文件标题，仅鼠标悬停在文字框区域（.urlbar-input-box）400ms 后平滑显示地址，离开 800ms 后切回标题
// @version        0.1.0
// @include        chrome://browser/content/browser.xhtml
// ==/UserScript==

(() => {
  "use strict";

  const win = window;
  if (win.__zenwashiUrlbarTitleDisplay) {
    return;
  }
  win.__zenwashiUrlbarTitleDisplay = true;

  const PREF_ENABLED = "zenwashi.urlbar.title-display";
  const PREF_HOVER_DELAY = "zenwashi.urlbar.title-hover-delay";
  const PREF_LEAVE_DELAY = "zenwashi.urlbar.title-leave-delay";

  const DEFAULT_HOVER_DELAY_MS = 400;
  const DEFAULT_LEAVE_DELAY_MS = 800;
  const INSTALL_TRIES = 100;

  const ATTR_READY = "data-zenwashi-title-ready";
  const ATTR_SHOWING = "data-zenwashi-title-showing";
  const OVERLAY_CLASS = "zenwashi-urlbar-title";
  const TEXT_CLASS = "zenwashi-urlbar-title-text";
  const HTML_NS = "http://www.w3.org/1999/xhtml";

  const INITIAL_BLANK_URLS = new Set([
    "about:blank",
    "about:newtab",
    "about:home",
    "about:zen-empty",
  ]);

  const doc = win.document;
  const root = doc.documentElement;

  let installed = false;
  let bar = null;
  let inputBox = null;
  let inputEl = null;
  let overlayEl = null;
  let textEl = null;

  let pointerInside = false;
  let urlRevealed = false;
  let hoverTimer = 0;
  let leaveTimer = 0;
  let metricsRafId = 0;
  let syncMicrotaskPending = false;
  let lastTitle = "";

  let barObserver = null;
  let rootObserver = null;
  let boxResizeObserver = null;
  let progressListener = null;

  function clampDelay(value, fallback) {
    return Number.isFinite(value) ? Math.max(0, Math.min(5000, value)) : fallback;
  }

  function isEnabled() {
    try {
      return Services.prefs.getBoolPref(PREF_ENABLED, true);
    } catch {
      return true;
    }
  }

  function getHoverDelay() {
    try {
      return clampDelay(
        Services.prefs.getIntPref(PREF_HOVER_DELAY, DEFAULT_HOVER_DELAY_MS),
        DEFAULT_HOVER_DELAY_MS
      );
    } catch {
      return DEFAULT_HOVER_DELAY_MS;
    }
  }

  function getLeaveDelay() {
    try {
      return clampDelay(
        Services.prefs.getIntPref(PREF_LEAVE_DELAY, DEFAULT_LEAVE_DELAY_MS),
        DEFAULT_LEAVE_DELAY_MS
      );
    } catch {
      return DEFAULT_LEAVE_DELAY_MS;
    }
  }

  function clearHoverTimer() {
    if (hoverTimer) {
      win.clearTimeout(hoverTimer);
      hoverTimer = 0;
    }
  }

  function clearLeaveTimer() {
    if (leaveTimer) {
      win.clearTimeout(leaveTimer);
      leaveTimer = 0;
    }
  }

  function clearTimers() {
    clearHoverTimer();
    clearLeaveTimer();
  }

  function setCssVarIfChanged(style, name, value) {
    if (style.getPropertyValue(name) !== value) {
      style.setProperty(name, value);
    }
  }

  function setAttrState(el, name, enabled) {
    if (enabled) {
      if (el.getAttribute(name) !== "true") {
        el.setAttribute(name, "true");
      }
    } else if (el.hasAttribute(name)) {
      el.removeAttribute(name);
    }
  }

  function isBarInteractive() {
    if (!bar) {
      return true;
    }
    return (
      root.hasAttribute("customizing") ||
      bar.hasAttribute("focused") ||
      bar.hasAttribute("open") ||
      bar.hasAttribute("breakout-extend") ||
      bar.hasAttribute("zen-floating-urlbar") ||
      bar.matches(":focus-within")
    );
  }

  function isBlankSpec(spec) {
    if (!spec || INITIAL_BLANK_URLS.has(spec)) {
      return true;
    }
    try {
      if (typeof win.isBlankPageURL === "function" && win.isBlankPageURL(spec)) {
        return true;
      }
    } catch {}
    return false;
  }

  function resolvePageTitle() {
    if (!isEnabled() || !bar || !inputEl || root.hasAttribute("customizing")) {
      return "";
    }
    if (bar.getAttribute("pageproxystate") !== "valid") {
      return "";
    }
    if (!inputEl.value || !inputEl.value.trim()) {
      return "";
    }
    const tab = win.gBrowser?.selectedTab;
    const browser = tab?.linkedBrowser;
    if (!tab || !browser || tab.hasAttribute("zen-empty-tab")) {
      return "";
    }
    const spec = browser.currentURI?.spec || "";
    if (isBlankSpec(spec)) {
      return "";
    }
    return (tab.label || browser.contentTitle || "").trim();
  }

  function syncMetricsNow() {
    metricsRafId = 0;
    if (!inputBox || !inputEl || !inputBox.isConnected || !inputEl.isConnected) {
      return;
    }
    const cs = win.getComputedStyle(inputEl);
    const boxStyle = inputBox.style;
    setCssVarIfChanged(boxStyle, "--zw-urlbar-font-family", cs.fontFamily);
    setCssVarIfChanged(boxStyle, "--zw-urlbar-font-size", cs.fontSize);
    setCssVarIfChanged(boxStyle, "--zw-urlbar-font-weight", cs.fontWeight);
    setCssVarIfChanged(boxStyle, "--zw-urlbar-letter-spacing", cs.letterSpacing);
  }

  function scheduleMetricsSync() {
    if (metricsRafId) {
      return;
    }
    metricsRafId = win.requestAnimationFrame(syncMetricsNow);
  }

  function ensureOverlay() {
    if (!inputBox || !inputBox.isConnected) {
      return false;
    }
    if (!overlayEl || overlayEl.parentNode !== inputBox) {
      overlayEl = inputBox.querySelector(`.${OVERLAY_CLASS}`);
      if (!overlayEl) {
        overlayEl = doc.createElementNS(HTML_NS, "div");
        overlayEl.className = OVERLAY_CLASS;
        overlayEl.setAttribute("aria-hidden", "true");
        textEl = doc.createElementNS(HTML_NS, "span");
        textEl.className = TEXT_CLASS;
        overlayEl.appendChild(textEl);
        inputBox.appendChild(overlayEl);
      } else {
        textEl = overlayEl.querySelector(`.${TEXT_CLASS}`) || overlayEl;
      }
      scheduleMetricsSync();
    }
    return Boolean(overlayEl && textEl);
  }

  function renderState() {
    if (!bar || !ensureOverlay()) {
      return;
    }

    const title = resolvePageTitle();
    const ready = Boolean(title);

    if (ready && lastTitle !== title) {
      textEl.textContent = title;
      lastTitle = title;
    } else if (!ready && lastTitle !== "") {
      textEl.textContent = "";
      lastTitle = "";
    }

    const interactive = isBarInteractive();
    if (interactive) {
      clearTimers();
    }

    const showTitle = ready && !interactive && !urlRevealed;
    setAttrState(bar, ATTR_READY, ready);
    setAttrState(bar, ATTR_SHOWING, showTitle);
  }

  function scheduleSync() {
    if (syncMicrotaskPending) {
      return;
    }
    syncMicrotaskPending = true;
    win.queueMicrotask(() => {
      syncMicrotaskPending = false;
      if (installed) {
        renderState();
      }
    });
  }

  function scheduleHoverReveal() {
    clearHoverTimer();
    const delay = getHoverDelay();
    if (delay === 0) {
      urlRevealed = true;
      renderState();
      return;
    }
    hoverTimer = win.setTimeout(() => {
      hoverTimer = 0;
      if (!installed || !inputBox) {
        return;
      }
      if (!pointerInside && !inputBox.matches(":hover")) {
        return;
      }
      pointerInside = true;
      urlRevealed = true;
      renderState();
    }, delay);
  }

  function scheduleLeaveRestore() {
    clearLeaveTimer();
    const delay = getLeaveDelay();
    if (delay === 0) {
      urlRevealed = false;
      renderState();
      return;
    }
    leaveTimer = win.setTimeout(() => {
      leaveTimer = 0;
      if (!installed || !inputBox) {
        return;
      }
      if (pointerInside || inputBox.matches(":hover") || isBarInteractive()) {
        return;
      }
      urlRevealed = false;
      renderState();
    }, delay);
  }

  function onPointerEnter() {
    if (!isEnabled()) {
      return;
    }
    pointerInside = true;
    clearLeaveTimer();
    if (isBarInteractive() || urlRevealed) {
      return;
    }
    scheduleHoverReveal();
  }

  function onPointerLeave() {
    pointerInside = false;
    clearHoverTimer();
    if (!isEnabled() || !urlRevealed || isBarInteractive()) {
      return;
    }
    scheduleLeaveRestore();
  }

  function onFocusIn() {
    clearTimers();
    renderState();
  }

  function onFocusOut() {
    win.queueMicrotask(() => {
      if (!installed || !bar || !inputBox) {
        return;
      }
      if (isBarInteractive()) {
        return;
      }
      pointerInside = inputBox.matches(":hover");
      urlRevealed = true;
      renderState();
      if (!pointerInside) {
        scheduleLeaveRestore();
      }
    });
  }

  function onWindowBlur() {
    if (!installed || !inputBox) {
      return;
    }
    if (!inputBox.matches(":hover")) {
      onPointerLeave();
    }
  }

  function onTabSelect() {
    if (!installed || !inputBox) {
      return;
    }
    pointerInside = inputBox.matches(":hover");
    if (!pointerInside && !isBarInteractive()) {
      clearTimers();
      urlRevealed = false;
    }
    renderState();
    scheduleSync();
    scheduleMetricsSync();
  }

  function onTabAttrModified(event) {
    if (!installed || event.target !== win.gBrowser?.selectedTab) {
      return;
    }
    const changed = event.detail?.changed;
    if (Array.isArray(changed) && !changed.includes("label")) {
      return;
    }
    renderState();
  }

  const prefObserver = {
    observe(_subject, _topic, data) {
      if (!installed) {
        return;
      }
      if (data === PREF_ENABLED) {
        if (!isEnabled()) {
          clearTimers();
          urlRevealed = false;
        }
        renderState();
      } else if (data?.startsWith("zenwashi.font.")) {
        scheduleMetricsSync();
      }
    },
  };

  function install() {
    if (installed) {
      return true;
    }
    const foundBar = doc.getElementById("urlbar");
    const foundBox = foundBar?.querySelector(".urlbar-input-box");
    const foundInput = foundBar?.querySelector("#urlbar-input");
    const tabContainer = win.gBrowser?.tabContainer;
    if (!foundBar || !foundBox || !foundInput || !tabContainer) {
      return false;
    }

    bar = foundBar;
    inputBox = foundBox;
    inputEl = foundInput;
    installed = true;

    ensureOverlay();
    pointerInside = inputBox.matches(":hover");

    inputBox.addEventListener("pointerenter", onPointerEnter);
    inputBox.addEventListener("pointerleave", onPointerLeave);
    bar.addEventListener("focusin", onFocusIn);
    bar.addEventListener("focusout", onFocusOut);
    win.addEventListener("blur", onWindowBlur);
    tabContainer.addEventListener("TabSelect", onTabSelect);
    tabContainer.addEventListener("TabAttrModified", onTabAttrModified);

    barObserver = new win.MutationObserver(() => {
      renderState();
      scheduleSync();
    });
    barObserver.observe(bar, {
      attributes: true,
      attributeFilter: [
        "focused",
        "open",
        "breakout-extend",
        "zen-floating-urlbar",
        "pageproxystate",
      ],
    });

    rootObserver = new win.MutationObserver(() => {
      renderState();
      scheduleMetricsSync();
    });
    rootObserver.observe(root, {
      attributes: true,
      attributeFilter: ["customizing", "zen-single-toolbar", "zen-compact-mode"],
    });

    if (typeof win.ResizeObserver === "function") {
      boxResizeObserver = new win.ResizeObserver(scheduleMetricsSync);
      boxResizeObserver.observe(inputBox);
      boxResizeObserver.observe(inputEl);
    }

    progressListener = {
      onLocationChange(browserArg, webProgress) {
        if (webProgress?.isTopLevel && browserArg === win.gBrowser?.selectedBrowser) {
          scheduleSync();
        }
      },
    };
    try {
      win.gBrowser.addTabsProgressListener(progressListener);
    } catch {}

    try {
      Services.prefs.addObserver("zenwashi.urlbar.", prefObserver);
      Services.prefs.addObserver("zenwashi.font.", prefObserver);
    } catch {}

    renderState();
    scheduleMetricsSync();
    return true;
  }

  function destroy() {
    clearTimers();
    if (metricsRafId) {
      win.cancelAnimationFrame(metricsRafId);
      metricsRafId = 0;
    }
    if (inputBox) {
      inputBox.removeEventListener("pointerenter", onPointerEnter);
      inputBox.removeEventListener("pointerleave", onPointerLeave);
      for (const prop of [
        "--zw-urlbar-font-family",
        "--zw-urlbar-font-size",
        "--zw-urlbar-font-weight",
        "--zw-urlbar-letter-spacing",
      ]) {
        inputBox.style.removeProperty(prop);
      }
    }
    if (bar) {
      bar.removeEventListener("focusin", onFocusIn);
      bar.removeEventListener("focusout", onFocusOut);
      bar.removeAttribute(ATTR_READY);
      bar.removeAttribute(ATTR_SHOWING);
    }
    win.removeEventListener("blur", onWindowBlur);
    win.gBrowser?.tabContainer?.removeEventListener("TabSelect", onTabSelect);
    win.gBrowser?.tabContainer?.removeEventListener("TabAttrModified", onTabAttrModified);
    if (progressListener) {
      try {
        win.gBrowser?.removeTabsProgressListener(progressListener);
      } catch {}
    }
    barObserver?.disconnect();
    rootObserver?.disconnect();
    boxResizeObserver?.disconnect();
    try {
      Services.prefs.removeObserver("zenwashi.urlbar.", prefObserver);
      Services.prefs.removeObserver("zenwashi.font.", prefObserver);
    } catch {}
    overlayEl?.remove();
    installed = false;
    delete win.__zenwashiUrlbarTitleDisplay;
  }

  if (!install()) {
    win.addEventListener("load", install, { once: true });
    let tries = 0;
    const pollTimer = win.setInterval(() => {
      if (install() || ++tries > INSTALL_TRIES) {
        win.clearInterval(pollTimer);
      }
    }, 100);
  }

  win.addEventListener("unload", destroy, { once: true });
})();
