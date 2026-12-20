/* Shared behavior for the Kiln site, dashboard and settings.
   Dashboard data is read from the same account-scoped localStorage buckets the
   studio uses. Nothing here sends chat or model data anywhere. */

import {
  accountStorageKey,
  clearStoredState,
  readStoredState,
} from "/account-storage.js";
import {
  clearDeviceMemories,
  loadDeviceMemories,
  memoryStats,
  rememberMemory,
  removeMemory,
} from "/device-memory.js";

const THEME_KEY = "kiln.site.theme";
const RESEARCH_KEY = "kiln.site.research";
const PAGE = document.body.dataset.page || "";
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const fmt = (value, fallback = "—") => {
  const number = Number(value);
  return Number.isFinite(number) ? number.toLocaleString() : fallback;
};

function readSetting(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSetting(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function toast(message) {
  const node = $("[data-toast]");
  if (!node) return;
  node.textContent = message;
  node.classList.add("is-on");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove("is-on"), 3200);
}

/* ── Theme ─────────────────────────────────────────────── */

const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

function applyTheme(mode) {
  const dark = mode === "ink" || (mode === "system" && systemDark.matches);
  if (dark) document.documentElement.dataset.theme = "ink";
  else delete document.documentElement.dataset.theme;
  const meta = $('meta[name="theme-color"]');
  if (meta) meta.content = dark ? "#141210" : "#f2eee5";
}

function savedTheme() {
  const mode = readSetting(THEME_KEY);
  return mode === "ink" || mode === "system" ? mode : "paper";
}

function initTheme() {
  applyTheme(savedTheme());

  const radios = $$('input[name="theme"]');
  for (const radio of radios) {
    radio.checked = radio.value === savedTheme();
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      writeSetting(THEME_KEY, radio.value);
      applyTheme(radio.value);
      toast(`Theme set to ${radio.value === "system" ? "system" : radio.value}.`);
    });
  }
  // Make the entire card a reliable toggle, not only the native label target.
  for (const choice of $$(".theme-choice")) {
    choice.addEventListener("click", () => {
      const radio = choice.querySelector('input[name="theme"]');
      if (!radio || radio.checked) return;
      radio.checked = true;
      radio.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  systemDark.addEventListener?.("change", () => {
    if (savedTheme() === "system") applyTheme("system");
  });
}

/* ── Navigation ────────────────────────────────────────── */

function initNavigation() {
  const siteNav = $("[data-site-nav]");
  const navToggle = $("[data-nav-toggle]");
  if (siteNav && navToggle) {
    const label = $("[data-nav-label]", navToggle);
    const setOpen = (open) => {
      siteNav.classList.toggle("nav-open", open);
      navToggle.setAttribute("aria-expanded", String(open));
      if (label) label.textContent = open ? "Close" : "Menu";
    };
    navToggle.addEventListener("click", () => {
      setOpen(!siteNav.classList.contains("nav-open"));
    });
    for (const link of $$("a", $(".nav-links", siteNav) || siteNav)) {
      link.addEventListener("click", () => setOpen(false));
    }
  }

  if (siteNav) {
    const onScroll = () => siteNav.classList.toggle("is-stuck", window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
  }

  const menu = $("[data-menu]");
  const close = () => {
    document.body.classList.remove("nav-open");
    menu?.setAttribute("aria-expanded", "false");
  };
  menu?.addEventListener("click", () => {
    const open = document.body.classList.toggle("nav-open");
    menu.setAttribute("aria-expanded", String(open));
  });
  for (const button of $$("[data-menu-close]")) button.addEventListener("click", close);
  for (const link of $$(".side-link")) link.addEventListener("click", close);
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  });

  for (const node of $$("[data-year]")) node.textContent = String(new Date().getFullYear());

  const dateNode = $("[data-date]");
  if (dateNode) {
    dateNode.textContent = new Date().toLocaleDateString(undefined, {
      weekday: "long",
      month: "long",
      day: "numeric",
    });
  }
}

function initReveal() {
  const nodes = $$(".reveal");
  if (!nodes.length) return;
  if (reduceMotion || !("IntersectionObserver" in window)) {
    for (const node of nodes) node.classList.add("is-in");
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("is-in");
        observer.unobserve(entry.target);
      }
    },
    { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
  );
  for (const node of nodes) observer.observe(node);
}

