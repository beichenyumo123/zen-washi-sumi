// ==UserScript==
// @name           Blended Addressbar
// @description    Adaptive header color for Zen URL bar
// @version        1.7.27
// ==/UserScript==

(() => {
  'use strict';

  const DEBUG = false;
  const DEBUG_VERBOSE = false;
  const DEBUG_SHOW_SAMPLER = false;
  const DEBUG_THEME = false;
  const samplingEnabled = false;
  const samplingIntervalMs = 120;
  const postLoadSamplingIntervalMs = 200;
  const postLoadSamplingEnabled = true;
  const earlyThemeUpdateDelays = [0];
  const settledThemeUpdateDelays = [50];
  const viewportThemeUpdateDelays = [0, 250];
  const sampledColorMinAlpha = 0.08;
  const fallbackThemeStableDelayMs = 350;
  const visualThemeSettleDelayMs = 180;
  const rememberedThemeFallbackDelayMs = 220;
  const immediateThemeConfidenceMin = 4;
  const internalPageHeaderOpacity = 0.72;
  const unknownPageHeaderOpacity = 0.1;
  const themeBridgeTimeoutMs = 250;
  const themeMessageName = 'blended-addressbar:theme-response';
  const persistentThemeMessageName = 'blended-addressbar:persistent-theme';
  const sampleRequestMessageName = 'blended-addressbar:sample-request';
  const themeFrameScriptUrl = 'chrome://sine/content/zen-washi-sumi/frame.js';
  const scriptModuleBaseUrl = 'chrome://sine/content/zen-washi-sumi/scripts/';
  const washiPrefBranch = 'zenwashi.';
  const washiBlendedEnabledPref = 'zenwashi.urlbar.blended';
  const washiSamplingModePref = 'zenwashi.urlbar.sampling';
  const washiContentRadiusPref = 'zenwashi.content.radius';
  const washiContentMarginPref = 'zenwashi.content.margin';
  const washiTabRadiusPref = 'zenwashi.tab.radius';
  const washiEssentialsRadiusPref = 'zenwashi.essentials.radius';
  const liveSamplingIntervals = Object.freeze({
    relaxed: 2000,
    eager: 500
  });
  /*
   * 取色防抖（zenwashi.urlbar.color-stability）
   * ---------------------------------------------------------------------------
   * 采样是"隔一段时间抓一帧、算个主色"，视频/动图/滚动这类连续变化的页面
   * 每次抓到的颜色都不一样，于是顶栏会一直换色。这里不做"视频检测"（Gecko 的
   * videoPlaybackActive 属性在 Zen 里不可靠），而是用一个更普适的判据：
   *   连续 N 次采样都落在同一个颜色附近，才认为"页面真的变成这个色了"。
   * 视频那种逐帧跳变永远攒不满 N 次，于是自动冻结；真换页/换主题时采样值稳定，
   * 攒满 N 次后正常跟上——正好满足"既防抖、又保留随网页变化"。
   * 另外还有一条死区：和目标色差距小于 threshold 的采样直接丢掉，避免小幅抖动。
   */
  const colorStabilityPref = 'zenwashi.urlbar.color-stability';
  const colorStabilityProfiles = Object.freeze({
    off: { threshold: 0, confirmations: 0 },
    subtle: { threshold: 3, confirmations: 2 },
    balanced: { threshold: 8, confirmations: 2 },
    strong: { threshold: 14, confirmations: 3 }
  });
  const continuousThemeReasons = Object.freeze(new Set([
    'persistent-frame',
    'sampler',
    'sampler-fallback'
  ]));
  const pageThemeCacheMaxEntries = 500;
  const scheduleSafetyMs = 100;
  const loadbarPrefBranch = 'uc.loadbar.';
  const loadbarHeightPref = `${loadbarPrefBranch}height`;
  const loadbarOpacityPref = `${loadbarPrefBranch}opacity`;
  const loadbarColorPref = `${loadbarPrefBranch}color`;
  const loadbarModePref = `${loadbarPrefBranch}mode`;
  const loadbarFocusColorPref = `${loadbarPrefBranch}focus-color`;
  const defaultLoadbarMode = 'glow';
  const addressbarPrefBranch = 'uc.blended-addressbar.';
  const frameRadiusPref = `${addressbarPrefBranch}frame-radius`;
  const frameRadiusDisabledPref = `${addressbarPrefBranch}frame-radius.disabled`;
  const frameGapPref = `${addressbarPrefBranch}frame-gap`;
  const framePaddingDisabledPref = `${addressbarPrefBranch}frame-padding.disabled`;
  const frameShadowPref = `${addressbarPrefBranch}frame-shadow`;
  const framePrefNames = Object.freeze(new Set([
    frameRadiusPref,
    frameRadiusDisabledPref,
    frameGapPref,
    framePaddingDisabledPref,
    frameShadowPref
  ]));
  const windowTintEnabledPref = `${addressbarPrefBranch}window-tint.enabled`;
  const windowTintStrengthPref = `${addressbarPrefBranch}window-tint.strength`;
  const defaultWindowTintStrengthPercent = 25;
  const nativeZenThemeProperties = [
    '--zen-main-browser-background',
    '--zen-main-browser-background-toolbar'
  ];
  const nativeZenThemeDebugAttributes = Object.freeze([
    'data-blended-addressbar-native-theme-bg',
    'data-blended-addressbar-native-theme-fg',
    'data-blended-addressbar-native-theme-accent',
    'data-blended-addressbar-native-theme-tint',
    'data-blended-addressbar-native-theme-material',
    'data-blended-addressbar-native-theme-opacity',
    'data-blended-addressbar-native-theme-reason'
  ]);
  const chromeDoc = document;
  let themeCache = new WeakMap();
  let pageThemeCache = new Map();
  let persistentThemeListeners = new WeakMap();
  let persistentFrameProcesses = new WeakMap();
  let persistentFrameScriptUrlsPromise = null;
  let cachedChromeFallbackKey = '';
  let cachedChromeFallbackTheme = null;
  let delayedFallbackSampleTimer = 0;
  let tabPanelsSampleCanvas = null;
  let tabPanelsSampleCtx = null;
  let themeRequestSeq = 0;
  let servicesModule = null;
  let lastThemeKey = null;
  let lastAppliedTheme = null;
  let stableColorCandidate = null;
  let nativeZenThemeOriginals = null;
  const themeApplyState = {
    href: '',
    applied: null,
    pending: null,
    pendingTimer: 0
  };
  let delayedThemeFallbackTimer = 0;
  let samplingActive = false;
  let samplingTimer = 0;
  let samplingInFlight = false;
  let lastCss = null;
  let lastLogAt = 0;
  let currentIntervalMs = samplingIntervalMs;
  let scheduledThemeTimers = [];
  let viewportThemeUpdateTimer = 0;
  let viewportResizeObserver = null;
  let loadingThemeStartedAt = 0;
  let loadingThemeBrowser = null;
  let loadingThemeHref = '';
  let activeThemeUpdateInFlight = false;
  let pendingActiveThemeUpdateOptions = null;
  let scheduledActiveUpdate = false;
  let scheduledActiveUpdateOptions = null;
  let scheduledActiveUpdateAt = 0;
  let scheduledActiveUpdateRaf = 0;
  let scheduledActiveUpdateTimer = 0;
  let liveSamplingTimer = 0;
  let zenBoostMutationObserver = null;
  let lastZenBoostActive = false;

  function getServices() {
    try {
      if (typeof Services !== 'undefined') return Services;
    } catch {}

    try {
      if (!servicesModule && typeof ChromeUtils !== 'undefined') {
        servicesModule = ChromeUtils.importESModule('resource://gre/modules/Services.sys.mjs').Services;
      }
      return servicesModule || null;
    } catch {}

    return null;
  }

  const INLINED_MODULE_FACTORIES = {
    "color-sampling.js": (BlendedAddressbarModuleOptions) => {
      var BlendedAddressbarModule = (() => {
        'use strict';
      
        function getDominantSampleColor(data) {
          const buckets = new Map();
          let total = 0;
          for (let i = 0; i + 3 < (data?.length || 0); i += 4) {
            const a = data[i + 3] / 255;
            if (a < 0.08) continue;
            // Four bits per channel keep small antialiasing differences together.
            const key = (data[i] >> 4) * 256 + (data[i + 1] >> 4) * 16 + (data[i + 2] >> 4);
            const bucket = buckets.get(key) || { weight: 0, count: 0, r: 0, g: 0, b: 0 };
            bucket.weight += a;
            bucket.count++;
            bucket.r += data[i] * a;
            bucket.g += data[i + 1] * a;
            bucket.b += data[i + 2] * a;
            buckets.set(key, bucket);
            total += a;
          }
          let best = null;
          for (const bucket of buckets.values()) {
            if (!best || bucket.weight > best.weight) best = bucket;
          }
          if (!best) return null;
          return {
            r: Math.round(best.r / best.weight),
            g: Math.round(best.g / best.weight),
            b: Math.round(best.b / best.weight),
            a: best.weight / best.count,
            share: best.weight / total
          };
        }
      
        return Object.freeze({ getDominantSampleColor });
      })();
      return BlendedAddressbarModule;
    },
    "color-utils.js": (BlendedAddressbarModuleOptions) => {
      var BlendedAddressbarModule = ((options) => {
        'use strict';
      
        options = options || {};
        const cssSupports = typeof options.cssSupports === 'function'
          ? options.cssSupports
          : (() => false);
        const sampledColorMinAlpha = Number.isFinite(options.sampledColorMinAlpha)
          ? options.sampledColorMinAlpha
          : 0.08;
      
        function getRelativeLuminance({ r, g, b }) {
          const toLinear = (c) => {
            const v = c / 255;
            return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
          };
          return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
        }
      
        function getContrastRatio(colorA, colorB) {
          const lumA = getRelativeLuminance(colorA);
          const lumB = getRelativeLuminance(colorB);
          const lighter = Math.max(lumA, lumB);
          const darker = Math.min(lumA, lumB);
          return (lighter + 0.05) / (darker + 0.05);
        }
      
        function chooseForeground({ r, g, b }) {
          const luminance = getRelativeLuminance({ r, g, b });
          return luminance > 0.6 ? 'rgba(11, 13, 16, 0.92)' : 'rgba(245, 247, 251, 0.96)';
        }
      
        function parseCssRgb(input) {
          if (!input) return null;
          const raw = String(input).trim();
          const perceptual = raw.match(/^ok(?:lab|lch)\(\s*(\d+(?:\.\d+)?%?)/i);
          if (perceptual) {
            const channel = perceptual[1];
            const lightness = channel.endsWith('%')
              ? parseFloat(channel) / 100
              : parseFloat(channel);
            if (Number.isFinite(lightness)) {
              const value = Math.max(0, Math.min(255, Math.round(lightness * 255)));
              return { r: value, g: value, b: value };
            }
          }
      
          const hex = raw.match(/^#([0-9a-f]{3,8})$/i);
          if (hex) {
            const value = hex[1];
            const expand = (part) => part.length === 1 ? `${part}${part}` : part;
            const r = parseInt(expand(value.length <= 4 ? value[0] : value.slice(0, 2)), 16);
            const g = parseInt(expand(value.length <= 4 ? value[1] : value.slice(2, 4)), 16);
            const b = parseInt(expand(value.length <= 4 ? value[2] : value.slice(4, 6)), 16);
            return { r, g, b };
          }
      
          const m = raw.match(/^rgba?\(([^)]+)\)$/i);
          if (!m) return null;
          const parts = m[1].replace(/\s*\/\s*[\d.]+%?$/, '').split(/[,\s]+/).filter(Boolean);
          if (parts.length < 3) return null;
          const readChannel = (part) => {
            const value = parseFloat(part);
            const scaled = String(part).trim().endsWith('%') ? value * 2.55 : value;
            return Math.max(0, Math.min(255, Math.round(scaled)));
          };
          const r = readChannel(parts[0]);
          const g = readChannel(parts[1]);
          const b = readChannel(parts[2]);
          return { r, g, b };
        }
      
        function getCssColorAlpha(value) {
          const match = String(value || '').trim().match(/^[a-z-]+\(([^)]+)\)$/i);
          if (!match) return null;
      
          const body = match[1].trim();
          let alpha = null;
          if (body.includes('/')) {
            alpha = body.slice(body.lastIndexOf('/') + 1).trim();
          } else {
            const parts = body.split(',');
            if (parts.length === 4) alpha = parts[3].trim();
          }
      
          if (alpha === null) return null;
      
          const amount = parseFloat(alpha);
          if (!Number.isFinite(amount)) return null;
          return alpha.endsWith('%') ? amount / 100 : amount;
        }
      
        function hasVisibleColor(input) {
          if (!input) return false;
          const value = String(input).trim().toLowerCase();
          if (!value || value === 'transparent') return false;
          const alpha = getCssColorAlpha(value);
          if (alpha !== null && alpha < sampledColorMinAlpha) return false;
          return true;
        }
      
        function extractCssColor(input) {
          const value = String(input || '').trim();
          if (!value || value === 'none') return null;
      
          const candidates = value.match(/[a-z-]+\([^)]*\)|#[0-9a-f]{3,8}\b/gi) || [];
          return candidates.find(color => hasVisibleColor(color) && cssSupports('color', color)) || null;
        }
      
        function getReadableForeground(bg, candidates = []) {
          const bgRgb = parseCssRgb(bg);
          if (!bgRgb) {
            const fallback = candidates.find(candidate => hasVisibleColor(
              typeof candidate === 'string' ? candidate : candidate?.value
            ));
            return typeof fallback === 'string' ? fallback : (fallback?.value || null);
          }
      
          const minimumReadableContrast = 3;
          const preferredReadableContrast = 4.5;
          const seen = new Set();
          let best = null;
      
          for (const candidate of candidates) {
            const value = typeof candidate === 'string' ? candidate : candidate?.value;
            const priority = typeof candidate === 'string' ? 'text' : candidate?.priority;
            if (!hasVisibleColor(value)) continue;
            const key = String(value).trim().toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
      
            const rgb = parseCssRgb(value);
            if (!rgb) continue;
      
            const ratio = getContrastRatio(bgRgb, rgb);
            if (priority === 'link' && ratio >= minimumReadableContrast) return value;
            if (ratio >= preferredReadableContrast) return value;
            if (ratio >= minimumReadableContrast && (!best || ratio > best.ratio)) {
              best = { value, ratio };
            }
          }
      
          if (best) return best.value;
      
          const darkFallback = 'rgba(11, 13, 16, 0.92)';
          const lightFallback = 'rgba(245, 247, 251, 0.96)';
          const darkRatio = getContrastRatio(bgRgb, parseCssRgb(darkFallback));
          const lightRatio = getContrastRatio(bgRgb, parseCssRgb(lightFallback));
          return darkRatio >= lightRatio ? darkFallback : lightFallback;
        }
      
        return Object.freeze({
          chooseForeground,
          extractCssColor,
          getContrastRatio,
          getCssColorAlpha,
          getReadableForeground,
          getRelativeLuminance,
          hasVisibleColor,
          parseCssRgb
        });
      })(BlendedAddressbarModuleOptions);
      return BlendedAddressbarModule;
    },
    "loadbar.js": (BlendedAddressbarModuleOptions) => {
      var BlendedAddressbarModule = (() => {
        'use strict';
      
        function createLoadProgress() {
          return { progress: 0.08, loading: true, hideAt: 0 };
        }
      
        function advanceLoadProgress(state, fraction) {
          if (!state.loading) return;
          const next = Number.isFinite(fraction)
            ? Math.min(0.95, Math.max(0, fraction))
            : state.progress + Math.max(0, 0.9 - state.progress) * 0.08;
          state.progress = Math.max(state.progress, next);
        }
      
        function finishLoadProgress(state, now) {
          if (!state.loading) return;
          state.progress = 1;
          state.loading = false;
          state.hideAt = now + 450;
        }
      
        return Object.freeze({ createLoadProgress, advanceLoadProgress, finishLoadProgress });
      })();
      return BlendedAddressbarModule;
    },
    "pane-layout.js": (BlendedAddressbarModuleOptions) => {
      var BlendedAddressbarModule = ((options) => {
        'use strict';
      
        options = options || {};
        const chromeDoc = options.chromeDoc;
        const readBoolPref = options.readBoolPref || (() => false);
        const removeStylePropertyIfChanged = options.removeStylePropertyIfChanged;
        const setStylePropertyIfChanged = options.setStylePropertyIfChanged;
        const paneCornerSelector = '#tabbrowser-tabpanels > .browserSidebarContainer:not(.zen-glance-overlay)';
        const paneCornerRadiusProperties = [
          '--blended-addressbar-split-radius-top-left',
          '--blended-addressbar-split-radius-top-right',
          '--blended-addressbar-split-radius-bottom-right',
          '--blended-addressbar-split-radius-bottom-left'
        ];
        const activeStyledPanes = new Set();
        const lastWrittenPaneStyles = new WeakMap();
        let paneCornerMutationObserver = null;
        let paneCornerUpdateTimer = 0;
        let paneSidebarResizeObserver = null;
        let paneSidebarModeObserver = null;
      
        function clearPaneCornerRadii(pane) {
          removeStylePropertyIfChanged(pane.style, '--blended-addressbar-pane-clip-inset');
          removeStylePropertyIfChanged(pane.style, '--blended-addressbar-pane-clip-radius');
          for (const property of paneCornerRadiusProperties) {
            removeStylePropertyIfChanged(pane.style, property);
          }
          lastWrittenPaneStyles.set(pane, pane.getAttribute('style') || '');
        }
      
        function setPaneCornerRadius(pane, property, shouldRound, radius) {
          setStylePropertyIfChanged(pane.style, property, shouldRound ? radius : '0px');
        }
      
        function overlapsRange(startA, endA, startB, endB, tolerance) {
          return Math.max(startA, startB) <= Math.min(endA, endB) + tolerance;
        }
      
        function hasPaneNeighborAtCorner(paneRects, pane, rect, corner, tolerance) {
          const checksLeft = corner.endsWith('left');
          const checksTop = corner.startsWith('top');
          const verticalEdge = checksLeft ? rect.left : rect.right;
          const horizontalEdge = checksTop ? rect.top : rect.bottom;
      
          return paneRects.some(item => {
            if (item.pane === pane) return false;
      
            const other = item.rect;
            const touchesVerticalEdge = checksLeft
              ? Math.abs(other.right - verticalEdge) <= tolerance
              : Math.abs(other.left - verticalEdge) <= tolerance;
            const touchesHorizontalEdge = checksTop
              ? Math.abs(other.bottom - horizontalEdge) <= tolerance
              : Math.abs(other.top - horizontalEdge) <= tolerance;
      
            return (touchesVerticalEdge && overlapsRange(other.top, other.bottom, horizontalEdge, horizontalEdge, tolerance))
              || (touchesHorizontalEdge && overlapsRange(other.left, other.right, verticalEdge, verticalEdge, tolerance));
          });
        }
      
        function updateSingleSidebarLayout() {
          const root = chromeDoc.documentElement;
          if (!root) return;
          const tabbox = chromeDoc.getElementById('tabbrowser-tabbox');
          const sidebar = chromeDoc.getElementById('sidebar-box');
          const panels = chromeDoc.getElementById('tabbrowser-tabpanels');
          const frame = chromeDoc.getElementById('zen-appcontent-wrapper');
          const enabled = !!sidebar && !sidebar.hidden && sidebar.hasAttribute('sidebar-panel-open')
            && !!panels && !!frame && !!tabbox
            && tabbox.getAttribute('zen-split-view') !== 'true'
            && root.getAttribute('zen-single-toolbar') !== 'true'
            && root.getAttribute('inDOMFullscreen') !== 'true'
            && !root.hasAttribute('customizing')
            && !(root.getAttribute('zen-compact-mode') === 'true' && readBoolPref('zen.view.compact.hide-toolbar', false));
          if (root.hasAttribute('data-blended-sidebar-column') !== enabled) {
            root.toggleAttribute('data-blended-sidebar-column', enabled);
          }
          if (!enabled) return;
      
          const nav = chromeDoc.getElementById('nav-bar');
          const bookmarks = chromeDoc.getElementById('PersonalToolbar');
          const toolbarHeight = [nav, bookmarks].reduce((height, toolbar) => {
            if (!toolbar || toolbar.hidden || toolbar.getAttribute('collapsed') === 'true') return height;
            const style = chromeDoc.defaultView.getComputedStyle(toolbar);
            return style.display === 'none' || style.visibility === 'collapse'
              ? height : height + toolbar.getBoundingClientRect().height;
          }, 0);
          const pageBounds = panels.getBoundingClientRect();
          const frameBounds = frame.getBoundingClientRect();
          setStylePropertyIfChanged(root.style, '--blended-addressbar-sidebar-toolbar-height', `${toolbarHeight}px`);
          setStylePropertyIfChanged(root.style, '--blended-addressbar-sidebar-page-left', `${pageBounds.left - frameBounds.left}px`);
          setStylePropertyIfChanged(root.style, '--blended-addressbar-sidebar-page-width', `${pageBounds.width}px`);
        }
      
        function updatePaneCornerRadii() {
          paneCornerUpdateTimer = 0;
          updateSingleSidebarLayout();
      
          const tabpanels = chromeDoc.getElementById('tabbrowser-tabpanels');
          const tabbox = chromeDoc.getElementById('tabbrowser-tabbox');
          const sidebarBox = chromeDoc.getElementById('sidebar-box');
          const allowTopRadius = tabpanels?.getAttribute('zen-split-view') === 'true';
          const activePaneSelector = allowTopRadius
            ? '#tabbrowser-tabpanels > .browserSidebarContainer:is([zen-split="true"], .deck-selected, .zen-glance-background):not(.zen-glance-overlay)'
            : '#tabbrowser-tabpanels > .browserSidebarContainer:is(.deck-selected, .zen-glance-background):not(.zen-glance-overlay)';
          const panes = tabpanels ? Array.from(chromeDoc.querySelectorAll(activePaneSelector)) : [];
      
          if (!tabpanels || !panes.length) {
            for (const pane of activeStyledPanes) {
              if (pane.isConnected) clearPaneCornerRadii(pane);
            }
            activeStyledPanes.clear();
            return;
          }
      
          const frame = tabpanels.getBoundingClientRect();
          if (!frame.width || !frame.height) return;
      
          // Split panes can extend beyond the containers that clip their outer edges.
          const clips = [frame];
          for (const id of ['tabbrowser-tabbox', 'zen-tabbox-wrapper', 'zen-appcontent-wrapper']) {
            const bounds = chromeDoc.getElementById(id)?.getBoundingClientRect();
            if (bounds?.width && bounds.height) clips.push(bounds);
          }
          const visible = {
            top: Math.max(...clips.map(rect => rect.top)),
            right: Math.min(...clips.map(rect => rect.right)),
            bottom: Math.min(...clips.map(rect => rect.bottom)),
            left: Math.max(...clips.map(rect => rect.left))
          };
      
          const tolerance = 1.5;
          const radius = 'var(--blended-addressbar-inner-radius)';
          const sidebarPanelOpen = !!sidebarBox
            && !sidebarBox.hidden
            && sidebarBox.hasAttribute('sidebar-panel-open');
          const sidebarOnRight = sidebarPanelOpen
            && (sidebarBox.hasAttribute('sidebar-positionend') || tabbox?.hasAttribute('sidebar-positionend'));
          const sidebarBlocksLeftEdge = sidebarPanelOpen && !sidebarOnRight;
          const sidebarBlocksRightEdge = sidebarPanelOpen && sidebarOnRight;
          const paneRects = panes
            .map(pane => ({ pane, rect: pane.getBoundingClientRect() }))
            .filter(item => item.rect.width && item.rect.height);
          const currentPanes = new Set(paneRects.map(item => item.pane));
          for (const pane of activeStyledPanes) {
            if (!currentPanes.has(pane)) {
              if (pane.isConnected) clearPaneCornerRadii(pane);
              activeStyledPanes.delete(pane);
            }
          }
          const cornerNeighborRects = sidebarPanelOpen
            ? [...paneRects, { pane: sidebarBox, rect: sidebarBox.getBoundingClientRect() }]
              .filter(item => item.rect.width && item.rect.height)
            : paneRects;
      
          for (const { pane, rect } of paneRects) {
            const content = pane.querySelector(':scope > .browserContainer');
            if (allowTopRadius && content && !content.querySelector(':scope > .blended-addressbar-pane-highlight')) {
              const highlight = chromeDoc.createElement('div');
              highlight.className = 'blended-addressbar-pane-highlight';
              highlight.setAttribute('aria-hidden', 'true');
              content.appendChild(highlight);
            }
            const inset = [visible.top - rect.top, rect.right - visible.right,
              rect.bottom - visible.bottom, visible.left - rect.left];
            setStylePropertyIfChanged(pane.style, '--blended-addressbar-pane-clip-inset',
              inset.map(value => `${Math.max(0, value)}px`).join(' '));
            // Clip the page and its highlight together at the visible pane corners.
            const atTop = rect.top <= visible.top + tolerance;
            const atRight = rect.right >= visible.right - tolerance && !sidebarBlocksRightEdge;
            const atBottom = rect.bottom >= visible.bottom - tolerance;
            const atLeft = rect.left <= visible.left + tolerance && !sidebarBlocksLeftEdge;
            setStylePropertyIfChanged(pane.style, '--blended-addressbar-pane-clip-radius',
              [atTop && atLeft, atTop && atRight, atBottom && atRight, atBottom && atLeft]
                .map(round => round ? 'var(--blended-addressbar-frame-radius)' : '0px').join(' '));
            const touchesTop = Math.abs(rect.top - frame.top) <= tolerance;
            const touchesRight = Math.abs(rect.right - frame.right) <= tolerance;
            const touchesBottom = Math.abs(rect.bottom - frame.bottom) <= tolerance;
            const touchesLeft = Math.abs(rect.left - frame.left) <= tolerance;
      
            setPaneCornerRadius(pane, '--blended-addressbar-split-radius-top-left', allowTopRadius && touchesTop && touchesLeft && !sidebarBlocksLeftEdge && !hasPaneNeighborAtCorner(cornerNeighborRects, pane, rect, 'top-left', tolerance), radius);
            setPaneCornerRadius(pane, '--blended-addressbar-split-radius-top-right', allowTopRadius && touchesTop && touchesRight && !sidebarBlocksRightEdge && !hasPaneNeighborAtCorner(cornerNeighborRects, pane, rect, 'top-right', tolerance), radius);
            setPaneCornerRadius(pane, '--blended-addressbar-split-radius-bottom-right', touchesBottom && touchesRight && !sidebarBlocksRightEdge && !hasPaneNeighborAtCorner(cornerNeighborRects, pane, rect, 'bottom-right', tolerance), radius);
            setPaneCornerRadius(pane, '--blended-addressbar-split-radius-bottom-left', touchesBottom && touchesLeft && !sidebarBlocksLeftEdge && !hasPaneNeighborAtCorner(cornerNeighborRects, pane, rect, 'bottom-left', tolerance), radius);
            activeStyledPanes.add(pane);
            lastWrittenPaneStyles.set(pane, pane.getAttribute('style') || '');
          }
        }
      
        function schedulePaneCornerRadiiUpdate() {
          if (paneCornerUpdateTimer) return;
          const raf = chromeDoc.defaultView?.requestAnimationFrame;
          if (typeof raf === 'function') {
            paneCornerUpdateTimer = raf(updatePaneCornerRadii);
          } else {
            paneCornerUpdateTimer = setTimeout(updatePaneCornerRadii, 0);
          }
        }
      
        function isRelevantPaneMutation(records, paneCornerObserverRoot, tabpanels, sidebarBox) {
          for (const record of records) {
            const target = record.target;
            if (!target) continue;
            if (target.closest?.('.blended-addressbar-pane-bar, .blended-addressbar-pane-highlight')) continue;
            if (record.type === 'childList') {
              if (target === tabpanels || target === paneCornerObserverRoot) return true;
              continue;
            }
            const attr = record.attributeName;
            if (attr === 'zen-split-view' || attr === 'zen-split' || attr === 'is-zen-split'
              || attr === 'sidebar-panel-open' || attr === 'sidebar-positionend') {
              return true;
            }
            if (target === sidebarBox || target === tabpanels || target === paneCornerObserverRoot) return true;
            if (target.classList?.contains('browserSidebarContainer')) {
              if (attr === 'style') {
                if (tabpanels?.getAttribute('zen-split-view') !== 'true') continue;
                if ((target.getAttribute('style') || '') === lastWrittenPaneStyles.get(target)) continue;
              }
              return true;
            }
          }
          return false;
        }
      
        function observePaneCornerRadii() {
          const tabpanels = chromeDoc.getElementById('tabbrowser-tabpanels');
          if (!tabpanels || typeof MutationObserver === 'undefined') return;
          const paneCornerObserverRoot = chromeDoc.getElementById('tabbrowser-tabbox') || tabpanels;
          const sidebarBox = chromeDoc.getElementById('sidebar-box');
      
          if (paneCornerMutationObserver) paneCornerMutationObserver.disconnect();
          paneCornerMutationObserver = new MutationObserver(records => {
            if (isRelevantPaneMutation(records, paneCornerObserverRoot, tabpanels, sidebarBox)) {
              schedulePaneCornerRadiiUpdate();
            }
          });
          paneCornerMutationObserver.observe(paneCornerObserverRoot, {
            attributes: true,
            attributeFilter: ['class', 'style', 'zen-split-view', 'is-zen-split', 'zen-split', 'sidebar-panel-open', 'sidebar-positionend', 'checked'],
            childList: true,
            subtree: true
          });
      
          paneSidebarModeObserver?.disconnect();
          paneSidebarModeObserver = new MutationObserver(schedulePaneCornerRadiiUpdate);
          paneSidebarModeObserver.observe(chromeDoc.documentElement, {
            attributes: true, attributeFilter: ['zen-single-toolbar', 'zen-compact-mode', 'inDOMFullscreen', 'customizing']
          });
          if (typeof ResizeObserver !== 'undefined') {
            paneSidebarResizeObserver?.disconnect();
            paneSidebarResizeObserver = new ResizeObserver(schedulePaneCornerRadiiUpdate);
            for (const id of ['tabbrowser-tabpanels', 'zen-appcontent-wrapper', 'nav-bar', 'PersonalToolbar']) {
              const target = chromeDoc.getElementById(id);
              if (target) paneSidebarResizeObserver.observe(target);
            }
          }
          schedulePaneCornerRadiiUpdate();
        }
      
        function cleanupPaneCornerRadii() {
          paneSidebarResizeObserver?.disconnect();
          paneSidebarModeObserver?.disconnect();
          chromeDoc.documentElement?.removeAttribute('data-blended-sidebar-column');
          for (const property of ['height', 'left', 'width']) {
            const name = property === 'height' ? 'toolbar-height' : `page-${property}`;
            if (chromeDoc.documentElement) removeStylePropertyIfChanged(chromeDoc.documentElement.style, `--blended-addressbar-sidebar-${name}`);
          }
          if (paneCornerUpdateTimer) {
            const caf = chromeDoc.defaultView?.cancelAnimationFrame;
            if (typeof caf === 'function') caf(paneCornerUpdateTimer);
            clearTimeout(paneCornerUpdateTimer);
          }
          paneCornerUpdateTimer = 0;
          if (paneCornerMutationObserver) paneCornerMutationObserver.disconnect();
          paneCornerMutationObserver = null;
          activeStyledPanes.clear();
        }
      
        return Object.freeze({
          cleanupPaneCornerRadii,
          observePaneCornerRadii,
          schedulePaneCornerRadiiUpdate,
          updatePaneCornerRadii
        });
      })(BlendedAddressbarModuleOptions);
      return BlendedAddressbarModule;
    },
    "prefs.js": (BlendedAddressbarModuleOptions) => {
      var BlendedAddressbarModule = ((options) => {
        'use strict';
      
        options = options || {};
        const loadbarModeFallback = 'glow';
        const loadbarModeValues = Object.freeze(new Set(['default', 'progress', 'glow', 'edge']));
        const getServices = typeof options.getServices === 'function'
          ? options.getServices
          : (() => null);
        const browserWindow = options.window || null;
      
        function getPrefs() {
          try {
            return getServices()?.prefs || null;
          } catch {}
      
          return null;
        }
      
        function readStringPref(name, fallback) {
          const prefs = getPrefs();
          if (!prefs) return fallback;
      
          try {
            return prefs.getStringPref(name, fallback);
          } catch {}
      
          try {
            return prefs.getCharPref(name, fallback);
          } catch {}
      
          return fallback;
        }
      
        function readBoolPref(name, fallback) {
          const prefs = getPrefs();
          if (!prefs) return fallback;
      
          try {
            return prefs.getBoolPref(name, fallback);
          } catch {}
      
          return fallback;
        }
      
        function cssSupports(property, value) {
          try {
            return !!browserWindow?.CSS?.supports?.(property, value);
          } catch {
            return false;
          }
        }
      
        function normalizeCssLength(value, fallback) {
          const raw = String(value || '').trim();
          if (!raw) return fallback;
      
          const normalized = /^\d+(?:\.\d+)?$/.test(raw) ? `${raw}px` : raw;
          return cssSupports('height', normalized) ? normalized : fallback;
        }
      
        function normalizeFrameShadowPreset(value) {
          const preset = String(value || '').trim();
          return ['standard', 'minimal', 'medium'].includes(preset) ? preset : 'standard';
        }
      
        function normalizeLoadbarMode(value) {
          const mode = String(value || '').trim();
          if (mode === 'none') return 'default';
          return loadbarModeValues.has(mode) ? mode : loadbarModeFallback;
        }
      
        function normalizeCssColor(value, fallback) {
          const raw = String(value || '').trim();
          if (!raw) return fallback;
      
          return cssSupports('color', raw) ? raw : fallback;
        }
      
        function normalizeOpacity(value, fallback) {
          const raw = String(value || '').trim();
          if (!raw) return fallback;
      
          const match = raw.match(/^(\d+(?:\.\d+)?)\s*(%)?$/);
          if (!match) return fallback;
      
          const amount = Number(match[1]);
          if (!Number.isFinite(amount)) return fallback;
      
          const alpha = (match[2] || amount > 1) ? amount / 100 : amount;
          const clamped = Math.max(0, Math.min(1, alpha));
          return `${Math.round(clamped * 1000) / 1000}`;
        }
      
        function normalizePercent(value, fallback, min = 0, max = 100) {
          const raw = String(value || '').trim();
          if (!raw) return fallback;
      
          const match = raw.match(/^(\d+(?:\.\d+)?)\s*%?$/);
          if (!match) return fallback;
      
          const amount = Number(match[1]);
          if (!Number.isFinite(amount)) return fallback;
      
          const clamped = Math.max(min, Math.min(max, amount));
          return Math.round(clamped * 1000) / 1000;
        }
      
        return Object.freeze({
          cssSupports,
          getPrefs,
          normalizeCssColor,
          normalizeCssLength,
          normalizeFrameShadowPreset,
          normalizeLoadbarMode,
          normalizeOpacity,
          normalizePercent,
          readBoolPref,
          readStringPref
        });
      })(BlendedAddressbarModuleOptions);
      return BlendedAddressbarModule;
    },
    "split-addressbars.js": (BlendedAddressbarModuleOptions) => {
      var BlendedAddressbarModule = ((options) => {
        'use strict';
        const { chromeDoc, getTab, openAddress, copyAddress, openSite, getReadableForeground,
          setStylePropertyIfChanged, removeStylePropertyIfChanged } = options;
        const bars = new Map();
      
        function getEditorPlacement(rect, viewportWidth, viewportHeight, editorHeaderHeight = rect.height) {
          const width = Math.max(0, Math.min(rect.width, viewportWidth - 16));
          const left = Math.max(8, Math.min(rect.left, viewportWidth - width - 8));
          const top = Math.max(0, rect.top);
          return { left, top, width, resultsHeight: Math.max(0, viewportHeight - top - Math.max(rect.height, editorHeaderHeight) - 16) };
        }
      
        function formatAddress(href) {
          try {
            const url = new URL(href);
            url.username = '';
            url.password = '';
            if (url.protocol === 'https:' || url.protocol === 'http:') {
              return { host: url.host, path: `${url.pathname === '/' ? '' : url.pathname}${url.search}${url.hash}`, full: url.href };
            }
          } catch {}
          return { host: href || 'New Tab', path: '', full: href || 'New Tab' };
        }
      
        function makeElement(name, className) {
          const element = chromeDoc.createElementNS('http://www.w3.org/1999/xhtml', name);
          element.className = className;
          return element;
        }
      
        function setAttribute(element, name, value) {
          if (element.getAttribute(name) !== value) element.setAttribute(name, value);
        }
      
        function update(browser) {
          const record = bars.get(browser);
          if (!record) return;
          const href = browser.currentURI?.spec || '';
          const { host, path, full } = formatAddress(href);
          if (record.host.textContent !== host) record.host.textContent = host;
          if (record.path.textContent !== path) record.path.textContent = path;
          setAttribute(record.address, 'title', full);
          setAttribute(record.address, 'aria-label', `Edit address: ${full}`);
          const loading = !!getTab(browser)?.hasAttribute('busy');
          setAttribute(record.reload, 'aria-label', loading ? 'Stop loading' : 'Reload page');
          setAttribute(record.reload, 'title', loading ? 'Stop loading' : 'Reload page');
          setAttribute(record.reload, 'data-loading', String(loading));
          if (record.href !== href) {
            record.href = href;
            removeStylePropertyIfChanged(record.bar.style, '--blended-addressbar-pane-background');
            removeStylePropertyIfChanged(record.bar.style, '--blended-addressbar-pane-foreground');
          }
        }
      
        function sync(containers) {
          const visible = new Map();
          for (const container of containers) {
            const holder = container.querySelector(':scope > .browserContainer');
            const browser = holder?.querySelector('.browserStack > browser');
            if (browser) visible.set(browser, holder);
          }
          for (const [browser, record] of bars) {
            if (visible.get(browser) !== record.bar.parentNode) {
              record.bar.remove();
              bars.delete(browser);
            }
          }
          const added = [];
          for (const [browser, holder] of visible) {
            if (!bars.has(browser)) {
              const bar = makeElement('div', 'blended-addressbar-pane-bar');
              bar.setAttribute('role', 'group');
              bar.setAttribute('aria-label', 'Split page navigation');
              const field = makeElement('div', 'blended-addressbar-pane-field');
              const copy = makeElement('button', 'blended-addressbar-pane-copy');
              copy.type = 'button';
              copy.setAttribute('title', 'Copy URL');
              copy.setAttribute('aria-label', 'Copy URL');
              copy.addEventListener('click', () => copyAddress(browser));
              const address = makeElement('button', 'blended-addressbar-pane-address');
              address.type = 'button';
              const host = makeElement('span', 'blended-addressbar-pane-host');
              const path = makeElement('span', 'blended-addressbar-pane-path');
              address.append(host, path);
              address.addEventListener('click', () => openAddress(browser));
              const reload = makeElement('button', 'blended-addressbar-pane-reload');
              reload.type = 'button';
              reload.addEventListener('click', () => {
                if (getTab(browser)?.hasAttribute('busy')) browser.stop();
                else browser.reload();
              });
              bar.addEventListener('mousedown', event => event.stopPropagation());
              const site = makeElement('button', 'blended-addressbar-pane-site');
              site.type = 'button';
              site.setAttribute('title', 'Site settings and extensions');
              site.setAttribute('aria-label', 'Site settings and extensions');
              site.addEventListener('click', () => openSite(browser));
              field.append(copy, address, site);
              bar.append(field, reload);
              holder.prepend(bar);
              bars.set(browser, { bar, field, copy, site, address, host, path, reload, href: null });
              added.push(browser);
            }
            update(browser);
          }
          return added;
        }
      
        function applyTheme(browser, theme) {
          const record = bars.get(browser);
          if (!record || !theme?.bg || theme.href !== browser.currentURI?.spec) return;
          update(browser);
          const foreground = getReadableForeground(theme.bg);
          if (!foreground) return;
          setStylePropertyIfChanged(record.bar.style, '--blended-addressbar-pane-background', theme.bg);
          setStylePropertyIfChanged(record.bar.style, '--blended-addressbar-pane-foreground', foreground);
        }
      
        function cleanup() {
          for (const record of bars.values()) record.bar.remove();
          bars.clear();
        }
      
        return Object.freeze({ bars, formatAddress, getEditorPlacement, sync, update, applyTheme, cleanup });
      })(BlendedAddressbarModuleOptions);
      return BlendedAddressbarModule;
    },
    "style-state.js": (BlendedAddressbarModuleOptions) => {
      var BlendedAddressbarModule = (() => {
        'use strict';
      
        function setStylePropertyIfChanged(style, name, value, priority = '') {
          if (!style || !name) return false;
      
          const nextValue = String(value ?? '');
          const nextPriority = String(priority || '');
          if (style.getPropertyValue(name) === nextValue && style.getPropertyPriority(name) === nextPriority) {
            return false;
          }
      
          style.setProperty(name, nextValue, nextPriority);
          return true;
        }
      
        function removeStylePropertyIfChanged(style, name) {
          if (!style || !name || !style.getPropertyValue(name)) return false;
      
          style.removeProperty(name);
          return true;
        }
      
        return Object.freeze({
          removeStylePropertyIfChanged,
          setStylePropertyIfChanged
        });
      })();
      return BlendedAddressbarModule;
    },
    "theme-source-policy.js": (BlendedAddressbarModuleOptions) => {
      var BlendedAddressbarModule = (() => {
        'use strict';
      
        const colorSourcePolicies = Object.freeze({
          'dark-reader': Object.freeze({ sourceClass: 'visual', rendered: true, confidence: 5, modifier: true }),
          'top-visible': Object.freeze({ sourceClass: 'visual', rendered: true, confidence: 6 }),
          'pixel-top-edge': Object.freeze({ sourceClass: 'visual', rendered: true, confidence: 8 }),
          pixel: Object.freeze({ sourceClass: 'visual', rendered: true, confidence: 8 }),
          'theme-color': Object.freeze({ sourceClass: 'semantic', rendered: false, confidence: 7, preferred: true }),
          body: Object.freeze({ sourceClass: 'semantic', rendered: false, confidence: 3 }),
          html: Object.freeze({ sourceClass: 'semantic', rendered: false, confidence: 3 }),
          'document-canvas': Object.freeze({ sourceClass: 'semantic', rendered: false, confidence: 2 }),
          sampler: Object.freeze({ sourceClass: 'visual', rendered: true, confidence: 1 }),
          'host-cache': Object.freeze({ sourceClass: 'cache', rendered: false, confidence: 4 }),
          'chrome-contrast-fallback': Object.freeze({ sourceClass: 'fallback', rendered: false, confidence: 1 }),
          'toolbar-fallback': Object.freeze({ sourceClass: 'fallback', rendered: false, confidence: 0 })
        });
        const pixelThemeSources = Object.freeze(new Set([
          'pixel-top-edge',
          'pixel',
          'sampler'
        ]));
        const unknownColorSourcePolicy = Object.freeze({
          sourceClass: 'unknown',
          rendered: false,
          confidence: 0
        });
      
        function getColorSourceName(themeOrSource) {
          return typeof themeOrSource === 'string'
            ? themeOrSource
            : (themeOrSource?.source || '');
        }
      
        function getCachedColorSourceName(themeOrSource) {
          return typeof themeOrSource === 'string'
            ? ''
            : (themeOrSource?.cachedSource || '');
        }
      
        function getColorSourcePolicy(themeOrSource) {
          return colorSourcePolicies[getColorSourceName(themeOrSource)] || unknownColorSourcePolicy;
        }
      
        function isRenderedThemeSource(source) {
          const sourceName = getColorSourceName(source);
          if (getColorSourcePolicy(sourceName).rendered) return true;
      
          return sourceName === 'host-cache' && getColorSourcePolicy(getCachedColorSourceName(source)).rendered;
        }
      
        function isPixelThemeSource(source) {
          const sourceName = getColorSourceName(source);
          if (pixelThemeSources.has(sourceName)) return true;
      
          return sourceName === 'host-cache' && isPixelThemeSource(getCachedColorSourceName(source));
        }
      
        function isPreferredSemanticThemeSource(source) {
          return getColorSourcePolicy(source).preferred === true;
        }
      
        function getThemeSourceConfidence(themeOrSource) {
          return getColorSourcePolicy(themeOrSource).confidence;
        }
      
        return Object.freeze({
          getCachedColorSourceName,
          getColorSourceName,
          getColorSourcePolicy,
          getThemeSourceConfidence,
          isPixelThemeSource,
          isPreferredSemanticThemeSource,
          isRenderedThemeSource
        });
      })();
      return BlendedAddressbarModule;
    },
  };
  const INLINED_COLOR_SAMPLING_SCRIPT = "var BlendedAddressbarModule = (() => {\n  'use strict';\n\n  function getDominantSampleColor(data) {\n    const buckets = new Map();\n    let total = 0;\n    for (let i = 0; i + 3 < (data?.length || 0); i += 4) {\n      const a = data[i + 3] / 255;\n      if (a < 0.08) continue;\n      // Four bits per channel keep small antialiasing differences together.\n      const key = (data[i] >> 4) * 256 + (data[i + 1] >> 4) * 16 + (data[i + 2] >> 4);\n      const bucket = buckets.get(key) || { weight: 0, count: 0, r: 0, g: 0, b: 0 };\n      bucket.weight += a;\n      bucket.count++;\n      bucket.r += data[i] * a;\n      bucket.g += data[i + 1] * a;\n      bucket.b += data[i + 2] * a;\n      buckets.set(key, bucket);\n      total += a;\n    }\n    let best = null;\n    for (const bucket of buckets.values()) {\n      if (!best || bucket.weight > best.weight) best = bucket;\n    }\n    if (!best) return null;\n    return {\n      r: Math.round(best.r / best.weight),\n      g: Math.round(best.g / best.weight),\n      b: Math.round(best.b / best.weight),\n      a: best.weight / best.count,\n      share: best.weight / total\n    };\n  }\n\n  return Object.freeze({ getDominantSampleColor });\n})();\n";
  const INLINED_FRAME_SCRIPT = "// Blended Addressbar content sampler.\n// Loaded by blended-bar.uc.js into the active content process on demand.\n\n(() => {\n  'use strict';\n\n  try {\n    if (content.__blended_addressbar_frame_inited && typeof content.__blended_addressbar_sample === 'function') {\n      const sample = content.__blended_addressbar_sample;\n      if (typeof sample === 'function') sample(true);\n      return;\n    }\n\n    const MESSAGE_NAME = 'blended-addressbar:persistent-theme';\n    const SAMPLE_REQUEST_MESSAGE = 'blended-addressbar:sample-request';\n    const PIXEL_SAMPLE_WIDTH = 256;\n    const PIXEL_SAMPLE_HEIGHT = 8;\n    const MIN_PAINT_SAMPLE_INTERVAL_MS = 250;\n    const POST_LOAD_PAINT_SAMPLE_WINDOW_MS = 3000;\n    const { getDominantSampleColor } = BlendedAddressbarModule;\n    const SAMPLE_TOP_Y = 3;\n    let lastKey = '';\n    let debounceTimer = 0;\n    let postLoadRetryTimer = 0;\n    let forceNextSample = false;\n    let lastRescheduleAt = 0;\n    let lastPaintSampleAt = 0;\n    let postLoadPaintSampleUntil = 0;\n    let pixelCanvas = null;\n    let pixelCtx = null;\n\n    function ensureCanvas() {\n      if (pixelCanvas && pixelCtx) return true;\n\n      try {\n        pixelCanvas = content.document.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');\n        pixelCanvas.width = PIXEL_SAMPLE_WIDTH;\n        pixelCanvas.height = PIXEL_SAMPLE_HEIGHT;\n        pixelCtx = pixelCanvas.getContext('2d', { willReadFrequently: true });\n        return !!pixelCtx;\n      } catch {\n        pixelCanvas = null;\n        pixelCtx = null;\n        return false;\n      }\n    }\n\n    function normalizeColor(color) {\n      if (!color || typeof color !== 'string' || !ensureCanvas()) return null;\n\n      try {\n        pixelCtx.clearRect(0, 0, 1, 1);\n        pixelCtx.fillStyle = 'rgba(0, 0, 0, 0)';\n        pixelCtx.fillStyle = color.trim();\n        pixelCtx.fillRect(0, 0, 1, 1);\n        const data = pixelCtx.getImageData(0, 0, 1, 1).data;\n        if (data[3] === 0) return null;\n        return `rgb(${data[0]}, ${data[1]}, ${data[2]})`;\n      } catch {\n        return null;\n      }\n    }\n\n    function parseRgb(color) {\n      const match = String(color || '').match(/rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)/);\n      return match ? { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]) } : null;\n    }\n\n    function readableForeground(bg) {\n      const rgb = parseRgb(bg);\n      if (!rgb) return null;\n      const luminance = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;\n      return luminance > 0.55 ? 'rgba(11, 13, 16, 0.92)' : 'rgba(245, 247, 251, 0.96)';\n    }\n\n    function isBlankBackground(color) {\n      if (!color || color === 'transparent') return true;\n\n      const match = String(color).match(/rgba\\(([^)]+)\\)/);\n      if (!match) return false;\n\n      const parts = match[1].split(',').map(part => parseFloat(part.trim()));\n      return parts.length === 4 && parts[3] === 0;\n    }\n\n    function pickMetaThemeColor(doc) {\n      const metas = doc.querySelectorAll('meta[name=\"theme-color\" i]');\n      let fallback = null;\n\n      for (const meta of metas) {\n        const value = meta.getAttribute('content');\n        if (!value) continue;\n\n        const media = meta.getAttribute('media');\n        if (!media) {\n          fallback ||= value;\n          continue;\n        }\n\n        try {\n          if (content.matchMedia(media).matches) return value;\n        } catch {}\n      }\n\n      return fallback;\n    }\n\n    function readTopEdgePixel() {\n      try {\n        const width = content.innerWidth | 0;\n        const height = content.innerHeight | 0;\n        if (width <= 0 || height <= 0 || !ensureCanvas() || !pixelCtx.drawWindow) return null;\n\n        const sampleWidth = Math.min(width, PIXEL_SAMPLE_WIDTH);\n        const sampleHeight = Math.min(height, PIXEL_SAMPLE_HEIGHT);\n        if (pixelCanvas.width !== sampleWidth) pixelCanvas.width = sampleWidth;\n        if (pixelCanvas.height !== sampleHeight) pixelCanvas.height = sampleHeight;\n        pixelCtx.clearRect(0, 0, sampleWidth, sampleHeight);\n        pixelCtx.save();\n        try {\n          pixelCtx.scale(sampleWidth / width, 1);\n          pixelCtx.drawWindow(content, content.scrollX, content.scrollY,\n            width, sampleHeight, 'rgba(0, 0, 0, 0)');\n        } finally {\n          pixelCtx.restore();\n        }\n        const data = pixelCtx.getImageData(0, 0, sampleWidth, sampleHeight).data;\n        const color = getDominantSampleColor(data);\n        return color ? `rgb(${color.r}, ${color.g}, ${color.b})` : null;\n      } catch {\n        return null;\n      }\n    }\n\n    function readElementBackground(view, element) {\n      if (!view || !element) return null;\n      const style = view.getComputedStyle(element);\n      if (!isBlankBackground(style.backgroundColor)) return style.backgroundColor;\n      return null;\n    }\n\n    function readAncestorBackground(doc, view) {\n      try {\n        const width = content.innerWidth | 0;\n        if (width <= 0 || content.innerHeight <= 0) return null;\n\n        let element = doc.elementFromPoint(Math.floor(width / 2), SAMPLE_TOP_Y);\n        for (let step = 0; element && step < 12; step++) {\n          const bg = readElementBackground(view, element);\n          if (bg) return bg;\n          element = element.parentElement;\n        }\n      } catch {}\n\n      return null;\n    }\n\n    function readTheme() {\n      const doc = content.document;\n      const view = doc?.defaultView;\n      const body = doc?.body || null;\n      const root = doc?.documentElement || null;\n      if (!doc || !view || !root) return { bg: null, fg: null, source: 'unavailable' };\n\n      let bg = readTopEdgePixel();\n      let source = bg ? 'pixel-top-edge' : '';\n\n      if (!bg) {\n        bg = normalizeColor(pickMetaThemeColor(doc));\n        source = bg ? 'theme-color' : source;\n      }\n\n      if (!bg && body) {\n        const bodyStyle = view.getComputedStyle(body);\n        if (!isBlankBackground(bodyStyle.backgroundColor)) {\n          bg = bodyStyle.backgroundColor;\n          source = 'body';\n        }\n      }\n\n      if (!bg) {\n        const rootStyle = view.getComputedStyle(root);\n        if (!isBlankBackground(rootStyle.backgroundColor)) {\n          bg = rootStyle.backgroundColor;\n          source = 'html';\n        }\n      }\n\n      if (!bg) {\n        bg = readAncestorBackground(doc, view);\n        source = bg ? 'top-visible' : source;\n      }\n\n      const fg = readableForeground(bg);\n\n      return { bg, fg, source: source || 'empty' };\n    }\n\n    function sample(force = false) {\n      if (content.document?.hidden) return;\n      const theme = readTheme();\n      const href = content.location?.href || '';\n      const key = `${href}|${theme.bg || ''}|${theme.fg || ''}|${theme.source || ''}`;\n      if (!force && key === lastKey) return;\n\n      lastKey = key;\n      sendAsyncMessage(MESSAGE_NAME, {\n        bg: theme.bg,\n        fg: theme.fg,\n        href,\n        source: theme.source\n      });\n    }\n    content.__blended_addressbar_sample = sample;\n\n    function debouncedSample(force = false) {\n      if (content.document?.hidden) return;\n      if (content.document.readyState === 'loading') {\n        sampleAfterPaint();\n        return;\n      }\n      forceNextSample ||= force === true;\n      if (debounceTimer) return;\n      debounceTimer = content.setTimeout(() => {\n        debounceTimer = 0;\n        const force = forceNextSample;\n        forceNextSample = false;\n        sample(force);\n      }, 400);\n    }\n\n    function startObserving() {\n      const doc = content.document;\n      if (!doc?.documentElement || !doc.body) {\n        content.setTimeout(startObserving, 150);\n        return;\n      }\n\n      const THEME_ATTRS = [\n        'class',\n        'style',\n        'theme',\n        'color-scheme',\n        'data-theme',\n        'data-mode',\n        'data-bs-theme',\n        'data-color-scheme',\n        'data-color-mode',\n        'data-dark-mode',\n        'data-prefers-color-scheme'\n      ];\n\n      const observer = new content.MutationObserver(debouncedSample);\n      observer.observe(doc.documentElement, { attributes: true, attributeFilter: THEME_ATTRS });\n      observer.observe(doc.body, { attributes: true, attributeFilter: THEME_ATTRS });\n      content.__blended_addressbar_observer = observer;\n\n      if (doc.head) {\n        const isThemeHeadNode = (node) => {\n          if (!node || node.nodeType !== 1) return false;\n          const tag = node.localName;\n          if (tag === 'style') return true;\n          if (tag === 'meta') return String(node.getAttribute('name') || '').toLowerCase() === 'theme-color';\n          if (tag === 'link') return String(node.getAttribute('rel') || '').toLowerCase().includes('stylesheet');\n          return false;\n        };\n        const headObserver = new content.MutationObserver((records) => {\n          for (const rec of records) {\n            if (rec.type === 'childList') {\n              for (const n of rec.addedNodes) { if (isThemeHeadNode(n)) { debouncedSample(); return; } }\n              for (const n of rec.removedNodes) { if (isThemeHeadNode(n)) { debouncedSample(); return; } }\n            } else if (isThemeHeadNode(rec.target)) {\n              debouncedSample();\n              return;\n            }\n          }\n        });\n        headObserver.observe(doc.head, {\n          attributes: true,\n          attributeFilter: ['href', 'content', 'media', 'disabled'],\n          childList: true,\n          subtree: true\n        });\n        content.__blended_addressbar_head_observer = headObserver;\n      }\n    }\n\n    let paintFrame = 0;\n    let paintTimer = 0;\n\n    function sampleAfterPaint() {\n      if (paintTimer) return;\n      const run = () => {\n        if (!paintTimer) return;\n        content.clearTimeout(paintTimer);\n        content.cancelAnimationFrame?.(paintFrame);\n        paintTimer = 0;\n        paintFrame = 0;\n        sample(true);\n      };\n      paintTimer = content.setTimeout(run, 100);\n      if (typeof content.requestAnimationFrame === 'function') {\n        paintFrame = content.requestAnimationFrame(() => {\n          paintFrame = content.requestAnimationFrame(run);\n        });\n      }\n    }\n\n    function onPaint() {\n      if (content.document?.hidden) return;\n      const now = Date.now();\n      if (content.document.readyState === 'complete' && now >= postLoadPaintSampleUntil) return;\n      if (now - lastPaintSampleAt < MIN_PAINT_SAMPLE_INTERVAL_MS) return;\n      lastPaintSampleAt = now;\n      sample(false);\n    }\n\n    function rescheduleLoad() {\n      if (content.document?.hidden) return;\n      const now = Date.now();\n      if (now - lastRescheduleAt < 500) return;\n\n      lastRescheduleAt = now;\n      postLoadPaintSampleUntil = now + POST_LOAD_PAINT_SAMPLE_WINDOW_MS;\n      sampleAfterPaint();\n      if (postLoadRetryTimer) content.clearTimeout(postLoadRetryTimer);\n      postLoadRetryTimer = content.setTimeout(() => {\n        postLoadRetryTimer = 0;\n        sample(true);\n      }, 2000);\n    }\n\n    if (content.document.readyState === 'loading') {\n      content.document.addEventListener('DOMContentLoaded', sampleAfterPaint, {\n        capture: true,\n        once: true\n      });\n    }\n    sampleAfterPaint();\n\n    // CSS media queries can repaint without mutating DOM or metadata. Force a\n    // message so chrome can also refresh its pixel fallback when needed.\n    content.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => debouncedSample(true));\n    startObserving();\n    try {\n      addMessageListener(SAMPLE_REQUEST_MESSAGE, message => {\n        sample(message?.data?.force !== false);\n      });\n    } catch {}\n    content.document?.addEventListener('visibilitychange', () => {\n      if (!content.document.hidden) debouncedSample(false);\n    }, { capture: true });\n    content.addEventListener('MozAfterPaint', onPaint, { capture: true });\n    content.addEventListener('load', rescheduleLoad, { capture: true });\n    content.addEventListener('pageshow', rescheduleLoad, { capture: true });\n    content.__blended_addressbar_frame_inited = true;\n  } catch (error) {\n    try {\n      console.error('[blended-addressbar frame] init failed:', error);\n    } catch {}\n  }\n})();\n";

  function loadBlendedAddressbarModule(filename, options = {}) {
    const factory = INLINED_MODULE_FACTORIES[filename];
    if (typeof factory === 'function') {
      return factory(options);
    }
    throw new Error(`[blended-addressbar:urlbar] Unknown module: ${filename}`);
  }

  const {
    removeStylePropertyIfChanged,
    setStylePropertyIfChanged
  } = loadBlendedAddressbarModule('style-state.js');

  const {
    cleanupPaneCornerRadii,
    observePaneCornerRadii,
    schedulePaneCornerRadiiUpdate
  } = loadBlendedAddressbarModule('pane-layout.js', {
    chromeDoc,
    readBoolPref: (name, fallback) => readBoolPref(name, fallback),
    removeStylePropertyIfChanged,
    setStylePropertyIfChanged
  });

  const {
    getCachedColorSourceName,
    getColorSourceName,
    getColorSourcePolicy,
    getThemeSourceConfidence,
    isPixelThemeSource,
    isPreferredSemanticThemeSource,
    isRenderedThemeSource
  } = loadBlendedAddressbarModule('theme-source-policy.js');

  const {
    cssSupports,
    getPrefs,
    normalizeCssColor,
    normalizeCssLength,
    normalizeFrameShadowPreset,
    normalizeLoadbarMode,
    normalizeOpacity,
    normalizePercent,
    readBoolPref,
    readStringPref
  } = loadBlendedAddressbarModule('prefs.js', {
    getServices,
    window
  });

  const {
    chooseForeground,
    extractCssColor,
    getContrastRatio,
    getCssColorAlpha,
    getReadableForeground,
    getRelativeLuminance,
    hasVisibleColor,
    parseCssRgb
  } = loadBlendedAddressbarModule('color-utils.js', {
    cssSupports: (property, value) => cssSupports(property, value),
    sampledColorMinAlpha
  });

  const { getDominantSampleColor } = loadBlendedAddressbarModule('color-sampling.js');
  const { createLoadProgress, advanceLoadProgress, finishLoadProgress } = loadBlendedAddressbarModule('loadbar.js');

  function isWashiBlendedEnabled() {
    return readBoolPref(washiBlendedEnabledPref, true);
  }

  /**
   * Exposes the rendered tone of the blended header on :root so stylesheets can
   * swap artwork per scheme:
   *
   *   :root[data-blended-mode="dark"]  #my-image { ... }
   *   :root[data-blended-mode="light"] #my-image { ... }
   *
   * The mode follows the sampled *background* and reuses the 0.6 luminance
   * cut-off from chooseForeground() in color-utils.js, so it always matches
   * the light/dark foreground the header actually renders. When the background
   * uses a colour syntax parseCssRgb() cannot read (e.g. color(display-p3 ...)),
   * it falls back to the resolved foreground: light text means a dark header.
   * The attribute is absent when neither value yields a usable colour.
   */
  function setBlendedMode(background, foreground) {
    const root = chromeDoc.documentElement;
    const bgRgb = background ? parseCssRgb(background) : null;
    let mode = '';
    if (bgRgb) {
      mode = getRelativeLuminance(bgRgb) > 0.6 ? 'light' : 'dark';
    } else {
      const fgRgb = foreground ? parseCssRgb(foreground) : null;
      if (fgRgb) mode = getRelativeLuminance(fgRgb) > 0.5 ? 'dark' : 'light';
    }
    if (!mode) {
      if (root.hasAttribute('data-blended-mode')) root.removeAttribute('data-blended-mode');
      return;
    }
    if (root.getAttribute('data-blended-mode') !== mode) {
      root.setAttribute('data-blended-mode', mode);
    }
  }

  const bodyModeCache = new WeakMap();
  const SRGB_TO_LINEAR_LUT = (() => {
    const lut = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const v = i / 255;
      lut[i] = v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }
    return lut;
  })();
  let bodySampleCanvas = null;
  let bodySampleCtx = null;
  let bodySampleTimer = 0;
  let bodySampleSeq = 0;
  let bodySamplePendingHref = '';
  let bodySamplePendingForce = false;

  function readSwitchAnimationMode() {
    try {
      return getPrefs()?.getIntPref('zenwashi.tab.switch-animation', 1) ?? 1;
    } catch {
      return 1;
    }
  }

  function isBodyModeSampleNeeded() {
    const root = chromeDoc.documentElement;
    if (!root) return false;

    const inAnyFullscreen = root.hasAttribute('inFullscreen')
      || root.hasAttribute('inDOMFullscreen')
      || root.hasAttribute('macOSNativeFullscreen');
    const noPadding = root.getAttribute('zen-no-padding') === 'true';

    if (!inAnyFullscreen && !noPadding) {
      const shadowMode = readStringPref('zenwashi.content.shadow', 'medium');
      if (shadowMode === 'recessed' || shadowMode === 'recessed-deep') return true;
    }

    const switchMode = readSwitchAnimationMode();
    if ((switchMode === 8 || switchMode === 9) && gBrowser?.tabpanels?.getAttribute('zen-split-view') !== 'true') {
      return true;
    }

    if (isWashiBlendedEnabled()
      && readStringPref('zenwashi.urlbar.desk-edge', 'medium') !== 'off'
      && !inAnyFullscreen
      && !noPadding
      && root.getAttribute('zen-single-toolbar') !== 'true'
      && root.getAttribute('zen-compact-mode') !== 'true'
      && root.getAttribute('data-blended-split-bars') !== 'true') {
      return true;
    }

    return false;
  }

  function setBlendedBodyMode(mode) {
    const root = chromeDoc.documentElement;
    if (!mode) {
      if (root.hasAttribute('data-blended-body-mode')) root.removeAttribute('data-blended-body-mode');
      return;
    }
    if (root.getAttribute('data-blended-body-mode') !== mode) {
      root.setAttribute('data-blended-body-mode', mode);
    }
  }

  async function sampleActiveBodyMode(seq, browser, href) {
    if (chromeDoc.hidden || !isChromeWindowActive() || !isBodyModeSampleNeeded() || !browser || browser !== gBrowser?.selectedBrowser) return;
    if (isInternalPageThemeHref(href)) {
      setBlendedBodyMode('');
      return;
    }
    const wg = browser?.browsingContext?.currentWindowGlobal;
    if (!wg || typeof wg.drawSnapshot !== 'function') return;

    let bitmap = null;
    try {
      bitmap = await wg.drawSnapshot(null, 0.08, 'transparent');
      if (seq !== bodySampleSeq || browser !== gBrowser?.selectedBrowser || !isBodyModeSampleNeeded()) return;
      if (!bitmap || bitmap.width < 4 || bitmap.height < 4) return;

      const w = Math.min(64, Math.max(8, bitmap.width));
      const h = Math.min(48, Math.max(8, bitmap.height));
      if (!bodySampleCanvas) {
        bodySampleCanvas = chromeDoc.createElement('canvas');
        bodySampleCtx = bodySampleCanvas.getContext('2d', { willReadFrequently: true });
      }
      if (!bodySampleCtx) return;
      if (bodySampleCanvas.width !== w) bodySampleCanvas.width = w;
      if (bodySampleCanvas.height !== h) bodySampleCanvas.height = h;
      bodySampleCtx.clearRect(0, 0, w, h);
      bodySampleCtx.drawImage(bitmap, 0, 0, w, h);

      const data = bodySampleCtx.getImageData(0, 0, w, h).data;
      const yStart = Math.floor(h * 0.22);
      const yEnd = Math.max(yStart + 1, Math.floor(h * 0.92));
      const edgeBand = Math.max(2, Math.floor(w * 0.06));
      const bottomStart = Math.max(yStart, h - Math.max(2, Math.floor(h * 0.08)));
      let darkCount = 0;
      let totalCount = 0;

      const countPx = (px, py) => {
        const idx = (py * w + px) * 4;
        if (data[idx + 3] < 200) return;
        const lum = 0.2126 * SRGB_TO_LINEAR_LUT[data[idx]]
          + 0.7152 * SRGB_TO_LINEAR_LUT[data[idx + 1]]
          + 0.0722 * SRGB_TO_LINEAR_LUT[data[idx + 2]];
        if (lum < 0.22) darkCount++;
        totalCount++;
      };

      for (let py = yStart; py < yEnd; py++) {
        for (let dx = 0; dx < edgeBand; dx++) {
          countPx(dx, py);
          countPx(w - 1 - dx, py);
        }
      }
      const xStart = Math.floor(w * 0.12);
      const xEnd = Math.ceil(w * 0.88);
      for (let py = bottomStart; py < h; py++) {
        for (let px = xStart; px < xEnd; px += 2) {
          countPx(px, py);
        }
      }

      if (!totalCount) return;
      const mode = darkCount > (totalCount >> 1) ? 'dark' : 'light';
      bodyModeCache.set(browser, { href, mode, ts: Date.now() });
      setBlendedBodyMode(mode);
    } catch {
    } finally {
      if (bitmap && typeof bitmap.close === 'function') {
        try { bitmap.close(); } catch {}
      }
    }
  }

  function scheduleBodyModeSample(options = {}) {
    if (!isBodyModeSampleNeeded()) {
      if (bodySampleTimer) {
        clearTimeout(bodySampleTimer);
        bodySampleTimer = 0;
        bodySamplePendingHref = '';
        bodySamplePendingForce = false;
      }
      setBlendedBodyMode('');
      return;
    }
    const force = options?.force === true;
    const delay = Number.isFinite(options?.delay) ? options.delay : 120;
    const browser = gBrowser?.selectedBrowser || null;
    if (!browser) {
      setBlendedBodyMode('');
      return;
    }
    const href = getBrowserHref(browser);
    if (isInternalPageThemeHref(href)) {
      setBlendedBodyMode('');
      return;
    }
    const cached = bodyModeCache.get(browser);
    if (cached && cached.href === href) {
      setBlendedBodyMode(cached.mode);
      if (!force && Date.now() - cached.ts < 1500) return;
    }
    if (bodySampleTimer && bodySamplePendingHref === href && (!force || bodySamplePendingForce)) {
      return;
    }
    if (bodySampleTimer) clearTimeout(bodySampleTimer);
    bodySamplePendingHref = href;
    bodySamplePendingForce = force;
    const seq = ++bodySampleSeq;
    bodySampleTimer = setTimeout(() => {
      bodySampleTimer = 0;
      bodySamplePendingHref = '';
      bodySamplePendingForce = false;
      sampleActiveBodyMode(seq, browser, href);
    }, delay);
  }

  function setVar(value, foreground) {
    if (!isWashiBlendedEnabled()) {
      clearTabHeaderTheme();
      return;
    }
    const rootStyle = chromeDoc.documentElement.style;
    setStylePropertyIfChanged(rootStyle, '--zen-tab-header-background', value || 'transparent');
    if (foreground) {
      setStylePropertyIfChanged(rootStyle, '--zen-tab-header-foreground', foreground);
    } else {
      removeStylePropertyIfChanged(rootStyle, '--zen-tab-header-foreground');
    }
    setBlendedMode(value, foreground);
    scheduleBodyModeSample();
  }

  function clearTabHeaderTheme() {
    const rootStyle = chromeDoc.documentElement.style;
    removeStylePropertyIfChanged(rootStyle, '--zen-tab-header-background');
    removeStylePropertyIfChanged(rootStyle, '--zen-tab-header-foreground');
    if (bodySampleTimer) {
      clearTimeout(bodySampleTimer);
      bodySampleTimer = 0;
    }
    const root = chromeDoc.documentElement;
    if (root.hasAttribute('data-blended-mode')) root.removeAttribute('data-blended-mode');
    if (root.hasAttribute('data-blended-body-mode')) root.removeAttribute('data-blended-body-mode');
  }

  function setThemeDebugAttributes(reason = '', theme = null, href = '') {
    if (!DEBUG_THEME) return;

    const root = chromeDoc.documentElement;
    root.setAttribute('data-blended-addressbar-theme-reason', reason || '');
    root.setAttribute('data-blended-addressbar-theme-bridge', theme?.bridge || '');
    root.setAttribute('data-blended-addressbar-theme-source', theme?.source || '');
    root.setAttribute('data-blended-addressbar-theme-bg', theme?.bg || '');
    root.setAttribute('data-blended-addressbar-theme-fg', theme?.fg || '');
    root.setAttribute('data-blended-addressbar-theme-href', href || theme?.href || '');
  }

  function isPageThemeEligibleHref(href) {
    return /^(https?|file):/i.test(String(href || ''));
  }

  function isInternalPageThemeHref(href) {
    return /^(about|chrome):/i.test(String(href || ''));
  }

  function getTranslucentHeaderColor(bg, opacity = internalPageHeaderOpacity) {
    const rgb = parseCssRgb(bg);
    if (rgb) return rgbaToCss({ ...rgb, a: opacity });
    return `color-mix(in srgb, ${bg} ${Math.round(opacity * 100)}%, transparent)`;
  }

  function getNeutralHeaderShade(browser, source = 'unknown-page') {
    const normalizedScheme = getCurrentThemeColorScheme();
    const shade = normalizedScheme === 'light'
      ? { r: 255, g: 255, b: 255, a: unknownPageHeaderOpacity }
      : { r: 0, g: 0, b: 0, a: unknownPageHeaderOpacity };

    return {
      bg: rgbaToCss(shade),
      fg: normalizedScheme === 'light' ? 'rgba(11, 13, 16, 0.82)' : 'rgba(245, 247, 251, 0.90)',
      bridge: 'chrome',
      href: getBrowserHref(browser),
      source
    };
  }

  function getCurrentThemeColorScheme() {
    const rootStyle = getComputedStyle(chromeDoc.documentElement);
    const colorScheme = rootStyle.getPropertyValue('--toolbar-color-scheme') || rootStyle.colorScheme;
    const normalizedScheme = String(colorScheme || '').trim().toLowerCase();
    if (normalizedScheme === 'light' || normalizedScheme === 'dark') return normalizedScheme;

    try {
      return window.matchMedia?.('(prefers-color-scheme: light)')?.matches ? 'light' : 'dark';
    } catch {}

    return chromeDoc.documentElement.hasAttribute('zen-should-be-dark-mode') ? 'dark' : 'light';
  }

  function getInternalPageTheme(browser) {
    const href = getBrowserHref(browser);
    if (!isInternalPageThemeHref(href)) return null;

    const doc = browser?.contentDocument || null;
    const view = doc?.defaultView || null;
    const canvasTheme = doc && view ? getDocumentCanvasTheme(doc, view) : null;
    const fallbackTheme = canvasTheme?.bg ? canvasTheme : getChromeContrastFallbackTheme(browser, 'internal-page-fallback');
    if (!fallbackTheme?.bg) return null;

    const bgRgb = parseCssRgb(fallbackTheme.bg);
    const fg = getReadableForeground(fallbackTheme.bg, [
      fallbackTheme.fg || null,
      bgRgb ? chooseForeground(bgRgb) : null
    ]);

    return {
      bg: getTranslucentHeaderColor(fallbackTheme.bg),
      fg,
      bridge: fallbackTheme.bridge || 'chrome',
      href,
      source: 'internal-page'
    };
  }

  function clearAdaptivePageTheme(reason = 'ineligible-url') {
    const href = getBrowserHref(gBrowser?.selectedBrowser || null);
    clearPendingThemeCandidate();
    resetThemeArbitration(href);
    lastAppliedTheme = null;
    lastThemeKey = null;
    lastCss = null;
    clearTabHeaderTheme();
    restoreNativeZenTheme();
    clearWindowTintBackground();
    chromeDoc.documentElement.style.removeProperty('--blended-addressbar-frame-background');
    setPageLoadbarColors(null);
    setThemeDebugAttributes(reason, null, href);
  }

  function applyInternalPageTheme(browser, reason = 'internal-page') {
    const href = getBrowserHref(browser);
    const resolvedTheme = getInternalPageTheme(browser);
    const theme = resolvedTheme?.bg
      ? resolvedTheme
      : (lastAppliedTheme?.source === 'internal-page' && lastAppliedTheme?.href === href ? lastAppliedTheme : null);
    if (!theme?.bg) {
      clearAdaptivePageTheme(reason);
      return false;
    }

    const key = getThemeKey(theme);
    if (key === lastThemeKey) {
      lastAppliedTheme = theme;
      return true;
    }

    clearPendingThemeCandidate();
    resetThemeArbitration(href);
    restoreNativeZenTheme();
    clearWindowTintBackground();
    chromeDoc.documentElement.style.removeProperty('--blended-addressbar-frame-background');

    lastAppliedTheme = theme;
    lastThemeKey = key;
    lastCss = theme.bg;
    setVar(theme.bg, theme.fg);
    setPageLoadbarColors(theme);
    setThemeDebugAttributes(reason, theme, href);

    return true;
  }

  function applyHeaderOnlyTheme(browser, theme, reason = 'header-only', expectedHref = null) {
    if (!theme?.bg || !browser || browser !== gBrowser?.selectedBrowser) return false;
    if (expectedHref && getBrowserHref(browser) !== expectedHref) return false;

    const href = getBrowserHref(browser);
    const key = getThemeKey(theme);
    if (key === lastThemeKey && getCurrentFrameBackground() === 'transparent') {
      lastAppliedTheme = theme;
      return true;
    }

    clearPendingThemeCandidate();
    resetThemeArbitration(href);
    restoreNativeZenTheme();
    clearWindowTintBackground();
    setStylePropertyIfChanged(chromeDoc.documentElement.style, '--blended-addressbar-frame-background', 'transparent', 'important');

    lastAppliedTheme = theme;
    lastThemeKey = key;
    lastCss = theme.bg;
    setVar(theme.bg, theme.fg);
    setPageLoadbarColors(theme);
    setThemeDebugAttributes(reason, theme, href);

    return true;
  }

  function applyTheme(theme, reason) {
    if (!theme) return;

    lastAppliedTheme = theme;
    setVar(theme.bg, theme.fg);
    applyNativeZenTheme(theme, reason);
    setPageLoadbarColors(theme);

    if (!DEBUG_THEME) return;

    setThemeDebugAttributes(reason, theme, theme.href || '');

    console.info('[blended-addressbar:urlbar] Theme resolved', {
      reason,
      href: theme.href,
      bridge: theme.bridge,
      source: theme.source,
      bg: theme.bg,
      fg: theme.fg,
      candidates: theme.candidates || null
    });
  }

  function rememberNativeZenThemeOriginals(root) {
    if (nativeZenThemeOriginals) return;

    nativeZenThemeOriginals = {
      attributes: {
        'zen-should-be-dark-mode': {
          hadValue: root.hasAttribute('zen-should-be-dark-mode'),
          value: root.getAttribute('zen-should-be-dark-mode')
        }
      },
      properties: nativeZenThemeProperties.map(name => ({
        name,
        priority: root.style.getPropertyPriority(name),
        value: root.style.getPropertyValue(name)
      }))
    };
  }

  function restoreNativeZenTheme() {
    if (!nativeZenThemeOriginals) return;

    const root = chromeDoc.documentElement;
    for (const property of nativeZenThemeOriginals.properties) {
      if (property.value) {
        root.style.setProperty(property.name, property.value, property.priority);
      } else {
        root.style.removeProperty(property.name);
      }
    }

    for (const [name, attribute] of Object.entries(nativeZenThemeOriginals.attributes)) {
      if (attribute.hadValue) {
        root.setAttribute(name, attribute.value);
      } else {
        root.removeAttribute(name);
      }
    }

    nativeZenThemeOriginals = null;
    clearWindowTintBackground(root);
    root.style.removeProperty('--blended-addressbar-frame-background');
    if (DEBUG_THEME) {
      root.setAttribute('data-blended-addressbar-native-theme', 'restored');
    } else if (root.hasAttribute('data-blended-addressbar-native-theme')) {
      root.removeAttribute('data-blended-addressbar-native-theme');
    }
    for (const attribute of nativeZenThemeDebugAttributes) {
      if (root.hasAttribute(attribute)) root.removeAttribute(attribute);
    }
  }

  function getWindowTintBackground(bg, tintStrengthPercent) {
    return `color-mix(in srgb, ${bg} ${tintStrengthPercent}%, transparent)`;
  }

  function getZenBrowserBackground() {
    return chromeDoc.getElementById('zen-browser-background');
  }

  function clearWindowTintBackground(root = chromeDoc.documentElement) {
    root.style.removeProperty('--blended-addressbar-window-tint-background');
    getZenBrowserBackground()?.style.removeProperty('--blended-addressbar-window-tint-background');
  }

  function setWindowTintBackground(tintBackground, root = chromeDoc.documentElement) {
    setStylePropertyIfChanged(root.style, '--blended-addressbar-window-tint-background', tintBackground, 'important');
    setStylePropertyIfChanged(getZenBrowserBackground()?.style, '--blended-addressbar-window-tint-background', tintBackground, 'important');
  }

  function getCurrentFrameBackground(root = chromeDoc.documentElement) {
    return String(root.style.getPropertyValue('--blended-addressbar-frame-background') || '').trim();
  }

  function applyNativeZenTheme(theme, reason = '') {
    const root = chromeDoc.documentElement;

    if (!readWindowTintEnabled()) {
      restoreNativeZenTheme();
      if (DEBUG_THEME) root.setAttribute('data-blended-addressbar-native-theme', 'disabled');
      return;
    }

    if (!hasVisibleColor(theme?.bg)) {
      restoreNativeZenTheme();
      if (DEBUG_THEME) root.setAttribute('data-blended-addressbar-native-theme', 'no-background');
      return;
    }

    const bg = theme.bg;
    const tintStrengthPercent = readWindowTintStrengthPercent();
    const tintBackground = getWindowTintBackground(bg, tintStrengthPercent);

    rememberNativeZenThemeOriginals(root);
    setWindowTintBackground(tintBackground, root);
    setStylePropertyIfChanged(root.style, '--blended-addressbar-frame-background', tintBackground, 'important');
    if (DEBUG_THEME) {
      root.setAttribute('data-blended-addressbar-native-theme', 'applied');
      root.setAttribute('data-blended-addressbar-native-theme-bg', bg);
      root.setAttribute('data-blended-addressbar-native-theme-tint', tintBackground);
      root.setAttribute('data-blended-addressbar-native-theme-opacity', String(tintStrengthPercent / 100));
      root.setAttribute('data-blended-addressbar-native-theme-reason', reason || '');
    }
  }

  function getBrowserHref(browser) {
    return browser?.currentURI?.spec || '';
  }

  function normalizeAlphaForKey(alpha) {
    const value = Number(alpha);
    if (!Number.isFinite(value)) return '1';

    const clamped = Math.max(0, Math.min(1, value));
    return String(Math.round(clamped * 1000) / 1000);
  }

  function getHexColorAlphaForKey(value) {
    const hex = String(value || '').trim().match(/^#([0-9a-f]{4}|[0-9a-f]{8})$/i);
    if (!hex) return null;

    const raw = hex[1];
    const alpha = raw.length === 4
      ? parseInt(`${raw[3]}${raw[3]}`, 16)
      : parseInt(raw.slice(6, 8), 16);
    return Number.isFinite(alpha) ? alpha / 255 : null;
  }

  function normalizeThemeColorForKey(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';

    const rgb = parseCssRgb(raw);
    if (!rgb) return raw.toLowerCase().replace(/\s+/g, ' ');

    const alpha = normalizeAlphaForKey(getHexColorAlphaForKey(raw) ?? getCssColorAlpha(raw) ?? 1);
    return `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha})`;
  }

  function getThemeKey(theme) {
    return `${normalizeThemeColorForKey(theme?.bg)}|${normalizeThemeColorForKey(theme?.fg)}`;
  }

  function withStableForeground(theme, fallbackTheme = lastAppliedTheme) {
    if (!theme?.bg) return theme;
    if (hasVisibleColor(theme?.fg)) return theme;

    const bgRgb = parseCssRgb(theme.bg);
    const foreground = getReadableForeground(theme.bg, [
      fallbackTheme?.fg || null,
      bgRgb ? chooseForeground(bgRgb) : null
    ]);
    if (!foreground) return theme;

    return {
      ...theme,
      fg: foreground
    };
  }

  function clearPendingThemeCandidate() {
    if (themeApplyState.pendingTimer) clearTimeout(themeApplyState.pendingTimer);
    themeApplyState.pendingTimer = 0;
    themeApplyState.pending = null;
  }

  function clearDelayedThemeFallback() {
    if (delayedThemeFallbackTimer) clearTimeout(delayedThemeFallbackTimer);
    delayedThemeFallbackTimer = 0;
  }

  function resetThemeArbitration(href = '') {
    clearPendingThemeCandidate();
    clearDelayedThemeFallback();
    themeApplyState.href = href;
    themeApplyState.applied = null;
  }

  function ensureThemeArbitrationHref(href) {
    if (themeApplyState.href !== href) {
      resetThemeArbitration(href);
    }
  }

  function createResolveContext(browser, options = {}) {
    const loading = options.loading ?? isLoadingThemeFor(browser);

    return {
      appliedConfidence: options.appliedConfidence ?? themeApplyState.applied?.confidence ?? -1,
      browser,
      boostActive: options.boostActive ?? isZenBoostActive(),
      deferNonVisual: Boolean(options.deferNonVisual),
      fastOnly: Boolean(options.fastOnly),
      loading,
      now: options.now ?? Date.now(),
      pendingKey: options.pendingKey ?? (themeApplyState.pending?.key || ''),
      pendingSince: options.pendingSince ?? (themeApplyState.pending?.since || 0),
      phase: options.phase || (loading ? 'loading' : 'settled'),
      requirePixel: options.requirePixel ?? (options.boostActive ?? isZenBoostActive()),
      requireRendered: options.requireRendered ?? (options.boostActive ?? isZenBoostActive()),
      stableDelay: options.stableDelay ?? fallbackThemeStableDelayMs
    };
  }

  function shouldSkipFastLoadingTheme(theme, resolveContext) {
    if (resolveContext.requirePixel && !isPixelThemeSource(theme)) return true;

    return resolveContext.fastOnly
      && resolveContext.loading
      && !isRenderedThemeSource(theme.source)
      && !isPreferredSemanticThemeSource(theme.source);
  }

  function shouldApplyThemeCandidate(theme, options = {}) {
    if (!theme?.bg) return { action: 'ignore', confidence: 0, key: '' };

    const {
      appliedConfidence = themeApplyState.applied?.confidence ?? -1,
      deferNonVisual = false,
      loading = false,
      now = Date.now(),
      pendingKey = themeApplyState.pending?.key || '',
      pendingSince = themeApplyState.pending?.since || 0,
      requirePixel = false,
      requireRendered = false,
      stableDelay = fallbackThemeStableDelayMs
    } = options;
    const confidence = getThemeSourceConfidence(theme);
    const key = `${getThemeKey(theme)}|${theme.source || ''}`;
    const source = theme.source || '';
    const replacingHostCache = themeApplyState.applied?.source === 'host-cache'
      && source !== 'host-cache'
      && confidence > 0;
    const requirePixelTheme = requirePixel && !isPixelThemeSource(theme);
    if (requirePixelTheme) {
      return { action: 'ignore', confidence, key };
    }

    const requireRenderedTheme = requireRendered && !isRenderedThemeSource(theme);
    if (requireRenderedTheme) {
      return { action: 'ignore', confidence, key };
    }

    const deferForVisualSample = deferNonVisual
      && !replacingHostCache
      && !isRenderedThemeSource(source);

    if (deferForVisualSample) {
      if (!loading && appliedConfidence >= 0 && confidence < appliedConfidence) {
        return { action: 'ignore', confidence, key };
      }

      if (pendingKey === key && pendingSince && now - pendingSince >= stableDelay) {
        return { action: 'apply', confidence, key };
      }

      return { action: 'defer', confidence, key };
    }

    if (!loading) {
      return replacingHostCache || confidence >= appliedConfidence
        ? { action: 'apply', confidence, key }
        : { action: 'ignore', confidence, key };
    }

    if (!replacingHostCache && appliedConfidence >= 0
      && (confidence < appliedConfidence || (confidence === appliedConfidence && !isPixelThemeSource(theme)))) {
      return { action: 'ignore', confidence, key };
    }

    if (confidence >= immediateThemeConfidenceMin) {
      return { action: 'apply', confidence, key };
    }

    if (pendingKey === key && pendingSince && now - pendingSince >= stableDelay) {
      return { action: 'apply', confidence, key };
    }

    return { action: 'defer', confidence, key };
  }

  function getThemeHostKey(href) {
    try {
      const url = new URL(String(href || ''));
      return /^(https?):$/i.test(url.protocol) && url.hostname
        ? url.hostname.toLowerCase()
        : null;
    } catch {}

    return null;
  }

  function getThemePageKey(href) {
    try {
      const url = new URL(String(href || ''));
      if (/^(https?|file):$/i.test(url.protocol)) return `${url.origin}${url.pathname}`;
    } catch {}

    return String(href || '');
  }

  function sanitizePageTheme(theme, href) {
    if (!theme?.bg || !isPageThemeEligibleHref(href)) return null;
    if (theme.source === 'host-cache' || theme.source === 'page-cache') return null;
    if (getThemeSourceConfidence(theme) < 2) return null;

    return {
      bg: theme.bg,
      fg: theme.fg || null,
      bridge: theme.bridge || 'cache',
      href,
      source: theme.source || ''
    };
  }

  function cachePageTheme(theme, href) {
    const key = getThemePageKey(href);
    const cachedTheme = sanitizePageTheme(theme, href);
    if (!key || !cachedTheme) return;

    if (pageThemeCache.has(key)) pageThemeCache.delete(key);
    pageThemeCache.set(key, {
      savedAt: Date.now(),
      theme: cachedTheme
    });

    while (pageThemeCache.size > pageThemeCacheMaxEntries) {
      pageThemeCache.delete(pageThemeCache.keys().next().value);
    }
  }

  function getCachedPageTheme(browser) {
    const href = getBrowserHref(browser);
    const key = getThemePageKey(href);
    if (!key) return null;

    const entry = pageThemeCache.get(key);
    if (!entry?.theme?.bg) return null;

    pageThemeCache.delete(key);
    pageThemeCache.set(key, entry);
    return {
      ...entry.theme,
      href,
      cachedAt: entry.savedAt
    };
  }

  function cacheTheme(browser, theme) {
    if (!browser || !theme?.bg) return;

    const href = theme.href || getBrowserHref(browser);

    themeCache.set(browser, {
      href,
      theme
    });
    cachePageTheme(theme, href);
  }

  function getCachedTargetTheme(browser) {
    const cached = browser ? themeCache.get(browser) : null;
    if (cached
      && cached.href === getBrowserHref(browser)
      && cached.theme?.bg
      && cached.theme.source !== 'host-cache') {
      return cached.theme;
    }

    return getCachedPageTheme(browser);
  }

  function getSameHostRetainedTheme(expectedHref) {
    const expectedHost = getThemeHostKey(expectedHref);
    const previousHost = getThemeHostKey(lastAppliedTheme?.href);
    if (!expectedHost) return null;
    if (previousHost !== expectedHost) return null;

    if (!lastAppliedTheme?.bg || !isPageThemeEligibleHref(expectedHref)) return null;
    if (lastAppliedTheme.source === 'host-cache' || getThemeSourceConfidence(lastAppliedTheme) < 2) return null;

    return {
      bg: lastAppliedTheme.bg,
      fg: lastAppliedTheme.fg || null,
      bridge: lastAppliedTheme.bridge || 'cache',
      href: expectedHref,
      source: 'host-cache',
      cachedSource: lastAppliedTheme.source || ''
    };
  }

  function isZenBoostActive() {
    return chromeDoc.getElementById('zen-site-data-icon-button')?.hasAttribute('boosting') || false;
  }

  function clearActivePageThemeCache(browser = gBrowser?.selectedBrowser || null) {
    if (!browser) return;

    const href = getBrowserHref(browser);
    themeCache.delete(browser);

    const pageKey = getThemePageKey(href);
    if (pageKey) pageThemeCache.delete(pageKey);

    clearPendingThemeCandidate();
  }

  function handleZenBoostStateChange() {
    const nextBoostActive = isZenBoostActive();
    if (nextBoostActive === lastZenBoostActive) return;

    lastZenBoostActive = nextBoostActive;
    const browser = gBrowser?.selectedBrowser || null;
    clearActivePageThemeCache(browser);
    requestPersistentFrameTheme(browser, true);
    scheduleActiveUpdate({ reason: 'zen-boost-change', skipToolbarFallback: true });
  }

  function observeZenBoostState() {
    const button = chromeDoc.getElementById('zen-site-data-icon-button');
    if (!button || typeof MutationObserver === 'undefined') {
      setTimeout(observeZenBoostState, 500);
      return;
    }

    lastZenBoostActive = isZenBoostActive();
    if (zenBoostMutationObserver) zenBoostMutationObserver.disconnect();
    zenBoostMutationObserver = new MutationObserver(handleZenBoostStateChange);
    zenBoostMutationObserver.observe(button, {
      attributes: true,
      attributeFilter: ['boosting']
    });
  }

  function clearThemeCache(reason = 'clear-cache') {
    themeCache = new WeakMap();
    pageThemeCache = new Map();
    lastThemeKey = null;
    lastCss = null;
    cachedChromeFallbackKey = '';
    cachedChromeFallbackTheme = null;
    clearPendingThemeCandidate();
    resetThemeArbitration(getBrowserHref(gBrowser?.selectedBrowser || null));

    if (DEBUG_THEME) {
      const root = chromeDoc.documentElement;
      root.setAttribute('data-blended-addressbar-cache-cleared-at', String(Date.now()));
      root.setAttribute('data-blended-addressbar-cache-clear-reason', reason);
    }
  }

  function isLoadingThemeFor(browser) {
    return !!browser
      && browser === loadingThemeBrowser
      && !!loadingThemeStartedAt
      && getBrowserHref(browser) === loadingThemeHref;
  }

  function applyThemeCandidateNow(browser, theme, reason, expectedHref, decision) {
    cacheTheme(browser, theme);
    clearPendingThemeCandidate();
    clearDelayedThemeFallback();

    const key = getThemeKey(theme);
    themeApplyState.applied = {
      confidence: decision.confidence,
      href: getBrowserHref(browser),
      key,
      source: theme.source || ''
    };

    if (key === lastThemeKey) {
      lastAppliedTheme = theme;
      return true;
    }

    lastThemeKey = key;
    lastCss = theme.bg;
    applyTheme(theme, reason);

    return true;
  }

  function queueStableThemeCandidate(browser, theme, reason, expectedHref, decision, options = {}) {
    const href = getBrowserHref(browser);
    const now = Date.now();
    const resolveContext = createResolveContext(browser, options);
    const loading = resolveContext.loading;
    const requirePixel = resolveContext.requirePixel;
    const requireRendered = resolveContext.requireRendered;
    const stableDelay = resolveContext.stableDelay;
    const pending = themeApplyState.pending;
    const sameCandidate = pending?.href === href && pending.key === decision.key;
    const since = sameCandidate ? pending.since : now;

    if (themeApplyState.pendingTimer) clearTimeout(themeApplyState.pendingTimer);
    themeApplyState.pending = {
      confidence: decision.confidence,
      expectedHref,
      href,
      key: decision.key,
      options: {
        deferNonVisual: Boolean(options.deferNonVisual),
        loading,
        requirePixel,
        requireRendered,
        stableDelay
      },
      reason,
      since,
      theme
    };

    const elapsed = now - since;
    const remaining = Math.max(0, stableDelay - elapsed);
    themeApplyState.pendingTimer = setTimeout(() => {
      const queued = themeApplyState.pending;
      if (!queued || queued.key !== decision.key || queued.href !== getBrowserHref(browser)) return;
      void applyResolvedTheme(browser, queued.theme, queued.reason, queued.expectedHref, {
        deferNonVisual: queued.options?.deferNonVisual ?? false,
        loading: queued.options?.loading ?? true,
        requirePixel: queued.options?.requirePixel ?? false,
        requireRendered: queued.options?.requireRendered ?? false,
        stableDelay: queued.options?.stableDelay ?? fallbackThemeStableDelayMs,
        now: Date.now()
      });
    }, remaining);
  }

  function readColorStabilityProfile() {
    const raw = String(readStringPref(colorStabilityPref, 'balanced')).trim().toLowerCase();
    return colorStabilityProfiles[raw] || colorStabilityProfiles.balanced;
  }

  function colorChannelDelta(a, b) {
    if (!a || !b) return 255;
    return Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));
  }

  /*
   * 返回 true = 这次采样先别上色。
   * 只对"连续采样"这条路径生效（persistent-frame / sampler / sampler-fallback）；
   * 导航、切标签、加载完成这些事件型更新不受影响，保证该变的时候立刻变。
   */
  function shouldDeferContinuousTheme(theme, browser, reason) {
    if (!continuousThemeReasons.has(reason)) return false;

    const href = getBrowserHref(browser);
    // 只有对「当前已上色的同一页面」的连续跳变才启用死区与防抖；
    // 刚切到新页面或尚未拿到首个非 host-cache 样本时立即放行，防止静态页首次精确采样被吞。
    if (!lastAppliedTheme?.bg || lastAppliedTheme.href !== href || lastAppliedTheme.source === 'host-cache') {
      stableColorCandidate = null;
      return false;
    }

    const profile = readColorStabilityProfile();
    if (!profile.threshold || !profile.confirmations) return false;

    const rgb = parseCssRgb(theme?.bg);
    if (!rgb) return false;

    if (stableColorCandidate && stableColorCandidate.href !== href) stableColorCandidate = null;

    const appliedRgb = parseCssRgb(lastAppliedTheme.bg);
    if (appliedRgb && colorChannelDelta(appliedRgb, rgb) <= profile.threshold) {
      // 和当前已经上色的颜色几乎一样：死区，直接丢掉
      stableColorCandidate = null;
      return true;
    }

    const sameCandidate = !!stableColorCandidate
      && colorChannelDelta(stableColorCandidate.rgb, rgb) <= profile.threshold;
    stableColorCandidate = sameCandidate
      ? { count: stableColorCandidate.count + 1, href, rgb }
      : { count: 1, href, rgb };

    if (stableColorCandidate.count >= profile.confirmations) {
      stableColorCandidate = null;
      return false;
    }

    return true;
  }

  function applyResolvedTheme(browser, theme, reason, expectedHref = null, options = {}) {
    if (!theme?.bg || !browser || browser !== gBrowser?.selectedBrowser) return false;
    if (expectedHref && getBrowserHref(browser) !== expectedHref) return false;
    if (expectedHref && theme.href && theme.href !== expectedHref) return false;

    const foregroundTheme = withStableForeground(theme);
    const visibleTheme = hasVisibleColor(foregroundTheme.bg)
      ? foregroundTheme
      : getChromeContrastFallbackTheme(browser, 'chrome-contrast-fallback');

    const href = getBrowserHref(browser);
    ensureThemeArbitrationHref(href);

    if (shouldDeferContinuousTheme(visibleTheme, browser, reason)) return false;

    const resolveContext = createResolveContext(browser, options);
    const decision = shouldApplyThemeCandidate(visibleTheme, resolveContext);

    if (decision.action === 'ignore') return false;
    if (decision.action === 'defer') {
      queueStableThemeCandidate(browser, visibleTheme, reason, expectedHref, decision, resolveContext);
      return false;
    }

    return applyThemeCandidateNow(browser, visibleTheme, reason, expectedHref, decision);
  }

  function hasFreshAppliedTheme(expectedHref) {
    const applied = themeApplyState.applied;
    return !!applied
      && applied.href === expectedHref
      && applied.source !== 'host-cache';
  }

  function scheduleDelayedThemeFallback(browser, theme, reason, expectedHref, options = {}) {
    if (!theme?.bg || !browser) return false;

    clearDelayedThemeFallback();
    delayedThemeFallbackTimer = setTimeout(() => {
      delayedThemeFallbackTimer = 0;
      if (browser !== gBrowser?.selectedBrowser) return;
      if (expectedHref && getBrowserHref(browser) !== expectedHref) return;
      if (hasFreshAppliedTheme(expectedHref)) return;

      if (options.headerOnly) {
        applyHeaderOnlyTheme(browser, theme, reason, expectedHref);
        return;
      }

      applyResolvedTheme(browser, theme, reason, expectedHref, {
        ...options,
        loading: isLoadingThemeFor(browser)
      });
    }, options.delay ?? rememberedThemeFallbackDelayMs);

    return true;
  }

  function readWindowTintEnabled() {
    return readBoolPref(windowTintEnabledPref, false);
  }

  function readWindowTintStrengthPercent() {
    return normalizePercent(readStringPref(windowTintStrengthPref, String(defaultWindowTintStrengthPercent)), defaultWindowTintStrengthPercent, 0, 100);
  }

  function setPageLoadbarColors(theme) {
    const rootStyle = chromeDoc.documentElement.style;
    if (hasVisibleColor(theme?.bg)) {
      setStylePropertyIfChanged(rootStyle, '--blended-addressbar-page-loadbar-background', theme.bg);
    } else {
      removeStylePropertyIfChanged(rootStyle, '--blended-addressbar-page-loadbar-background');
    }

    if (hasVisibleColor(theme?.fg)) {
      setStylePropertyIfChanged(rootStyle, '--blended-addressbar-page-loadbar-foreground', theme.fg);
      return;
    }

    const bgRgb = parseCssRgb(theme?.bg);
    if (bgRgb) {
      setStylePropertyIfChanged(rootStyle, '--blended-addressbar-page-loadbar-foreground', chooseForeground(bgRgb));
    } else {
      removeStylePropertyIfChanged(rootStyle, '--blended-addressbar-page-loadbar-foreground');
    }
  }

  function applyFramePrefs() {
    const root = chromeDoc.documentElement;
    const rootStyle = root.style;
    const blendedOn = isWashiBlendedEnabled();
    if (blendedOn) root.setAttribute('data-zenwashi-blended', 'true');
    else root.removeAttribute('data-zenwashi-blended');
    const radius = readBoolPref(frameRadiusDisabledPref, false)
      ? '0px'
      : normalizeCssLength(readStringPref(washiContentRadiusPref, readStringPref(frameRadiusPref, '18px')), '18px');
    const gap = readBoolPref(framePaddingDisabledPref, false)
      ? '0px'
      : normalizeCssLength(readStringPref(washiContentMarginPref, readStringPref(frameGapPref, '10px')), '10px');
    const tabRadius = normalizeCssLength(readStringPref(washiTabRadiusPref, '8px'), '8px');
    const essentialsRadius = normalizeCssLength(readStringPref(washiEssentialsRadiusPref, '8px'), '8px');
    const shadowPreset = normalizeFrameShadowPreset(readStringPref(frameShadowPref, 'standard'));

    setStylePropertyIfChanged(rootStyle, '--blended-addressbar-frame-radius', radius);
    setStylePropertyIfChanged(rootStyle, '--blended-addressbar-frame-gap', gap);
    setStylePropertyIfChanged(rootStyle, '--zenwashi-tab-radius', tabRadius);
    setStylePropertyIfChanged(rootStyle, '--zenwashi-essentials-radius', essentialsRadius);
    root.setAttribute('data-blended-addressbar-frame-shadow', shadowPreset);
    for (const id of ['zen-appcontent-wrapper', 'zen-tabbox-wrapper']) {
      const frame = chromeDoc.getElementById(id);
      if (!frame || frame.querySelector(':scope > .blended-addressbar-frame-highlight')) continue;
      const highlight = chromeDoc.createElement('div');
      highlight.className = 'blended-addressbar-frame-highlight';
      highlight.setAttribute('aria-hidden', 'true');
      frame.appendChild(highlight);
    }

    if (DEBUG_THEME) {
      root.setAttribute('data-blended-addressbar-frame-radius', radius);
      root.setAttribute('data-blended-addressbar-frame-gap', gap);
    }
  }

  function observeFramePrefs() {
    const prefs = getPrefs();
    if (!prefs?.addObserver) return;

    const observer = {
      observe(_subject, topic, prefName) {
        const changed = String(prefName || '');
        if (topic === 'nsPref:changed' && changed === 'zen.view.compact.hide-toolbar') {
          schedulePaneCornerRadiiUpdate();
        }
        if (topic === 'nsPref:changed' && (framePrefNames.has(changed) || changed === washiContentRadiusPref || changed === washiContentMarginPref || changed === washiTabRadiusPref || changed === washiEssentialsRadiusPref)) {
          applyFramePrefs();
          schedulePaneCornerRadiiUpdate();
        }
        if (topic === 'nsPref:changed' && changed === washiBlendedEnabledPref) {
          applyFramePrefs();
          scheduleSplitAddressbars();
          schedulePaneCornerRadiiUpdate();
          refreshLiveSampling();
          if (isWashiBlendedEnabled()) {
            void updateActive({ reason: 'washi-blended-enabled' });
          } else {
            clearAdaptivePageTheme('washi-blended-disabled');
          }
        }
        if (topic === 'nsPref:changed' && (changed === washiSamplingModePref || changed === 'zenwashi.urlbar.desk-edge' || changed === 'zenwashi.content.shadow' || changed === 'zenwashi.tab.switch-animation')) {
          if (changed === washiSamplingModePref) refreshLiveSampling();
          scheduleBodyModeSample({ force: false, delay: 60 });
        }
      }
    };

    try {
      prefs.addObserver(addressbarPrefBranch, observer);
      prefs.addObserver(washiPrefBranch, observer);
      prefs.addObserver('zen.view.compact.hide-toolbar', observer);
      if (typeof addUnloadListener === 'function') {
        addUnloadListener(() => {
          try {
            prefs.removeObserver(addressbarPrefBranch, observer);
            prefs.removeObserver(washiPrefBranch, observer);
            prefs.removeObserver('zen.view.compact.hide-toolbar', observer);
          } catch {}
        });
      }
    } catch {}
  }

  function observeNativeZenThemePrefs() {
    const prefs = getPrefs();
    if (!prefs?.addObserver) return;

    const observer = {
      observe(_subject, topic, prefName) {
        const changedPref = String(prefName || '');
        if (topic !== 'nsPref:changed'
          || (changedPref !== windowTintEnabledPref
            && changedPref !== windowTintStrengthPref)) {
          return;
        }

        if (readWindowTintEnabled()) {
          if (lastAppliedTheme) {
            applyNativeZenTheme(lastAppliedTheme, 'window-tint-pref-enabled');
          } else {
            void updateActive({ reason: 'window-tint-enabled' });
          }
        } else {
          restoreNativeZenTheme();
        }
      }
    };

    try {
      prefs.addObserver(addressbarPrefBranch, observer);
      if (typeof addUnloadListener === 'function') {
        addUnloadListener(() => {
          try {
            prefs.removeObserver(addressbarPrefBranch, observer);
          } catch {}
        });
      }
    } catch {}
  }

  function getLoadbarGlowMix(opacity, percent) {
    const alpha = Number(opacity);
    const clamped = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
    return `${Math.round(clamped * percent * 1000) / 1000}%`;
  }

  function applyLoadbarPrefs() {
    const root = chromeDoc.documentElement;
    const rootStyle = root.style;
    const height = normalizeCssLength(readStringPref(loadbarHeightPref, '2px'), '2px');
    const opacity = normalizeOpacity(readStringPref(loadbarOpacityPref, '100'), '1');
    const customColor = normalizeCssColor(readStringPref(loadbarColorPref, 'var(--zen-primary-color)'), 'var(--zen-primary-color)');
    const mode = readStringPref(loadbarModePref, defaultLoadbarMode);
    const normalizedMode = normalizeLoadbarMode(mode);
    const useFocusColor = readBoolPref(loadbarFocusColorPref, true);
    root.setAttribute('data-blended-addressbar-loadbar-iridescent', String(readBoolPref(`${loadbarPrefBranch}iridescent`, false)));

    setStylePropertyIfChanged(rootStyle, '--blended-addressbar-loadbar-height', height);
    setStylePropertyIfChanged(rootStyle, '--blended-addressbar-loadbar-opacity', opacity);
    setStylePropertyIfChanged(rootStyle, '--blended-addressbar-loadbar-static-color', customColor);
    setStylePropertyIfChanged(rootStyle, '--blended-addressbar-loadbar-glow-strong-mix', getLoadbarGlowMix(opacity, 34));
    setStylePropertyIfChanged(rootStyle, '--blended-addressbar-loadbar-glow-medium-mix', getLoadbarGlowMix(opacity, 18));
    setStylePropertyIfChanged(rootStyle, '--blended-addressbar-loadbar-glow-weak-mix', getLoadbarGlowMix(opacity, 7));
    root.setAttribute('data-blended-addressbar-loadbar-mode', normalizedMode);
    root.setAttribute('data-blended-addressbar-loadbar-focus-color', String(useFocusColor));

    if (DEBUG_THEME) {
      root.setAttribute('data-blended-addressbar-loadbar-height', height);
      root.setAttribute('data-blended-addressbar-loadbar-opacity', opacity);
      root.setAttribute('data-blended-addressbar-loadbar-custom-color', customColor);
      root.setAttribute('data-blended-addressbar-loadbar-focus-color-enabled', String(useFocusColor));
    }
  }

  function observeLoadbarPrefs() {
    const prefs = getPrefs();
    if (!prefs?.addObserver) return;

    const observer = {
      observe(_subject, topic, prefName) {
        if (topic === 'nsPref:changed' && String(prefName || '').startsWith(loadbarPrefBranch)) {
          applyLoadbarPrefs();
        }
      }
    };

    try {
      prefs.addObserver(loadbarPrefBranch, observer);
      if (typeof addUnloadListener === 'function') {
        addUnloadListener(() => {
          try {
            prefs.removeObserver(loadbarPrefBranch, observer);
          } catch {}
        });
      }
    } catch {}
  }

  function getStyleBackground(style) {
    if (!style) return null;
    if (hasVisibleColor(style.backgroundColor)) return style.backgroundColor;
    return extractCssColor(style.backgroundImage);
  }

  function describeElementTheme(view, element) {
    if (!view || !element) {
      return { found: false, bg: null, fg: null };
    }

    const style = view.getComputedStyle(element);
    return {
      found: true,
      bg: getStyleBackground(style),
      fg: style.color || null
    };
  }

  function getViewportSize(view, doc = null) {
    const root = doc?.documentElement || view?.document?.documentElement || null;
    return {
      width: view?.innerWidth || root?.clientWidth || 0,
      height: view?.innerHeight || root?.clientHeight || 0
    };
  }

  function rectIntersectsViewport(view, rect) {
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;

    const { width, height } = getViewportSize(view);
    if (!width || !height) return true;

    return rect.right > 0
      && rect.bottom > 0
      && rect.left < width
      && rect.top < height;
  }

  function isRenderedElement(view, element) {
    if (!view || !element) return false;
    const style = view.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
      return false;
    }

    const rects = element.getClientRects();
    for (const rect of rects) {
      if (rectIntersectsViewport(view, rect)) return true;
    }

    return false;
  }

  function getFirstRenderedElement(view, doc, selector) {
    const elements = doc?.querySelectorAll?.(selector) || [];
    for (const element of elements) {
      if (isRenderedElement(view, element)) return element;
    }

    return doc?.querySelector?.(selector) || null;
  }

  function getTopVisibleElement(view, doc) {
    if (!view || !doc) return null;

    const { width, height } = getViewportSize(view, doc);
    const xMid = Math.max(1, Math.floor((width || 2) / 2));
    const xEnd = Math.max(1, (width || 2) - 2);
    const yTop = Math.min(3, Math.max(0, (height || 4) - 1));
    const yBand = Math.min(30, Math.max(0, (height || 31) - 1));
    const points = [
      [1, yTop],
      [xMid, yTop],
      [xEnd, yTop],
      [1, yBand],
      [xMid, yBand]
    ];

    let firstRendered = null;
    for (const [x, y] of points) {
      const elements = typeof doc.elementsFromPoint === 'function'
        ? doc.elementsFromPoint(x, y)
        : (typeof doc.elementFromPoint === 'function' ? [doc.elementFromPoint(x, y)] : []);

      for (const element of elements) {
        if (!isRenderedElement(view, element)) continue;
        firstRendered ||= element;

        const background = getStyleBackground(view.getComputedStyle(element));
        if (hasVisibleColor(background)) return element;
      }
    }

    return firstRendered || (typeof doc.elementFromPoint === 'function' ? doc.elementFromPoint(1, 3) : null);
  }

  function getDescendantBackground(view, element) {
    if (!view || !element?.querySelectorAll) return null;

    const doc = element.ownerDocument || null;
    if (element === doc?.body || element === doc?.documentElement) return null;

    const elementRect = element.getBoundingClientRect();
    const { width: viewportWidth, height: viewportHeight } = getViewportSize(view, doc);
    const maxWidth = Math.max(1, Math.min(elementRect.width || viewportWidth || 1, viewportWidth || elementRect.width || 1));
    let best = null;
    let inspected = 0;

    const descendants = element.querySelectorAll('*');
    for (const descendant of descendants) {
      if (inspected >= 64) break;
      if (!isRenderedElement(view, descendant)) continue;
      inspected++;

      const style = view.getComputedStyle(descendant);
      const background = getStyleBackground(style);
      if (!hasVisibleColor(background)) continue;

      const rect = descendant.getBoundingClientRect();
      const visibleWidth = Math.max(0, Math.min(rect.right, viewportWidth || rect.right) - Math.max(rect.left, 0));
      const visibleHeight = Math.max(0, Math.min(rect.bottom, viewportHeight || rect.bottom) - Math.max(rect.top, 0));
      if (visibleWidth < 16 || visibleHeight < 8) continue;

      const widthCoverage = visibleWidth / maxWidth;
      if (widthCoverage < 0.35) continue;

      const topDistance = Math.max(0, rect.top - Math.max(0, elementRect.top));
      const score = (widthCoverage * 1000) + Math.min(visibleHeight, 96) - topDistance;

      if (!best || score > best.score) {
        best = { value: background, score };
      }
    }

    return best?.value || null;
  }

  function addColorCandidate(candidates, value, priority = 'text') {
    if (hasVisibleColor(value)) {
      candidates.push({ value, priority });
    }
  }

  function isLinkLikeElement(element) {
    const role = element?.getAttribute?.('role');
    return element?.localName === 'a'
      || element?.localName === 'button'
      || role === 'link'
      || role === 'button'
      || !!element?.closest?.('a,button,[role="link"],[role="button"]');
  }

  function collectForegroundCandidates(view, element, allowPageFallback = true) {
    const candidates = [];
    if (!view || !element) return candidates;

    const doc = element.ownerDocument || null;
    let current = element;
    while (current) {
      if (!allowPageFallback && (current === doc?.body || current === doc?.documentElement)) break;

      const style = view.getComputedStyle(current);
      addColorCandidate(candidates, style.color, 'text');
      addColorCandidate(candidates, style.fill, 'text');
      addColorCandidate(candidates, style.stroke, 'text');
      current = current.parentElement;
    }

    return candidates;
  }

  function getThemeFromElement(view, element, source = 'element', allowPageFallback = true) {
    if (!view || !element) return null;

    let fg = null;
    let bg = null;
    let current = element;
    const doc = element.ownerDocument || null;
    const elementBackground = getStyleBackground(view.getComputedStyle(element));

    while (current) {
      if (!allowPageFallback && (current === doc?.body || current === doc?.documentElement)) break;

      const style = view.getComputedStyle(current);
      if (!fg && hasVisibleColor(style.color)) {
        fg = style.color;
      }
      const background = getStyleBackground(style);
      if (!bg && hasVisibleColor(background)) {
        bg = background;
      }
      if (bg && fg) break;
      current = current.parentElement;
    }

    const descendantBackground = getDescendantBackground(view, element);
    if (descendantBackground && !hasVisibleColor(elementBackground)) {
      bg = descendantBackground;
    } else if (!bg) {
      bg = descendantBackground;
    }

    if (!bg) return null;
    const fgCandidates = [
      ...collectForegroundCandidates(view, element, allowPageFallback),
      { value: fg, priority: 'text' }
    ];
    return {
      bg,
      fg: getReadableForeground(bg, fgCandidates),
      source
    };
  }

  function getDarkReaderTheme(doc, view) {
    const root = doc?.documentElement;
    if (!root || !view) return null;

    const rootStyle = view.getComputedStyle(root);
    const bodyStyle = doc.body ? view.getComputedStyle(doc.body) : null;
    const bg = rootStyle.getPropertyValue('--darkreader-neutral-background').trim()
      || (bodyStyle?.getPropertyValue('--darkreader-neutral-background').trim() || '');
    const fg = rootStyle.getPropertyValue('--darkreader-neutral-text').trim()
      || (bodyStyle?.getPropertyValue('--darkreader-neutral-text').trim() || '');

    if (!hasVisibleColor(bg)) return null;

    const bgRgb = parseCssRgb(bg);
    return {
      bg,
      fg: getReadableForeground(bg, [fg, bgRgb ? chooseForeground(bgRgb) : null]),
      source: 'dark-reader'
    };
  }

  function getThemeColorTheme(doc, view) {
    if (!doc || !view) return null;

    const metas = doc.querySelectorAll?.('meta[name="theme-color" i]') || [];
    for (const meta of metas) {
      const media = meta.getAttribute?.('media') || '';
      if (media) {
        try {
          if (!view.matchMedia(media).matches) continue;
        } catch {}
      }

      const bg = meta.getAttribute?.('content') || '';
      if (!hasVisibleColor(bg) || !cssSupports('color', bg)) continue;

      const rootStyle = doc.documentElement ? view.getComputedStyle(doc.documentElement) : null;
      const bodyStyle = doc.body ? view.getComputedStyle(doc.body) : null;
      const bgRgb = parseCssRgb(bg);
      return {
        bg,
        fg: getReadableForeground(bg, [
          bodyStyle?.color || null,
          rootStyle?.color || null,
          bgRgb ? chooseForeground(bgRgb) : null
        ]),
        source: 'theme-color'
      };
    }

    return null;
  }

  function getTopVisibleTheme(doc, view) {
    if (!doc || !view) return null;

    const element = getTopVisibleElement(view, doc);
    if (!element || element === doc.body || element === doc.documentElement) return null;

    return getThemeFromElement(view, element, 'top-visible', false);
  }

  function getDocumentCanvasTheme(doc, view) {
    const root = doc?.documentElement;
    if (!doc || !view || !root) return null;

    const rootStyle = view.getComputedStyle(root);
    const bodyStyle = doc.body ? view.getComputedStyle(doc.body) : null;
    const bg = [
      bodyStyle ? getStyleBackground(bodyStyle) : null,
      getStyleBackground(rootStyle)
    ].find(hasVisibleColor);

    if (!bg) return null;

    let canvasFg = '';
    let probe = null;

    try {
      probe = doc.createElement('div');
      probe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;pointer-events:none;background-color:Canvas;color:CanvasText;';
      root.appendChild(probe);
      const probeStyle = view.getComputedStyle(probe);
      canvasFg = probeStyle.color;
    } catch {
    } finally {
      try { probe?.remove?.(); } catch {}
    }

    return {
      bg,
      fg: getReadableForeground(bg, [
        bodyStyle?.color || null,
        rootStyle?.color || null,
        canvasFg || null
      ]),
      source: 'document-canvas'
    };
  }

  function getBrowserPageThemeFromChrome(browser) {
    try {
      const doc = browser?.contentDocument;
      const view = doc?.defaultView;
      const root = doc?.documentElement;
      if (!doc || !view || !root) return null;

      const href = doc.location?.href || '';
      const browserHref = browser?.currentURI?.spec || '';
      if (browserHref && href && href !== browserHref) return null;

      const candidates = {
        body: describeElementTheme(view, doc.body),
        html: describeElementTheme(view, root)
      };

      const withMeta = (theme) => theme && ({
        ...theme,
        bridge: 'chrome',
        href,
        candidates
      });

      return withMeta(getDarkReaderTheme(doc, view))
        || withMeta(getTopVisibleTheme(doc, view))
        || withMeta(getThemeColorTheme(doc, view))
        || withMeta(getThemeFromElement(view, doc.body, 'body'))
        || withMeta(getThemeFromElement(view, root, 'html'))
        || withMeta(getDocumentCanvasTheme(doc, view));
    } catch (error) {
      if (DEBUG_VERBOSE) console.warn('[blended-addressbar:urlbar] Unable to read page theme', error);
      return null;
    }
  }

  function getBrowserMessageManager(browser) {
    return browser?.messageManager || browser?.frameLoader?.messageManager || null;
  }

  function getPersistentFrameTheme(data, browser) {
    const href = data?.href || getBrowserHref(browser);
    if (!data?.bg || !isPageThemeEligibleHref(href)) return null;

    return {
      bg: data.bg,
      fg: data.fg || null,
      bridge: 'persistent-frame',
      href,
      source: data.source || 'pixel-top-edge'
    };
  }

  function getBrowserFrameIdentity(browser) {
    return {
      messageManager: getBrowserMessageManager(browser),
      osPid: browser?.browsingContext?.currentWindowGlobal?.osPid ?? null
    };
  }

  function clearPersistentFrameState(browser) {
    const state = persistentFrameProcesses.get(browser);
    if (state?.fallbackTimer) clearTimeout(state.fallbackTimer);
    persistentFrameProcesses.delete(browser);
  }

  function clearDelayedFallbackSample() {
    if (delayedFallbackSampleTimer) {
      clearTimeout(delayedFallbackSampleTimer);
      delayedFallbackSampleTimer = 0;
    }
  }

  function isPersistentFrameActive(browser) {
    const state = persistentFrameProcesses.get(browser);
    if (!state?.active) return false;
    const { messageManager, osPid } = getBrowserFrameIdentity(browser);
    return !!messageManager && state.messageManager === messageManager && state.osPid === osPid;
  }

  function attachPersistentThemeListener(browser) {
    if (!browser || persistentThemeListeners.has(browser)) return;

    const messageManager = getBrowserMessageManager(browser);
    if (!messageManager?.addMessageListener) return;

    const listener = {
      receiveMessage(message) {
        const data = message?.data || null;
        const { messageManager: currentManager, osPid } = getBrowserFrameIdentity(browser);
        const prevState = persistentFrameProcesses.get(browser);
        if (prevState?.fallbackTimer) clearTimeout(prevState.fallbackTimer);
        persistentFrameProcesses.set(browser, {
          messageManager: currentManager,
          osPid,
          active: true,
          fallbackTimer: 0,
          inFlightAt: 0
        });

        const href = getBrowserHref(browser);
        if (!href || !isPageThemeEligibleHref(href)) return;
        if (data?.href && data.href !== href) return;

        const theme = getPersistentFrameTheme(data, browser);
        renderedSampleRequests.delete(browser);
        if (!isPixelThemeSource(theme)) void sampleRenderedTheme(browser);
        if (!theme?.bg) return;

        cacheTheme(browser, theme);
        if (splitAddressbars.bars.has(browser)) {
          if (isPixelThemeSource(theme)) splitAddressbars.applyTheme(browser, theme);
        }
        if (browser === gBrowser?.selectedBrowser) {
          clearDelayedFallbackSample();
          applyResolvedTheme(browser, theme, 'persistent-frame', href, {
            loading: isLoadingThemeFor(browser),
            requireRendered: isZenBoostActive()
          });
        }
      }
    };

    try {
      messageManager.addMessageListener(persistentThemeMessageName, listener);
      persistentThemeListeners.set(browser, listener);
    } catch {}
  }

  function detachPersistentThemeListener(browser) {
    if (!browser) return;

    const messageManager = getBrowserMessageManager(browser);
    const listener = persistentThemeListeners.get(browser);
    if (messageManager && listener) {
      try {
        messageManager.removeMessageListener(persistentThemeMessageName, listener);
      } catch {}
    }
    persistentThemeListeners.delete(browser);
    clearPersistentFrameState(browser);
  }

  function loadPersistentFrameScripts(browser, expectedHref, messageManager, osPid) {
    if (!persistentFrameScriptUrlsPromise) {
      persistentFrameScriptUrlsPromise = Promise.resolve([
        `data:application/javascript;charset=utf-8,${encodeURIComponent(INLINED_COLOR_SAMPLING_SCRIPT)}`,
        `data:application/javascript;charset=utf-8,${encodeURIComponent(INLINED_FRAME_SCRIPT)}`
      ]);
    }

    const prevState = persistentFrameProcesses.get(browser);
    if (prevState?.fallbackTimer) clearTimeout(prevState.fallbackTimer);
    persistentFrameProcesses.set(browser, {
      messageManager,
      osPid,
      active: false,
      fallbackTimer: 0,
      inFlightAt: Date.now()
    });

    void persistentFrameScriptUrlsPromise.then(([helperUrl, frameUrl]) => {
      if (getBrowserHref(browser) !== expectedHref) return;
      const currentManager = getBrowserMessageManager(browser);
      if (!currentManager?.loadFrameScript) return;
      currentManager.loadFrameScript(helperUrl, false, true);
      currentManager.loadFrameScript(frameUrl, false, true);
    }).catch(error => console.error('[blended-addressbar:urlbar] Persistent frame bridge load failed:', error));
  }

  function requestPersistentFrameTheme(browser, forceFresh = false) {
    const { messageManager, osPid } = getBrowserFrameIdentity(browser);
    if (!browser || !messageManager?.loadFrameScript || !messageManager?.addMessageListener) return false;

    attachPersistentThemeListener(browser);
    const expectedHref = getBrowserHref(browser);
    if (forceFresh) {
      const key = getThemePageKey(expectedHref);
      if (key) pageThemeCache.delete(key);
    }

    const state = persistentFrameProcesses.get(browser);
    if (state?.active
      && state.messageManager === messageManager
      && state.osPid === osPid
      && typeof messageManager.sendAsyncMessage === 'function') {
      try {
        messageManager.sendAsyncMessage(sampleRequestMessageName, { force: true });
        if (!state.fallbackTimer
          && !chromeDoc.hidden
          && (browser === gBrowser?.selectedBrowser || splitAddressbars.bars.has(browser))) {
          state.fallbackTimer = setTimeout(() => {
            const latest = persistentFrameProcesses.get(browser);
            if (!latest || latest !== state) return;
            state.fallbackTimer = 0;
            const live = getBrowserFrameIdentity(browser);
            const liveHref = getBrowserHref(browser);
            if (!live.messageManager?.loadFrameScript) return;
            if (browser !== gBrowser?.selectedBrowser && !splitAddressbars.bars.has(browser)) return;
            loadPersistentFrameScripts(browser, liveHref, live.messageManager, live.osPid);
          }, 180);
        }
        return true;
      } catch {}
    }

    if (state
      && !state.active
      && state.messageManager === messageManager
      && state.osPid === osPid
      && (Date.now() - state.inFlightAt) < 200) {
      return true;
    }

    loadPersistentFrameScripts(browser, expectedHref, messageManager, osPid);
    return true;
  }

  function getThemeFrameScript(requestId) {
    return `
      (() => {
        const requestId = ${JSON.stringify(requestId)};
        const messageName = ${JSON.stringify(themeMessageName)};

        const send = (payload) => {
          sendAsyncMessage(messageName, { requestId, ...payload });
        };

        const describeElementTheme = (view, element) => {
          if (!view || !element) {
            return { found: false, bg: null, fg: null };
          }

          const style = view.getComputedStyle(element);
          return {
            found: true,
            bg: getStyleBackground(style),
            fg: style.color || null
          };
        };

        const getViewportSize = (view, doc = null) => {
          const root = doc?.documentElement || view?.document?.documentElement || null;
          return {
            width: view?.innerWidth || root?.clientWidth || 0,
            height: view?.innerHeight || root?.clientHeight || 0
          };
        };

        const rectIntersectsViewport = (view, rect) => {
          if (!rect || rect.width <= 0 || rect.height <= 0) return false;

          const { width, height } = getViewportSize(view);
          if (!width || !height) return true;

          return rect.right > 0
            && rect.bottom > 0
            && rect.left < width
            && rect.top < height;
        };

        const isRenderedElement = (view, element) => {
          if (!view || !element) return false;
          const style = view.getComputedStyle(element);
          if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
            return false;
          }

          const rects = element.getClientRects();
          for (const rect of rects) {
            if (rectIntersectsViewport(view, rect)) return true;
          }

          return false;
        };

        const getFirstRenderedElement = (view, doc, selector) => {
          const elements = doc?.querySelectorAll?.(selector) || [];
          for (const element of elements) {
            if (isRenderedElement(view, element)) return element;
          }

          return doc?.querySelector?.(selector) || null;
        };

        const getTopVisibleElement = (view, doc) => {
          if (!view || !doc) return null;

          const { width, height } = getViewportSize(view, doc);
          const xMid = Math.max(1, Math.floor((width || 2) / 2));
          const xEnd = Math.max(1, (width || 2) - 2);
          const yTop = Math.min(3, Math.max(0, (height || 4) - 1));
          const yBand = Math.min(30, Math.max(0, (height || 31) - 1));
          const points = [
            [1, yTop],
            [xMid, yTop],
            [xEnd, yTop],
            [1, yBand],
            [xMid, yBand]
          ];

          let firstRendered = null;
          for (const [x, y] of points) {
            const elements = typeof doc.elementsFromPoint === 'function'
              ? doc.elementsFromPoint(x, y)
              : (typeof doc.elementFromPoint === 'function' ? [doc.elementFromPoint(x, y)] : []);

            for (const element of elements) {
              if (!isRenderedElement(view, element)) continue;
              firstRendered ||= element;

              const background = getStyleBackground(view.getComputedStyle(element));
              if (hasVisibleColor(background)) return element;
            }
          }

          return firstRendered || (typeof doc.elementFromPoint === 'function' ? doc.elementFromPoint(1, 3) : null);
        };

        const getCssColorAlpha = (value) => {
          const match = String(value || '').trim().match(/^[a-z-]+\\(([^)]+)\\)$/i);
          if (!match) return null;

          const body = match[1].trim();
          let alpha = null;
          if (body.includes('/')) {
            alpha = body.slice(body.lastIndexOf('/') + 1).trim();
          } else {
            const parts = body.split(',');
            if (parts.length === 4) alpha = parts[3].trim();
          }

          if (alpha === null) return null;

          const amount = parseFloat(alpha);
          if (!Number.isFinite(amount)) return null;
          return alpha.endsWith('%') ? amount / 100 : amount;
        };

        function hasVisibleColor(input) {
          if (!input) return false;
          const value = String(input).trim().toLowerCase();
          if (!value || value === 'transparent') return false;
          const alpha = getCssColorAlpha(value);
          if (alpha !== null && alpha < ${sampledColorMinAlpha}) return false;
          return true;
        }

        const extractCssColor = (input) => {
          const value = String(input || '').trim();
          if (!value || value === 'none') return null;

          const candidates = value.match(/[a-z-]+\\([^)]*\\)|#[0-9a-f]{3,8}\\b/gi) || [];
          return candidates.find((color) => hasVisibleColor(color)
            && typeof CSS !== 'undefined'
            && CSS.supports?.('color', color)) || null;
        };

        function getStyleBackground(style) {
          if (!style) return null;
          if (hasVisibleColor(style.backgroundColor)) return style.backgroundColor;
          return extractCssColor(style.backgroundImage);
        }

        const getDescendantBackground = (view, element) => {
          if (!view || !element?.querySelectorAll) return null;

          const doc = element.ownerDocument || null;
          if (element === doc?.body || element === doc?.documentElement) return null;

          const elementRect = element.getBoundingClientRect();
          const { width: viewportWidth, height: viewportHeight } = getViewportSize(view, doc);
          const maxWidth = Math.max(1, Math.min(elementRect.width || viewportWidth || 1, viewportWidth || elementRect.width || 1));
          let best = null;
          let inspected = 0;

          const descendants = element.querySelectorAll('*');
          for (const descendant of descendants) {
            if (inspected >= 64) break;
            if (!isRenderedElement(view, descendant)) continue;
            inspected++;

            const style = view.getComputedStyle(descendant);
            const background = getStyleBackground(style);
            if (!hasVisibleColor(background)) continue;

            const rect = descendant.getBoundingClientRect();
            const visibleWidth = Math.max(0, Math.min(rect.right, viewportWidth || rect.right) - Math.max(rect.left, 0));
            const visibleHeight = Math.max(0, Math.min(rect.bottom, viewportHeight || rect.bottom) - Math.max(rect.top, 0));
            if (visibleWidth < 16 || visibleHeight < 8) continue;

            const widthCoverage = visibleWidth / maxWidth;
            if (widthCoverage < 0.35) continue;

            const topDistance = Math.max(0, rect.top - Math.max(0, elementRect.top));
            const score = (widthCoverage * 1000) + Math.min(visibleHeight, 96) - topDistance;

            if (!best || score > best.score) {
              best = { value: background, score };
            }
          }

          return best?.value || null;
        };

        const getRelativeLuminance = ({ r, g, b }) => {
          const toLinear = (channel) => {
            const value = channel / 255;
            return value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
          };
          return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
        };

        const getContrastRatio = (colorA, colorB) => {
          const lumA = getRelativeLuminance(colorA);
          const lumB = getRelativeLuminance(colorB);
          const lighter = Math.max(lumA, lumB);
          const darker = Math.min(lumA, lumB);
          return (lighter + 0.05) / (darker + 0.05);
        };

        const chooseForeground = ({ r, g, b }) => {
          const luminance = getRelativeLuminance({ r, g, b });
          return luminance > 0.6 ? 'rgba(11, 13, 16, 0.92)' : 'rgba(245, 247, 251, 0.96)';
        };

        const parseCssRgb = (input) => {
          if (!input) return null;
          const raw = String(input).trim();
          const perceptual = raw.match(/^ok(?:lab|lch)\\(\\s*(\\d+(?:\\.\\d+)?%?)/i);
          if (perceptual) {
            const channel = perceptual[1];
            const lightness = channel.endsWith('%')
              ? parseFloat(channel) / 100
              : parseFloat(channel);
            if (Number.isFinite(lightness)) {
              const value = Math.max(0, Math.min(255, Math.round(lightness * 255)));
              return { r: value, g: value, b: value };
            }
          }

          const hex = raw.match(/^#([0-9a-f]{3,8})$/i);
          if (hex) {
            const value = hex[1];
            const expand = (part) => part.length === 1 ? part + part : part;
            const r = parseInt(expand(value.length <= 4 ? value[0] : value.slice(0, 2)), 16);
            const g = parseInt(expand(value.length <= 4 ? value[1] : value.slice(2, 4)), 16);
            const b = parseInt(expand(value.length <= 4 ? value[2] : value.slice(4, 6)), 16);
            return { r, g, b };
          }

          const match = raw.match(/^rgba?\\(([^)]+)\\)$/i);
          if (!match) return null;
          const parts = match[1].replace(/\\s*\\/\\s*[\\d.]+%?$/, '').split(/[,\\s]+/).filter(Boolean);
          if (parts.length < 3) return null;
          const readChannel = (part) => {
            const value = parseFloat(part);
            const scaled = String(part).trim().endsWith('%') ? value * 2.55 : value;
            return Math.max(0, Math.min(255, Math.round(scaled)));
          };
          return { r: readChannel(parts[0]), g: readChannel(parts[1]), b: readChannel(parts[2]) };
        };

        const addColorCandidate = (candidates, value, priority = 'text') => {
          if (hasVisibleColor(value)) candidates.push({ value, priority });
        };

        const isLinkLikeElement = (element) => {
          const role = element?.getAttribute?.('role');
          return element?.localName === 'a'
            || element?.localName === 'button'
            || role === 'link'
            || role === 'button'
            || !!element?.closest?.('a,button,[role="link"],[role="button"]');
        };

        const collectForegroundCandidates = (view, element, allowPageFallback = true) => {
          const ancestorCandidates = [];
          if (!view || !element) return ancestorCandidates;

          const doc = element.ownerDocument || null;
          let current = element;
          while (current) {
            if (!allowPageFallback && (current === doc?.body || current === doc?.documentElement)) break;

            const style = view.getComputedStyle(current);
            addColorCandidate(ancestorCandidates, style.color, 'text');
            addColorCandidate(ancestorCandidates, style.fill, 'text');
            addColorCandidate(ancestorCandidates, style.stroke, 'text');
            current = current.parentElement;
          }

          return ancestorCandidates;
        };

        const getReadableForeground = (bg, candidates = []) => {
          const bgRgb = parseCssRgb(bg);
          if (!bgRgb) {
            const fallback = candidates.find((candidate) => hasVisibleColor(
              typeof candidate === 'string' ? candidate : candidate?.value
            ));
            return typeof fallback === 'string' ? fallback : (fallback?.value || null);
          }

          const minimumReadableContrast = 3;
          const preferredReadableContrast = 4.5;
          const seen = new Set();
          let best = null;

          for (const candidate of candidates) {
            const value = typeof candidate === 'string' ? candidate : candidate?.value;
            const priority = typeof candidate === 'string' ? 'text' : candidate?.priority;
            if (!hasVisibleColor(value)) continue;
            const key = String(value).trim().toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);

            const rgb = parseCssRgb(value);
            if (!rgb) continue;

            const ratio = getContrastRatio(bgRgb, rgb);
            if (priority === 'link' && ratio >= minimumReadableContrast) return value;
            if (ratio >= preferredReadableContrast) return value;
            if (ratio >= minimumReadableContrast && (!best || ratio > best.ratio)) {
              best = { value, ratio };
            }
          }

          if (best) return best.value;

          const fallbacks = ['rgba(11, 13, 16, 0.92)', 'rgba(245, 247, 251, 0.96)'];
          return fallbacks
            .map((value) => ({ value, ratio: getContrastRatio(bgRgb, parseCssRgb(value)) }))
            .sort((a, b) => b.ratio - a.ratio)[0].value;
        };

        const getThemeFromElement = (view, element, source = 'element', allowPageFallback = true) => {
          if (!view || !element) return null;
          let fg = null;
          let bg = null;
          let current = element;
          const doc = element.ownerDocument || null;
          const elementBackground = getStyleBackground(view.getComputedStyle(element));
          while (current) {
            if (!allowPageFallback && (current === doc?.body || current === doc?.documentElement)) break;

            const style = view.getComputedStyle(current);
            if (!fg && hasVisibleColor(style.color)) fg = style.color;
            const background = getStyleBackground(style);
            if (!bg && hasVisibleColor(background)) bg = background;
            if (bg && fg) break;
            current = current.parentElement;
          }
          const descendantBackground = getDescendantBackground(view, element);
          if (descendantBackground && !hasVisibleColor(elementBackground)) {
            bg = descendantBackground;
          } else if (!bg) {
            bg = descendantBackground;
          }
          if (!bg) return null;
          const fgCandidates = [
            ...collectForegroundCandidates(view, element, allowPageFallback),
            { value: fg, priority: 'text' }
          ];
          return {
            bg,
            fg: getReadableForeground(bg, fgCandidates),
            source
          };
        };

        const getDarkReaderTheme = (doc, view) => {
          const root = doc?.documentElement;
          if (!root || !view) return null;

          const rootStyle = view.getComputedStyle(root);
          const bodyStyle = doc.body ? view.getComputedStyle(doc.body) : null;
          const bg = rootStyle.getPropertyValue('--darkreader-neutral-background').trim()
            || (bodyStyle?.getPropertyValue('--darkreader-neutral-background').trim() || '');
          const fg = rootStyle.getPropertyValue('--darkreader-neutral-text').trim()
            || (bodyStyle?.getPropertyValue('--darkreader-neutral-text').trim() || '');

          if (!hasVisibleColor(bg)) return null;

          const bgRgb = parseCssRgb(bg);
          return {
            bg,
            fg: getReadableForeground(bg, [fg, bgRgb ? chooseForeground(bgRgb) : null]),
            source: 'dark-reader'
          };
        };

        const getThemeColorTheme = (doc, view) => {
          if (!doc || !view) return null;

          const metas = doc.querySelectorAll?.('meta[name="theme-color" i]') || [];
          for (const meta of metas) {
            const media = meta.getAttribute?.('media') || '';
            if (media) {
              try {
                if (!view.matchMedia(media).matches) continue;
              } catch {}
            }

            const bg = meta.getAttribute?.('content') || '';
            if (!hasVisibleColor(bg)
              || typeof CSS === 'undefined'
              || !CSS.supports?.('color', bg)) {
              continue;
            }

            const rootStyle = doc.documentElement ? view.getComputedStyle(doc.documentElement) : null;
            const bodyStyle = doc.body ? view.getComputedStyle(doc.body) : null;
            const bgRgb = parseCssRgb(bg);
            return {
              bg,
              fg: getReadableForeground(bg, [
                bodyStyle?.color || null,
                rootStyle?.color || null,
                bgRgb ? chooseForeground(bgRgb) : null
              ]),
              source: 'theme-color'
            };
          }

          return null;
        };

        const getTopVisibleTheme = (doc, view) => {
          if (!doc || !view) return null;

          const element = getTopVisibleElement(view, doc);
          if (!element || element === doc.body || element === doc.documentElement) return null;

          return getThemeFromElement(view, element, 'top-visible', false);
        };

        const getDocumentCanvasTheme = (doc, view) => {
          const root = doc?.documentElement;
          if (!doc || !view || !root) return null;

          const rootStyle = view.getComputedStyle(root);
          const bodyStyle = doc.body ? view.getComputedStyle(doc.body) : null;
          const bg = [
            bodyStyle ? getStyleBackground(bodyStyle) : null,
            getStyleBackground(rootStyle)
          ].find(hasVisibleColor);

          if (!bg) return null;

          let canvasFg = '';
          let probe = null;

          try {
            probe = doc.createElement('div');
            probe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;pointer-events:none;background-color:Canvas;color:CanvasText;';
            root.appendChild(probe);
            const probeStyle = view.getComputedStyle(probe);
            canvasFg = probeStyle.color;
          } catch {
          } finally {
            try { probe?.remove?.(); } catch {}
          }

          return {
            bg,
            fg: getReadableForeground(bg, [
              bodyStyle?.color || null,
              rootStyle?.color || null,
              canvasFg || null
            ]),
            source: 'document-canvas'
          };
        };

        const withMeta = (theme, href, candidates) => theme && ({
          ...theme,
          bridge: 'message-manager',
          href,
          candidates
        });

        try {
          if (content.top !== content) return;

          const doc = content.document;
          const view = doc?.defaultView;
          const root = doc?.documentElement;
          if (!doc || !view || !root) {
            send({ ok: false, error: 'content-document-unavailable' });
            return;
          }

          const candidates = {
            body: describeElementTheme(view, doc.body),
            html: describeElementTheme(view, root)
          };

          const href = content.location.href;
          const theme = withMeta(getDarkReaderTheme(doc, view), href, candidates)
            || withMeta(getTopVisibleTheme(doc, view), href, candidates)
            || withMeta(getThemeColorTheme(doc, view), href, candidates)
            || withMeta(getThemeFromElement(view, doc.body, 'body'), href, candidates)
            || withMeta(getThemeFromElement(view, root, 'html'), href, candidates)
            || withMeta(getDocumentCanvasTheme(doc, view), href, candidates);

          send({ ok: true, theme, candidates, href });
        } catch (error) {
          send({
            ok: false,
            error: error?.message || String(error)
          });
        }
      })();
    `;
  }

  async function getBrowserPageThemeFromMessageManager(browser) {
    const messageManager = getBrowserMessageManager(browser);
    if (!browser || !messageManager?.loadFrameScript || !messageManager?.addMessageListener) {
      if (DEBUG_THEME) {
        console.info('[blended-addressbar:urlbar] Message manager bridge unavailable', {
          hasBrowser: !!browser,
          hasMessageManager: !!messageManager,
          href: browser?.currentURI?.spec || ''
        });
      }
      return null;
    }

    const requestId = `theme-${Date.now()}-${++themeRequestSeq}`;

    return await new Promise((resolve) => {
      let settled = false;
      let listener = null;
      let timeoutId = 0;

      const cleanup = () => {
        try {
          messageManager.removeMessageListener(themeMessageName, listener);
        } catch {}
      };

      const finish = (theme, debugPayload = null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        cleanup();
        if (DEBUG_THEME && debugPayload) {
          console.info('[blended-addressbar:urlbar] Message manager bridge result', debugPayload);
        }
        resolve(theme);
      };

      listener = {
        receiveMessage(message) {
          const data = message?.data;
          if (!data || data.requestId !== requestId) return;
          finish(data.theme || null, data);
        }
      };

      timeoutId = setTimeout(() => {
        finish(null, {
          requestId,
          ok: false,
          error: 'message-manager-timeout',
          href: browser?.currentURI?.spec || ''
        });
      }, themeBridgeTimeoutMs);

      try {
        messageManager.addMessageListener(themeMessageName, listener);
        const scriptUrl = `data:application/javascript;charset=utf-8,${encodeURIComponent(getThemeFrameScript(requestId))}`;
        messageManager.loadFrameScript(scriptUrl, false);
      } catch (error) {
        finish(null, {
          requestId,
          ok: false,
          error: error?.message || String(error),
          href: browser?.currentURI?.spec || ''
        });
      }
    });
  }

  async function getBrowserPageThemeFromContent(browser) {
    if (!browser || typeof ContentTask === 'undefined' || !ContentTask?.spawn) {
      return null;
    }

    try {
      return await ContentTask.spawn(browser, null, () => {
        const describeElementTheme = (view, element) => {
          if (!view || !element) {
            return { found: false, bg: null, fg: null };
          }

          const style = view.getComputedStyle(element);
          return {
            found: true,
            bg: getStyleBackground(style),
            fg: style.color || null
          };
        };

        const getViewportSize = (view, doc = null) => {
          const root = doc?.documentElement || view?.document?.documentElement || null;
          return {
            width: view?.innerWidth || root?.clientWidth || 0,
            height: view?.innerHeight || root?.clientHeight || 0
          };
        };

        const rectIntersectsViewport = (view, rect) => {
          if (!rect || rect.width <= 0 || rect.height <= 0) return false;

          const { width, height } = getViewportSize(view);
          if (!width || !height) return true;

          return rect.right > 0
            && rect.bottom > 0
            && rect.left < width
            && rect.top < height;
        };

        const isRenderedElement = (view, element) => {
          if (!view || !element) return false;
          const style = view.getComputedStyle(element);
          if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
            return false;
          }

          const rects = element.getClientRects();
          for (const rect of rects) {
            if (rectIntersectsViewport(view, rect)) return true;
          }

          return false;
        };

        const getFirstRenderedElement = (view, doc, selector) => {
          const elements = doc?.querySelectorAll?.(selector) || [];
          for (const element of elements) {
            if (isRenderedElement(view, element)) return element;
          }

          return doc?.querySelector?.(selector) || null;
        };

        const getTopVisibleElement = (view, doc) => {
          if (!view || !doc) return null;

          const { width, height } = getViewportSize(view, doc);
          const xMid = Math.max(1, Math.floor((width || 2) / 2));
          const xEnd = Math.max(1, (width || 2) - 2);
          const yTop = Math.min(3, Math.max(0, (height || 4) - 1));
          const yBand = Math.min(30, Math.max(0, (height || 31) - 1));
          const points = [
            [1, yTop],
            [xMid, yTop],
            [xEnd, yTop],
            [1, yBand],
            [xMid, yBand]
          ];

          let firstRendered = null;
          for (const [x, y] of points) {
            const elements = typeof doc.elementsFromPoint === 'function'
              ? doc.elementsFromPoint(x, y)
              : (typeof doc.elementFromPoint === 'function' ? [doc.elementFromPoint(x, y)] : []);

            for (const element of elements) {
              if (!isRenderedElement(view, element)) continue;
              firstRendered ||= element;

              const background = getStyleBackground(view.getComputedStyle(element));
              if (hasVisibleColor(background)) return element;
            }
          }

          return firstRendered || (typeof doc.elementFromPoint === 'function' ? doc.elementFromPoint(1, 3) : null);
        };

        const getCssColorAlpha = (value) => {
          const match = String(value || '').trim().match(/^[a-z-]+\(([^)]+)\)$/i);
          if (!match) return null;

          const body = match[1].trim();
          let alpha = null;
          if (body.includes('/')) {
            alpha = body.slice(body.lastIndexOf('/') + 1).trim();
          } else {
            const parts = body.split(',');
            if (parts.length === 4) alpha = parts[3].trim();
          }

          if (alpha === null) return null;

          const amount = parseFloat(alpha);
          if (!Number.isFinite(amount)) return null;
          return alpha.endsWith('%') ? amount / 100 : amount;
        };

        function hasVisibleColor(input) {
          if (!input) return false;
          const value = String(input).trim().toLowerCase();
          if (!value || value === 'transparent') return false;
          const alpha = getCssColorAlpha(value);
          if (alpha !== null && alpha < 0.08) return false;
          return true;
        }

        const extractCssColor = (input) => {
          const value = String(input || '').trim();
          if (!value || value === 'none') return null;

          const candidates = value.match(/[a-z-]+\([^)]*\)|#[0-9a-f]{3,8}\b/gi) || [];
          return candidates.find((color) => hasVisibleColor(color)
            && typeof CSS !== 'undefined'
            && CSS.supports?.('color', color)) || null;
        };

        function getStyleBackground(style) {
          if (!style) return null;
          if (hasVisibleColor(style.backgroundColor)) return style.backgroundColor;
          return extractCssColor(style.backgroundImage);
        }

        const getDescendantBackground = (view, element) => {
          if (!view || !element?.querySelectorAll) return null;

          const doc = element.ownerDocument || null;
          if (element === doc?.body || element === doc?.documentElement) return null;

          const elementRect = element.getBoundingClientRect();
          const { width: viewportWidth, height: viewportHeight } = getViewportSize(view, doc);
          const maxWidth = Math.max(1, Math.min(elementRect.width || viewportWidth || 1, viewportWidth || elementRect.width || 1));
          let best = null;
          let inspected = 0;

          const descendants = element.querySelectorAll('*');
          for (const descendant of descendants) {
            if (inspected >= 64) break;
            if (!isRenderedElement(view, descendant)) continue;
            inspected++;

            const style = view.getComputedStyle(descendant);
            const background = getStyleBackground(style);
            if (!hasVisibleColor(background)) continue;

            const rect = descendant.getBoundingClientRect();
            const visibleWidth = Math.max(0, Math.min(rect.right, viewportWidth || rect.right) - Math.max(rect.left, 0));
            const visibleHeight = Math.max(0, Math.min(rect.bottom, viewportHeight || rect.bottom) - Math.max(rect.top, 0));
            if (visibleWidth < 16 || visibleHeight < 8) continue;

            const widthCoverage = visibleWidth / maxWidth;
            if (widthCoverage < 0.35) continue;

            const topDistance = Math.max(0, rect.top - Math.max(0, elementRect.top));
            const score = (widthCoverage * 1000) + Math.min(visibleHeight, 96) - topDistance;

            if (!best || score > best.score) {
              best = { value: background, score };
            }
          }

          return best?.value || null;
        };

        const getRelativeLuminance = ({ r, g, b }) => {
          const toLinear = (channel) => {
            const value = channel / 255;
            return value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
          };
          return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
        };

        const getContrastRatio = (colorA, colorB) => {
          const lumA = getRelativeLuminance(colorA);
          const lumB = getRelativeLuminance(colorB);
          const lighter = Math.max(lumA, lumB);
          const darker = Math.min(lumA, lumB);
          return (lighter + 0.05) / (darker + 0.05);
        };

        const chooseForeground = ({ r, g, b }) => {
          const luminance = getRelativeLuminance({ r, g, b });
          return luminance > 0.6 ? 'rgba(11, 13, 16, 0.92)' : 'rgba(245, 247, 251, 0.96)';
        };

        const parseCssRgb = (input) => {
          if (!input) return null;
          const raw = String(input).trim();
          const perceptual = raw.match(/^ok(?:lab|lch)\(\s*(\d+(?:\.\d+)?%?)/i);
          if (perceptual) {
            const channel = perceptual[1];
            const lightness = channel.endsWith('%')
              ? parseFloat(channel) / 100
              : parseFloat(channel);
            if (Number.isFinite(lightness)) {
              const value = Math.max(0, Math.min(255, Math.round(lightness * 255)));
              return { r: value, g: value, b: value };
            }
          }

          const hex = raw.match(/^#([0-9a-f]{3,8})$/i);
          if (hex) {
            const value = hex[1];
            const expand = (part) => part.length === 1 ? part + part : part;
            const r = parseInt(expand(value.length <= 4 ? value[0] : value.slice(0, 2)), 16);
            const g = parseInt(expand(value.length <= 4 ? value[1] : value.slice(2, 4)), 16);
            const b = parseInt(expand(value.length <= 4 ? value[2] : value.slice(4, 6)), 16);
            return { r, g, b };
          }

          const match = raw.match(/^rgba?\(([^)]+)\)$/i);
          if (!match) return null;
          const parts = match[1].replace(/\s*\/\s*[\d.]+%?$/, '').split(/[,\s]+/).filter(Boolean);
          if (parts.length < 3) return null;
          const readChannel = (part) => {
            const value = parseFloat(part);
            const scaled = String(part).trim().endsWith('%') ? value * 2.55 : value;
            return Math.max(0, Math.min(255, Math.round(scaled)));
          };
          return { r: readChannel(parts[0]), g: readChannel(parts[1]), b: readChannel(parts[2]) };
        };

        const addColorCandidate = (candidates, value, priority = 'text') => {
          if (hasVisibleColor(value)) candidates.push({ value, priority });
        };

        const isLinkLikeElement = (element) => {
          const role = element?.getAttribute?.('role');
          return element?.localName === 'a'
            || element?.localName === 'button'
            || role === 'link'
            || role === 'button'
            || !!element?.closest?.('a,button,[role="link"],[role="button"]');
        };

        const collectForegroundCandidates = (view, element, allowPageFallback = true) => {
          const ancestorCandidates = [];
          if (!view || !element) return ancestorCandidates;

          const doc = element.ownerDocument || null;
          let current = element;
          while (current) {
            if (!allowPageFallback && (current === doc?.body || current === doc?.documentElement)) break;

            const style = view.getComputedStyle(current);
            addColorCandidate(ancestorCandidates, style.color, 'text');
            addColorCandidate(ancestorCandidates, style.fill, 'text');
            addColorCandidate(ancestorCandidates, style.stroke, 'text');
            current = current.parentElement;
          }

          return ancestorCandidates;
        };

        const getReadableForeground = (bg, candidates = []) => {
          const bgRgb = parseCssRgb(bg);
          if (!bgRgb) {
            const fallback = candidates.find((candidate) => hasVisibleColor(
              typeof candidate === 'string' ? candidate : candidate?.value
            ));
            return typeof fallback === 'string' ? fallback : (fallback?.value || null);
          }

          const minimumReadableContrast = 3;
          const preferredReadableContrast = 4.5;
          const seen = new Set();
          let best = null;

          for (const candidate of candidates) {
            const value = typeof candidate === 'string' ? candidate : candidate?.value;
            const priority = typeof candidate === 'string' ? 'text' : candidate?.priority;
            if (!hasVisibleColor(value)) continue;
            const key = String(value).trim().toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);

            const rgb = parseCssRgb(value);
            if (!rgb) continue;

            const ratio = getContrastRatio(bgRgb, rgb);
            if (priority === 'link' && ratio >= minimumReadableContrast) return value;
            if (ratio >= preferredReadableContrast) return value;
            if (ratio >= minimumReadableContrast && (!best || ratio > best.ratio)) {
              best = { value, ratio };
            }
          }

          if (best) return best.value;

          const fallbacks = ['rgba(11, 13, 16, 0.92)', 'rgba(245, 247, 251, 0.96)'];
          return fallbacks
            .map((value) => ({ value, ratio: getContrastRatio(bgRgb, parseCssRgb(value)) }))
            .sort((a, b) => b.ratio - a.ratio)[0].value;
        };

        const getThemeFromElement = (view, element, source = 'element', allowPageFallback = true) => {
          if (!view || !element) return null;
          let fg = null;
          let bg = null;
          let current = element;
          const doc = element.ownerDocument || null;
          const elementBackground = getStyleBackground(view.getComputedStyle(element));
          while (current) {
            if (!allowPageFallback && (current === doc?.body || current === doc?.documentElement)) break;

            const style = view.getComputedStyle(current);
            if (!fg && hasVisibleColor(style.color)) fg = style.color;
            const background = getStyleBackground(style);
            if (!bg && hasVisibleColor(background)) bg = background;
            if (bg && fg) break;
            current = current.parentElement;
          }
          const descendantBackground = getDescendantBackground(view, element);
          if (descendantBackground && !hasVisibleColor(elementBackground)) {
            bg = descendantBackground;
          } else if (!bg) {
            bg = descendantBackground;
          }
          if (!bg) return null;
          const fgCandidates = [
            ...collectForegroundCandidates(view, element, allowPageFallback),
            { value: fg, priority: 'text' }
          ];
          return {
            bg,
            fg: getReadableForeground(bg, fgCandidates),
            source
          };
        };

        const getDarkReaderTheme = (doc, view) => {
          const root = doc?.documentElement;
          if (!root || !view) return null;

          const rootStyle = view.getComputedStyle(root);
          const bodyStyle = doc.body ? view.getComputedStyle(doc.body) : null;
          const bg = rootStyle.getPropertyValue('--darkreader-neutral-background').trim()
            || (bodyStyle?.getPropertyValue('--darkreader-neutral-background').trim() || '');
          const fg = rootStyle.getPropertyValue('--darkreader-neutral-text').trim()
            || (bodyStyle?.getPropertyValue('--darkreader-neutral-text').trim() || '');

          if (!hasVisibleColor(bg)) return null;

          const bgRgb = parseCssRgb(bg);
          return {
            bg,
            fg: getReadableForeground(bg, [fg, bgRgb ? chooseForeground(bgRgb) : null]),
            source: 'dark-reader'
          };
        };

        const getThemeColorTheme = (doc, view) => {
          if (!doc || !view) return null;

          const metas = doc.querySelectorAll?.('meta[name="theme-color" i]') || [];
          for (const meta of metas) {
            const media = meta.getAttribute?.('media') || '';
            if (media) {
              try {
                if (!view.matchMedia(media).matches) continue;
              } catch {}
            }

            const bg = meta.getAttribute?.('content') || '';
            if (!hasVisibleColor(bg)
              || typeof CSS === 'undefined'
              || !CSS.supports?.('color', bg)) {
              continue;
            }

            const rootStyle = doc.documentElement ? view.getComputedStyle(doc.documentElement) : null;
            const bodyStyle = doc.body ? view.getComputedStyle(doc.body) : null;
            const bgRgb = parseCssRgb(bg);
            return {
              bg,
              fg: getReadableForeground(bg, [
                bodyStyle?.color || null,
                rootStyle?.color || null,
                bgRgb ? chooseForeground(bgRgb) : null
              ]),
              source: 'theme-color'
            };
          }

          return null;
        };

        const getTopVisibleTheme = (doc, view) => {
          if (!doc || !view) return null;

          const element = getTopVisibleElement(view, doc);
          if (!element || element === doc.body || element === doc.documentElement) return null;

          return getThemeFromElement(view, element, 'top-visible', false);
        };

        const getDocumentCanvasTheme = (doc, view) => {
          const root = doc?.documentElement;
          if (!doc || !view || !root) return null;

          const rootStyle = view.getComputedStyle(root);
          const bodyStyle = doc.body ? view.getComputedStyle(doc.body) : null;
          const bg = [
            bodyStyle ? getStyleBackground(bodyStyle) : null,
            getStyleBackground(rootStyle)
          ].find(hasVisibleColor);

          if (!bg) return null;

          let canvasFg = '';
          let probe = null;

          try {
            probe = doc.createElement('div');
            probe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;pointer-events:none;background-color:Canvas;color:CanvasText;';
            root.appendChild(probe);
            const probeStyle = view.getComputedStyle(probe);
            canvasFg = probeStyle.color;
          } catch {
          } finally {
            try { probe?.remove?.(); } catch {}
          }

          return {
            bg,
            fg: getReadableForeground(bg, [
              bodyStyle?.color || null,
              rootStyle?.color || null,
              canvasFg || null
            ]),
            source: 'document-canvas'
          };
        };

        const withMeta = (theme, href, candidates) => theme && ({
          ...theme,
          bridge: 'content',
          href,
          candidates
        });

        try {
          const doc = content.document;
          const view = doc?.defaultView;
          const root = doc?.documentElement;
          if (!doc || !view || !root) return null;

          const candidates = {
            body: describeElementTheme(view, doc.body),
            html: describeElementTheme(view, root)
          };

          const href = content.location.href;
          return withMeta(getDarkReaderTheme(doc, view), href, candidates)
            || withMeta(getTopVisibleTheme(doc, view), href, candidates)
            || withMeta(getThemeColorTheme(doc, view), href, candidates)
            || withMeta(getThemeFromElement(view, doc.body, 'body'), href, candidates)
            || withMeta(getThemeFromElement(view, root, 'html'), href, candidates)
            || withMeta(getDocumentCanvasTheme(doc, view), href, candidates);
        } catch {
          return null;
        }
      });
    } catch (error) {
      if (DEBUG_VERBOSE) console.warn('[blended-addressbar:urlbar] ContentTask theme lookup failed', error);
      return null;
    }
  }

  async function getBrowserPageTheme(browser) {
    const chromeTheme = getBrowserPageThemeFromChrome(browser);
    if (chromeTheme?.bg) return chromeTheme;

    const contentTheme = await getBrowserPageThemeFromContent(browser);
    if (contentTheme?.bg) return contentTheme;

    return getBrowserPageThemeFromMessageManager(browser);
  }

  function getToolbarFallbackTheme(browser) {
    return {
      ...getChromeContrastFallbackTheme(browser, 'chrome-contrast-fallback'),
      bridge: 'toolbar-fallback',
      source: 'toolbar-fallback'
    };
  }

  function rgbaToCss(color) {
    return `rgba(${color.r}, ${color.g}, ${color.b}, ${color.a.toFixed(3)})`;
  }

  function rgbToCss({ r, g, b }) {
    return `rgb(${r}, ${g}, ${b})`;
  }

  function mixRgb(color, target, amount) {
    const mix = (channel, targetChannel) => Math.round(channel + ((targetChannel - channel) * amount));
    return {
      r: Math.max(0, Math.min(255, mix(color.r, target.r))),
      g: Math.max(0, Math.min(255, mix(color.g, target.g))),
      b: Math.max(0, Math.min(255, mix(color.b, target.b)))
    };
  }

  function getChromeFallbackOverlay(baseColor, colorScheme = '') {
    const normalizedScheme = String(colorScheme || '').trim().toLowerCase();
    const shouldLighten = normalizedScheme === 'light'
      || (normalizedScheme !== 'dark' && getRelativeLuminance(baseColor) > 0.5);
    const target = shouldLighten
      ? { r: 255, g: 255, b: 255 }
      : { r: 0, g: 0, b: 0 };
    const amount = 0.3;

    return {
      bg: rgbaToCss({ ...target, a: amount }),
      composite: mixRgb(baseColor, target, amount)
    };
  }

  function getSampledTheme(result, browser = gBrowser?.selectedBrowser || null) {
    if (!result?.rgba || result.rgba.a < sampledColorMinAlpha) return null;

    const css = rgbaToCss(result.rgba);
    if (!hasVisibleColor(css)) return null;

    return {
      bg: css,
      fg: chooseForeground(result.rgba),
      bridge: 'sampler',
      source: 'sampler',
      href: browser?.currentURI?.spec || ''
    };
  }

  function getChromeContrastFallbackTheme(browser, reason = 'chrome-contrast-fallback') {
    const rootStyle = getComputedStyle(chromeDoc.documentElement);
    const rootBg = rootStyle.backgroundColor;
    const rawToolbarBg = rootStyle.getPropertyValue('--zen-main-browser-background-toolbar').trim();
    const rawToolbarFg = rootStyle.getPropertyValue('--toolbox-textcolor').trim();
    const colorScheme = rootStyle.getPropertyValue('--toolbar-color-scheme') || rootStyle.colorScheme;
    const cacheKey = `${rawToolbarBg}|${rawToolbarFg}|${colorScheme}|${rootBg}`;

    if (cachedChromeFallbackTheme && cachedChromeFallbackKey === cacheKey) {
      return {
        ...cachedChromeFallbackTheme,
        source: reason,
        href: browser?.currentURI?.spec || ''
      };
    }

    const probe = chromeDoc.createElement('div');
    probe.style.position = 'fixed';
    probe.style.pointerEvents = 'none';
    probe.style.opacity = '0';
    probe.style.backgroundColor = 'var(--zen-main-browser-background-toolbar)';
    probe.style.color = 'var(--toolbox-textcolor)';
    chromeDoc.documentElement.appendChild(probe);
    const probeStyle = getComputedStyle(probe);
    const toolbarBg = probeStyle.backgroundColor;
    const toolbarFg = probeStyle.color;
    probe.remove();

    const baseBg = [toolbarBg, rootBg, 'Canvas'].find(hasVisibleColor) || 'Canvas';
    const baseRgb = parseCssRgb(baseBg) || { r: 255, g: 255, b: 255 };
    const fallback = getChromeFallbackOverlay(baseRgb, colorScheme);
    const fg = getReadableForeground(rgbToCss(fallback.composite), [
      { value: toolbarFg, priority: 'text' },
      chooseForeground(fallback.composite)
    ]);

    cachedChromeFallbackKey = cacheKey;
    cachedChromeFallbackTheme = {
      bg: fallback.bg,
      fg,
      bridge: 'chrome'
    };

    return {
      ...cachedChromeFallbackTheme,
      source: reason,
      href: browser?.currentURI?.spec || ''
    };
  }


  let samplerOverlay = null;
  function ensureSamplerOverlay() {
    if (!DEBUG_SHOW_SAMPLER) return null;
    if (samplerOverlay && samplerOverlay.isConnected) return samplerOverlay;
    const el = chromeDoc.createElement('div');
    el.id = 'zen-urlbar-sampler-overlay';
    el.style.position = 'fixed';
    el.style.width = '2px';
    el.style.height = '2px';
    el.style.border = '1px solid red';
    el.style.boxSizing = 'border-box';
    el.style.pointerEvents = 'none';
    el.style.zIndex = '2147483647';
    el.style.left = '3px';
    el.style.top = '3px';
    chromeDoc.documentElement.appendChild(el);
    samplerOverlay = el;
    return samplerOverlay;
  }

  function updateSamplerOverlay(x, y) {
    const el = ensureSamplerOverlay();
    if (!el) return;
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
  }

  function ensureTabPanelsSampleCanvas() {
    if (tabPanelsSampleCanvas && tabPanelsSampleCtx) return { canvas: tabPanelsSampleCanvas, ctx: tabPanelsSampleCtx };
    tabPanelsSampleCanvas = chromeDoc.createElement('canvas');
    tabPanelsSampleCtx = tabPanelsSampleCanvas.getContext('2d', { willReadFrequently: true });
    return { canvas: tabPanelsSampleCanvas, ctx: tabPanelsSampleCtx };
  }

  async function sampleTabPanelsPixel(browser = gBrowser?.selectedBrowser || null) {
    const panels = chromeDoc.getElementById('tabbrowser-tabpanels');
    if (!panels) {
      if (DEBUG) console.warn('[blended-addressbar:urlbar] tabbrowser-tabpanels not found');
      return null;
    }

    const rect = (browser || panels).getBoundingClientRect();
    if (!rect || rect.width < 1 || rect.height < 1) {
      if (DEBUG_VERBOSE) console.warn('[blended-addressbar:urlbar] tabbrowser-tabpanels has no size');
      return null;
    }

    let sampleWidth = Math.max(1, Math.floor(rect.width));
    let sampleHeight = Math.max(1, Math.min(8, Math.floor(rect.height)));
    const contentX = 0;
    const contentY = 0;
    const x = Math.max(0, Math.floor(rect.left + contentX));
    const y = Math.max(0, Math.floor(rect.top + contentY));
    updateSamplerOverlay(x, y);

    const { canvas: sampleCanvas, ctx: sampleCtx } = ensureTabPanelsSampleCanvas();
    if (!sampleCtx) {
      if (DEBUG) console.warn('[blended-addressbar:urlbar] No canvas context for sampling');
      return null;
    }

    const windowUtils = window.windowUtils;
    try {
      if (sampleCanvas.width !== sampleWidth) sampleCanvas.width = sampleWidth;
      if (sampleCanvas.height !== sampleHeight) sampleCanvas.height = sampleHeight;

      const wg = browser?.browsingContext?.currentWindowGlobal;
      if (wg && typeof wg.drawSnapshot === 'function') {
        const bc = browser?.browsingContext || null;
        const scrollX = bc?.top?.scrollX ?? bc?.scrollX;
        const scrollY = bc?.top?.scrollY ?? bc?.scrollY;
        const hasScrollPosition = Number.isFinite(scrollX) && Number.isFinite(scrollY);
        const captureRect = hasScrollPosition
          ? new DOMRect(contentX + scrollX, contentY + scrollY, sampleWidth, sampleHeight)
          : null;
        // Like Zia, use the rendered viewport when content scroll offsets are
        // unavailable. Half scale retains enough rows to ignore a thin border.
        const bitmap = await wg.drawSnapshot(captureRect, hasScrollPosition ? 1 : 0.5, 'transparent');
        if (!bitmap.width || !bitmap.height) {
          bitmap.close();
          return null;
        }
        if (!hasScrollPosition) {
          sampleWidth = bitmap.width;
          sampleHeight = Math.min(4, bitmap.height);
          if (sampleCanvas.width !== sampleWidth) sampleCanvas.width = sampleWidth;
          if (sampleCanvas.height !== sampleHeight) sampleCanvas.height = sampleHeight;
        }
        sampleCtx.clearRect(0, 0, sampleWidth, sampleHeight);
        sampleCtx.drawImage(bitmap, 0, 0);
        if (bitmap && typeof bitmap.close === 'function') bitmap.close();
      } else if (windowUtils && typeof windowUtils.drawSnapshot === 'function') {
        const bitmap = await windowUtils.drawSnapshot({ x, y, width: sampleWidth, height: sampleHeight }, 1, 'transparent');
        sampleCtx.clearRect(0, 0, sampleWidth, sampleHeight);
        sampleCtx.drawImage(bitmap, 0, 0);
        if (bitmap && typeof bitmap.close === 'function') bitmap.close();
      } else if (typeof sampleCtx.drawWindow === 'function') {
        sampleCtx.clearRect(0, 0, sampleWidth, sampleHeight);
        sampleCtx.drawWindow(window, x, y, sampleWidth, sampleHeight, 'transparent');
      } else {
        if (DEBUG) console.warn('[blended-addressbar:urlbar] No snapshot API available');
        return null;
      }
    } catch (e) {
      if (DEBUG) console.error('[blended-addressbar:urlbar] Snapshot failed', e);
      return null;
    }

    const data = sampleCtx.getImageData(0, 0, sampleWidth, sampleHeight).data;
    const rgba = getDominantSampleColor(data);
    if (!rgba) return null;

    return {
      rgba,
      meta: {
        x,
        y,
        rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        method: browser?.browsingContext?.currentWindowGlobal?.drawSnapshot ? 'content-snapshot' : 'chrome-snapshot',
        sample: { width: sampleWidth, height: sampleHeight },
        scroll: {
          x: browser?.browsingContext?.top?.scrollX,
          y: browser?.browsingContext?.top?.scrollY
        }
      }
    };
  }

  function stopSampling() {
    samplingActive = false;
    if (samplingTimer) clearTimeout(samplingTimer);
    samplingTimer = 0;
    samplingInFlight = false;
    clearDelayedFallbackSample();
    if (DEBUG) console.info('[blended-addressbar:urlbar] Stop sampling');
  }

  function scheduleNext() {
    if (!samplingActive) return;
    samplingTimer = setTimeout(sampleTick, currentIntervalMs);
  }

  async function sampleTick() {
    if (!samplingActive || samplingInFlight) {
      scheduleNext();
      return;
    }

    const browser = gBrowser?.selectedBrowser || null;
    const expectedHref = getBrowserHref(browser);

    samplingInFlight = true;
    const pageTheme = await getBrowserPageTheme(browser);
    if ((pageTheme?.source === 'dark-reader' || pageTheme?.source === 'header' || pageTheme?.source === 'nav') && pageTheme.bg) {
      samplingInFlight = false;
      applyResolvedTheme(browser, pageTheme, 'semantic-priority', expectedHref);
      scheduleNext();
      return;
    }

    if (pageTheme?.bg) {
      samplingInFlight = false;
      applyResolvedTheme(browser, pageTheme, 'sampler-fallback', expectedHref);
      scheduleNext();
      return;
    }

    const result = await sampleTabPanelsPixel();
    samplingInFlight = false;

    const sampledTheme = getSampledTheme(result, browser);
    if (sampledTheme?.bg) {
      applyResolvedTheme(browser, sampledTheme, 'sampler', expectedHref);
      if (DEBUG) {
        const now = Date.now();
        if (now - lastLogAt > 1000) {
          lastLogAt = now;
          console.info('[blended-addressbar:urlbar] Apply sampled theme', {
            ...result.meta,
            bg: sampledTheme.bg,
            fg: sampledTheme.fg
          });
        }
      }
    }

    scheduleNext();
  }

  async function startSampling(browser = gBrowser?.selectedBrowser || null, options = {}) {
    const {
      enableSampler = false,
      fastOnly = false,
      keepCachedTheme = false,
      reason = 'fallback',
      samplingInterval = samplingIntervalMs,
      skipToolbarFallback = false
    } = options;
    stopSampling();

    if (!browser) return;

    const expectedHref = getBrowserHref(browser);
    if (!isPageThemeEligibleHref(expectedHref)) {
      if (applyInternalPageTheme(browser, 'internal-page')) return;
      clearAdaptivePageTheme('ineligible-url');
      return;
    }
    attachPersistentThemeListener(browser);

    const zenBoostActive = isZenBoostActive();
    if (zenBoostActive) requestPersistentFrameTheme(browser, true);

    const targetCachedTheme = getCachedTargetTheme(browser);
    const cachedTheme = targetCachedTheme;
    const exactTabCache = themeCache.get(browser);
    const hasExactTabTheme = exactTabCache?.href === expectedHref
      && exactTabCache.theme?.bg
      && exactTabCache.theme.source !== 'host-cache';
    const deferRememberedFallback = keepCachedTheme && !zenBoostActive && !hasExactTabTheme;
    const retainedHostTheme = targetCachedTheme ? null : getSameHostRetainedTheme(expectedHref);
    if (!deferRememberedFallback && targetCachedTheme) {
      applyResolvedTheme(browser, targetCachedTheme, 'target-cache', expectedHref, {
        requireRendered: zenBoostActive
      });
    } else if (!deferRememberedFallback && retainedHostTheme) {
      applyResolvedTheme(browser, retainedHostTheme, 'same-host-retained', expectedHref, {
        requireRendered: zenBoostActive
      });
    }

    const deferUnknownFallback = keepCachedTheme && !zenBoostActive;

    if (isLoadingThemeFor(browser) && !cachedTheme && !retainedHostTheme && !deferUnknownFallback) {
      if (!fastOnly) requestPersistentFrameTheme(browser, true);
      applyHeaderOnlyTheme(browser, getNeutralHeaderShade(browser, 'loading-unknown'), 'loading-unknown', expectedHref);
      if (!fastOnly) void sampleRenderedTheme(browser);
      return;
    }

    const fastTheme = getBrowserPageThemeFromChrome(browser);
    if (fastTheme?.bg) {
      const skipLoadingSemanticFastTheme = shouldSkipFastLoadingTheme(fastTheme, createResolveContext(browser, {
        fastOnly,
        loading: isLoadingThemeFor(browser),
        requireRendered: zenBoostActive
      }));

      if (!skipLoadingSemanticFastTheme) {
        applyResolvedTheme(browser, fastTheme, reason === 'fallback' ? 'fast' : reason, expectedHref, {
          deferNonVisual: zenBoostActive || !fastOnly,
          requireRendered: zenBoostActive,
          stableDelay: visualThemeSettleDelayMs
        });
      }
    } else if (fastOnly) {
      return;
    } else if (!cachedTheme && !retainedHostTheme && !skipToolbarFallback && !deferUnknownFallback) {
      applyHeaderOnlyTheme(browser, getNeutralHeaderShade(browser, 'unknown-page'), 'unknown-page', expectedHref);
    }

    if (!fastOnly) {
      const frameAlreadyActive = isPersistentFrameActive(browser);
      requestPersistentFrameTheme(browser, zenBoostActive || deferRememberedFallback || !cachedTheme);
      if (!frameAlreadyActive && !cachedTheme && !retainedHostTheme && !chromeDoc.hidden) {
        void sampleRenderedTheme(browser);
      }

      clearDelayedFallbackSample();
      const applyPageFallback = (pageTheme) => {
        if (pageTheme?.bg) {
          applyResolvedTheme(browser, pageTheme, reason, expectedHref, {
            deferNonVisual: true,
            requireRendered: zenBoostActive,
            stableDelay: visualThemeSettleDelayMs
          });
        } else if (deferRememberedFallback) {
          const rememberedFallbackTheme = targetCachedTheme || retainedHostTheme;
          if (rememberedFallbackTheme?.bg) {
            scheduleDelayedThemeFallback(browser, rememberedFallbackTheme, rememberedFallbackTheme.source === 'host-cache' ? 'host-cache' : 'target-cache', expectedHref, {
              requireRendered: zenBoostActive
            });
          } else if (!skipToolbarFallback) {
            scheduleDelayedThemeFallback(browser, getNeutralHeaderShade(browser, 'unknown-page'), reason, expectedHref, { headerOnly: true });
          }
        } else if (!cachedTheme && !retainedHostTheme && !skipToolbarFallback) {
          applyHeaderOnlyTheme(browser, getNeutralHeaderShade(browser, 'unknown-page'), reason, expectedHref);
        }
      };

      const runFallback = async () => {
        if (addressbarEnhancementsDisposed || chromeDoc.hidden || browser !== gBrowser?.selectedBrowser) return;
        if (getBrowserHref(browser) !== expectedHref) return;
        if (frameAlreadyActive) void sampleRenderedTheme(browser);
        const pageTheme = await getBrowserPageTheme(browser);
        if (addressbarEnhancementsDisposed || browser !== gBrowser?.selectedBrowser || getBrowserHref(browser) !== expectedHref) return;
        applyPageFallback(pageTheme);
      };

      delayedFallbackSampleTimer = setTimeout(() => {
        delayedFallbackSampleTimer = 0;
        void runFallback();
      }, 150);
    }

    if (!samplingEnabled && !enableSampler) {
      if (DEBUG) console.info('[blended-addressbar:urlbar] Sampling disabled');
      return;
    }
    samplingActive = true;
    currentIntervalMs = samplingInterval;
    if (DEBUG) console.info('[blended-addressbar:urlbar] Start sampling');
    sampleTick();
  }

  function enterPostLoadSampling() {
    if (!postLoadSamplingEnabled) {
      stopSampling();
      return;
    }
    currentIntervalMs = postLoadSamplingIntervalMs;
    if (DEBUG) console.info('[blended-addressbar:urlbar] Post-load sampling');
  }

  // Opt-in periodic refresh. The default pipeline is event-driven; this timer
  // only nudges the persistent frame sampler so scrolling, canvas or
  // dynamically painted backgrounds can keep the header in sync.
  function normalizeWashiSamplingMode(value) {
    const mode = String(value || '').trim().toLowerCase();
    return mode === 'relaxed' || mode === 'eager' ? mode : 'off';
  }

  function getWashiSamplingMode() {
    return normalizeWashiSamplingMode(readStringPref(washiSamplingModePref, 'off'));
  }

  function getLiveSamplingIntervalMs() {
    return liveSamplingIntervals[getWashiSamplingMode()] || 0;
  }

  function stopLiveSampling() {
    if (liveSamplingTimer) clearInterval(liveSamplingTimer);
    liveSamplingTimer = 0;
  }

  function requestFrameSampleNow(browser) {
    if (!browser) return;
    // Re-loading the persistent frame scripts is the existing refresh path:
    // their init guard immediately forces one sample when already installed.
    requestPersistentFrameTheme(browser);
  }

  function isChromeWindowActive() {
    if (chromeDoc.hidden) return false;
    try {
      if (window.docShell && window.docShell.isActive === false) return false;
    } catch {}

    const services = getServices();
    const activeWindow = services?.focus?.activeWindow || null;
    if (activeWindow) return activeWindow === window;
    return chromeDoc.hasFocus();
  }

  function runLiveSamplingTick() {
    if (addressbarEnhancementsDisposed || !isWashiBlendedEnabled()) {
      stopLiveSampling();
      return;
    }
    if (!getLiveSamplingIntervalMs()) {
      stopLiveSampling();
      return;
    }
    // Skip background windows: only the focused browser window keeps sampling.
    if (!isChromeWindowActive()) return;

    const targets = new Set();
    if (gBrowser?.selectedBrowser) targets.add(gBrowser.selectedBrowser);
    for (const browser of splitAddressbars.bars.keys()) targets.add(browser);

    for (const browser of targets) {
      const href = getBrowserHref(browser);
      if (!href || !isPageThemeEligibleHref(href)) continue;
      // The loading burst already samples this tab; don't compete with it.
      if (gBrowser.getTabForBrowser?.(browser)?.hasAttribute('busy')) continue;
      requestFrameSampleNow(browser);
    }
  }

  function refreshLiveSampling() {
    const interval = getLiveSamplingIntervalMs();
    stopLiveSampling();
    if (!isWashiBlendedEnabled() || !interval) return;
    liveSamplingTimer = setInterval(runLiveSamplingTick, interval);
  }

  async function updateActive(options = {}) {
    if (!isWashiBlendedEnabled()) {
      clearAdaptivePageTheme('washi-blended-disabled');
      return;
    }
    const browser = gBrowser?.selectedBrowser;
    if (!browser) return;

    if (activeThemeUpdateInFlight) {
      pendingActiveThemeUpdateOptions = options;
      return;
    }

    activeThemeUpdateInFlight = true;
    if (DEBUG) console.info('[blended-addressbar:urlbar] Update active tab');
    try {
      await startSampling(browser, options);
    } finally {
      activeThemeUpdateInFlight = false;
      if (pendingActiveThemeUpdateOptions) {
        const nextOptions = pendingActiveThemeUpdateOptions;
        pendingActiveThemeUpdateOptions = null;
        setTimeout(() => {
          void updateActive(nextOptions);
        }, 0);
      }
    }
  }

  function mergeActiveUpdateOptions(current = {}, next = {}) {
    if (!current) return next || {};
    if (!next) return current || {};

    return {
      ...current,
      ...next,
      enableSampler: Boolean(current.enableSampler || next.enableSampler),
      fastOnly: Boolean(current.fastOnly && next.fastOnly),
      keepCachedTheme: Boolean(current.keepCachedTheme && next.keepCachedTheme),
      skipToolbarFallback: Boolean(current.skipToolbarFallback && next.skipToolbarFallback),
      reason: next.reason || current.reason
    };
  }

  function scheduleActiveUpdate(options = {}) {
    scheduledActiveUpdateOptions = mergeActiveUpdateOptions(scheduledActiveUpdateOptions, options);

    if (scheduledActiveUpdate && Date.now() - scheduledActiveUpdateAt > scheduleSafetyMs * 4) {
      scheduledActiveUpdate = false;
    }
    if (scheduledActiveUpdate) return;

    scheduledActiveUpdate = true;
    scheduledActiveUpdateAt = Date.now();
    const run = () => {
      if (!scheduledActiveUpdate) return;

      scheduledActiveUpdate = false;
      try {
        if (scheduledActiveUpdateRaf) cancelAnimationFrame(scheduledActiveUpdateRaf);
      } catch {}
      if (scheduledActiveUpdateTimer) clearTimeout(scheduledActiveUpdateTimer);
      scheduledActiveUpdateRaf = 0;
      scheduledActiveUpdateTimer = 0;

      const nextOptions = scheduledActiveUpdateOptions || {};
      scheduledActiveUpdateOptions = null;
      void updateActive(nextOptions);
    };

    try {
      scheduledActiveUpdateRaf = requestAnimationFrame(run);
    } catch {
      scheduledActiveUpdateRaf = 0;
    }
    scheduledActiveUpdateTimer = setTimeout(run, scheduleSafetyMs);
  }

  function stopLoadingThemeTracking() {
    loadingThemeStartedAt = 0;
    loadingThemeBrowser = null;
    loadingThemeHref = '';
    chromeDoc.documentElement.removeAttribute('data-blended-addressbar-color-loading');
    if (!samplingEnabled) stopSampling();
  }

  function startLoadingThemeTracking(browser = gBrowser?.selectedBrowser || null) {
    if (!browser) return;

    const href = getBrowserHref(browser);
    const sameLoadingTarget = loadingThemeBrowser === browser && loadingThemeHref === href;
    stopLoadingThemeTracking();
    if (!sameLoadingTarget) {
      resetThemeArbitration(href);
    }

    loadingThemeBrowser = browser;
    loadingThemeHref = href;
    loadingThemeStartedAt = Date.now();
    chromeDoc.documentElement.setAttribute('data-blended-addressbar-color-loading', 'true');
  }

  function clearScheduledThemeUpdates() {
    for (const timer of scheduledThemeTimers) {
      clearTimeout(timer);
    }
    scheduledThemeTimers = [];
  }

  function scheduleActiveUpdates(delays, options = {}, scheduleOptions = {}) {
    if (scheduleOptions.replace) {
      clearScheduledThemeUpdates();
    }

    for (const delay of delays) {
      const timer = setTimeout(() => {
        scheduledThemeTimers = scheduledThemeTimers.filter(item => item !== timer);
        scheduleActiveUpdate(options);
      }, delay);
      scheduledThemeTimers.push(timer);
    }
  }

  let lastObservedViewportWidth = -1;
  let lastObservedViewportHeight = -1;

  function scheduleViewportThemeUpdate() {
    if (viewportThemeUpdateTimer) clearTimeout(viewportThemeUpdateTimer);

    viewportThemeUpdateTimer = setTimeout(() => {
      viewportThemeUpdateTimer = 0;
      scheduleActiveUpdates(
        viewportThemeUpdateDelays,
        { reason: 'viewport-resize' },
        { replace: true }
      );
    }, 80);
  }

  function observeViewportThemeTarget() {
    try {
      if (typeof ResizeObserver === 'undefined') return;

      const target = chromeDoc.getElementById('tabbrowser-tabpanels') || gBrowser?.selectedBrowser;
      if (!target) return;

      const initialRect = target.getBoundingClientRect();
      lastObservedViewportWidth = initialRect.width;
      lastObservedViewportHeight = initialRect.height;

      if (viewportResizeObserver) viewportResizeObserver.disconnect();
      viewportResizeObserver = new ResizeObserver(entries => {
        const rect = entries?.[0]?.contentRect || target.getBoundingClientRect();
        if (Math.abs(rect.width - lastObservedViewportWidth) <= 0.5
          && Math.abs(rect.height - lastObservedViewportHeight) <= 0.5) {
          return;
        }
        lastObservedViewportWidth = rect.width;
        lastObservedViewportHeight = rect.height;
        scheduleViewportThemeUpdate();
      });
      viewportResizeObserver.observe(target);
    } catch {}
  }

  const splitAddressbars = loadBlendedAddressbarModule('split-addressbars.js', {
    chromeDoc,
    getTab: browser => gBrowser.getTabForBrowser(browser),
    openAddress(browser) {
      const tab = gBrowser.getTabForBrowser(browser);
      if (!tab || tab.closing) return;
      gBrowser.selectedTab = tab;
      positionSplitEditor();
      chromeDoc.getElementById('Browser:OpenLocation')?.doCommand();
    },
    openSite(browser) {
      const tab = gBrowser.getTabForBrowser(browser);
      if (!tab || tab.closing) return;
      gBrowser.selectedTab = tab;
      gURLBar.view.close();
      gURLBar.handleRevert();
      gURLBar.blur();
      positionSplitEditor();
      chromeDoc.getElementById('zen-site-data-icon-button')?.click();
    },
    copyAddress(browser) {
      const tab = gBrowser.getTabForBrowser(browser);
      if (!tab || tab.closing) return;
      gBrowser.selectedTab = tab;
      positionSplitEditor();
      chromeDoc.getElementById('zen-copy-url-button')?.click();
    },
    getReadableForeground,
    setStylePropertyIfChanged,
    removeStylePropertyIfChanged
  });
  const loadbarStates = new Map();
  const renderedSampleRequests = new Map();
  let loadbarTimer = 0;
  let splitRefreshTimer = 0;
  let splitObserver = null;
  let splitRootObserver = null;
  let splitSidebarObserver = null;
  let addressbarEnhancementsDisposed = false;
  let splitEditorObserver = null;
  let splitEditorResizeObserver = null;
  const splitEditorProperties = ['left', 'top', 'width', 'results-height'];

  function captureSplitAddressAppearance() {
    const urlbar = chromeDoc.getElementById('urlbar');
    if (!urlbar || urlbar.hasAttribute('breakout-extend') || urlbar.hasAttribute('focused') || urlbar.hasAttribute('open')) return;
    const background = urlbar.querySelector('.urlbar-background');
    const input = urlbar.querySelector('.urlbar-input');
    const inputContainer = urlbar.querySelector('.urlbar-input-container');
    const action = chromeDoc.getElementById('zen-copy-url-button');
    if (!background || !input || !inputContainer || !action) return;
    const rootStyle = chromeDoc.documentElement.style;
    const style = getComputedStyle(background);
    const height = urlbar.getBoundingClientRect().height || 36;
    for (const [name, value] of Object.entries({
      height: `${height}px`, radius: style.borderRadius,
      background: style.backgroundColor, border: style.border, shadow: style.boxShadow,
      font: getComputedStyle(input).font,
      'input-padding': getComputedStyle(inputContainer).padding,
      'text-padding': getComputedStyle(input).padding,
      'action-width': `${action.getBoundingClientRect().width || 28}px`,
      'action-radius': getComputedStyle(action).borderRadius,
      'copy-icon': getComputedStyle(chromeDoc.querySelector('#zen-copy-url-button image') || input).listStyleImage,
      'site-icon': getComputedStyle(chromeDoc.querySelector('#zen-site-data-icon-button image') || input).listStyleImage
    })) {
      setStylePropertyIfChanged(rootStyle, `--blended-addressbar-native-${name}`, value);
    }
  }

  function refreshSplitEditorAppearance() {
    if (addressbarEnhancementsDisposed || !splitAddressbars.bars.size) return;
    captureSplitAddressAppearance();
    positionSplitEditor();
  }

  function positionSplitEditor() {
    if (addressbarEnhancementsDisposed) return;
    const root = chromeDoc.documentElement;
    if (!splitAddressbars.bars.size) {
      if (root.hasAttribute('data-blended-split-editor')) {
        root.removeAttribute('data-blended-split-editor');
        for (const name of splitEditorProperties) removeStylePropertyIfChanged(root.style, `--blended-addressbar-editor-${name}`);
      }
      return;
    }
    const record = splitAddressbars.bars.get(gBrowser.selectedBrowser);
    const rect = record?.field.getBoundingClientRect();
    if (!rect?.width || !rect.height || root.hasAttribute('customizing')) {
      if (root.hasAttribute('data-blended-split-editor')) {
        root.removeAttribute('data-blended-split-editor');
        for (const name of splitEditorProperties) removeStylePropertyIfChanged(root.style, `--blended-addressbar-editor-${name}`);
      }
      return;
    }
    const editor = chromeDoc.getElementById('urlbar');
    const results = editor?.querySelector('#urlbar-results');
    const headerHeight = editor?.hasAttribute('open') && results
      ? editor.getBoundingClientRect().height - results.getBoundingClientRect().height
      : rect.height;
    const placement = splitAddressbars.getEditorPlacement(rect, window.innerWidth, window.innerHeight, headerHeight);
    for (const [name, value] of Object.entries({
      left: placement.left, top: placement.top, width: placement.width, 'results-height': placement.resultsHeight
    })) {
      setStylePropertyIfChanged(root.style, `--blended-addressbar-editor-${name}`, `${value}px`);
    }
    if (!root.hasAttribute('data-blended-split-editor')) root.setAttribute('data-blended-split-editor', 'true');
  }

  function paintLoadProgress(element, state) {
    if (!element) return;
    const showing = !!state && (state.loading || Date.now() < state.hideAt);
    if (showing) {
      if (!element.hasAttribute('data-blended-loading')) element.setAttribute('data-blended-loading', 'true');
      setStylePropertyIfChanged(element.style, '--blended-addressbar-loadbar-progress', `${(state.progress * 100).toFixed(2)}%`);
    } else {
      if (element.hasAttribute('data-blended-loading')) element.removeAttribute('data-blended-loading');
      removeStylePropertyIfChanged(element.style, '--blended-addressbar-loadbar-progress');
    }
  }

  function isBrowserLoadVisible(browser) {
    return !!browser && (browser === gBrowser?.selectedBrowser || splitAddressbars.bars.has(browser));
  }

  function ensureLoadProgress(browser) {
    if (!loadbarStates.has(browser) && gBrowser.getTabForBrowser(browser)?.hasAttribute('busy')) {
      trackLoadProgress(browser, 'start');
    }
  }

  function renderLoadProgress() {
    if (addressbarEnhancementsDisposed) return;
    paintLoadProgress(chromeDoc.getElementById('urlbar'), loadbarStates.get(gBrowser.selectedBrowser));
    for (const [browser, record] of splitAddressbars.bars) {
      paintLoadProgress(record.field, loadbarStates.get(browser));
    }
  }

  function trackLoadProgress(browser, phase, fraction) {
    if (addressbarEnhancementsDisposed) return;
    if (!isBrowserLoadVisible(browser) && !loadbarStates.has(browser)) return;
    let state = loadbarStates.get(browser);
    if (phase === 'start') {
      state = createLoadProgress();
      loadbarStates.set(browser, state);
    } else if (state) {
      if (phase === 'stop') finishLoadProgress(state, Date.now());
      else advanceLoadProgress(state, fraction);
    }
    if (!loadbarTimer && loadbarStates.size) {
      loadbarTimer = setInterval(() => {
        const now = Date.now();
        for (const [target, progress] of loadbarStates) {
          if (!gBrowser.getTabForBrowser(target)
            || (!progress.loading && now >= progress.hideAt)
            || !isBrowserLoadVisible(target)) {
            loadbarStates.delete(target);
          } else {
            advanceLoadProgress(progress);
          }
        }
        renderLoadProgress();
        if (!loadbarStates.size) {
          clearInterval(loadbarTimer);
          loadbarTimer = 0;
        }
      }, 250);
    }
    renderLoadProgress();
  }

  async function sampleRenderedTheme(browser) {
    if (addressbarEnhancementsDisposed) return;
    if ((browser !== gBrowser.selectedBrowser && !splitAddressbars.bars.has(browser))
      || !isPageThemeEligibleHref(getBrowserHref(browser))) return;
    const href = getBrowserHref(browser);
    const documentGlobal = browser.browsingContext?.currentWindowGlobal;
    const pending = renderedSampleRequests.get(browser);
    if (pending?.documentGlobal === documentGlobal && pending.href === href) return;
    const request = { href, documentGlobal };
    renderedSampleRequests.set(browser, request);
    try {
      const result = await sampleTabPanelsPixel(browser);
      if (renderedSampleRequests.get(browser) !== request
        || getBrowserHref(browser) !== href
        || browser.browsingContext?.currentWindowGlobal !== documentGlobal
        || (browser !== gBrowser.selectedBrowser && !splitAddressbars.bars.has(browser))) return;
      const theme = getSampledTheme(result, browser);
      if (theme) {
        theme.source = 'pixel-top-edge';
        theme.bridge = 'chrome-snapshot';
        cacheTheme(browser, theme);
        splitAddressbars.applyTheme(browser, theme);
        if (browser === gBrowser.selectedBrowser) {
          applyResolvedTheme(browser, theme, 'rendered-fallback', href, { loading: isLoadingThemeFor(browser) });
        }
      }
    } finally {
      if (renderedSampleRequests.get(browser) === request) renderedSampleRequests.delete(browser);
    }
  }

  function refreshSplitAddressbars() {
    if (addressbarEnhancementsDisposed) return;
    splitRefreshTimer = 0;
    const root = chromeDoc.documentElement;
    const panels = gBrowser.tabpanels;
    const enabled = isWashiBlendedEnabled()
      && root.getAttribute('zen-single-toolbar') !== 'true'
      && root.getAttribute('inDOMFullscreen') !== 'true'
      && root.getAttribute('inFullscreen') !== 'true'
      && !root.hasAttribute('customizing')
      && panels?.getAttribute('zen-split-view') === 'true';
    const containers = enabled
      ? [...panels.querySelectorAll(':scope > .browserSidebarContainer[zen-split="true"]:not(.zen-glance-overlay)')]
        .filter(pane => pane.getBoundingClientRect().width > 0)
      : [];
    if (containers.length <= 1 && splitAddressbars.bars.size === 0) {
      if (root.hasAttribute('data-blended-split-bars')) root.removeAttribute('data-blended-split-bars');
      positionSplitEditor();
      splitEditorResizeObserver?.disconnect();
      return;
    }
    captureSplitAddressAppearance();
    const added = splitAddressbars.sync(containers.length > 1 ? containers : []);
    root.toggleAttribute('data-blended-split-bars', splitAddressbars.bars.size > 1);
    splitEditorResizeObserver?.disconnect();
    for (const record of splitAddressbars.bars.values()) splitEditorResizeObserver?.observe(record.field);
    const nativeEditor = chromeDoc.getElementById('urlbar');
    if (splitAddressbars.bars.size && nativeEditor) splitEditorResizeObserver?.observe(nativeEditor);
    positionSplitEditor();
    for (const browser of added) {
      const cached = getCachedTargetTheme(browser);
      if (cached && isPixelThemeSource(cached)) splitAddressbars.applyTheme(browser, cached);
      requestPersistentFrameTheme(browser);
      void sampleRenderedTheme(browser);
    }
    for (const browser of splitAddressbars.bars.keys()) {
      if (!loadbarStates.has(browser) && gBrowser.getTabForBrowser(browser)?.hasAttribute('busy')) {
        trackLoadProgress(browser, 'start');
      }
    }
    renderLoadProgress();
  }

  function scheduleSplitAddressbars() {
    if (addressbarEnhancementsDisposed) return;
    if (!splitRefreshTimer) splitRefreshTimer = setTimeout(refreshSplitAddressbars, 0);
  }

  function observeSplitAddressbars() {
    splitObserver = new MutationObserver(records => {
      if (!splitAddressbars.bars.size && gBrowser.tabpanels?.getAttribute('zen-split-view') !== 'true') {
        const maybeSplit = records.some(record =>
          record.type === 'childList'
          || record.attributeName === 'zen-split-view'
          || record.attributeName === 'zen-split'
        );
        if (!maybeSplit) return;
      }
      if (records.some(record => !record.target.closest?.('.blended-addressbar-pane-bar'))) scheduleSplitAddressbars();
    });
    splitObserver.observe(gBrowser.tabpanels, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ['zen-split-view', 'zen-split', 'class', 'style']
    });
    splitRootObserver = new MutationObserver(scheduleSplitAddressbars);
    splitRootObserver.observe(chromeDoc.documentElement, {
      attributes: true, attributeFilter: ['zen-single-toolbar', 'inDOMFullscreen', 'inFullscreen', 'customizing', 'zen-right-side', 'sidebar-positionend', 'zen-sidebar-expanded', 'zen-compact-mode']
    });
    const sidebarBox = chromeDoc.getElementById('sidebar-box');
    const navToolbox = chromeDoc.getElementById('navigator-toolbox');
    if (sidebarBox || navToolbox) {
      splitSidebarObserver = new MutationObserver(() => {
        if (splitAddressbars.bars.size) scheduleSplitAddressbars();
      });
      if (sidebarBox) {
        splitSidebarObserver.observe(sidebarBox, {
          attributes: true,
          attributeFilter: ['sidebar-positionend', 'positionend']
        });
      }
      if (navToolbox) {
        splitSidebarObserver.observe(navToolbox, {
          attributes: true,
          attributeFilter: ['zen-sidebar-expanded']
        });
      }
    }
    splitEditorResizeObserver = new ResizeObserver(refreshSplitEditorAppearance);
    const urlbar = chromeDoc.getElementById('urlbar');
    splitEditorObserver = new MutationObserver(refreshSplitEditorAppearance);
    if (urlbar) {
      splitEditorObserver.observe(urlbar, { attributes: true, attributeFilter: ['focused', 'breakout-extend', 'open'] });
      urlbar.addEventListener('focusin', positionSplitEditor);
    }
    window.addEventListener('resize', positionSplitEditor);
    refreshSplitAddressbars();
  }

  let onTabSelectHandler = null;
  let onTabAttrModifiedHandler = null;
  let onTabCloseHandler = null;
  let onBodyPointerUpHandler = null;
  let onBodyKeyUpHandler = null;
  let onBodyResizeHandler = null;

  function cleanupAddressbarEnhancements() {
    if (addressbarEnhancementsDisposed) return;
    clearInterval(loadbarTimer);
    clearTimeout(splitRefreshTimer);
    clearDelayedFallbackSample();
    stopLiveSampling();
    splitObserver?.disconnect();
    splitRootObserver?.disconnect();
    splitSidebarObserver?.disconnect();
    splitEditorObserver?.disconnect();
    splitEditorResizeObserver?.disconnect();
    chromeDoc.getElementById('urlbar')?.removeEventListener('focusin', positionSplitEditor);
    window.removeEventListener('resize', positionSplitEditor);
    const panelsEl = chromeDoc.getElementById('tabbrowser-tabpanels');
    if (onBodyPointerUpHandler) panelsEl?.removeEventListener('pointerup', onBodyPointerUpHandler, true);
    if (onBodyKeyUpHandler) panelsEl?.removeEventListener('keyup', onBodyKeyUpHandler, true);
    if (onBodyResizeHandler) window.removeEventListener('resize', onBodyResizeHandler);
    loadbarStates.clear();
    renderedSampleRequests.clear();
    paintLoadProgress(chromeDoc.getElementById('urlbar'), null);
    splitAddressbars.cleanup();
    if (bodySampleTimer) {
      clearTimeout(bodySampleTimer);
      bodySampleTimer = 0;
      bodySamplePendingHref = '';
      bodySamplePendingForce = false;
    }
    chromeDoc.documentElement.removeAttribute('data-blended-split-bars');
    chromeDoc.documentElement.removeAttribute('data-blended-mode');
    chromeDoc.documentElement.removeAttribute('data-blended-body-mode');
    positionSplitEditor();
    for (const name of ['height', 'radius', 'background', 'border', 'shadow', 'font', 'copy-icon', 'site-icon', 'input-padding', 'text-padding', 'action-width', 'action-radius']) {
      removeStylePropertyIfChanged(chromeDoc.documentElement.style, `--blended-addressbar-native-${name}`);
    }
    if (onTabSelectHandler) gBrowser?.tabContainer?.removeEventListener('TabSelect', onTabSelectHandler);
    if (onTabCloseHandler) gBrowser?.tabContainer?.removeEventListener('TabClose', onTabCloseHandler);
    if (onTabAttrModifiedHandler) gBrowser?.tabContainer?.removeEventListener('TabAttrModified', onTabAttrModifiedHandler);
    addressbarEnhancementsDisposed = true;
  }

  function initWhenReady() {
    if (typeof gBrowser === 'undefined' || !gBrowser) {
      setTimeout(initWhenReady, 500);
      return;
    }

    applyFramePrefs();
    observeFramePrefs();
    applyLoadbarPrefs();
    observeLoadbarPrefs();
    observeNativeZenThemePrefs();
    observeSplitAddressbars();
    refreshLiveSampling();

    onTabSelectHandler = () => {
      const selectedBrowser = gBrowser.selectedBrowser;
      chromeDoc.documentElement.removeAttribute('data-blended-addressbar-color-loading');
      resetThemeArbitration(getBrowserHref(selectedBrowser));
      if (splitAddressbars.bars.size || gBrowser.tabpanels?.getAttribute('zen-split-view') === 'true') {
        scheduleSplitAddressbars();
        positionSplitEditor();
      }
      ensureLoadProgress(selectedBrowser);
      renderLoadProgress();
      schedulePaneCornerRadiiUpdate();
      handleZenBoostStateChange();
      scheduleActiveUpdate({ reason: 'tab-select', keepCachedTheme: true });
      scheduleBodyModeSample({ force: true, delay: 120 });
    };

    onTabAttrModifiedHandler = (event) => {
      if (!splitAddressbars.bars.size) return;
      const browser = event?.target?.linkedBrowser;
      if (browser && splitAddressbars.bars.has(browser)) {
        splitAddressbars.update(browser);
      }
    };

    onTabCloseHandler = (event) => {
      const browser = event.target?.linkedBrowser || null;
      loadbarStates.delete(browser);
      renderedSampleRequests.delete(browser);
      if (splitAddressbars.bars.size || (browser && splitAddressbars.bars.has(browser))) {
        scheduleSplitAddressbars();
      }
      detachPersistentThemeListener(browser);
    };

    // 页内交互触发主体重采样（如 B 站进/退网页全屏、站内切换深浅模式、窗口缩放等）；
    // 增加节流窗口，避免普通点击/按键频繁触发全视口 drawSnapshot GPU 回读。
    onBodyPointerUpHandler = (event) => {
      if (event?.button !== 0 || event?.target?.closest?.('.blended-addressbar-pane-bar')) return;
      const browser = gBrowser?.selectedBrowser;
      const cached = browser ? bodyModeCache.get(browser) : null;
      if (cached && cached.href === getBrowserHref(browser) && Date.now() - cached.ts < 2500) return;
      scheduleBodyModeSample({ force: true, delay: 500 });
    };
    onBodyKeyUpHandler = (event) => {
      if (event?.ctrlKey || event?.metaKey || event?.altKey) return;
      const target = event?.target;
      const tag = target?.localName;
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
      const key = event?.key;
      if (key === 'Escape' || key === 'f' || key === 'F' || key === 'w' || key === 'W' || key === 't' || key === 'T') {
        const browser = gBrowser?.selectedBrowser;
        const cached = browser ? bodyModeCache.get(browser) : null;
        if (cached && cached.href === getBrowserHref(browser) && Date.now() - cached.ts < 1500) return;
        scheduleBodyModeSample({ force: true, delay: 420 });
      }
    };
    onBodyResizeHandler = () => {
      scheduleBodyModeSample({ force: true, delay: 320 });
    };

    gBrowser.tabContainer.addEventListener('TabSelect', onTabSelectHandler);
    gBrowser.tabContainer.addEventListener('TabAttrModified', onTabAttrModifiedHandler);
    gBrowser.tabContainer.addEventListener('TabClose', onTabCloseHandler);
    const bodyPanelsEl = chromeDoc.getElementById('tabbrowser-tabpanels');
    bodyPanelsEl?.addEventListener('pointerup', onBodyPointerUpHandler, true);
    bodyPanelsEl?.addEventListener('keyup', onBodyKeyUpHandler, true);
    window.addEventListener('resize', onBodyResizeHandler);

    try {
      let colorSchemeQuery = null;
      const onColorSchemeChange = () => {
        clearThemeCache('color-scheme-change');
        scheduleSplitAddressbars();
        scheduleActiveUpdate({ reason: 'color-scheme-change' });
      };
      try {
        colorSchemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
        colorSchemeQuery.addEventListener('change', onColorSchemeChange);
      } catch {}

      window.addEventListener('resize', scheduleViewportThemeUpdate);
      window.addEventListener('resize', schedulePaneCornerRadiiUpdate);
      if (typeof addUnloadListener === 'function') {
        addUnloadListener(() => {
          try {
            colorSchemeQuery?.removeEventListener?.('change', onColorSchemeChange);
          } catch {}
          window.removeEventListener('resize', scheduleViewportThemeUpdate);
          window.removeEventListener('resize', schedulePaneCornerRadiiUpdate);
          if (viewportThemeUpdateTimer) clearTimeout(viewportThemeUpdateTimer);
          if (scheduledActiveUpdateTimer) clearTimeout(scheduledActiveUpdateTimer);
          try {
            if (scheduledActiveUpdateRaf) cancelAnimationFrame(scheduledActiveUpdateRaf);
          } catch {}
          if (viewportResizeObserver) viewportResizeObserver.disconnect();
          cleanupAddressbarEnhancements();
          cleanupPaneCornerRadii();
          if (zenBoostMutationObserver) zenBoostMutationObserver.disconnect();
          stopLoadingThemeTracking();
          clearPendingThemeCandidate();
          restoreNativeZenTheme();
        });
      }
    } catch {}
    observeViewportThemeTarget();
    observePaneCornerRadii();
    observeZenBoostState();

    const pl = {
      onProgressChange(browserArg, webProgress, request, curSelf, maxSelf, curTotal, maxTotal) {
        if (webProgress?.isTopLevel && maxTotal > 0) {
          trackLoadProgress(browserArg, 'progress', curTotal / maxTotal);
        }
      },
      onLocationChange(browserArg, webProgress, req, location, flags) {
        try {
          const sameDocumentFlag = Ci?.nsIWebProgressListener?.LOCATION_CHANGE_SAME_DOCUMENT || 0;
          if (webProgress?.isTopLevel && splitAddressbars.bars.has(browserArg)) {
            splitAddressbars.update(browserArg);
            requestPersistentFrameTheme(browserArg);
          }
          if (flags & sameDocumentFlag) return;
          const active = gBrowser.selectedBrowser;
          const isTop = webProgress && webProgress.isTopLevel;
          const matches = browserArg === active;
          if (isTop && (matches || splitAddressbars.bars.has(browserArg))) {
            schedulePaneCornerRadiiUpdate();
          }
          if (isTop && matches) {
            startLoadingThemeTracking(browserArg);
            // STATE_START can still refer to the previous document's window global.
            if (isPageThemeEligibleHref(getBrowserHref(browserArg)) && !splitAddressbars.bars.has(browserArg)) {
              requestPersistentFrameTheme(browserArg);
            }
            scheduleActiveUpdates(
              earlyThemeUpdateDelays,
              { fastOnly: true, reason: 'early-location' },
              { replace: true }
            );
          }
        } catch {}
      },
      onStateChange(browserArg, webProgress, req, flags) {
        try {
          const active = gBrowser.selectedBrowser;
          const isTop = webProgress && webProgress.isTopLevel;
          const matches = browserArg === active;
          if (!isTop) return;
          if (matches || splitAddressbars.bars.has(browserArg)) {
            schedulePaneCornerRadiiUpdate();
          }
          const progressFlags = Ci.nsIWebProgressListener;
          if (flags & progressFlags.STATE_IS_WINDOW) {
            if (flags & progressFlags.STATE_START) trackLoadProgress(browserArg, 'start');
            if (flags & progressFlags.STATE_STOP) {
              trackLoadProgress(browserArg, 'stop');
              if (splitAddressbars.bars.has(browserArg)) {
                requestPersistentFrameTheme(browserArg);
                void sampleRenderedTheme(browserArg);
              }
            }
            if (splitAddressbars.bars.has(browserArg)) splitAddressbars.update(browserArg);
          }
          if (!matches) return;
          const listener = Ci && Ci.nsIWebProgressListener
            ? Ci.nsIWebProgressListener
            : null;
          const startFlag = listener ? listener.STATE_START : 0x00000001;
          const stopFlag = listener ? listener.STATE_STOP : 0x00000010;
          if (flags & startFlag) {
            startLoadingThemeTracking(browserArg);
            scheduleActiveUpdates(
              earlyThemeUpdateDelays,
              { fastOnly: true, reason: 'early-load' },
              { replace: true }
            );
          }
          if (flags & stopFlag) {
            if (samplingEnabled) {
              enterPostLoadSampling();
            }
            stopLoadingThemeTracking();
            scheduleActiveUpdates(
              settledThemeUpdateDelays,
              { reason: 'settled-load' },
              { replace: true }
            );
          }
        } catch {}
      }
    };
    try { gBrowser.addTabsProgressListener(pl); } catch {}
    const cleanup = () => {
      cleanupAddressbarEnhancements();
      try { gBrowser.removeTabsProgressListener(pl); } catch {}
    };
    window.addEventListener('unload', cleanup, { once: true });
    if (typeof addUnloadListener === 'function') addUnloadListener(cleanup);

    schedulePaneCornerRadiiUpdate();
    ensureLoadProgress(gBrowser.selectedBrowser);
    void updateActive({ reason: 'init' });
  }

  initWhenReady();
})();
