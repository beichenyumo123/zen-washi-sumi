// ==UserScript==
// @name           Zen Washi PDF Reader Enhancements
// @description    为内置 PDF 阅读器（PDF.js）增加两项交互增强：1) 点击空白区域取消文本选中；2) 右侧垂直悬浮胶囊，悬停展开大纲目录、移出折叠、点击跳转
// @version        0.1.0
// @include        chrome://browser/content/browser.xhtml
// ==/UserScript==

(() => {
  "use strict";

  const win = window;
  if (win.__zenwashiPdfEnhancements) {
    return;
  }
  win.__zenwashiPdfEnhancements = true;

  const PREF_DESELECT = "zenwashi.pdf.deselect-on-blank";
  const PREF_OUTLINE = "zenwashi.pdf.outline-capsule";
  const PREF_PAGE_RADIUS = "zenwashi.pdf.page-radius";
  const PREF_PILL_HEIGHT = "zenwashi.pdf.outline-pill-height";
  const PREF_PILL_TOP = "zenwashi.pdf.outline-pill-top";
  const PREF_FONT_FAMILY = "zenwashi.pdf.outline-font-family";
  const PREF_FONT_SIZE = "zenwashi.pdf.outline-font-size";
  const PREF_FONT_WEIGHT = "zenwashi.pdf.outline-font-weight";
  const DEFAULT_PAGE_RADIUS = "6px";
  const DEFAULT_PILL_HEIGHT = "58px";
  const DEFAULT_PILL_TOP = "50%";
  const DEFAULT_FONT_SIZE = "12.5px";
  const DEFAULT_FONT_WEIGHT = "400";
  const SHARED_KEY = "zenwashi:pdf-enhancements:prefs";
  const MSG_PREFS = "zenwashi:pdf-enhancements:prefs";
  const MSG_CLEANUP = "zenwashi:pdf-enhancements:cleanup";

  function readBoolPref(name, fallback = true) {
    try {
      return Services.prefs.getBoolPref(name, fallback);
    } catch {
      return fallback;
    }
  }

  function readRawPref(name, fallback = "") {
    try {
      return Services.prefs.getStringPref(name, fallback);
    } catch {
      try {
        return String(Services.prefs.getIntPref(name));
      } catch {
        return fallback;
      }
    }
  }

  function normalizePillHeight(raw) {
    const s = String(raw ?? "").trim().toLowerCase();
    if (!s) return DEFAULT_PILL_HEIGHT;
    const units = ["px", "vh", "rem", "em"];
    let unit = "px";
    let numStr = s;
    for (const u of units) {
      if (s.endsWith(u)) {
        unit = u;
        numStr = s.slice(0, -u.length).trim();
        break;
      }
    }
    const n = Number(numStr);
    if (!Number.isFinite(n) || numStr === "") return DEFAULT_PILL_HEIGHT;
    const clamped = unit === "px"
      ? Math.min(320, Math.max(24, n))
      : unit === "vh"
        ? Math.min(60, Math.max(4, n))
        : Math.min(20, Math.max(1.5, n));
    return `${clamped}${unit}`;
  }

  function normalizePillTop(raw) {
    const s = String(raw ?? "").trim().toLowerCase();
    if (!s) return DEFAULT_PILL_TOP;
    const units = ["%", "vh", "px"];
    let unit = "%";
    let numStr = s;
    for (const u of units) {
      if (s.endsWith(u)) {
        unit = u;
        numStr = s.slice(0, -u.length).trim();
        break;
      }
    }
    const n = Number(numStr);
    if (!Number.isFinite(n) || numStr === "") return DEFAULT_PILL_TOP;
    const clamped = unit === "px"
      ? Math.min(2400, Math.max(60, n))
      : Math.min(90, Math.max(10, n));
    return `${clamped}${unit}`;
  }

  function normalizeFontFamily(raw) {
    return String(raw ?? "").replace(/[;{}]/g, "").trim();
  }

  function normalizeFontSize(raw) {
    const s = String(raw ?? "").trim().toLowerCase();
    if (!s) return DEFAULT_FONT_SIZE;
    const units = ["px", "rem", "em"];
    let unit = "px";
    let numStr = s;
    for (const u of units) {
      if (s.endsWith(u)) {
        unit = u;
        numStr = s.slice(0, -u.length).trim();
        break;
      }
    }
    const n = Number(numStr);
    if (!Number.isFinite(n) || numStr === "") return DEFAULT_FONT_SIZE;
    const clamped = unit === "px"
      ? Math.min(22, Math.max(10, n))
      : Math.min(1.6, Math.max(0.65, n));
    return `${clamped}${unit}`;
  }

  function normalizeFontWeight(raw) {
    const n = parseInt(String(raw ?? "").trim(), 10);
    if (Number.isFinite(n) && n >= 100 && n <= 900) {
      return String(Math.round(n / 100) * 100);
    }
    return DEFAULT_FONT_WEIGHT;
  }

  function normalizePageRadius(raw) {
    const s = String(raw ?? "").trim().toLowerCase();
    if (!s) return DEFAULT_PAGE_RADIUS;
    const units = ["px", "rem", "em", "pt", "%"];
    let unit = "px";
    let numStr = s;
    for (const u of units) {
      if (s.endsWith(u)) {
        unit = u;
        numStr = s.slice(0, -u.length).trim();
        break;
      }
    }
    const n = Number(numStr);
    if (!Number.isFinite(n) || numStr === "") return DEFAULT_PAGE_RADIUS;
    return `${Math.max(0, n)}${unit}`;
  }

  function getPrefsSnapshot() {
    return {
      deselectOnBlank: readBoolPref(PREF_DESELECT, true),
      outlineCapsule: readBoolPref(PREF_OUTLINE, true),
      pageRadius: normalizePageRadius(readRawPref(PREF_PAGE_RADIUS, DEFAULT_PAGE_RADIUS)),
      pillHeight: normalizePillHeight(readRawPref(PREF_PILL_HEIGHT, DEFAULT_PILL_HEIGHT)),
      pillTop: normalizePillTop(readRawPref(PREF_PILL_TOP, DEFAULT_PILL_TOP)),
      fontFamily: normalizeFontFamily(readRawPref(PREF_FONT_FAMILY, "")),
      fontSize: normalizeFontSize(readRawPref(PREF_FONT_SIZE, DEFAULT_FONT_SIZE)),
      fontWeight: normalizeFontWeight(readRawPref(PREF_FONT_WEIGHT, DEFAULT_FONT_WEIGHT)),
    };
  }

  function buildFrameScriptSource() {
    return `
(function (cfmm) {
  "use strict";

  const SHARED_KEY = ${JSON.stringify(SHARED_KEY)};
  const MSG_PREFS = ${JSON.stringify(MSG_PREFS)};
  const MSG_CLEANUP = ${JSON.stringify(MSG_CLEANUP)};
  const PDF_LINK_SELECTOR = 'head > link[href^="resource://pdf.js"]';
  const OUTLINE_HOST_ID = "zenwashi-pdf-outline-host";
  const CLICK_MAX_DIST = 5;
  const OPEN_DELAY_MS = 90;
  const CLOSE_DELAY_MS = 260;

  // 遵循 Gecko jsloader.shareGlobal 约束：按 ContentFrameMessageManager 隔离状态，
  // 绝不将单标签页状态直接挂在 globalThis 上。
  const STATES = (globalThis.__zenwashiPdfEnhFrameStates ||= new WeakMap());
  const existing = STATES.get(cfmm);
  if (existing && typeof existing.destroy === "function") {
    try {
      existing.destroy();
    } catch {}
  }

  function readInitialPrefs() {
    try {
      const shared = Services.cpmm?.sharedData?.get(SHARED_KEY);
      if (shared && typeof shared === "object") {
        return {
          deselectOnBlank: shared.deselectOnBlank !== false,
          outlineCapsule: shared.outlineCapsule !== false,
          pageRadius: typeof shared.pageRadius === "string" && shared.pageRadius ? shared.pageRadius : "6px",
          pillHeight: typeof shared.pillHeight === "string" && shared.pillHeight ? shared.pillHeight : "58px",
          pillTop: typeof shared.pillTop === "string" && shared.pillTop ? shared.pillTop : "50%",
          fontFamily: typeof shared.fontFamily === "string" ? shared.fontFamily : "",
          fontSize: typeof shared.fontSize === "string" && shared.fontSize ? shared.fontSize : "12.5px",
          fontWeight: typeof shared.fontWeight === "string" && shared.fontWeight ? shared.fontWeight : "400",
        };
      }
    } catch {}
    return { deselectOnBlank: true, outlineCapsule: true, pageRadius: "6px", pillHeight: "58px", pillTop: "50%", fontFamily: "", fontSize: "12.5px", fontWeight: "400" };
  }

  let prefs = readInitialPrefs();
  let activeDoc = null;
  let activeDocCleanup = null;

  function isPdfDocument(doc) {
    try {
      return !!(doc && doc.querySelector && doc.querySelector(PDF_LINK_SELECTOR));
    } catch {
      return false;
    }
  }

  function teardownDocument() {
    if (typeof activeDocCleanup === "function") {
      try {
        activeDocCleanup();
      } catch {}
    }
    activeDocCleanup = null;
    activeDoc = null;
  }

  // -------------------------------------------------------------------------
  // 功能 1：点击空白区域取消文本选中
  // -------------------------------------------------------------------------
  function setupDeselectOnBlank(doc, view) {
    let downState = null;

    const UI_EXCLUDE_SELECTOR = [
      "#toolbarContainer",
      "#secondaryToolbar",
      "#viewsManager",
      "#findbar",
      "#sidebarContainer",
      "#editorParamsToolbar",
      "#" + OUTLINE_HOST_ID,
      ".doorHanger",
      ".doorHangerRight",
      ".dialog",
      "dialog",
      "button",
      "input",
      "textarea",
      "select",
      "a",
      '[role="button"]',
      '[role="dialog"]',
      '[role="menu"]',
    ].join(",");

    const INTERACTIVE_LAYER_SELECTOR = [
      ".annotationLayer section",
      ".annotationLayer a",
      ".annotationLayer input",
      ".annotationLayer textarea",
      ".annotationLayer select",
      ".annotationLayer button",
      ".annotationEditorLayer .annotationEditor",
      ".annotationEditorLayer .selectedEditor",
      ".xfaLayer input",
      ".xfaLayer textarea",
      ".xfaLayer select",
      ".xfaLayer button",
    ].join(",");

    function isBlankTarget(target) {
      if (!target || target.nodeType !== 1) {
        return false;
      }
      if (target.closest(UI_EXCLUDE_SELECTOR)) {
        return false;
      }
      if (target.closest(INTERACTIVE_LAYER_SELECTOR)) {
        return false;
      }
      // 命中 .textLayer 内的文字 span（非 endOfContent）时交由原生选择逻辑处理
      if (
        target.localName === "span" &&
        !target.classList.contains("endOfContent") &&
        target.closest(".textLayer")
      ) {
        return false;
      }
      if (
        target === doc.documentElement ||
        target === doc.body ||
        target.id === "outerContainer" ||
        target.id === "mainContainer" ||
        target.id === "viewerContainer" ||
        target.id === "viewer" ||
        target.classList.contains("page") ||
        target.classList.contains("canvasWrapper") ||
        target.classList.contains("textLayer") ||
        target.classList.contains("endOfContent") ||
        target.classList.contains("annotationLayer") ||
        target.classList.contains("annotationEditorLayer") ||
        target.localName === "canvas"
      ) {
        return true;
      }
      // 兜底：只要落在 #viewerContainer 内且未命中上面排除的交互/文本节点，视为页面空白
      return !!target.closest("#viewerContainer");
    }

    function onPointerDown(e) {
      if (!prefs.deselectOnBlank) {
        downState = null;
        return;
      }
      if (e.button !== 0 || e.isPrimary === false) {
        downState = null;
        return;
      }
      const sel = view.getSelection?.();
      downState = {
        x: e.clientX,
        y: e.clientY,
        hadSelection: !!(sel && !sel.isCollapsed),
      };
    }

    function onPointerUp(e) {
      const prev = downState;
      downState = null;
      if (!prefs.deselectOnBlank || !prev || !prev.hadSelection) {
        return;
      }
      if (e.button !== 0 || e.isPrimary === false) {
        return;
      }
      if (e.detail > 1) {
        return;
      }
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      if (dx * dx + dy * dy > CLICK_MAX_DIST * CLICK_MAX_DIST) {
        return;
      }
      if (!isBlankTarget(e.target)) {
        return;
      }
      const sel = view.getSelection?.();
      if (sel && !sel.isCollapsed) {
        try {
          sel.removeAllRanges();
        } catch {}
      }
    }

    function onPointerCancel() {
      downState = null;
    }

    doc.addEventListener("pointerdown", onPointerDown, true);
    doc.addEventListener("pointerup", onPointerUp, true);
    doc.addEventListener("pointercancel", onPointerCancel, true);

    return () => {
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("pointerup", onPointerUp, true);
      doc.removeEventListener("pointercancel", onPointerCancel, true);
    };
  }

  // -------------------------------------------------------------------------
  // 功能 2：右侧垂直悬浮胶囊 + 悬停展开 PDF 大纲
  // -------------------------------------------------------------------------
  function setupOutlineCapsule(doc, view) {
    let destroyed = false;
    let openTimer = 0;
    let closeTimer = 0;
    let pollTimer = 0;
    let isOpen = false;
    let hasOutline = false;
    let flatItems = [];
    let currentPage = 1;
    let boundEventBus = null;
    let onPageChanging = null;
    let onDocLoaded = null;
    let lastDocRef = null;
    let loadSeq = 0;

    // 清理可能残留的旧宿主
    const stale = doc.getElementById(OUTLINE_HOST_ID);
    if (stale) {
      stale.remove();
    }

    const host = doc.createElement("div");
    host.id = OUTLINE_HOST_ID;
    host.className = "zw-outline-host";
    host.setAttribute("data-empty", "true");
    host.setAttribute("aria-label", "PDF 大纲目录");

    const trigger = doc.createElement("div");
    trigger.className = "zw-outline-trigger";
    trigger.setAttribute("role", "button");
    trigger.setAttribute("tabindex", "-1");
    trigger.setAttribute("aria-label", "展开 PDF 大纲");
    trigger.setAttribute("title", "悬停展开目录");

    const pill = doc.createElement("span");
    pill.className = "zw-outline-pill";
    trigger.appendChild(pill);

    const panel = doc.createElement("aside");
    panel.className = "zw-outline-panel";
    panel.setAttribute("aria-hidden", "true");

    const header = doc.createElement("div");
    header.className = "zw-outline-header";

    const titleWrap = doc.createElement("div");
    titleWrap.className = "zw-outline-title-wrap";

    const titleEl = doc.createElement("span");
    titleEl.className = "zw-outline-title";
    titleEl.textContent = "目录";

    const countEl = doc.createElement("span");
    countEl.className = "zw-outline-count";
    titleWrap.append(titleEl, countEl);

    const toggleAllBtn = doc.createElement("button");
    toggleAllBtn.type = "button";
    toggleAllBtn.className = "zw-outline-toggle-all";
    toggleAllBtn.textContent = "折叠";
    toggleAllBtn.title = "展开或折叠全部子项";
    toggleAllBtn.hidden = true;

    header.append(titleWrap, toggleAllBtn);

    const listEl = doc.createElement("div");
    listEl.className = "zw-outline-list";
    listEl.setAttribute("role", "tree");

    panel.append(header, listEl);
    host.append(trigger, panel);

    const mountTarget = doc.getElementById("outerContainer") || doc.body;
    if (mountTarget) {
      mountTarget.appendChild(host);
    }

    function clearTimers() {
      if (openTimer) {
        view.clearTimeout(openTimer);
        openTimer = 0;
      }
      if (closeTimer) {
        view.clearTimeout(closeTimer);
        closeTimer = 0;
      }
    }

    function positionPanel() {
      if (destroyed) return;
      const vh = view.innerHeight || 0;
      if (vh <= 0) return;
      const rect = trigger.getBoundingClientRect();
      const desiredCenter = rect.height > 0 ? rect.top + rect.height / 2 : vh / 2;
      const panelH = panel.offsetHeight || Math.min(vh * 0.68, 360);
      const minCenter = 54 + panelH / 2;
      const maxCenter = vh - 14 - panelH / 2;
      const clampedCenter = minCenter <= maxCenter
        ? Math.min(maxCenter, Math.max(minCenter, desiredCenter))
        : vh / 2;
      host.style.setProperty("--zw-outline-panel-top", Math.round(clampedCenter) + "px");
    }

    function setOpen(nextOpen) {
      if (destroyed) return;
      if (nextOpen && (!prefs.outlineCapsule || !hasOutline)) {
        return;
      }
      if (isOpen === nextOpen) return;
      if (nextOpen) {
        positionPanel();
      }
      isOpen = nextOpen;
      host.classList.toggle("is-open", isOpen);
      panel.setAttribute("aria-hidden", isOpen ? "false" : "true");
      if (isOpen) {
        scrollActiveIntoView();
      }
    }

    function scheduleOpen(e) {
      if (destroyed || !prefs.outlineCapsule || !hasOutline) return;
      // 拖动滚动条或拖拽选字经过边缘时不误展开
      if (e && typeof e.buttons === "number" && e.buttons !== 0) return;
      if (closeTimer) {
        view.clearTimeout(closeTimer);
        closeTimer = 0;
      }
      if (isOpen) return;
      if (openTimer) return;
      openTimer = view.setTimeout(() => {
        openTimer = 0;
        setOpen(true);
      }, OPEN_DELAY_MS);
    }

    function scheduleClose(e) {
      if (destroyed) return;
      const related = e?.relatedTarget;
      if (related && host.contains(related)) {
        return;
      }
      if (openTimer) {
        view.clearTimeout(openTimer);
        openTimer = 0;
      }
      if (!isOpen) return;
      if (closeTimer) {
        view.clearTimeout(closeTimer);
      }
      closeTimer = view.setTimeout(() => {
        closeTimer = 0;
        setOpen(false);
      }, CLOSE_DELAY_MS);
    }

    function applyStylePrefs() {
      const pillH = prefs.pillHeight || "58px";
      const pillTop = prefs.pillTop || "50%";
      const fontFam = typeof prefs.fontFamily === "string" ? prefs.fontFamily.trim() : "";
      const fontSize = prefs.fontSize || "12.5px";
      const baseW = parseInt(prefs.fontWeight || "400", 10) || 400;
      const activeW = Math.min(700, baseW + 100);
      host.style.setProperty("--zw-outline-pill-height", pillH);
      host.style.setProperty("--zw-outline-pill-top", pillTop);
      if (fontFam) {
        host.style.setProperty("--zw-outline-font-family", fontFam);
      } else {
        host.style.removeProperty("--zw-outline-font-family");
      }
      host.style.setProperty("--zw-outline-font-size", fontSize);
      host.style.setProperty("--zw-outline-font-weight", String(baseW));
      host.style.setProperty("--zw-outline-active-font-weight", String(activeW));
      positionPanel();
    }

    function syncVisibility() {
      applyStylePrefs();
      const enabled = prefs.outlineCapsule && hasOutline;
      host.setAttribute("data-empty", enabled ? "false" : "true");
      if (!enabled && isOpen) {
        clearTimers();
        setOpen(false);
      }
    }

    function getApp() {
      try {
        return view.wrappedJSObject?.PDFViewerApplication || null;
      } catch {
        return null;
      }
    }

    async function navigateToEntry(entry) {
      const app = getApp();
      const pdfViewer = app?.pdfViewer || null;
      let prevScaleValue = null;
      try {
        prevScaleValue = pdfViewer?.currentScaleValue || null;
      } catch {}

      const restoreScaleIfChanged = () => {
        if (!pdfViewer || !prevScaleValue) return;
        try {
          if (pdfViewer.currentScaleValue !== prevScaleValue) {
            pdfViewer.currentScaleValue = prevScaleValue;
          }
        } catch {}
      };

      // 优先使用 scrollPageIntoView + ignoreDestinationZoom: true，
      // 保留用户当前的缩放模式（如「适合页宽」），避免 PDF 书签自带的 /Fit 把缩放切回「适合页面」。
      if (entry.dest && app?.pdfDocument && typeof pdfViewer?.scrollPageIntoView === "function") {
        try {
          let explicitDest = entry.dest;
          if (typeof explicitDest === "string") {
            explicitDest = await Promise.resolve(app.pdfDocument.getDestination(explicitDest));
          }
          let pageNumber = entry.pageNumber;
          if (!Number.isInteger(pageNumber) && Array.isArray(explicitDest) && explicitDest.length > 0) {
            const ref = explicitDest[0];
            let pageIndex = -1;
            if (ref && typeof ref === "object") {
              pageIndex = await Promise.resolve(app.pdfDocument.getPageIndex(ref));
            } else if (typeof ref === "number") {
              pageIndex = ref;
            }
            if (Number.isInteger(pageIndex) && pageIndex >= 0) {
              pageNumber = pageIndex + 1;
              entry.pageNumber = pageNumber;
            }
          }
          if (Number.isInteger(pageNumber) && pageNumber >= 1) {
            const params = new view.wrappedJSObject.Object();
            params.pageNumber = pageNumber;
            params.destArray = Array.isArray(explicitDest) ? explicitDest : null;
            params.ignoreDestinationZoom = true;
            pdfViewer.scrollPageIntoView(params);
            restoreScaleIfChanged();
            return;
          }
        } catch {}
      }

      try {
        if (entry.dest && app?.pdfLinkService?.goToDestination) {
          await Promise.resolve(app.pdfLinkService.goToDestination(entry.dest));
          restoreScaleIfChanged();
          view.setTimeout(restoreScaleIfChanged, 0);
          return;
        }
      } catch {}
      try {
        if (entry.fallbackAnchor && typeof entry.fallbackAnchor.click === "function") {
          entry.fallbackAnchor.click();
          view.setTimeout(restoreScaleIfChanged, 0);
          return;
        }
      } catch {}
      try {
        const rawUrl = typeof entry.url === "string" ? entry.url.trim() : "";
        if (rawUrl && (rawUrl.startsWith("http://") || rawUrl.startsWith("https://"))) {
          view.open(rawUrl, "_blank", "noopener,noreferrer");
        }
      } catch {}
    }

    function updateAllCollapsedButton() {
      const branches = listEl.querySelectorAll(".zw-outline-branch");
      if (!branches.length) {
        toggleAllBtn.hidden = true;
        return;
      }
      toggleAllBtn.hidden = false;
      const anyExpanded = Array.from(branches).some(
        (b) => !b.classList.contains("is-collapsed")
      );
      toggleAllBtn.textContent = anyExpanded ? "折叠" : "展开";
    }

    toggleAllBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const branches = listEl.querySelectorAll(".zw-outline-branch");
      const anyExpanded = Array.from(branches).some(
        (b) => !b.classList.contains("is-collapsed")
      );
      for (const b of branches) {
        b.classList.toggle("is-collapsed", anyExpanded);
      }
      updateAllCollapsedButton();
    });

    function buildTreeNodes(items, depth, parentEl, outFlat) {
      for (let i = 0; i < items.length; i++) {
        const raw = items[i];
        let title = "";
        let dest = null;
        let url = null;
        let children = null;
        let fallbackAnchor = null;

        try {
          title = String(raw.title || "").trim() || "（无标题）";
          dest = raw.dest ?? null;
          url = raw.url ?? null;
          children = Array.isArray(raw.items) && raw.items.length ? raw.items : null;
          fallbackAnchor = raw.fallbackAnchor || null;
        } catch {
          continue;
        }

        const itemWrap = doc.createElement("div");
        itemWrap.className = "zw-outline-node";
        if (children) {
          itemWrap.classList.add("zw-outline-branch");
        }

        const row = doc.createElement("div");
        row.className = "zw-outline-row";
        row.style.setProperty("--zw-depth", String(Math.min(depth, 5)));

        if (children) {
          const caret = doc.createElement("button");
          caret.type = "button";
          caret.className = "zw-outline-caret";
          caret.setAttribute("aria-label", "展开或折叠子目录");
          caret.textContent = "▾";
          caret.addEventListener("click", (e) => {
            e.stopPropagation();
            itemWrap.classList.toggle("is-collapsed");
            updateAllCollapsedButton();
          });
          row.appendChild(caret);
        } else {
          const spacer = doc.createElement("span");
          spacer.className = "zw-outline-spacer";
          spacer.setAttribute("aria-hidden", "true");
          row.appendChild(spacer);
        }

        const linkBtn = doc.createElement("button");
        linkBtn.type = "button";
        linkBtn.className = "zw-outline-item";
        linkBtn.title = title;

        const labelSpan = doc.createElement("span");
        labelSpan.className = "zw-outline-label";
        labelSpan.textContent = title;

        const pageSpan = doc.createElement("span");
        pageSpan.className = "zw-outline-page";

        linkBtn.append(labelSpan, pageSpan);

        const entry = {
          dest,
          url,
          fallbackAnchor,
          pageNumber: null,
          row,
          linkBtn,
          pageSpan,
          node: itemWrap,
        };

        linkBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          navigateToEntry(entry);
          setActiveEntry(entry);
        });

        row.appendChild(linkBtn);
        itemWrap.appendChild(row);
        outFlat.push(entry);

        if (children) {
          const sub = doc.createElement("div");
          sub.className = "zw-outline-children";
          buildTreeNodes(children, depth + 1, sub, outFlat);
          itemWrap.appendChild(sub);
        }

        parentEl.appendChild(itemWrap);
      }
    }

    let activeEntry = null;

    function setActiveEntry(entry) {
      if (activeEntry === entry) return;
      if (activeEntry) {
        activeEntry.row.classList.remove("is-active");
      }
      activeEntry = entry || null;
      if (activeEntry) {
        activeEntry.row.classList.add("is-active");
        // 若当前高亮项在已折叠的父级下，自动展开其祖先路径
        let p = activeEntry.node.parentElement;
        while (p && p !== listEl) {
          if (p.classList.contains("zw-outline-branch") && p.classList.contains("is-collapsed")) {
            p.classList.remove("is-collapsed");
          }
          p = p.parentElement;
        }
      }
    }

    function scrollActiveIntoView() {
      if (!activeEntry?.row) return;
      try {
        activeEntry.row.scrollIntoView({ block: "nearest", behavior: "auto" });
      } catch {}
    }

    function updateActiveForPage(pageNum) {
      if (!Number.isFinite(pageNum) || pageNum < 1) return;
      currentPage = pageNum;
      let match = null;
      for (let i = 0; i < flatItems.length; i++) {
        const p = flatItems[i].pageNumber;
        if (p !== null && p <= pageNum) {
          match = flatItems[i];
        }
      }
      if (match) {
        setActiveEntry(match);
      }
    }

    async function resolveEntryPages(pdfDocument, entries, seq) {
      if (!pdfDocument || !entries.length) return;
      // 控制单次解析数量，避免超长文档阻塞主线程
      const limit = Math.min(entries.length, 400);
      for (let i = 0; i < limit; i++) {
        if (destroyed || seq !== loadSeq) return;
        const entry = entries[i];
        if (!entry.dest) continue;
        try {
          let dest = entry.dest;
          if (typeof dest === "string") {
            dest = await Promise.resolve(pdfDocument.getDestination(dest));
          }
          if (Array.isArray(dest) && dest.length > 0) {
            const ref = dest[0];
            let pageIndex = -1;
            if (ref && typeof ref === "object") {
              pageIndex = await Promise.resolve(pdfDocument.getPageIndex(ref));
            } else if (typeof ref === "number") {
              pageIndex = ref;
            }
            if (Number.isInteger(pageIndex) && pageIndex >= 0) {
              entry.pageNumber = pageIndex + 1;
              entry.pageSpan.textContent = String(entry.pageNumber);
            }
          }
        } catch {}
        if ((i & 15) === 15) {
          await new Promise((r) => view.setTimeout(r, 0));
        }
      }
      if (!destroyed && seq === loadSeq) {
        updateActiveForPage(currentPage);
      }
    }

    function extractDomOutlineFallback() {
      const outlineView = doc.getElementById("outlineView");
      if (!outlineView) return null;
      function walk(container) {
        const res = [];
        for (const child of container.children) {
          if (!child.classList.contains("treeItem")) continue;
          const a = child.querySelector(":scope > a");
          if (!a) continue;
          const sub = child.querySelector(":scope > .treeItems");
          res.push({
            title: a.textContent || "",
            dest: null,
            url: null,
            fallbackAnchor: a,
            items: sub ? walk(sub) : null,
          });
        }
        return res;
      }
      const items = walk(outlineView);
      return items.length ? items : null;
    }

    function renderOutline(items, pdfDocument, seq) {
      if (destroyed || seq !== loadSeq) return;
      listEl.textContent = "";
      flatItems = [];
      activeEntry = null;

      if (!items || !items.length) {
        hasOutline = false;
        countEl.textContent = "";
        toggleAllBtn.hidden = true;
        syncVisibility();
        return;
      }

      const frag = doc.createDocumentFragment();
      buildTreeNodes(items, 0, frag, flatItems);
      listEl.appendChild(frag);
      hasOutline = flatItems.length > 0;
      countEl.textContent = hasOutline ? String(flatItems.length) : "";
      updateAllCollapsedButton();
      syncVisibility();

      if (pdfDocument && hasOutline) {
        void resolveEntryPages(pdfDocument, flatItems, seq);
      }
    }

    async function loadOutlineFromApp(app) {
      const seq = ++loadSeq;
      const pdfDocument = app?.pdfDocument || null;
      if (!pdfDocument) {
        const domFallback = extractDomOutlineFallback();
        if (domFallback) {
          renderOutline(domFallback, null, seq);
        }
        return;
      }

      lastDocRef = pdfDocument;
      try {
        const page = Number(app.page);
        if (Number.isFinite(page) && page >= 1) {
          currentPage = page;
        }
      } catch {}

      try {
        const outline = await Promise.resolve(pdfDocument.getOutline());
        if (destroyed || seq !== loadSeq) return;
        if (outline && outline.length) {
          renderOutline(outline, pdfDocument, seq);
          return;
        }
      } catch {}

      const domFallback = extractDomOutlineFallback();
      renderOutline(domFallback, null, seq);
    }

    function bindAppEvents(app) {
      const eventBus = app?.eventBus;
      if (!eventBus || boundEventBus === eventBus) return;
      unbindAppEvents();
      boundEventBus = eventBus;

      onPageChanging = (evt) => {
        const page = Number(evt?.pageNumber);
        if (Number.isFinite(page)) {
          updateActiveForPage(page);
        }
      };
      onDocLoaded = () => {
        void loadOutlineFromApp(app);
      };

      try {
        eventBus.on("pagechanging", onPageChanging);
        eventBus.on("documentloaded", onDocLoaded);
        eventBus.on("pagesloaded", onDocLoaded);
      } catch {}
    }

    function unbindAppEvents() {
      if (!boundEventBus) return;
      try {
        if (onPageChanging) boundEventBus.off("pagechanging", onPageChanging);
        if (onDocLoaded) {
          boundEventBus.off("documentloaded", onDocLoaded);
          boundEventBus.off("pagesloaded", onDocLoaded);
        }
      } catch {}
      boundEventBus = null;
      onPageChanging = null;
      onDocLoaded = null;
    }

    // 等待 PDFViewerApplication 与 pdfDocument 就绪
    let pollAttempts = 0;
    function pollForPdfApp() {
      if (destroyed) return;
      pollTimer = 0;
      const app = getApp();
      if (app) {
        bindAppEvents(app);
        if (app.pdfDocument && app.pdfDocument !== lastDocRef) {
          void loadOutlineFromApp(app);
          return;
        }
      }
      if (++pollAttempts < 120) {
        pollTimer = view.setTimeout(pollForPdfApp, 150);
      } else {
        const domFallback = extractDomOutlineFallback();
        if (domFallback) {
          renderOutline(domFallback, null, ++loadSeq);
        }
      }
    }

    trigger.addEventListener("pointerenter", scheduleOpen);
    trigger.addEventListener("pointerleave", scheduleClose);
    panel.addEventListener("pointerenter", scheduleOpen);
    panel.addEventListener("pointerleave", scheduleClose);

    // 点击胶囊也可立即展开（兼顾触控板轻点习惯）
    trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      clearTimers();
      setOpen(!isOpen);
    });

    // 按 Esc 收起大纲面板
    function onKeyDown(e) {
      if (e.key === "Escape" && isOpen) {
        clearTimers();
        setOpen(false);
      }
    }
    doc.addEventListener("keydown", onKeyDown, true);
    view.addEventListener("resize", positionPanel);

    applyStylePrefs();
    pollForPdfApp();

    return {
      updatePrefs() {
        syncVisibility();
      },
      destroy() {
        destroyed = true;
        clearTimers();
        if (pollTimer) {
          view.clearTimeout(pollTimer);
          pollTimer = 0;
        }
        unbindAppEvents();
        doc.removeEventListener("keydown", onKeyDown, true);
        view.removeEventListener("resize", positionPanel);
        trigger.removeEventListener("pointerenter", scheduleOpen);
        trigger.removeEventListener("pointerleave", scheduleClose);
        panel.removeEventListener("pointerenter", scheduleOpen);
        panel.removeEventListener("pointerleave", scheduleClose);
        try {
          host.remove();
        } catch {}
      },
    };
  }

  function attachToDocument(doc) {
    if (!doc || !isPdfDocument(doc)) {
      if (activeDoc && activeDoc !== doc) {
        teardownDocument();
      }
      return;
    }
    if (activeDoc === doc) {
      return;
    }
    teardownDocument();

    const view = doc.defaultView;
    if (!view) return;

    activeDoc = doc;
    const applyRootPrefs = () => {
      try {
        doc.documentElement.style.setProperty(
          "--zenwashi-pdf-page-radius-custom",
          prefs.pageRadius || "6px"
        );
      } catch {}
    };
    applyRootPrefs();
    const cleanupDeselect = setupDeselectOnBlank(doc, view);
    const outlineCtrl = setupOutlineCapsule(doc, view);

    const onUnload = () => {
      if (activeDoc === doc) {
        teardownDocument();
      }
    };
    view.addEventListener("pagehide", onUnload, { once: true });

    activeDocCleanup = () => {
      try {
        view.removeEventListener("pagehide", onUnload);
      } catch {}
      try {
        cleanupDeselect();
      } catch {}
      try {
        outlineCtrl.destroy();
      } catch {}
    };
    activeDocCleanup.updatePrefs = () => {
      applyRootPrefs();
      try {
        outlineCtrl.updatePrefs();
      } catch {}
    };
  }

  function onDocEvent(event) {
    const targetDoc = event?.target?.nodeType === 9 ? event.target : cfmm.content?.document;
    if (!targetDoc || targetDoc !== cfmm.content?.document) return;
    attachToDocument(targetDoc);
  }

  function onPrefsMessage(message) {
    const data = message?.data;
    if (!data || typeof data !== "object") return;
    prefs = {
      deselectOnBlank: data.deselectOnBlank !== false,
      outlineCapsule: data.outlineCapsule !== false,
      pageRadius: typeof data.pageRadius === "string" && data.pageRadius ? data.pageRadius : "6px",
      pillHeight: typeof data.pillHeight === "string" && data.pillHeight ? data.pillHeight : "58px",
      pillTop: typeof data.pillTop === "string" && data.pillTop ? data.pillTop : "50%",
      fontFamily: typeof data.fontFamily === "string" ? data.fontFamily : "",
      fontSize: typeof data.fontSize === "string" && data.fontSize ? data.fontSize : "12.5px",
      fontWeight: typeof data.fontWeight === "string" && data.fontWeight ? data.fontWeight : "400",
    };
    if (typeof activeDocCleanup?.updatePrefs === "function") {
      activeDocCleanup.updatePrefs();
    }
  }

  function destroy() {
    teardownDocument();
    try {
      cfmm.removeEventListener("DOMContentLoaded", onDocEvent, true);
      cfmm.removeEventListener("pageshow", onDocEvent, true);
    } catch {}
    try {
      cfmm.removeMessageListener(MSG_PREFS, onPrefsMessage);
      cfmm.removeMessageListener(MSG_CLEANUP, onCleanupMessage);
    } catch {}
    STATES.delete(cfmm);
  }

  function onCleanupMessage() {
    destroy();
  }

  cfmm.addEventListener("DOMContentLoaded", onDocEvent, true);
  cfmm.addEventListener("pageshow", onDocEvent, true);
  cfmm.addMessageListener(MSG_PREFS, onPrefsMessage);
  cfmm.addMessageListener(MSG_CLEANUP, onCleanupMessage);

  STATES.set(cfmm, { destroy });

  try {
    if (cfmm.content?.document && cfmm.content.document.readyState !== "loading") {
      attachToDocument(cfmm.content.document);
    }
  } catch {}
})(this);
`;
  }

  function syncPrefsToContent() {
    const snapshot = getPrefsSnapshot();
    try {
      Services.ppmm.sharedData.set(SHARED_KEY, snapshot);
      Services.ppmm.sharedData.flush();
    } catch {}
    try {
      win.messageManager?.broadcastAsyncMessage(MSG_PREFS, snapshot);
    } catch {}
  }

  const frameScriptUrl = `data:application/javascript;charset=utf-8,${encodeURIComponent(
    buildFrameScriptSource()
  )}`;

  syncPrefsToContent();

  try {
    win.messageManager?.loadFrameScript(frameScriptUrl, true);
  } catch (e) {
    console.error("[zen-washi] failed to load PDF enhancements frame script:", e);
  }

  const prefObserver = {
    observe() {
      syncPrefsToContent();
    },
  };

  try {
    Services.prefs.addObserver(PREF_DESELECT, prefObserver);
    Services.prefs.addObserver(PREF_OUTLINE, prefObserver);
    Services.prefs.addObserver(PREF_PAGE_RADIUS, prefObserver);
    Services.prefs.addObserver(PREF_PILL_HEIGHT, prefObserver);
    Services.prefs.addObserver(PREF_PILL_TOP, prefObserver);
    Services.prefs.addObserver(PREF_FONT_FAMILY, prefObserver);
    Services.prefs.addObserver(PREF_FONT_SIZE, prefObserver);
    Services.prefs.addObserver(PREF_FONT_WEIGHT, prefObserver);
  } catch {}

  win.addEventListener(
    "unload",
    () => {
      try {
        Services.prefs.removeObserver(PREF_DESELECT, prefObserver);
        Services.prefs.removeObserver(PREF_OUTLINE, prefObserver);
        Services.prefs.removeObserver(PREF_PAGE_RADIUS, prefObserver);
        Services.prefs.removeObserver(PREF_PILL_HEIGHT, prefObserver);
        Services.prefs.removeObserver(PREF_PILL_TOP, prefObserver);
        Services.prefs.removeObserver(PREF_FONT_FAMILY, prefObserver);
        Services.prefs.removeObserver(PREF_FONT_SIZE, prefObserver);
        Services.prefs.removeObserver(PREF_FONT_WEIGHT, prefObserver);
      } catch {}
      try {
        win.messageManager?.removeDelayedFrameScript(frameScriptUrl);
        win.messageManager?.broadcastAsyncMessage(MSG_CLEANUP, {});
      } catch {}
      delete win.__zenwashiPdfEnhancements;
    },
    { once: true }
  );
})();