/* ── Account ───────────────────────────────────────────── */

let authPromise = null;
function getAuth() {
  authPromise ||= fetch("/api/auth/me", { headers: { accept: "application/json" } })
    .then((response) => (response.ok ? response.json() : null))
    .catch(() => null);
  return authPromise;
}

function firstName(user) {
  const name = typeof user?.name === "string" ? user.name.trim() : "";
  if (name) return name.split(/\s+/)[0];
  const email = typeof user?.email === "string" ? user.email.trim() : "";
  if (email) return email.split("@")[0];
  return "maker";
}

function initials(label) {
  const parts = String(label || "K")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return "K";
  return (parts[0][0] + (parts[1]?.[0] || "")).toUpperCase();
}

function accountState(auth) {
  const user = auth?.user || null;
  if (user?.local) {
    return {
      user,
      name: "Local mode",
      email: "No account required on loopback",
      badge: "Local",
      note: "This device's chats and models are stored in this browser. A deployed Kiln still requires Google sign-in.",
    };
  }
  if (user) {
    const name = user.name || user.given_name || user.email?.split("@")[0] || "Maker";
    return {
      user,
      name,
      email: user.email || "Signed in",
      badge: auth.owner ? "Owner" : "Signed in",
      note: "Local data for this account is stored in this browser under this account.",
    };
  }
  return {
    user: null,
    name: "Signed out",
    email: "Sign-in required",
    badge: "Locked",
    note: "Sign in with Google to open the studio. Your chats and models stay in this browser under that account.",
  };
}

function paintAccount(auth) {
  const state = accountState(auth);
  for (const node of $$("[data-user-name]")) node.textContent = state.name;
  for (const node of $$("[data-user-email]")) node.textContent = state.email;
  for (const node of $$("[data-avatar]")) node.textContent = initials(state.name);
  for (const node of $$("[data-user-badge]")) node.textContent = state.badge;
  const note = $("[data-account-note]");
  if (note) note.textContent = state.note;
}

/* ── Live runtime status ───────────────────────────────── */

let statusPromise = null;
function getStatus() {
  statusPromise ||= fetch("/api/status", { headers: { accept: "application/json" } })
    .then((response) => (response.ok ? response.json() : null))
    .catch(() => null);
  return statusPromise;
}

/**
 * Research depends on a provider a deployment may not have. The page ships the
 * honest "off" sentence and this swaps in the connected one.
 */
function paintResearchAvailability(status) {
  const available = Boolean(status && status.research);
  // A scholarly index without a web key is "papers only", and a page that says
  // research is ready must say which half of it is.
  const papersOnly = available && !status.researchWeb;
  for (const node of $$("[data-research-availability]")) {
    const text = !available
      ? node.dataset.off
      : papersOnly
        ? node.dataset.papers || node.dataset.on
        : node.dataset.on;
    if (text) node.textContent = text;
  }
}

/**
 * Which research is connected, in words. A literature-only deployment must not
 * say web search works, so the sentence names the capability it has.
 */
function paintResearchDetail(status) {
  if (!status || !status.research) return;
  const web = Boolean(status.researchWeb);
  const papers = Boolean(status.researchPapers);
  const text = web && papers
    ? "Web search and literature search are connected on this deployment."
    : web
      ? "Web search is connected to this deployment's search provider."
      : papers
        ? "Literature search is connected on this deployment; general web questions need a web search key."
        : "";
  if (!text) return;
  for (const node of $$("[data-research-detail]")) node.textContent = text;
}

function paintRuntime(status) {
  paintResearchAvailability(status);
  paintResearchDetail(status);
  if (!status) return;
  const model = status.model || {};
  const runtime = status.runtime || {};
  const values = {
    model: model.name || "Kiln",
    base: model.base || "Qwen3-14B",
    licence: model.baseLicense || "Apache-2.0",
    personality: model.personality || "kiln-persona-v1",
    runtime: runtime.ok ? "running" : "not running",
    research: !status.research
      ? "off on this deployment"
      : status.researchWeb
        ? "ready"
        : "papers only",
    templates: fmt(status.templates, "10"),
    apps: fmt(status.apps, "15"),
  };
  for (const node of $$("[data-runtime]")) {
    const key = node.dataset.runtime;
    if (key && values[key] !== undefined) node.textContent = values[key];
  }
}

