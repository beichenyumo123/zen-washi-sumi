// ==UserScript==
// @name           Zen Washi Floating URL Bar Center & Smooth Height
// @description    让 Cmd+T / Cmd+L 悬浮地址栏水平居中于内容区、顶部锚定防跳动，并在候选项增减时平滑过渡高度
// @version        0.2.0
// @include        chrome://browser/content/browser.xhtml
// ==/UserScript==

/* =============================================================================
 * 职责
 * =============================================================================
 * 1. 内容区水平居中 + 顶部锚定（28% 处）：
 *    纯 CSS 拿不到跨顶层的侧栏宽度，且用 translate(-50%, -50%) 垂直居中会导致
 *    打字时候选项数量变化、输入框跟着上下跳动。改为按内容区上沿 28% 锚定顶边
 *    （Raycast / Spotlight 风格），输入框纹丝不动，只有结果区向下伸缩。
 * 2. 高度变化平滑过渡（WAAPI）：
 *    监听 #urlbar-results 变化，仅对 .urlbarView 做 210ms 高度过渡与 overflow: hidden，
 *    外层 #urlbar 与 .urlbar-background 的漫射投影随高度自然同步、绝不被裁切。
 * 3. 初次展开标记（zenwashi-urlbar-opening）：
 *    只在面板刚打开的 380ms 内触发候选项阶梯入场动画，后续打字刷新不再重播闪烁。
 * ============================================================================= */

