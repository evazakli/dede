// İbrahim Azaklı — El Yazması Defter (1955)
// High-performance static reader with predictive preloading, instant decoded cache,
// smooth GPU-composited zoom/pan, bookmarks, and offline Service Worker support.

const STORE_LAST = "ia-defter-last-idx";
const STORE_BM = "ia-defter-bookmarks";
const STORE_FILTER = "ia-defter-filter";
const STORE_DOUBLE = "ia-defter-double";
const STORE_THEME = "color-scheme";

const $ = (id) => document.getElementById(id);

const els = {
  stage: $("stage"),
  viewport: $("viewport"),
  spread: $("spread"),
  p1: $("page-primary"),
  p2: $("page-secondary"),
  s1Avif: $("src-primary-avif"),
  s1Webp: $("src-primary-webp"),
  img1: $("img-primary"),
  s2Avif: $("src-secondary-avif"),
  s2Webp: $("src-secondary-webp"),
  img2: $("img-secondary"),
  prev: $("nav-prev"),
  next: $("nav-next"),
  indicator: $("page-indicator"),
  total: $("page-total"),
  scrubCurrent: $("scrub-current"),
  scrubTotal: $("scrub-total"),
  slider: $("page-slider"),
  bubble: $("scrub-bubble"),
  note: $("page-note"),
  sr: $("sr-status"),
  btnDrawer: $("btn-drawer"),
  btnBookmark: $("btn-bookmark"),
  btnSpread: $("btn-spread"),
  btnFullscreen: $("btn-fullscreen"),
  btnPageJump: $("btn-page-jump"),
  btnZoomOut: $("btn-zoom-out"),
  btnZoomIn: $("btn-zoom-in"),
  btnZoomReset: $("btn-zoom-reset"),
  btnOpenInfo: $("btn-open-info"),
  settingsPopover: $("settings-popover"),
  drawer: $("drawer"),
  drawerClose: $("drawer-close"),
  tabAll: $("tab-all"),
  tabBm: $("tab-bookmarks"),
  panelAll: $("panel-all"),
  panelBm: $("panel-bookmarks"),
  searchRow: $("drawer-search-row"),
  thumbGrid: $("thumb-grid"),
  bmList: $("bookmarks-list"),
  bmCount: $("bm-count"),
  jumpInput: $("jump-input"),
  jumpGoBtn: $("jump-go-btn"),
  jumpDialog: $("jump-dialog"),
  jumpForm: $("jump-form"),
  jumpModalInput: $("jump-modal-input"),
  infoDialog: $("info-dialog"),
  resumeToast: $("resume-toast"),
  resumeText: $("resume-text"),
  btnResumeGo: $("btn-resume-go"),
  btnResumeDismiss: $("btn-resume-dismiss"),
};

// State
let pages = [];
let idxByLabel = new Map();
let currentIdx = 0;
let isDouble = false;
let supportsAvif = true;
let bookmarks = loadJson(STORE_BM, []);
let drawerBuilt = false;
let thumbButtons = [];
let activeLoadToken = 0;

// In-memory LRU cache of preloaded & decoded images (zero-flicker flipping)
const CACHE_MAX = 20;
const decodedCache = new Map(); // id -> HTMLImageElement
const inflightLoads = new Map(); // id -> Promise

// Zoom & pan state (GPU-composited transform: translate3d + scale)
let scale = 1;
let panX = 0;
let panY = 0;
const MIN_SCALE = 1;
const MAX_SCALE = 4;

// Detect AVIF support fast (modern browsers support it natively)
function detectAvif() {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.width > 0 && img.height > 0);
    img.onerror = () => resolve(false);
    // Tiny valid 1x1 AVIF data URI
    img.src = "data:image/avif;base64,AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADybWV0YQAAAAAAAAAoaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAGxpYmF2aWYAAAAADnBpdG0AAAAAAAEAAAAeaWxvYwAAAABEAAABAAEAAAABAAABGgAAAB0AAAAoaWluZgAAAAAAAQAAABppbmZlAgAAAAABAABhdjAxQ29sb3IAAAAAamlwcnAAAABLaXBjbwAAABRpc3BlAAAAAAAAAAEAAAABAAAAEHBpeGkAAAAAAwgICAAAAAxhdjFDgQ0MAAAAABNjb2xybmNseAACAAIAAYAAAAAXaXBtYQAAAAAAAAABAAEEAQKDBAAAACVtZGF0EgAKCBgANogQEAwgMg8f8D///8WfhwB8+ErK42A=";
  });
}

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {}
}

function getStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function setStorage(key, val) {
  try {
    if (val === null) localStorage.removeItem(key);
    else localStorage.setItem(key, val);
  } catch {}
}

function readUrl(id) {
  return supportsAvif ? `pages/read/${id}.avif` : `pages/read/${id}.webp`;
}

function thumbUrl(id) {
  return `pages/thumb/${id}.webp`;
}

function canUseDouble() {
  return isDouble && window.innerWidth > 820;
}

// Compute spread pair indices:
// Cover (index 0) is always standalone. After that: (1,2), (3,4), ...
function spreadIndices(idx) {
  if (!canUseDouble() || idx === 0) return [idx];
  const left = idx % 2 === 1 ? idx : idx - 1;
  const right = left + 1 < pages.length ? left + 1 : -1;
  return right !== -1 ? [left, right] : [left];
}

// Preload & decode a page into memory cache
function preloadPage(idx) {
  if (idx < 0 || idx >= pages.length) return Promise.resolve(null);
  const page = pages[idx];
  if (!page) return Promise.resolve(null);

  if (decodedCache.has(page.id)) {
    const img = decodedCache.get(page.id);
    // refresh LRU position
    decodedCache.delete(page.id);
    decodedCache.set(page.id, img);
    return Promise.resolve(img);
  }
  if (inflightLoads.has(page.id)) return inflightLoads.get(page.id);

  const img = new Image();
  img.decoding = "async";
  img.src = readUrl(page.id);

  const promise = (async () => {
    try {
      await img.decode();
    } catch {
      await new Promise((res) => {
        if (img.complete) return res();
        img.onload = res;
        img.onerror = res;
      });
    }
    inflightLoads.delete(page.id);
    if (img.naturalWidth > 0) {
      decodedCache.set(page.id, img);
      while (decodedCache.size > CACHE_MAX) {
        const oldestKey = decodedCache.keys().next().value;
        decodedCache.delete(oldestKey);
      }
    }
    return img;
  })();

  inflightLoads.set(page.id, promise);
  return promise;
}

function scheduleNeighbors(idx) {
  const pair = spreadIndices(idx);
  const maxShown = pair[pair.length - 1];
  const minShown = pair[0];
  const order = [maxShown + 1, maxShown + 2, minShown - 1, maxShown + 3, minShown - 2];

  const run = async () => {
    for (const ni of order) {
      if (ni >= 0 && ni < pages.length) {
        preloadPage(ni);
      }
    }
  };
  if ("requestIdleCallback" in window) {
    requestIdleCallback(run, { timeout: 600 });
  } else {
    setTimeout(run, 120);
  }
}

function applySlotImage(slotFrame, srcAvif, srcWebp, imgEl, page, isPrimary) {
  if (!page) {
    slotFrame.classList.add("is-hidden");
    return Promise.resolve();
  }
  slotFrame.classList.remove("is-hidden");
  slotFrame.style.aspectRatio = `${page.w} / ${page.h}`;
  imgEl.width = page.w;
  imgEl.height = page.h;
  imgEl.alt = `İbrahim Azaklı el yazması defter — Sayfa ${page.label}`;

  const avifPath = `pages/read/${page.id}.avif`;
  const webpPath = `pages/read/${page.id}.webp`;
  const isAlreadyLoaded =
    imgEl.getAttribute("data-page-id") === page.id && imgEl.complete && imgEl.naturalWidth > 0;
  if (isAlreadyLoaded) {
    slotFrame.classList.remove("is-loading");
    return Promise.resolve();
  }

  const cached = decodedCache.has(page.id);
  if (!cached) {
    slotFrame.classList.add("is-loading");
  }

  return new Promise((resolve) => {
    const done = () => {
      slotFrame.classList.remove("is-loading");
      imgEl.removeEventListener("load", done);
      imgEl.removeEventListener("error", done);
      resolve();
    };
    imgEl.addEventListener("load", done, { once: true });
    imgEl.addEventListener("error", done, { once: true });

    imgEl.setAttribute("data-page-id", page.id);
    if (isPrimary) {
      imgEl.setAttribute("fetchpriority", "high");
    } else {
      imgEl.removeAttribute("fetchpriority");
    }
    srcAvif.srcset = supportsAvif ? avifPath : "";
    srcWebp.srcset = webpPath;
    imgEl.src = webpPath;

    if (imgEl.complete && imgEl.naturalWidth > 0) done();
  });
}