/* ── Dashboard ─────────────────────────────────────────── */

function shortDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function emptyNode(message, href, linkText) {
  const wrap = document.createElement("div");
  wrap.className = "empty-state";
  wrap.textContent = message + " ";
  if (href) {
    const link = document.createElement("a");
    link.href = href;
    link.textContent = linkText || "Open the studio";
    wrap.append(link);
  }
  return wrap;
}

function paintRecentChats(history, models) {
  const root = $("[data-recent-chats]");
  if (!root) return;
  root.replaceChildren();
  const sorted = [...history]
    .filter((chat) => chat && typeof chat.title === "string")
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
    .slice(0, 5);

  if (!sorted.length) {
    root.append(emptyNode("No saved chats yet. Start a conversation and archive it with New chat.", "/app", "Open the studio"));
    return;
  }

  for (const chat of sorted) {
    const model = models.find((entry) => entry.id === chat.modelId);
    const row = document.createElement("a");
    row.className = "chat-row";
    row.href = "/app?chat=" + encodeURIComponent(chat.id);

    const copy = document.createElement("span");
    const title = document.createElement("span");
    title.className = "chat-title";
    title.textContent = chat.title || "Untitled chat";
    const meta = document.createElement("span");
    meta.className = "chat-meta";
    const count = Array.isArray(chat.messages) ? chat.messages.length : 0;
    meta.textContent = `${model?.name || "Local model"} · ${count} message${count === 1 ? "" : "s"}`;
    copy.append(title, meta);

    const time = document.createElement("time");
    time.textContent = shortDate(chat.updatedAt);

    row.append(copy, time);
    root.append(row);
  }
}

function paintModels(models, activeId) {
  const root = $("[data-models]");
  if (!root) return;
  root.replaceChildren();

  if (!models.length) {
    const empty = emptyNode("No models yet. Open the studio to start with a local model.", "/app");
    empty.style.border = "1px solid var(--line)";
    empty.style.borderRadius = "14px";
    root.append(empty);
    return;
  }

  for (const model of models.slice(0, 6)) {
    const card = document.createElement("a");
    card.className = "model-card" + (model.id === activeId ? " is-active" : "");
    card.href = "/app?model=" + encodeURIComponent(model.id);

    const top = document.createElement("div");
    top.className = "model-top";
    const name = document.createElement("span");
    name.className = "model-name";
    name.textContent = model.name || "Untitled model";
    const badge = document.createElement("span");
    badge.className = "model-badge";
    badge.textContent = model.id === activeId ? "Active" : "Local";
    top.append(name, badge);

    const description = document.createElement("p");
    description.className = "model-desc";
    description.textContent =
      model.instructions?.trim() || "No instructions yet. Open the studio to give this model a voice.";

    const foot = document.createElement("div");
    foot.className = "model-foot";
    const pairs = Array.isArray(model.examples) ? model.examples.length : 0;
    const count = document.createElement("span");
    count.textContent = `${pairs} training pair${pairs === 1 ? "" : "s"}`;
    const open = document.createElement("span");
    open.textContent = "Open ↗";
    foot.append(count, open);

    card.append(top, description, foot);
    root.append(card);
  }
}

async function initDashboard() {
  const auth = await getAuth();
  paintAccount(auth);
  const key = accountStorageKey(auth?.user || null);
  const saved = readStoredState(localStorage, key);
  const models = Array.isArray(saved?.models) ? saved.models : [];
  const history = Array.isArray(saved?.history) ? saved.history : [];
  const memories = loadDeviceMemories(localStorage, auth?.user || null);
  const examples = models.reduce(
    (total, model) => total + (Array.isArray(model.examples) ? model.examples.length : 0),
    0,
  );

  const state = accountState(auth);
  for (const node of $$("[data-greeting]")) {
    const hour = new Date().getHours();
    node.textContent = hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
  }
  for (const node of $$("[data-first-name]")) {
    node.textContent = state.user ? firstName(state.user) : "maker";
  }

  const stats = {
    models: models.length,
    chats: history.length,
    examples,
    memory: memories.length,
  };
  for (const node of $$("[data-stat]")) {
    const value = stats[node.dataset.stat];
    if (value !== undefined) node.textContent = fmt(value);
  }

  paintRecentChats(history, models);
  paintModels(models, saved?.activeId);

  const status = await getStatus();
  paintRuntime(status);
}