(() => {
  "use strict";

  const win = window;
  if (win.__zenwashiFloatCenter) {
    return;
  }
  win.__zenwashiFloatCenter = true;

  const PREF = "zenwashi.urlbar.float-centered";
  const PREF_SMOOTH_HEIGHT = "zenwashi.urlbar.smooth-height";
  const ATTR_POS = "zenwashi-float-positioned";
  const ATTR_OPENING = "zenwashi-urlbar-opening";
  const ATTR_OPEN = "zenwashi-urlbar-open";
  const ATTR_FLOATING_OPEN = "zenwashi-urlbar-floating-open";

  const doc = win.document;
  const root = doc.documentElement;

  let reducedMotionMedia = null;
  let reducedMotionMatched = false;
  try {
    reducedMotionMedia = win.matchMedia?.("(prefers-reduced-motion: reduce)") || null;
    reducedMotionMatched = reducedMotionMedia?.matches === true;
    reducedMotionMedia?.addEventListener?.("change", e => {
      reducedMotionMatched = e.matches === true;
    });
  } catch {}

  const reducedMotion = () => win.gReduceMotion === true || reducedMotionMatched;

  let enabledCached = true;
  let smoothHeightCached = false;
  function refreshEnabledPref() {
    try {
      enabledCached = Services.prefs.getBoolPref(PREF);
    } catch {
      enabledCached = true;
    }
    try {
      smoothHeightCached = Services.prefs.getBoolPref(PREF_SMOOTH_HEIGHT);
    } catch {
      smoothHeightCached = false;
    }
  }
  refreshEnabledPref();

  function enabled() {
    return enabledCached;
  }

  function smoothHeightEnabled() {
    return smoothHeightCached;
  }

  function urlbar() {
    return doc.getElementById("urlbar");
  }

  function urlbarView() {
    return urlbar()?.querySelector(".urlbarView") || null;
  }

  function urlbarResults() {
    return doc.getElementById("urlbar-results");
  }

  let wasOpen = false;
  let resultsObserved = false;
  let openingTimer = null;
  let heightAnim = null;
  let lastViewHeight = 0;
  let lastFloatX = "";
  let lastFloatY = "";
  let rafId = 0;

  function clearHeightAnim() {
    if (rafId) {
      win.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (heightAnim) {
      heightAnim.cancel();
      heightAnim = null;
    }
    const view = urlbarView();
    if (view) {
      view.style.overflow = "";
    }
  }

  function clearOpeningFlag() {
    if (openingTimer) {
      win.clearTimeout(openingTimer);
      openingTimer = null;
    }
    root.removeAttribute(ATTR_OPENING);
  }

  function animateViewHeight() {
    rafId = 0;
    const bar = urlbar();
    const view = urlbarView();
    if (!bar || !view || !bar.hasAttribute("open")) {
      lastViewHeight = 0;
      return;
    }

    // 读取当前视觉高度（若动画正在跑，从当前帧无缝衔接）
    const currentH = heightAnim
      ? view.getBoundingClientRect().height
      : lastViewHeight;

    if (heightAnim) {
      heightAnim.cancel();
      heightAnim = null;
    }
    if (view.style.overflow) {
      view.style.overflow = "";
    }

    const targetH = view.getBoundingClientRect().height;
    lastViewHeight = targetH;

    // 首次打开或变化微小时不做高度插值，避免从 0 弹跳
    if (
      reducedMotion() ||
      currentH <= 0 ||
      targetH <= 0 ||
      Math.abs(targetH - currentH) < 2
    ) {
      return;
    }

    view.style.overflow = "hidden";
    heightAnim = view.animate(
      [{ height: `${currentH}px` }, { height: `${targetH}px` }],
      {
        duration: 210,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      }
    );

    const cleanup = () => {
      view.style.overflow = "";
      heightAnim = null;
      if (bar.hasAttribute("open")) {
        lastViewHeight = view.getBoundingClientRect().height;
      }
    };
    heightAnim.onfinish = cleanup;
    heightAnim.oncancel = () => {
      view.style.overflow = "";
      heightAnim = null;
    };
  }

  function scheduleHeightCheck() {
    if (!smoothHeightEnabled()) {
      return;
    }
    const bar = urlbar();
    if (!bar || !bar.hasAttribute("open")) {
      return;
    }
    if (rafId) {
      return;
    }
    rafId = win.requestAnimationFrame(animateViewHeight);
  }

  function syncResultsObserver(active) {
    const shouldObserve = active && smoothHeightEnabled();
    if (shouldObserve && !resultsObserved) {
      const results = urlbarResults();
      if (results) {
        resultsObserver.observe(results, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["hidden", "type", "style"],
        });
        resultsObserved = true;
      }
    } else if (!shouldObserve && resultsObserved) {
      resultsObserver.disconnect();
      resultsObserved = false;
    }
  }

  function clearFloatState() {
    if (root.hasAttribute(ATTR_POS)) {
      root.removeAttribute(ATTR_POS);
    }
    if (lastFloatX) {
      lastFloatX = "";
      root.style.removeProperty("--zenwashi-float-x");
    }
    if (lastFloatY) {
      lastFloatY = "";
      root.style.removeProperty("--zenwashi-float-y");
    }
  }

  function place() {
    const bar = urlbar();
    if (!bar) {
      return;
    }

    const isOpen = bar.hasAttribute("open");
    const isFloating = isOpen && bar.hasAttribute("zen-floating-urlbar");

    // 用 :root 属性替代 CSS 中的 :root:has(#urlbar[open]) 全局回溯匹配，降低 Stylo 样式失效开销
    if (isOpen) {
      if (root.getAttribute(ATTR_OPEN) !== "true") root.setAttribute(ATTR_OPEN, "true");
    } else if (root.hasAttribute(ATTR_OPEN)) {
      root.removeAttribute(ATTR_OPEN);
    }
    if (isFloating) {
      if (root.getAttribute(ATTR_FLOATING_OPEN) !== "true") root.setAttribute(ATTR_FLOATING_OPEN, "true");
    } else if (root.hasAttribute(ATTR_FLOATING_OPEN)) {
      root.removeAttribute(ATTR_FLOATING_OPEN);
    }

    if (isOpen && !wasOpen) {
      wasOpen = true;
      clearHeightAnim();
      lastViewHeight = 0;
      clearOpeningFlag();
      root.setAttribute(ATTR_OPENING, "true");
      openingTimer = win.setTimeout(() => {
        openingTimer = null;
        if (root.hasAttribute(ATTR_OPENING)) {
          root.removeAttribute(ATTR_OPENING);
        }
      }, 500);
      syncResultsObserver(true);
      if (smoothHeightEnabled()) {
        // 仅在开启高度平滑过渡时记录首帧高度作为过渡起点
        rafId = win.requestAnimationFrame(() => {
          rafId = 0;
          const view = urlbarView();
          lastViewHeight = view ? view.getBoundingClientRect().height : 0;
        });
      }
    } else if (!isOpen && wasOpen) {
      wasOpen = false;
      lastViewHeight = 0;
      syncResultsObserver(false);
      clearHeightAnim();
      clearOpeningFlag();
    }

    if (!isFloating || !enabled()) {
      clearFloatState();
      return;
    }

    const browser = win.gBrowser?.selectedBrowser;
    if (!browser) {
      clearFloatState();
      return;
    }

    const rect = browser.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      clearFloatState();
      return;
    }

    // 水平居中于内容区，顶边锚定在内容区约 28% 处（输入框高度稳定不跳动）
    const anchorTop = Math.round(rect.top + Math.min(Math.max(rect.height * 0.28, 120), 280));
    const nextX = `${rect.left + rect.width / 2}px`;
    const nextY = `${anchorTop}px`;
    if (nextX !== lastFloatX) {
      lastFloatX = nextX;
      root.style.setProperty("--zenwashi-float-x", nextX);
    }
    if (nextY !== lastFloatY) {
      lastFloatY = nextY;
      root.style.setProperty("--zenwashi-float-y", nextY);
    }
    if (root.getAttribute(ATTR_POS) !== "true") {
      root.setAttribute(ATTR_POS, "true");
    }
  }

  const barObserver = new MutationObserver(place);
  const resultsObserver = new MutationObserver(scheduleHeightCheck);
  const prefObserver = {
    observe() {
      refreshEnabledPref();
      if (!smoothHeightEnabled()) {
        syncResultsObserver(false);
        clearHeightAnim();
      } else if (wasOpen) {
        syncResultsObserver(true);
      }
      place();
    },
  };

  const onResize = () => {
    if (wasOpen || root.hasAttribute(ATTR_POS)) {
      place();
    }
  };
  const onTabSelect = () => {
    if (root.hasAttribute(ATTR_POS)) {
      place();
    }
  };

  const attach = () => {
    const bar = urlbar();
    if (!bar) {
      return false;
    }
    barObserver.observe(bar, {
      attributes: true,
      attributeFilter: ["open", "zen-floating-urlbar", "breakout-extend"],
    });
    if (bar.hasAttribute("open")) {
      place();
    }
    return true;
  };

  if (!attach()) {
    win.addEventListener("load", attach, { once: true });
  }

  try {
    Services.prefs.addObserver(PREF, prefObserver);
    Services.prefs.addObserver(PREF_SMOOTH_HEIGHT, prefObserver);
  } catch {}

  win.addEventListener("resize", onResize);
  win.addEventListener("TabSelect", onTabSelect);
  win.addEventListener("unload", () => {
    barObserver.disconnect();
    resultsObserver.disconnect();
    clearHeightAnim();
    clearOpeningFlag();
    clearFloatState();
    root.removeAttribute(ATTR_OPEN);
    root.removeAttribute(ATTR_FLOATING_OPEN);
    win.removeEventListener("resize", onResize);
    win.removeEventListener("TabSelect", onTabSelect);
    try {
      Services.prefs.removeObserver(PREF, prefObserver);
      Services.prefs.removeObserver(PREF_SMOOTH_HEIGHT, prefObserver);
    } catch {}
    delete win.__zenwashiFloatCenter;
  }, { once: true });
})();