function goTo(targetIdx, { updateHash = true, keepZoom = false } = {}) {
  if (!pages.length) return;
  const clamped = Math.max(0, Math.min(pages.length - 1, targetIdx));
  const pair = spreadIndices(clamped);
  currentIdx = pair[0];

  if (!keepZoom) resetZoom(false);

  const pLeft = pages[pair[0]];
  const pRight = pair[1] !== undefined ? pages[pair[1]] : null;
  els.spread.classList.toggle("is-double", Boolean(pRight));

  const token = ++activeLoadToken;
  const loads = [
    applySlotImage(els.p1, els.s1Avif, els.s1Webp, els.img1, pLeft, true),
    applySlotImage(els.p2, els.s2Avif, els.s2Webp, els.img2, pRight, false),
  ];

  Promise.all(loads).then(() => {
    if (token !== activeLoadToken) return;
    scheduleNeighbors(currentIdx);
  });

  // Update header indicator & slider
  const labelText = pRight ? `${pLeft.label}–${pRight.label}` : pLeft.label;
  els.indicator.textContent = labelText;
  els.slider.value = String(currentIdx);
  els.scrubCurrent.textContent = pLeft.label === "Kapak" ? "0" : pLeft.label;
  els.sr.textContent = `Sayfa ${labelText} / ${pages.length}`;

  // Prev / Next disabled states
  els.prev.disabled = currentIdx === 0;
  els.next.disabled = (pRight ? pair[1] : currentIdx) >= pages.length - 1;

  // Historical note pill
  const noteText = pLeft.note || (pRight && pRight.note) || "";
  if (noteText) {
    els.note.textContent = noteText;
    els.note.classList.remove("is-hidden");
  } else {
    els.note.classList.add("is-hidden");
  }

  // Bookmark state
  updateBookmarkButton();

  // Persist last read position & URL hash
  setStorage(STORE_LAST, String(currentIdx));
  if (updateHash) {
    const hash = currentIdx === 0 ? "" : `#sayfa=${encodeURIComponent(pLeft.label)}`;
    if (location.hash !== hash) {
      history.replaceState(null, "", hash || location.pathname + location.search);
    }
  }

  // Highlight active thumbnail if drawer was built
  if (drawerBuilt) updateActiveThumb();
}

function stepPage(delta) {
  const pair = spreadIndices(currentIdx);
  if (delta > 0) {
    const nextIdx = pair[pair.length - 1] + 1;
    if (nextIdx < pages.length) goTo(nextIdx);
  } else {
    const prevBase = currentIdx - 1;
    if (prevBase >= 0) {
      const target = canUseDouble() && prevBase > 0 ? (prevBase % 2 === 1 ? prevBase : prevBase - 1) : prevBase;
      goTo(target);
    }
  }
}

function resolvePageQuery(raw) {
  const clean = String(raw || "").trim().toLowerCase().replace(",", ".");
  if (!clean) return -1;
  if (clean === "0" || clean === "kapak") return 0;
  if (idxByLabel.has(clean)) return idxByLabel.get(clean);
  // Friendly fallback: 345-348 jump to 349 (author numbering jump)
  const num = Number(clean);
  if (!Number.isNaN(num)) {
    if (num >= 345 && num <= 348 && idxByLabel.has("349")) return idxByLabel.get("349");
    if (num >= 0 && num < pages.length) return Math.round(num);
  }
  return -1;
}

// ============================================================
// Bookmarks
// ============================================================
function updateBookmarkButton() {
  const page = pages[currentIdx];
  if (!page) return;
  const saved = bookmarks.includes(page.id);
  els.btnBookmark.setAttribute("aria-pressed", String(saved));
  els.btnBookmark.setAttribute(
    "aria-label",
    saved ? "Yer imini kaldır" : "Bu sayfaya yer imi ekle"
  );
}