/* ── Settings ──────────────────────────────────────────── */

async function initSettings() {
  const auth = await getAuth();
  paintAccount(auth);

  const current = savedTheme();
  for (const radio of $$('input[name="theme"]')) radio.checked = radio.value === current;

  const researchToggle = $("[data-research-toggle]");
  if (researchToggle) {
    // Research needs the private service; without one the switch would store a
    // preference the studio cannot honour, so it stays inert and says why.
    const status = await getStatus();
    const researchConnected = Boolean(status && status.research);
    const papersOnly = researchConnected && !status.researchWeb;
    const offReason = "Web research is off on this deployment: no research service is connected.";
    const researchName = papersOnly ? "scholarly search" : "web research";
    const toggleReason = papersOnly
      ? "This deployment has a scholarly index only: chats open with it for evidence questions, and general questions stay local."
      : "Open chats with web research on";
    researchToggle.setAttribute("aria-label", toggleReason);
    researchToggle.title = toggleReason;
    const setResearch = () => {
      const on = researchConnected && readSetting(RESEARCH_KEY) === "on";
      researchToggle.setAttribute("aria-pressed", String(on));
    };
    setResearch();
    if (!researchConnected) {
      researchToggle.setAttribute("aria-disabled", "true");
      researchToggle.title = offReason;
      researchToggle.addEventListener("click", () => toast(offReason));
    } else {
      researchToggle.addEventListener("click", () => {
        const next = researchToggle.getAttribute("aria-pressed") !== "true";
        writeSetting(RESEARCH_KEY, next ? "on" : "off");
        researchToggle.setAttribute("aria-pressed", String(next));
        toast(`Chats will open with ${researchName} ${next ? "on" : "off"}.`);
      });
    }
  }

  const voiceToggle = $("[data-voice-toggle]");
  const voiceLang = $("[data-voice-lang]");
  if (voiceToggle || voiceLang) {
    let audio = null;
    try {
      const response = await fetch("/api/audio/status", { credentials: "same-origin" });
      if (response.ok) audio = await response.json();
    } catch {
      audio = null;
    }
    const sttOn = Boolean(audio?.stt?.ok);
    const ttsOn = Boolean(audio?.tts?.ok);
    const statusLabel = $("[data-audio-status]");
    if (statusLabel) {
      statusLabel.textContent = audio?.available
        ? "Local speech service is running on this computer."
        : audio?.message || "Local speech service is not running. Text-only chat keeps working.";
    }
    const sttLabel = $("[data-audio-stt]");
    if (sttLabel) sttLabel.textContent = sttOn ? "Speech recognition: ready" : "Speech recognition: not installed";
    const ttsLabel = $("[data-audio-tts]");
    if (ttsLabel) {
      ttsLabel.textContent = ttsOn
        ? "Speech output: ready"
        : audio?.tts?.arabicVoice && !audio?.tts?.arabicReady && audio?.tts?.ok
          ? "Speech output: English only"
          : "Speech output: not installed";
    }
    if (voiceToggle) {
      const on = readSetting("kiln.site.voiceReplies") === "on";
      voiceToggle.setAttribute("aria-pressed", String(on));
      voiceToggle.addEventListener("click", () => {
        if (!ttsOn) {
          toast("Spoken replies need the local speech service. Text replies still work.");
          return;
        }
        const next = voiceToggle.getAttribute("aria-pressed") !== "true";
        writeSetting("kiln.site.voiceReplies", next ? "on" : "off");
        voiceToggle.setAttribute("aria-pressed", String(next));
        toast(`Spoken replies ${next ? "on" : "off"} in the chat studio.`);
      });
    }
    if (voiceLang) {
      const saved = readSetting("kiln.site.voiceLang");
      voiceLang.value = saved === "en" || saved === "ar" ? saved : "auto";
      voiceLang.addEventListener("change", () => {
        writeSetting("kiln.site.voiceLang", voiceLang.value);
        toast("Speech language saved.");
      });
    }
  }

  const exportButton = $("[data-export]");
  exportButton?.addEventListener("click", () => {
    const key = accountStorageKey(auth?.user || null);
    const data = readStoredState(localStorage, key);
    const memory = loadDeviceMemories(localStorage, auth?.user || null);
    if (!data && !memory.length) {
      toast("There is no local data to export yet.");
      return;
    }
    const payload = {
      exportedAt: new Date().toISOString(),
      account: auth?.user?.email || "guest",
      data: data || null,
      memory,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "kiln-local-data.json";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Local data exported.");
  });

  const clearButton = $("[data-clear]");
  clearButton?.addEventListener("click", () => {
    const key = accountStorageKey(auth?.user || null);
    const label = auth?.user?.email || "this account";
    if (!window.confirm(`Clear all Kiln models, chats and training pairs for ${label} on this device? This cannot be undone.`)) {
      return;
    }
    if (clearStoredState(localStorage, key)) {
      toast("Local history cleared. Reload the studio to start fresh.");
    } else {
      toast("Could not clear local storage in this browser.");
    }
  });

  // Deleting the account is the one action that removes server rows, so the
  // address has to be typed: a stray click cannot empty a table.
  const deleteButton = $("[data-delete-account]");
  deleteButton?.addEventListener("click", async () => {
    const user = auth?.user || null;
    if (!user?.email) {
      toast("Sign in to delete an account.");
      return;
    }
    const typed = window.prompt(
      `Type ${user.email} to delete this account, its shared pairs and published pages, and its chats in this browser. This cannot be undone.`,
      "",
    );
    if (typed === null) return;
    deleteButton.disabled = true;
    try {
      const response = await fetch("/api/account/delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirmEmail: typed }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        toast(result.message || "The account could not be deleted.");
        return;
      }
      // The Worker answered, so the rows are gone; the browser copy goes too.
      clearStoredState(localStorage, accountStorageKey(user));
      clearDeviceMemories(localStorage, user);
      window.location.href = "/";
    } catch {
      toast("The account could not be deleted. Check your connection and try again.");
    } finally {
      deleteButton.disabled = false;
    }
  });

  const status = await getStatus();
  paintRuntime(status);

  const sections = $$(".settings-section[id]");
  const navLinks = $$(".settings-nav a");
  if (sections.length && navLinks.length) {
    let ticking = false;
    const sync = () => {
      ticking = false;
      const marker = window.scrollY + 130;
      let current = sections[0];
      for (const section of sections) {
        if (section.offsetTop <= marker) current = section;
      }
      for (const link of navLinks) {
        link.classList.toggle("is-active", link.getAttribute("href") === `#${current.id}`);
      }
    };
    const requestSync = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(sync);
    };
    sync();
    window.addEventListener("scroll", requestSync, { passive: true });
  }
}

