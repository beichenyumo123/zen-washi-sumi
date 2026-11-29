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
  const ATTR_ANCHOR = "data-zenwashi-center-anchor";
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

  function getTopNavbarTarget() {
    if (root.getAttribute("zen-single-toolbar") === "true" || !bar) {
      return null;
    }
    const wrapper = doc.getElementById("zen-appcontent-navbar-wrapper");
    if (!wrapper || !wrapper.contains(bar)) {
      return null;
    }
    if (root.hasAttribute("data-blended-sidebar-column")) {
      const inner = doc.getElementById("zen-appcontent-navbar-container");
      if (inner && inner.contains(bar)) {
        return inner;
      }
    }
    return wrapper;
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

    if (!isBarInteractive()) {
      let anchor = "";
      let centerWidth = "";
      const navTarget = getTopNavbarTarget();
      if (navTarget) {
        const navRect = navTarget.getBoundingClientRect();
        const boxRect = inputBox.getBoundingClientRect();
        if (navRect.width > 0 && boxRect.width > 0) {
          const navMid = navRect.left + navRect.width / 2;
          const boxMid = boxRect.left + boxRect.width / 2;
          const delta = navMid - boxMid;
          const minUsable = Math.min(boxRect.width, 180);
          if (delta < -0.5) {
            anchor = "left";
            centerWidth = `${Math.max(minUsable, 2 * (navMid - boxRect.left)).toFixed(2)}px`;
          } else if (delta > 0.5) {
            anchor = "right";
            centerWidth = `${Math.max(minUsable, 2 * (boxRect.right - navMid)).toFixed(2)}px`;
          }
        }
      }
      if (anchor) {
        if (bar.getAttribute(ATTR_ANCHOR) !== anchor) {
          bar.setAttribute(ATTR_ANCHOR, anchor);
        }
        setCssVarIfChanged(boxStyle, "--zw-urlbar-center-width", centerWidth);
      } else {
        bar.removeAttribute(ATTR_ANCHOR);
        boxStyle.removeProperty("--zw-urlbar-center-width");
      }
    }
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

  function onInputBoxMouseDown(event) {
    if (!isEnabled() || !inputEl || isBarInteractive()) {
      return;
    }
    if (event.button === 0 && event.target === inputBox) {
      inputEl.focus();
    }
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
      scheduleMetricsSync();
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
    inputBox.addEventListener("mousedown", onInputBoxMouseDown);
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
      attributeFilter: [
        "customizing",
        "zen-single-toolbar",
        "zen-compact-mode",
        "zen-sidebar-expanded",
        "data-blended-sidebar-column",
      ],
    });

    win.addEventListener("resize", scheduleMetricsSync);

    if (typeof win.ResizeObserver === "function") {
      boxResizeObserver = new win.ResizeObserver(() => {
        if (metricsRafId) {
          win.cancelAnimationFrame(metricsRafId);
          metricsRafId = 0;
        }
        syncMetricsNow();
      });
      boxResizeObserver.observe(inputBox);
      boxResizeObserver.observe(inputEl);
      const navWrapper = doc.getElementById("zen-appcontent-navbar-wrapper");
      if (navWrapper) {
        boxResizeObserver.observe(navWrapper);
      }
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
      inputBox.removeEventListener("mousedown", onInputBoxMouseDown);
      for (const prop of [
        "--zw-urlbar-font-family",
        "--zw-urlbar-font-size",
        "--zw-urlbar-font-weight",
        "--zw-urlbar-letter-spacing",
        "--zw-urlbar-center-width",
      ]) {
        inputBox.style.removeProperty(prop);
      }
    }
    if (bar) {
      bar.removeEventListener("focusin", onFocusIn);
      bar.removeEventListener("focusout", onFocusOut);
      bar.removeAttribute(ATTR_READY);
      bar.removeAttribute(ATTR_SHOWING);
      bar.removeAttribute(ATTR_ANCHOR);
    }
    win.removeEventListener("blur", onWindowBlur);
    win.removeEventListener("resize", scheduleMetricsSync);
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