function toggleBookmark() {
  const page = pages[currentIdx];
  if (!page) return;
  const i = bookmarks.indexOf(page.id);
  if (i >= 0) bookmarks.splice(i, 1);
  else bookmarks.push(page.id);
  saveJson(STORE_BM, bookmarks);
  updateBookmarkButton();
  els.bmCount.textContent = String(bookmarks.length);
  if (drawerBuilt) {
    renderBookmarks();
    const btn = thumbButtons[currentIdx];
    if (btn) {
      const dot = btn.querySelector(".thumb-bm-dot");
      if (dot) dot.classList.toggle("is-hidden", !bookmarks.includes(page.id));
    }
  }
}

function renderBookmarks() {
  els.bmCount.textContent = String(bookmarks.length);
  if (!bookmarks.length) {
    els.bmList.innerHTML = `<p class="bm-empty">Henüz yer imi eklemediniz.<br>Okurken üst çubuktaki yer imi simgesine dokunarak veya <kbd>B</kbd> tuşuyla sayfa işaretleyebilirsiniz.</p>`;
    return;
  }
  const frag = document.createDocumentFragment();
  bookmarks.forEach((id) => {
    const idx = pages.findIndex((p) => p.id === id);
    if (idx < 0) return;
    const page = pages[idx];
    const row = document.createElement("div");
    row.className = "bm-row";

    const goBtn = document.createElement("button");
    goBtn.type = "button";
    goBtn.className = "bm-go";
    goBtn.innerHTML = `
      <img class="bm-thumb" src="${thumbUrl(page.id)}" alt="" loading="lazy" width="42" height="60">
      <div class="bm-meta">
        <strong>${page.label === "Kapak" ? "Kapak" : `Sayfa ${page.label}`}</strong>
        <span>${page.note || `Sıra: ${idx + 1} / ${pages.length}`}</span>
      </div>`;
    goBtn.addEventListener("click", () => {
      goTo(idx);
      closeDrawer();
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "bm-del";
    delBtn.setAttribute("aria-label", `Sayfa ${page.label} yer imini sil`);
    delBtn.textContent = "×";
    delBtn.addEventListener("click", () => {
      bookmarks = bookmarks.filter((b) => b !== id);
      saveJson(STORE_BM, bookmarks);
      updateBookmarkButton();
      renderBookmarks();
      if (thumbButtons[idx]) {
        const dot = thumbButtons[idx].querySelector(".thumb-bm-dot");
        if (dot) dot.classList.add("is-hidden");
      }
    });

    row.append(goBtn, delBtn);
    frag.appendChild(row);
  });
  els.bmList.innerHTML = "";
  els.bmList.appendChild(frag);
}

// ============================================================
// Zoom & Pan (GPU-composited translate3d + scale)
// ============================================================
function clampPan() {
  if (scale <= 1) {
    panX = 0;
    panY = 0;
    return;
  }
  const rect = els.viewport.getBoundingClientRect();
  const maxX = Math.max(0, (rect.width * (scale - 1)) / 2 + 40);
  const maxY = Math.max(0, (rect.height * (scale - 1)) / 2 + 40);
  panX = Math.max(-maxX, Math.min(maxX, panX));
  panY = Math.max(-maxY, Math.min(maxY, panY));
}

function applyTransform(animate = false) {
  els.spread.classList.toggle("is-animating", animate);
  els.spread.style.transform = `translate3d(${panX.toFixed(1)}px, ${panY.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
  els.stage.classList.toggle("is-zoomed", scale > 1.02);
  els.btnZoomReset.textContent = `${Math.round(scale * 100)}%`;
}

function setZoom(newScale, focalX = null, focalY = null, animate = true) {
  const prev = scale;
  scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, newScale));
  if (scale <= 1.01) {
    scale = 1;
    panX = 0;
    panY = 0;
  } else if (focalX !== null && focalY !== null) {
    const rect = els.viewport.getBoundingClientRect();
    const ox = focalX - (rect.left + rect.width / 2);
    const oy = focalY - (rect.top + rect.height / 2);
    const ratio = scale / prev;
    panX = ox - (ox - panX) * ratio;
    panY = oy - (oy - panY) * ratio;
    clampPan();
  } else {
    clampPan();
  }
  applyTransform(animate);
}

function resetZoom(animate = true) {
  scale = 1;
  panX = 0;
  panY = 0;
  applyTransform(animate);
}

// Pointer gestures: swipe pages at 1x, drag pan when zoomed, pinch zoom with 2 fingers, double-tap/click
const activePointers = new Map();
let dragStart = null;
let pinchStart = null;
let lastTapTime = 0;
let lastTapPos = { x: 0, y: 0 };

els.stage.addEventListener("pointerdown", (e) => {
  if (e.target.closest("button, .toast, .page-note")) return;
  els.stage.setPointerCapture?.(e.pointerId);
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (activePointers.size === 2) {
    const [a, b] = [...activePointers.values()];
    pinchStart = {
      dist: Math.hypot(b.x - a.x, b.y - a.y),
      scale,
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
    };
    dragStart = null;
  } else if (activePointers.size === 1) {
    dragStart = { x: e.clientX, y: e.clientY, panX, panY, moved: false };
    if (scale > 1.02) els.stage.classList.add("is-dragging");
  }
});

els.stage.addEventListener("pointermove", (e) => {
  if (!activePointers.has(e.pointerId)) return;
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (activePointers.size === 2 && pinchStart) {
    const [a, b] = [...activePointers.values()];
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    if (pinchStart.dist > 10) {
      setZoom(pinchStart.scale * (dist / pinchStart.dist), pinchStart.midX, pinchStart.midY, false);
    }
    return;
  }

  if (dragStart && scale > 1.02) {
    const dx = e.clientX - dragStart.x;
    const dy = e.clientY - dragStart.y;
    if (Math.hypot(dx, dy) > 4) dragStart.moved = true;
    panX = dragStart.panX + dx;
    panY = dragStart.panY + dy;
    clampPan();
    applyTransform(false);
  }
});

function handlePointerEnd(e) {
  if (!activePointers.has(e.pointerId)) return;
  activePointers.delete(e.pointerId);
  els.stage.classList.remove("is-dragging");

  if (activePointers.size < 2) pinchStart = null;

  if (dragStart && activePointers.size === 0) {
    const dx = e.clientX - dragStart.x;
    const dy = e.clientY - dragStart.y;
    const dist = Math.hypot(dx, dy);

    // Horizontal swipe at 1x zoom switches pages smoothly
    if (scale <= 1.02 && Math.abs(dx) > 52 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      stepPage(dx < 0 ? 1 : -1);
      dragStart = null;
      return;
    }

    // Tap / double-tap detection
    if (dist < 10 && !dragStart.moved) {
      const now = performance.now();
      if (now - lastTapTime < 280 && Math.hypot(e.clientX - lastTapPos.x, e.clientY - lastTapPos.y) < 36) {
        if (scale > 1.1) resetZoom(true);
        else setZoom(2.1, e.clientX, e.clientY, true);
        lastTapTime = 0;
      } else {
        lastTapTime = now;
        lastTapPos = { x: e.clientX, y: e.clientY };
        // On small touch screens, single tap in middle toggles distraction-free chrome
        if (e.pointerType === "touch" && window.innerWidth <= 640) {
          const w = window.innerWidth;
          if (e.clientX > w * 0.25 && e.clientX < w * 0.75) {
            document.body.classList.toggle("chrome-hidden");
          }
        }
      }
    }
    dragStart = null;
  }
}

els.stage.addEventListener("pointerup", handlePointerEnd);
els.stage.addEventListener("pointercancel", handlePointerEnd);

// Wheel zoom (Ctrl/Meta + wheel or when already zoomed)
els.stage.addEventListener(
  "wheel",
  (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      setZoom(scale * factor, e.clientX, e.clientY, false);
    } else if (scale > 1.02) {
      e.preventDefault();
      panX -= e.deltaX;
      panY -= e.deltaY;
      clampPan();
      applyTransform(false);
    }
  },
  { passive: false }
);

// ============================================================
// Navigation Drawer (native <dialog> + scroll-snap swipe)
// ============================================================
const drawerScroller = els.drawer.querySelector(".Drawer-scroller");
const drawerSheet = els.drawer.querySelector(".Drawer-sheet");

function buildThumbGrid() {
  if (drawerBuilt || !pages.length) return;
  drawerBuilt = true;
  const frag = document.createDocumentFragment();
  thumbButtons = pages.map((page, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "thumb-item";
    btn.dataset.idx = String(i);
    btn.setAttribute("aria-label", page.label === "Kapak" ? "Kapak sayfasına git" : `Sayfa ${page.label}`);
    const hasBm = bookmarks.includes(page.id);
    btn.innerHTML = `
      <div class="thumb-img-wrap">
        <img src="${thumbUrl(page.id)}" alt="" width="200" height="286" loading="lazy" decoding="async">
        <span class="thumb-bm-dot${hasBm ? "" : " is-hidden"}" aria-hidden="true"></span>
      </div>
      <span class="thumb-label">${page.label}</span>`;
    btn.addEventListener("click", () => {
      goTo(i);
      closeDrawer();
    });
    frag.appendChild(btn);
    return btn;
  });
  els.thumbGrid.appendChild(frag);
  renderBookmarks();
  updateActiveThumb();
}

function updateActiveThumb() {
  const activePair = spreadIndices(currentIdx);
  thumbButtons.forEach((btn, i) => {
    btn.classList.toggle("is-current", activePair.includes(i));
  });
}

async function openDrawer() {
  buildThumbGrid();
  els.drawer.showModal();

  if (!CSS.supports("scroll-initial-target", "nearest")) {
    drawerScroller.scrollTo({ left: drawerScroller.offsetWidth, behavior: "instant" });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }
  drawerScroller.scrollTo({ left: 0, behavior: "auto" });

  // Scroll current page thumbnail gently into view
  requestAnimationFrame(() => {
    const curBtn = thumbButtons[currentIdx];
    curBtn?.scrollIntoView({ block: "center", behavior: "instant" });
  });
}

function closeDrawer() {
  drawerScroller.scrollTo({ left: drawerScroller.offsetWidth, behavior: "auto" });
}

if (!CSS.supports("animation-timeline: scroll()")) {
  drawerScroller.addEventListener("scroll", () => {
    const w = drawerSheet.offsetWidth || 1;
    const ratio = Math.max(0, Math.min(1, 1 - drawerScroller.scrollLeft / w));
    els.drawer.style.setProperty("--drawer-backdrop", String(ratio));
  });
}

const visibleThreshold = 1 / Math.max(1, window.innerWidth);
const drawerObserver = new IntersectionObserver(
  (entries) => {
    const entry = entries.at(-1);
    if (!entry) return;
    if (entry.intersectionRatio < visibleThreshold && els.drawer.open) {
      els.drawer.close();
      els.btnDrawer.setAttribute("aria-expanded", "false");
    } else if (entry.intersectionRatio === 1) {
      els.btnDrawer.setAttribute("aria-expanded", "true");
    }
  },
  { root: els.drawer, threshold: [visibleThreshold, 1] }
);
drawerObserver.observe(drawerSheet);

els.btnDrawer.addEventListener("click", openDrawer);
els.drawerClose.addEventListener("click", closeDrawer);
els.drawer.addEventListener("click", (e) => {
  if (!drawerSheet.contains(e.target)) closeDrawer();
});
els.drawer.addEventListener("cancel", (e) => {
  if (e.cancelable) {
    e.preventDefault();
    closeDrawer();
  }
});

// Drawer tabs
function setDrawerTab(tab) {
  const showAll = tab === "all";
  els.tabAll.setAttribute("aria-selected", String(showAll));
  els.tabBm.setAttribute("aria-selected", String(!showAll));
  els.panelAll.classList.toggle("is-hidden", !showAll);
  els.searchRow.classList.toggle("is-hidden", !showAll);
  els.panelBm.classList.toggle("is-hidden", showAll);
  if (!showAll) renderBookmarks();
}
els.tabAll.addEventListener("click", () => setDrawerTab("all"));
els.tabBm.addEventListener("click", () => setDrawerTab("bm"));

function handleJumpInput(inputEl, closeFn) {
  const target = resolvePageQuery(inputEl.value);
  if (target >= 0) {
    goTo(target);
    inputEl.value = "";
    closeFn?.();
  }
}
els.jumpGoBtn.addEventListener("click", () => handleJumpInput(els.jumpInput, closeDrawer));
els.jumpInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    handleJumpInput(els.jumpInput, closeDrawer);
  }
});

// Quick Jump Modal
els.btnPageJump.addEventListener("click", () => {
  els.jumpModalInput.value = "";
  els.jumpDialog.showModal();
  els.jumpModalInput.focus();
});
els.jumpDialog.addEventListener("close", () => {
  if (els.jumpDialog.returnValue === "go") {
    const target = resolvePageQuery(els.jumpModalInput.value);
    if (target >= 0) goTo(target);
  }
  els.jumpDialog.returnValue = "";
});

// Light-dismiss fallback for <dialog closedby="any">
if (!("closedBy" in HTMLDialogElement.prototype)) {
  const isOutside = (e, dlg) => {
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  for (const dlg of document.querySelectorAll('dialog[closedby="any"]')) {
    let downOut = false;
    dlg.addEventListener("pointerdown", (e) => { downOut = isOutside(e, dlg); });
    dlg.addEventListener("pointerup", (e) => { if (downOut && isOutside(e, dlg)) dlg.close(); });
  }
}

// Popover polyfill only if missing natively
if (!Object.hasOwn(HTMLElement.prototype, "popover")) {
  import("https://unpkg.com/@oddbird/popover-polyfill@latest/dist/popover.min.js").catch(() => {});
}

// ============================================================
// Controls: nav, scrubber, zoom, theme, ink filter, fullscreen
// ============================================================
els.prev.addEventListener("click", () => stepPage(-1));
els.next.addEventListener("click", () => stepPage(1));
els.btnBookmark.addEventListener("click", toggleBookmark);

els.btnSpread.addEventListener("click", () => {
  isDouble = !isDouble;
  setStorage(STORE_DOUBLE, isDouble ? "1" : "0");
  els.btnSpread.setAttribute("aria-pressed", String(isDouble));
  goTo(currentIdx, { updateHash: false });
});

els.btnZoomIn.addEventListener("click", () => setZoom(scale * 1.35));
els.btnZoomOut.addEventListener("click", () => setZoom(scale / 1.35));
els.btnZoomReset.addEventListener("click", () => resetZoom(true));

els.btnFullscreen.addEventListener("click", () => {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
});

els.btnOpenInfo.addEventListener("click", () => {
  els.settingsPopover.hidePopover?.();
  els.infoDialog.showModal();
});

// Scrubber: show live bubble without hammering network; jump smoothly on change/release
let scrubPending = null;
function updateScrubBubble(val) {
  const max = Math.max(1, pages.length - 1);
  const pct = (val / max) * 100;
  els.bubble.style.setProperty("--pct", `${pct}%`);
  const page = pages[val];
  els.bubble.textContent = page ? (page.label === "Kapak" ? "Kapak" : `Sayfa ${page.label}`) : String(val);
}

els.slider.addEventListener("input", () => {
  const val = Number(els.slider.value);
  updateScrubBubble(val);
  els.bubble.classList.remove("is-hidden");
  clearTimeout(scrubPending);
  scrubPending = setTimeout(() => goTo(val), 90);
});
els.slider.addEventListener("change", () => {
  clearTimeout(scrubPending);
  els.bubble.classList.add("is-hidden");
  goTo(Number(els.slider.value));
});
els.slider.addEventListener("pointerup", () => els.bubble.classList.add("is-hidden"));
els.slider.addEventListener("pointerleave", () => els.bubble.classList.add("is-hidden"));

// Ink enhancement filter
function applyFilter(filter) {
  const val = filter === "crisp" || filter === "mono" ? filter : "original";
  document.body.dataset.filter = val;
  setStorage(STORE_FILTER, val);
  document.querySelectorAll("[data-filter]").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.filter === val));
  });
}
document.querySelectorAll("[data-filter]").forEach((btn) => {
  btn.addEventListener("click", () => applyFilter(btn.dataset.filter));
});

// Theme selector (System / Light / Dark)
const schemeMeta = document.querySelector('meta[name="color-scheme"]');
function applyTheme(theme) {
  if (theme === "light" || theme === "dark") {
    schemeMeta.content = theme;
    setStorage(STORE_THEME, theme);
  } else {
    schemeMeta.content = "light dark";
    setStorage(STORE_THEME, null);
  }
  const active = theme === "light" || theme === "dark" ? theme : "system";
  document.querySelectorAll("[data-theme]").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.theme === active));
  });
}
document.querySelectorAll("[data-theme]").forEach((btn) => {
  btn.addEventListener("click", () => applyTheme(btn.dataset.theme));
});
window.addEventListener("storage", (e) => {
  if (e.key === STORE_THEME) applyTheme(e.newValue || "system");
});

// Keyboard shortcuts
document.addEventListener("keydown", (e) => {
  if (e.target.closest("input, textarea, select") || document.querySelector("dialog[open]")) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  switch (e.key) {
    case "ArrowRight":
    case "PageDown":
    case " ":
      e.preventDefault();
      stepPage(1);
      break;
    case "ArrowLeft":
    case "PageUp":
      e.preventDefault();
      stepPage(-1);
      break;
    case "Home":
      e.preventDefault();
      goTo(0);
      break;
    case "End":
      e.preventDefault();
      goTo(pages.length - 1);
      break;
    case "+":
    case "=":
      e.preventDefault();
      setZoom(scale * 1.25);
      break;
    case "-":
      e.preventDefault();
      setZoom(scale / 1.25);
      break;
    case "0":
      e.preventDefault();
      resetZoom(true);
      break;
    case "g":
    case "G":
      e.preventDefault();
      openDrawer();
      break;
    case "d":
    case "D":
      if (window.innerWidth > 820) els.btnSpread.click();
      break;
    case "b":
    case "B":
      toggleBookmark();
      break;
    case "f":
    case "F":
      els.btnFullscreen.click();
      break;
    case "?":
      e.preventDefault();
      els.infoDialog.showModal();
      break;
  }
});

window.addEventListener("resize", () => {
  clampPan();
  applyTransform(false);
  if (pages.length) goTo(currentIdx, { updateHash: false, keepZoom: true });
});

// ============================================================
// Init
// ============================================================
async function init() {
  // Restore saved preferences immediately
  applyFilter(getStorage(STORE_FILTER) || "original");
  const savedTheme = getStorage(STORE_THEME);
  applyTheme(savedTheme === "light" || savedTheme === "dark" ? savedTheme : "system");
  isDouble = getStorage(STORE_DOUBLE) === "1";
  els.btnSpread.setAttribute("aria-pressed", String(isDouble));
  els.bmCount.textContent = String(bookmarks.length);

  // Detect AVIF & fetch tiny pages.json in parallel
  const [avifOk, manifest] = await Promise.all([
    detectAvif(),
    fetch("data/pages.json").then((r) => r.json()),
  ]);
  supportsAvif = avifOk;
  pages = manifest.pages || [];
  idxByLabel = new Map(pages.map((p, i) => [p.label.toLowerCase(), i]));

  els.total.textContent = String(pages.length);
  els.scrubTotal.textContent = String(pages.length);
  els.slider.max = String(Math.max(0, pages.length - 1));

  // Initial page from URL hash (#sayfa=42)
  const hashMatch = location.hash.match(/sayfa=([^&]+)/i);
  if (hashMatch) {
    const idx = resolvePageQuery(decodeURIComponent(hashMatch[1]));
    goTo(idx >= 0 ? idx : 0, { updateHash: false });
  } else {
    goTo(0, { updateHash: false });
    // Gently offer to resume if user previously read further in the notebook
    const lastSaved = Number(getStorage(STORE_LAST) || 0);
    if (lastSaved > 1 && lastSaved < pages.length) {
      const lp = pages[lastSaved];
      els.resumeText.textContent = `Son okuduğunuz sayfa: ${lp.label}`;
      els.resumeToast.classList.remove("is-hidden");
      const hideToast = () => els.resumeToast.classList.add("is-hidden");
      els.btnResumeGo.addEventListener("click", () => {
        goTo(lastSaved);
        hideToast();
      });
      els.btnResumeDismiss.addEventListener("click", hideToast);
    }
  }

  // Register Service Worker for instant repeat visits & offline reading
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js").catch(() => {});
    });
  }
}

init();