/* ── Device memory page ────────────────────────────────── */

function memoryDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function sourceHost(value) {
  try {
    const url = new URL(value);
    return url.hostname.replace(/^www\./, "");
  } catch {
    return "source";
  }
}

async function initMemories() {
  const auth = await getAuth();
  paintAccount(auth);
  const list = $("[data-memory-list]");
  const form = $("[data-memory-form]");
  const input = $("[data-memory-input]");
  const search = $("[data-memory-search]");
  const clear = $("[data-memory-clear]");
  if (!list) return;

  let query = "";
  const current = () => loadDeviceMemories(localStorage, auth?.user || null);

  const render = () => {
    const memories = current();
    const stats = memoryStats(memories);
    for (const node of $$("[data-memory-stat]")) {
      const value = stats[node.dataset.memoryStat];
      if (value !== undefined) node.textContent = fmt(value);
    }

    const needle = query.trim().toLowerCase();
    const visible = needle
      ? memories.filter((memory) =>
          [memory.text, memory.prompt, memory.query, ...(memory.sources || [])]
            .join(" ")
            .toLowerCase()
            .includes(needle),
        )
      : memories;

    list.replaceChildren();
    if (!visible.length) {
      const empty = document.createElement("div");
      empty.className = "memory-empty";
      const title = document.createElement("strong");
      title.textContent = memories.length ? "No memories match that search." : "Nothing remembered yet.";
      empty.append(title);
      empty.append(
        memories.length
          ? "Try another word, or clear the search to see everything on this device."
          : "Add a durable fact above, or say “remember that…” in chat. Research findings are saved automatically.",
      );
      list.append(empty);
      return;
    }

    for (const memory of visible) {
      const item = document.createElement("article");
      item.className = "memory-item";

      const kind = document.createElement("span");
      kind.className = "memory-kind" + (memory.kind === "research" ? " is-research" : "");
      kind.textContent = memory.kind === "research" ? "Research" : "Fact";

      const body = document.createElement("div");
      body.className = "memory-body";
      const text = document.createElement("p");
      text.className = "memory-text";
      text.textContent = memory.text;
      body.append(text);

      if (memory.kind === "research" && memory.query) {
        const asked = document.createElement("p");
        asked.className = "memory-query";
        asked.textContent = `Asked: ${memory.query}`;
        body.append(asked);
      }

      if (memory.sources?.length) {
        const sources = document.createElement("div");
        sources.className = "memory-sources";
        for (const source of memory.sources) {
          try {
            const url = new URL(source);
            if (url.protocol !== "http:" && url.protocol !== "https:") continue;
            const link = document.createElement("a");
            link.href = url.href;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            link.textContent = sourceHost(url.href);
            sources.append(link);
          } catch {
            /* skip malformed source */
          }
        }
        body.append(sources);
      }

      const side = document.createElement("div");
      side.className = "memory-item-side";
      const when = document.createElement("time");
      when.dateTime = new Date(memory.updatedAt).toISOString();
      when.textContent = memoryDate(memory.updatedAt);
      const forget = document.createElement("button");
      forget.type = "button";
      forget.className = "memory-forget";
      forget.dataset.forgetMemory = memory.id;
      forget.textContent = "Forget";
      side.append(when, forget);

      item.append(kind, body, side);
      list.append(item);
    }
  };

  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = input?.value?.trim();
    if (!text) return;
    const result = rememberMemory(localStorage, auth?.user || null, { kind: "fact", text });
    if (!result.record || result.blocked) {
      toast("Could not save to device memory. Local storage may be blocked.");
      return;
    }
    input.value = "";
    render();
    toast(result.added ? "Saved to device memory." : "That one is already remembered.");
  });

  search?.addEventListener("input", () => {
    query = search.value;
    render();
  });

  clear?.addEventListener("click", () => {
    const memories = current();
    if (!memories.length) {
      toast("There is no device memory to clear.");
      return;
    }
    const who = auth?.user?.email || "this account";
    if (!window.confirm(`Clear all ${memories.length} device memories for ${who}? This cannot be undone.`)) {
      return;
    }
    if (clearDeviceMemories(localStorage, auth?.user || null)) {
      render();
      toast("Device memory cleared.");
    } else {
      toast("Could not clear device memory in this browser.");
    }
  });

  list.addEventListener("click", (event) => {
    const button = event.target.closest("[data-forget-memory]");
    if (!button) return;
    if (removeMemory(localStorage, auth?.user || null, button.dataset.forgetMemory)) {
      render();
      toast("Memory forgotten.");
    } else {
      toast("Could not remove that memory.");
    }
  });

  const note = $("[data-memory-note]");
  if (note) {
    const who = auth?.user?.email || "this account";
    note.textContent = `Say “remember that…” in chat to save a fact. Research findings are saved automatically when a web answer comes back. This page is scoped to ${who}; clearing here leaves chats and trained models untouched.`;
  }

  render();
}

/* ── Start ─────────────────────────────────────────────── */

initTheme();
initNavigation();
initReveal();
getStatus().then(paintRuntime);

if (PAGE === "home") initDashboard();
if (PAGE === "settings") initSettings();
if (PAGE === "memories") initMemories();
