/* Typefold — folders as object types: navigator, type pages, Home, new-tab search, view tabs for Bases (plain JS) */
const {
  Plugin, ItemView, PluginSettingTab, Setting, Modal, SuggestModal, Notice, MarkdownRenderChild, MarkdownRenderer, AbstractInputSuggest, TFile, TFolder, Menu, MarkdownView, Platform,
  Keymap, setIcon: obsidianSetIcon, getIconIds, prepareFuzzySearch, debounce, normalizePath, moment, editorInfoField, getAllTags, requestUrl,
} = require("obsidian");
const { ViewPlugin, Decoration, WidgetType } = require("@codemirror/view");
const { RangeSetBuilder } = require("@codemirror/state");

let ICONIZE_API = () => null;
let VAULT_APP = null;
function parseImageIcon(id) {
  if (typeof id !== "string") return null;
  const m = /^img(?:@([0-9.]+),(-?[0-9.]+),(-?[0-9.]+))?:([\s\S]+)$/.exec(id);
  if (m) return { scale: Number(m[1]) || 1, x: Number(m[2]) || 0, y: Number(m[3]) || 0, raw: m[4] };
  if (/^(https?:|data:image\/)/i.test(id)) return { scale: 1, x: 0, y: 0, raw: id };
  return null;
}
function formatImageIcon(raw, scale = 1, x = 0, y = 0) {
  scale = Math.round(Math.min(3, Math.max(0.5, Number(scale) || 1)) * 100) / 100;
  x = Math.round(Math.min(60, Math.max(-60, Number(x) || 0)) * 10) / 10;
  y = Math.round(Math.min(60, Math.max(-60, Number(y) || 0)) * 10) / 10;
  return scale === 1 && x === 0 && y === 0 ? `img:${raw}` : `img@${scale},${x},${y}:${raw}`;
}
function isImageIcon(id) { return !!parseImageIcon(id); }
const IMG_SRC_CACHE = new Map();
function resolveImageIconSrc(id) {
  const p = parseImageIcon(id);
  if (!p) return "";
  if (/^(https?:|data:image\/)/i.test(p.raw)) return p.raw;
  if (IMG_SRC_CACHE.has(p.raw)) return IMG_SRC_CACHE.get(p.raw);
  const f = VAULT_APP?.vault?.getAbstractFileByPath?.(normalizePath(p.raw));
  const res = f && f.extension ? VAULT_APP.vault.getResourcePath(f) : "";
  if (res) IMG_SRC_CACHE.set(p.raw, res);
  return res;
}
function applyImgIconTransform(img, parsed) {
  if (!img || !parsed) return;
  const { scale, x, y } = parsed;
  img.style.transform = scale === 1 && x === 0 && y === 0 ? "" : `translate(${x}%, ${y}%) scale(${scale})`;
}
/** Lucide ids are kebab-case; Iconize pack icons are PascalCase with a pack prefix (FasCircle, BoBxsFolder, LiBrain); image icons start with img: or http(s):// */
function normalizeImageUrl(u) {
  u = String(u || "").trim();
  try {
    const parsed = new URL(u);
    if (/google\./i.test(parsed.hostname) && parsed.pathname === "/imgres" && parsed.searchParams.get("imgurl")) {
      return parsed.searchParams.get("imgurl");
    }
  } catch (e) {}
  return u;
}
function setIcon(el, id, color) {
  const imgParsed = parseImageIcon(id);
  if (imgParsed) {
    el.empty();
    const src = resolveImageIconSrc(id);
    if (src) {
      const img = el.createEl("img", { cls: "ot-img-icon", attr: { src, alt: "", loading: "lazy", referrerpolicy: "no-referrer", draggable: "false" } });
      applyImgIconTransform(img, imgParsed);
    }
    return;
  }
  // an emoji picked as an icon is drawn as text
  if (id && /\p{Extended_Pictographic}/u.test(id) && !/^[\w-]+$/.test(id)) { el.empty(); el.createSpan({ cls: "ot-emoji", text: id }); return; }
  if (id && /^[A-Z]/.test(id)) {
    const api = ICONIZE_API();
    if (id.startsWith("Li") && !api) { obsidianSetIcon(el, id.slice(2).replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()); return; }
    if (api) {
      const k = id + "|" + (color || "");
      const cached = SVG_CACHE.get(k);
      if (cached) { el.innerHTML = cached; return; }
      try {
        el.empty();
        api.setIconForNode(id, el, color);
        if (el.firstChild || el.textContent) { SVG_CACHE.set(k, el.innerHTML); return; }
      } catch (e) {}
      if (id.startsWith("Li")) { obsidianSetIcon(el, id.slice(2).replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Za-z])([0-9])/g, "$1-$2").toLowerCase()); return; }
    }
  }
  obsidianSetIcon(el, id);
}
const SVG_CACHE = new Map();
const OPEN_MODALS = new Set();

/** search icons; pack: "lucide" (built in), "packs" (Iconize's icon packs), "emoji", or "all" (Lucide + packs) */
function searchIcons(q, limit = 240, pack = "all") {
  q = q.trim().toLowerCase();
  if (!q) return [];
  if (pack === "emoji") return EMOJI.filter(([e, words]) => words.includes(q)).map(([e]) => e).slice(0, limit);
  const out = [];
  const lucide = pack === "packs" ? [] : (getIconIds?.() || []).map((id) => id.replace(/^lucide-/, ""));
  for (const id of lucide) { if (id.includes(q)) out.push(id); if (out.length >= limit / 2 && pack === "all") break; }
  if (pack === "lucide") return out.slice(0, limit);
  const api = ICONIZE_API();
  const qn = q.replace(/[-\s]/g, "");
  for (const pack of api?.getAllIconPacks?.() || []) {
    if (pack.prefix === "Li") continue; // native Lucide already listed
    for (const icon of pack.icons || []) {
      if (out.length >= limit) return out;
      if (icon.name?.toLowerCase().includes(qn)) out.push((icon.prefix || pack.prefix) + icon.name);
    }
  }
  return out;
}

const VIEW_TYPE = "typefold-view";
const HOME_VIEW = "typefold-home";
const TASKS_VIEW = "typefold-tasks";
const TAG_VIEW = "typefold-tag";
const COLLECTION_VIEW = "typefold-collection";
const LEGACY_VIEWS = { "object-types-view": VIEW_TYPE, "object-types-home": HOME_VIEW };

/* Apple system colors (light) */
const NO_COLOR = "var(--text-muted)";
const COLORS = [
  { name: "Red", hex: "#FF3B30" },
  { name: "Orange", hex: "#FF9500" },
  { name: "Yellow", hex: "#FFCC00" },
  { name: "Green", hex: "#34C759" },
  { name: "Mint", hex: "#00C7BE" },
  { name: "Cyan", hex: "#32ADE6" },
  { name: "Blue", hex: "#007AFF" },
  { name: "Indigo", hex: "#5856D6" },
  { name: "Purple", hex: "#AF52DE" },
  { name: "Pink", hex: "#FF2D55" },
  { name: "Brown", hex: "#A2845E" },
  { name: "Gray", hex: "#8E8E93" },
];

const SUGGESTED_ICONS = [
  "user", "users", "book", "book-open", "library", "file-text", "sticky-note", "notebook-pen", "newspaper", "bookmark",
  "lightbulb", "brain", "atom", "flask-conical", "graduation-cap", "school", "briefcase", "folder-kanban", "target", "rocket",
  "check-circle-2", "list-todo", "calendar", "calendar-days", "clock", "map-pin", "map", "plane", "home", "building-2",
  "palette", "brush", "image", "film", "music", "headphones", "camera", "quote", "message-square", "mail",
  "scale", "gavel", "landmark", "globe", "link", "code", "terminal", "database", "cpu", "bot",
  "chart-line", "chart-bar", "sigma", "calculator", "heart", "star", "flag", "tag", "box", "shapes",
  "coffee", "utensils", "dumbbell", "leaf", "sun", "moon", "zap", "flame", "gem", "trophy",
];

/** core colour palettes always shown in the dropdown (Apple is Typefold's default) */
const PALETTES = {
  apple: { name: "Apple", colors: null }, // = COLORS
  notion: { name: "Notion", colors: [["Gray", "#787774"], ["Brown", "#9F6B53"], ["Orange", "#D9730D"], ["Yellow", "#CB912F"], ["Green", "#448361"], ["Blue", "#337EA9"], ["Purple", "#9065B0"], ["Pink", "#C14C8A"], ["Red", "#D44C47"]] },
  pastel: { name: "Pastel", colors: [["Rose", "#F29CA3"], ["Peach", "#F6B58A"], ["Butter", "#EFD27A"], ["Mint", "#8FD3B6"], ["Sky", "#8CC4E8"], ["Periwinkle", "#A3A8F0"], ["Lilac", "#C6A4E8"], ["Blush", "#EFA3CC"], ["Stone", "#B9B4AD"]] },
  matcha: { name: "Matcha", colors: [["Matcha", "#6E8B3D"], ["Sencha", "#8FA35A"], ["Sage", "#9CAF88"], ["Moss", "#55704A"], ["Pine", "#3F5E4A"], ["Celadon", "#A8C3A0"], ["Hojicha", "#A07A55"], ["Genmai", "#C8A96E"], ["Bamboo", "#C9C58A"]] },
  mono: { name: "Mono", colors: [["Ink", "#1F1F1F"], ["Graphite", "#4A4A4A"], ["Slate", "#6B7280"], ["Ash", "#9CA3AF"], ["Silver", "#C4C7CC"], ["Navy", "#1E3A5F"], ["Plum", "#5B3A5A"], ["Wine", "#7A2E3A"], ["Olive", "#5A5A3A"]] },
};
/** optional theme presets that users can add from Settings or "+ Add presets…" */
const THEME_PALETTE_PRESETS = {
  catppuccin_latte: { name: "Catppuccin Latte", colors: [["Rosewater", "#DC8A78"], ["Flamingo", "#DD7878"], ["Pink", "#EA76CB"], ["Mauve", "#8839EF"], ["Red", "#D20F39"], ["Maroon", "#E64553"], ["Peach", "#FE640B"], ["Yellow", "#DF8E1D"], ["Green", "#40A02B"], ["Teal", "#179299"], ["Sky", "#04A5E5"], ["Sapphire", "#209FB5"], ["Blue", "#1E66F5"], ["Lavender", "#7287FD"]] },
  catppuccin_mocha: { name: "Catppuccin Mocha", colors: [["Rosewater", "#F5E0DC"], ["Flamingo", "#F2CDCD"], ["Pink", "#F5C2E7"], ["Mauve", "#CBA6F7"], ["Red", "#F38BA8"], ["Maroon", "#EBA0AC"], ["Peach", "#FAB387"], ["Yellow", "#F9E2AF"], ["Green", "#A6E3A1"], ["Teal", "#94E2D5"], ["Sky", "#89DCEB"], ["Sapphire", "#74C7EC"], ["Blue", "#89B4FA"], ["Lavender", "#B4BEFE"]] },
  flexoki: { name: "Flexoki", colors: [["Red", "#AF3029"], ["Orange", "#BC5215"], ["Yellow", "#AD8301"], ["Green", "#66800B"], ["Cyan", "#24837B"], ["Blue", "#205EA6"], ["Purple", "#5E409D"], ["Magenta", "#A02F6F"], ["Base", "#6F6E69"]] },
  flexoki_dark: { name: "Flexoki Dark", colors: [["Red", "#D14D41"], ["Orange", "#DA702C"], ["Yellow", "#D0A215"], ["Green", "#879A39"], ["Cyan", "#3AA99F"], ["Blue", "#4385BE"], ["Purple", "#8B7EC8"], ["Magenta", "#CE5D97"], ["Base", "#878580"]] },
  material: { name: "Material", colors: [["Red", "#E53935"], ["Pink", "#D81B60"], ["Purple", "#8E24AA"], ["Deep Purple", "#5E35B1"], ["Indigo", "#3949AB"], ["Blue", "#1E88E5"], ["Cyan", "#00ACC1"], ["Teal", "#00897B"], ["Green", "#43A047"], ["Lime", "#7CB342"], ["Amber", "#FFB300"], ["Orange", "#FB8C00"], ["Brown", "#6D4C41"], ["Blue Gray", "#546E7A"]] },
  nord: { name: "Nord", colors: [["Red", "#BF616A"], ["Orange", "#D08770"], ["Yellow", "#EBCB8B"], ["Green", "#A3BE8C"], ["Purple", "#B48EAD"], ["Frost Teal", "#8FBCBB"], ["Frost Cyan", "#88C0D0"], ["Frost Blue", "#81A1C1"], ["Frost Indigo", "#5E81AC"], ["Slate", "#4C566A"]] },
  gruvbox: { name: "Gruvbox", colors: [["Red", "#CC241D"], ["Orange", "#D65D0E"], ["Yellow", "#D79921"], ["Green", "#98971A"], ["Aqua", "#689D6A"], ["Blue", "#458588"], ["Purple", "#B16286"], ["Gray", "#928374"]] },
  tokyo_night: { name: "Tokyo Night", colors: [["Red", "#F7768E"], ["Orange", "#FF9E64"], ["Yellow", "#E0AF68"], ["Green", "#9ECE6A"], ["Teal", "#73DACA"], ["Cyan", "#2AC3DE"], ["Blue", "#7AA2F7"], ["Indigo", "#BB9AF7"], ["Lavender", "#C0CAF5"], ["Slate", "#565F89"]] },
  rose_pine: { name: "Rosé Pine", colors: [["Love", "#EB6F92"], ["Gold", "#F6C177"], ["Rose", "#EA9A97"], ["Pine", "#31748F"], ["Foam", "#9CCFD8"], ["Iris", "#C4A7E7"], ["Muted", "#6E6A86"]] },
  dracula: { name: "Dracula", colors: [["Red", "#FF5555"], ["Orange", "#FFB86C"], ["Yellow", "#F1FA8C"], ["Green", "#50FA7B"], ["Cyan", "#8BE9FD"], ["Purple", "#BD93F9"], ["Pink", "#FF79C6"], ["Comment", "#6272A4"]] },
  solarized: { name: "Solarized", colors: [["Red", "#DC322F"], ["Orange", "#CB4B16"], ["Yellow", "#B58900"], ["Green", "#859900"], ["Cyan", "#2AA198"], ["Blue", "#268BD2"], ["Violet", "#6C71C4"], ["Magenta", "#D33682"], ["Base", "#657B83"]] },
  everforest: { name: "Everforest", colors: [["Red", "#E67E80"], ["Orange", "#E69875"], ["Yellow", "#DBBC7F"], ["Green", "#A7C080"], ["Aqua", "#83C092"], ["Blue", "#7FBBB3"], ["Purple", "#D699B6"], ["Gray", "#859289"]] },
  things: { name: "Things", colors: [["Blue", "#3B82F6"], ["Sky", "#0EA5E9"], ["Teal", "#14B8A6"], ["Green", "#22C55E"], ["Yellow", "#EAB308"], ["Orange", "#F97316"], ["Red", "#EF4444"], ["Rose", "#F43F5E"], ["Purple", "#8B5CF6"], ["Gray", "#64748B"]] },
  kanagawa: { name: "Kanagawa", colors: [["Red", "#C34043"], ["Coral", "#E46876"], ["Orange", "#FFA066"], ["Yellow", "#DCA561"], ["Green", "#76946A"], ["Teal", "#6A9589"], ["Blue", "#7E9CD8"], ["Violet", "#957FB8"], ["Ash", "#727169"]] },
  ayu: { name: "Ayu", colors: [["Red", "#F28779"], ["Orange", "#FFAD66"], ["Yellow", "#FFD173"], ["Green", "#D5FF80"], ["Mint", "#95E6CB"], ["Cyan", "#5CCFE6"], ["Blue", "#73D0FF"], ["Purple", "#DFBFFF"], ["Gray", "#707A8C"]] },
};
const ADD_PRESET_VALUE = "__add_presets__";
function normalizePaletteHex(v) {
  const s = String(v || "").trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(s)) return "#" + s.split("").map((c) => c + c).join("").toUpperCase();
  if (/^[0-9a-f]{6}$/i.test(s)) return "#" + s.toUpperCase();
  return null;
}
function getAvailablePalettes(plugin) {
  const out = [];
  for (const [id, pl] of Object.entries(PALETTES)) out.push({ id, name: pl.name, colors: pl.colors, kind: "core" });
  const enabled = Array.isArray(plugin?.settings?.enabledPalettePresets) ? plugin.settings.enabledPalettePresets : [];
  for (const id of enabled) {
    const pl = THEME_PALETTE_PRESETS[id];
    if (pl) out.push({ id, name: pl.name, colors: pl.colors, kind: "theme" });
  }
  const custom = Array.isArray(plugin?.settings?.customPalettes) ? plugin.settings.customPalettes : [];
  for (const cp of custom) {
    if (cp?.id && cp?.name && Array.isArray(cp.colors) && cp.colors.length) {
      out.push({ id: cp.id, name: cp.name, colors: cp.colors, kind: "custom" });
    }
  }
  return out;
}
function findPaletteEntry(plugin, id) {
  if (!id) return null;
  if (PALETTES[id]) return PALETTES[id];
  if (THEME_PALETTE_PRESETS[id]) return THEME_PALETTE_PRESETS[id];
  const custom = Array.isArray(plugin?.settings?.customPalettes) ? plugin.settings.customPalettes : [];
  return custom.find((c) => c?.id === id) || null;
}
function activePaletteId(plugin, preferred) {
  const id = preferred || plugin?.settings?.palette || "apple";
  const avail = getAvailablePalettes(plugin);
  return avail.some((p) => p.id === id) ? id : "apple";
}
function paletteColors(id, plugin) {
  const entry = findPaletteEntry(plugin, id);
  const raw = entry?.colors || COLORS.map((c) => [c.name, c.hex]);
  return raw.map((item) => Array.isArray(item) ? { name: item[0] || item[1], hex: item[1] } : { name: item.name || item.hex, hex: item.hex });
}
function fillPaletteSelect(plugin, sel, currentId, { includeAdd = true } = {}) {
  sel.empty();
  const avail = getAvailablePalettes(plugin);
  const core = avail.filter((p) => p.kind === "core");
  const themes = avail.filter((p) => p.kind === "theme");
  const custom = avail.filter((p) => p.kind === "custom");
  const addGroup = (label, items, grouped) => {
    if (!items.length) return;
    const host = grouped ? sel.createEl("optgroup", { attr: { label } }) : sel;
    for (const pl of items) host.createEl("option", { value: pl.id, text: pl.name });
  };
  const useGroups = themes.length > 0 || custom.length > 0;
  addGroup("Default", core, useGroups);
  addGroup("Theme presets", themes, true);
  addGroup("Custom palettes", custom, true);
  if (includeAdd) {
    sel.createEl("option", { value: "", text: "──────────", attr: { disabled: "true" } });
    sel.createEl("option", { value: ADD_PRESET_VALUE, text: "+ Add presets…" });
  }
  const chosen = activePaletteId(plugin, currentId);
  sel.value = chosen;
  return chosen;
}

/** emoji you can pick as an icon: [emoji, search words] */
const EMOJI = [
  ["📚", "books library reading study"], ["📖", "book open read"], ["📝", "memo note write"], ["📄", "page document paper"], ["📑", "tabs bookmark pages"],
  ["🗂️", "folder dividers index"], ["📁", "folder"], ["📂", "folder open"], ["🗃️", "card box archive"], ["🗄️", "cabinet archive"],
  ["🎓", "graduation school university"], ["🏫", "school"], ["🧠", "brain mind psychology"], ["🔬", "microscope science research"], ["🧪", "test tube lab experiment"],
  ["📊", "chart bar data stats"], ["📈", "chart up growth"], ["🧮", "abacus math"], ["💡", "idea light bulb"], ["🎯", "target goal"],
  ["🚀", "rocket launch project"], ["🛠️", "tools build"], ["⚙️", "gear settings"], ["💻", "laptop computer code"], ["🖥️", "desktop computer"],
  ["🤖", "robot ai bot"], ["🧩", "puzzle piece"], ["🔗", "link"], ["🗓️", "calendar date"], ["⏰", "alarm clock time"],
  ["✅", "check done task"], ["☑️", "checkbox task"], ["📌", "pin"], ["⭐", "star favorite"], ["❤️", "heart love"],
  ["👤", "person user people"], ["👥", "people group users"], ["🧑‍🎓", "student"], ["🧑‍💻", "developer coder"], ["🗣️", "speaking talk"],
  ["✈️", "plane travel trip"], ["🌍", "world globe earth"], ["🏠", "home house"], ["🏢", "office building company"], ["💼", "briefcase work job"],
  ["💰", "money finance"], ["🛒", "cart shopping"], ["🍳", "cooking recipe food"], ["☕", "coffee"], ["🏃", "running exercise sport"],
  ["🎵", "music note"], ["🎨", "art palette design"], ["📷", "camera photo"], ["🎬", "film movie video"], ["🎮", "game"],
  ["🌱", "seedling plant growth garden"], ["🌿", "herb leaf nature"], ["🍵", "tea matcha"], ["🔥", "fire hot"], ["✨", "sparkles new"],
  ["📰", "newspaper news article"], ["✉️", "mail email letter"], ["💬", "chat message comment"], ["❓", "question"], ["⚠️", "warning"],
];

const ICON_GUESS = [
  [/person|people|human|contact|사람|인물/, "user"], [/book|책|reading/, "book"], [/paper|논문|article/, "file-text"],
  [/project|프로젝트/, "folder-kanban"], [/task|todo|할 ?일/, "check-circle-2"], [/meeting|면담|interview/, "users"],
  [/school|학교|grad|university/, "graduation-cap"], [/idea|아이디어/, "lightbulb"], [/concept|개념/, "atom"],
  [/place|장소|location/, "map-pin"], [/trip|여행/, "plane"], [/quote|인용/, "quote"], [/paint|art|그림/, "palette"],
  [/note|노트|메모/, "sticky-note"], [/daily|journal|일기/, "calendar-days"], [/ml|ai|model|agent/, "brain"],
  [/data|analy|분석/, "chart-bar"], [/code|engineer|개발/, "code"], [/survey|research|연구/, "flask-conical"],
  [/benchmark/, "gauge"], [/architecture/, "building-2"], [/template|템플릿/, "layout-template"],
  [/email|mail/, "mail"], [/post|blog/, "newspaper"], [/law|legal/, "scale"], [/house|home/, "home"],
  [/collection|list/, "library"], [/file/, "file"], [/portfolio/, "briefcase"], [/checklist|체크/, "list-checks"],
];

const THUMB_KEYS = ["cover", "banner", "image", "thumbnail", "photo", "poster"];
const HIDDEN_SUBTITLE_KEYS = ["tags", "tag", "aliases", "alias", "cssclasses", "cssclass", "collections", "created", "modified", "updated", "date created", "date modified", ...THUMB_KEYS];
const IMG_EXT = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"];
const DOC_EXT = ["pdf", "docx", "doc", "xlsx", "xls", "csv", "pptx", "ppt", "hwp", "hwpx", "txt", "epub", "key", "pages", "numbers"];
const CODE_EXT = ["ipynb", "py", "r", "rmd", "qmd", "jl", "m", "js", "mjs", "cjs", "ts", "jsx", "tsx", "vue", "svelte", "html", "htm", "css", "scss", "less",
  "json", "jsonl", "geojson", "yaml", "yml", "toml", "xml", "ini", "cfg", "conf", "env", "log", "tsv", "sql", "sh", "bash", "zsh", "bat", "ps1",
  "c", "h", "cc", "cpp", "hpp", "cs", "java", "kt", "swift", "go", "rs", "rb", "php", "pl", "lua", "dart", "scala", "tex", "bib", "rst"];
const DATA_EXT = ["json", "jsonl", "geojson", "yaml", "yml", "toml", "xml", "ini", "cfg", "conf", "env"];
const KNOWN_EXT = new Set(["md", "canvas", "base", ...DOC_EXT, ...IMG_EXT, ...CODE_EXT]);
/** the plain icon for a file, by its extension */
function fileTypeIcon(f) {
  const e = String(f?.extension || "").toLowerCase();
  if (e === "md") return "file-text";
  if (e === "canvas") return "layout-dashboard";
  if (e === "base") return "table";
  if (e === "pdf") return "file-type";
  if (IMG_EXT.includes(e)) return "image";
  if (e === "ipynb") return "notebook-text";
  if (DATA_EXT.includes(e)) return "braces";
  if (CODE_EXT.includes(e)) return "file-code";
  return "file";
}
const FILE_COLLECTIONS = [
  { key: "file:images", label: "Images", icon: "image", color: "#32ADE6", ext: IMG_EXT },
  { key: "file:pdfs", label: "PDFs", icon: "file-text", color: "#FF3B30", ext: ["pdf"] },
  { key: "file:videos", label: "Videos", icon: "film", color: "#5856D6", ext: ["mp4", "mov", "webm", "mkv", "ogv"] },
  { key: "file:audio", label: "Audio", icon: "audio-lines", color: "#FF9500", ext: ["mp3", "wav", "m4a", "ogg", "flac", "3gp"] },
  { key: "file:tags", label: "Tags", icon: "tags", color: "#8E8E93", ext: [] },
];
const SMART = [
  { key: "smart:home", label: "Home", icon: "house" },
  { key: "smart:inbox", label: "Inbox", icon: "inbox" },
  { key: "smart:calendar", label: "Calendar", icon: "calendar" },
  { key: "smart:tasks", label: "Tasks", icon: "circle-check" },
];


/** the sidebar Tasks panel's starting views (users can rename, re-icon, re-filter, add and delete them) */
const DEFAULT_TASK_VIEWS = [
  { id: "today", name: "Today", icon: "sun", layout: "today", filter: { scope: "all", tags: [], status: "open", date: "any" } },
  { id: "week", name: "Week", icon: "calendar-range", layout: "week", filter: { scope: "all", tags: [], status: "open", date: "any" } },
  { id: "month", name: "Month", icon: "calendar", layout: "month", filter: { scope: "all", tags: [], status: "open", date: "any" } },
  { id: "all", name: "All", icon: "list-checks", layout: "list", filter: { scope: "all", tags: [], status: "open", date: "any" } },
];

/* first-run mapping of this vault's existing types to folders */
const FOLDER_TYPE_SEED = {}; // first-run mapping of existing `type` values to folders (empty in the public release)

/** optional plugins Typefold integrates with (✦ = made by the same author) */
const COMPANIONS = [
  { id: "extended-base", name: "Extended Base", mine: true, why: "Notion-style Board / List / Feed views for type pages and folder boards. Without it, pages use the core Table and Cards views." },
  { id: "folder-notes", name: "Folder notes", why: "Clicking a folder opens its folder note, and new folders get a board page." },
  { id: "obsidian-icon-folder", name: "Iconize", why: "Use Iconize's icons (Font Awesome, Boxicons, emoji…) in the panel and keep both in sync." },
  { id: "notion-style-comments", name: "Notion-style Comments", mine: true, why: "Notion-like margin comments that match this look." },
  { id: "notion-selection-toolbar", name: "Notion Selection Toolbar", mine: true, why: "A floating formatting toolbar in the same style." },
];

const DEFAULT_SETTINGS = {
  property: "type",
  minCount: 1,
  sortTypes: "manual",
  typeOrder: [],
  expanded: {},
  openBaseOnClick: true,
  basesFolder: "Typefold",
  sortNotes: "modified",
  listMode: "list",
  showFiles: true,
  showFavorites: true,
  showSmart: true,
  showCounts: false,
  defaultFolder: "",
  navWidth: 230,
  hideProperties: true,
  showBanner: true,
  showRelated: true,
  linkIcons: true,
  themeTweaks: true,
  autoFolderNotes: true,
  devAutoReload: false,
  autoReveal: true,
  viewTabs: true,
  iconize: "sync", // "sync" = show Iconize icons and write icon changes back; "ignore"
  replaceExplorer: false,
  smartItems: ["smart:home", "smart:inbox", "smart:calendar", "smart:tasks"],
  showRecents: true, recentsCount: 7, closedSections: {}, // sidebar sections: Favorites / Recents folded?
  recentFiles: [], // most recently opened first (Recents)
  taskViews: {}, // scope ("all" or a type key) -> { mode: "month"|"week"|"day"|"list", bg: { image }|{ color }|null }
  taskShowDone: false,
  taskPanelViews: null, // sidebar Tasks views; null = DEFAULT_TASK_VIEWS
  taskPanelView: "today",
  // on/off switches (true = shown)
  showNoteChips: true, showPageIcons: true, pageIconPosition: "", showStatusBar: true, showRibbon: true, showNavFooter: true,
  showNavTop: true, homeGreeting: true, homeTypes: true, homePinned: true, homeRecent: true,
  newNoteLocation: "current", // sidebar New button: "current" (active folder) | "root" (vault root / Inbox) | "custom" (specific folder)
  newNoteFolder: "", // folder path when newNoteLocation === "custom"
  newNoteLocation: "current", // sidebar New button: "current" (active folder) | "root" (vault root / Inbox) | "custom" (newNoteFolder)
  newNoteFolder: "", // folder path when newNoteLocation === "custom"
  newNoteLocation: "current", // sidebar New button: "current" (active folder) | "root" (vault root / Inbox) | "custom" (specific folder)
  newNoteFolder: "", // folder path when newNoteLocation === "custom"
  showWhatsNew: true, lastSeenVersion: "",
  useFolderNotes: true, // off: Typefold ignores folder notes entirely (no opening, headers or creating)
  oneFolderOpen: false,
  hideIconizeOnTypePages: false, // hide Iconize's big title icon on type pages
  iconizeHintDismissed: false, // opening a folder closes the others (except the folders it sits in)
  splitCalendarTasks: false, // false = one Calendar row with a Daily notes tab and the task tabs
  taskSource: "", // "tasknotes" | "tasks" (Tasks plugin) | "checkbox" (`- [ ]` in notes); "" = pick on first load
  homeMode: "typefold", // "typefold" = built-in Home dashboard, "note" = the note in homeNote
  homeNote: "",
  openHomeOnStartup: true,
  closeHomeOnLeave: true,
  showTabAliases: true, // legacy on/off (tabAliasMode replaces it)
  tabAliasMode: "all",
  iconPack: "lucide", // which tab the icon picker opens on: lucide | packs (Iconize) | emoji
  palette: "apple", // colour palette shown first: apple | notion | pastel | matcha | mono | preset id | custom id
  enabledPalettePresets: [], // IDs enabled from THEME_PALETTE_PRESETS
  customPalettes: [], // [{ id, name, colors: [[label, "#RRGGBB"], ...] }]
  showNoteTags: false, // tag pills under a note's chips (off by default)
  decorateAllNotes: false, // also show banner & under-title bar on regular notes outside object types
  noteDisplayLive: "all", // Live Preview: "all" | "banner" | "header" | "off"
  noteDisplayReading: "all", // Reading view: "all" | "banner" | "header" | "off"
  noteDisplaySource: "off", // Source mode: "all" | "banner" | "header" | "off"
  pdfExportHeader: "all", // PDF export: "all" | "banner" | "off"
  showBreadcrumb: true, // the note's folder path
  breadcrumbPlace: "header", // "header": in a slim header bar, shown on hover · "title": above the title
  bannerWidth: "inset", // "inset" (default): a rounded banner inside the text width; "full": a cover across the whole pane (Notion-style)
  bannerFolder: "", // default folder prioritized in banner picker ("" = all vault images)
  propertiesView: "typefold", // "typefold": the properties chip opens Typefold's editable box; "obsidian": Obsidian's own properties // "all" | "picked" (only notes turned on from their ⋯ menu) | "off"
  enableNoteStyle: true, // Width & Font cssclasses picker in the note bar + ⋯ menu (and hides cssclasses from the property box)
  noteWidthOptions: [ // width: CSS length (px, em, rem, %, ch…); empty width + empty cls = the default width
    { label: "Default", cls: "", width: "" },
    { label: "Wide", cls: "wide", width: "50em" },
    { label: "Max", cls: "max", width: "100%" },
  ],
  homeBanner: "", // Home's banner: a vault image path or an image URL ("" = none)
  homeBannerDim: true, // dim Home banner in dark mode when it has no light/dark twin image
  homeFont: "", // Home's font family ("" = your default font)
  elementFonts: {}, // per-element fonts for default notes: { title, headings, quote, callout, code, table, list, props } -> "@OptionLabel" or font family
  noteFontOptions: [ // font: the font family to use (Typefold styles the class); empty font + empty cls = the default font
    { label: "Sans", cls: "", font: "" },
    { label: "Serif", cls: "serif-note", font: "Georgia" },
    { label: "Mono", cls: "mono-note", font: "Menlo" },
    { label: "Hand", cls: "hand-note", font: "Bradley Hand" },
  ],
  tabAliasNotes: {}, // path → true (show) / false (hide): per-note choice from the ⋯ menu // switching to another tab closes the Home tab
  newTabSearch: true,
  userName: "",
  showWeather: false,
  weatherPlace: "",
  weatherLat: null,
  weatherLon: null,
  home: { recentView: "list", recentCount: 12, typeNotes: 3, showTypeChips: true },
  pinned: [], // { kind: "type"|"note", id }
  treeOrder: {}, // containerKey (typeKey or fold:...) -> ordered child paths (folders & files)
  listOrder: {}, // view key -> ordered file paths for manual sort in the list pane
  types: {},
};

function hashColor(s) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0;
  return COLORS[Math.abs(h) % (COLORS.length - 1)].hex;
}
function cleanLink(v) {
  return String(v).trim().replace(/^!?\[\[(.*?)(\|.*)?\]\]$/, "$1").replace(/^#/, "");
}
function typeValues(raw) {
  const out = [];
  for (const v of Array.isArray(raw) ? raw : [raw]) {
    if (v == null || typeof v === "object") continue;
    const s = cleanLink(v);
    if (s) out.push(s);
  }
  return out;
}
function paintIcon(el, icon, color) {
  el.empty();
  el.addClass("ot-icon");
  el.toggleClass("ot-icon-img", isImageIcon(icon));
  el.style.setProperty("--ot-color", color);
  setIcon(el, icon);
  return el;
}
const _DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const _MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const _MONTHS_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
let _dayBounds = null;
function _getDayBounds() {
  const now = Date.now();
  if (_dayBounds && now < _dayBounds.nextMidnight) return _dayBounds;
  const d = new Date(now);
  const todayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  _dayBounds = {
    year: d.getFullYear(),
    todayStart,
    nextMidnight: todayStart + 86400000,
    yesterdayStart: todayStart - 86400000,
    weekStart: todayStart - 6 * 86400000,
    monthStart: todayStart - 29 * 86400000,
  };
  return _dayBounds;
}
function relTime(ts) {
  const b = _getDayBounds(), d = new Date(ts);
  if (ts >= b.todayStart && ts < b.nextMidnight) {
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }
  if (ts >= b.yesterdayStart && ts < b.todayStart) return "Yesterday";
  if (ts >= b.weekStart && ts < b.todayStart) return _DAYS[d.getDay()];
  const m = _MONTHS_SHORT[d.getMonth()], day = d.getDate();
  return d.getFullYear() === b.year ? `${m} ${day}` : `${m} ${day}, ${d.getFullYear()}`;
}
function groupLabel(ts) {
  const b = _getDayBounds();
  if (ts >= b.todayStart && ts < b.nextMidnight) return "Today";
  if (ts >= b.yesterdayStart && ts < b.todayStart) return "Yesterday";
  if (ts >= b.weekStart && ts < b.todayStart) return "Previous 7 days";
  if (ts >= b.monthStart && ts < b.todayStart) return "Previous 30 days";
  const d = new Date(ts), m = _MONTHS_FULL[d.getMonth()];
  return d.getFullYear() === b.year ? m : `${m} ${d.getFullYear()}`;
}
/** pick top-k newest files by mtime in O(N*k) without sorting the whole array */
function topRecentFiles(files, k) {
  if (k <= 0 || !files.length) return [];
  if (files.length <= k) return [...files].sort((a, b) => b.stat.mtime - a.stat.mtime);
  const top = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i], mt = f.stat.mtime;
    if (top.length < k) {
      top.push(f);
      let j = top.length - 1;
      while (j > 0 && top[j - 1].stat.mtime < mt) { top[j] = top[j - 1]; top[j - 1] = f; j--; }
    } else if (mt > top[k - 1].stat.mtime) {
      let j = k - 1;
      while (j > 0 && top[j - 1].stat.mtime < mt) { top[j] = top[j - 1]; j--; }
      top[j] = f;
    }
  }
  return top;
}

/* ───────────────────────────── Plugin ───────────────────────────── */

class TypefoldPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.settings.types ||= {};
    this.settings.pinned ||= [];
    if (!Array.isArray(this.settings.enabledPalettePresets)) this.settings.enabledPalettePresets = [];
    if (!Array.isArray(this.settings.customPalettes)) this.settings.customPalettes = [];
    if (this.settings.palette && THEME_PALETTE_PRESETS[this.settings.palette] && !this.settings.enabledPalettePresets.includes(this.settings.palette)) {
      this.settings.enabledPalettePresets.push(this.settings.palette);
    }
    this.migrateToFolderTypes();
    this.migrateV2();
    this.index = new Map(); // typeKey -> { label, files }
    this.fileType = new Map(); // path -> typeKey
    this.backlinkCache = null;
    this.propsVisible = !this.settings.hideProperties;

    VAULT_APP = this.app;
    ICONIZE_API = () => this.app.plugins?.plugins?.["obsidian-icon-folder"]?.api || null;
    // a load that failed half-way never unloads, so clear what it registered or this load throws "already registered"
    for (const t of [VIEW_TYPE, HOME_VIEW, TASKS_VIEW, TAG_VIEW, COLLECTION_VIEW]) { try { if (this.app.viewRegistry?.viewByType?.[t]) this.app.viewRegistry.unregisterView(t); } catch (e) {} }
    try { require("obsidian").MarkdownPreviewRenderer?.unregisterCodeBlockPostProcessor?.("typefold-home"); } catch (e) {}
    this.registerView(VIEW_TYPE, (leaf) => new TypefoldView(leaf, this));
    this.registerView(HOME_VIEW, (leaf) => new HomeView(leaf, this));
    this.registerView(TASKS_VIEW, (leaf) => new TasksView(leaf, this));
    this.registerView(TAG_VIEW, (leaf) => new TagView(leaf, this));
    this.registerView(COLLECTION_VIEW, (leaf) => new FileCollectionView(leaf, this));
    // the Tasks row was hidden by default before; show it once for existing vaults
    if (Array.isArray(this.settings.smartItems)) this.settings.smartItems = this.settings.smartItems.filter((k) => k !== "smart:recent");
    if (!this.settings.tagPillsDefaulted) { this.settings.tagPillsDefaulted = true; this.settings.showNoteTags = false; } // tags start hidden
    if (!this.settings.taskSource) {
      const has = (id) => this.pluginOn(id);
      this.settings.taskSource = this.settings.useTaskNotes === false ? "checkbox"
        : has("tasknotes") ? "tasknotes" : has("obsidian-tasks-plugin") ? "tasks" : "checkbox";
    }
    if (!this.settings.recentRowShown) {
      this.settings.recentRowShown = true;
      const items = this.settings.smartItems;
      if (Array.isArray(items)) this.settings.smartItems = items.filter((k) => k !== "smart:recent"); // Recents is a section now
      if (!(this.settings.recentFiles || []).length) this.settings.recentFiles = (this.app.workspace.getLastOpenFiles?.() || []).slice(0, 60);
    }
    if (!this.settings.tasksRowShown) {
      this.settings.tasksRowShown = true;
      if (Array.isArray(this.settings.smartItems) && !this.settings.smartItems.includes("smart:tasks")) this.settings.smartItems.push("smart:tasks");
      this.saveData(this.settings);
    }
    this.addCommand({ id: "open-tasks", name: "Open tasks", callback: () => this.openTasks() });
    this.addCommand({ id: "whats-new", name: "Show what's new and the guide", callback: () => new WhatsNewModal(this, "new").open() });
    // ```typefold-home``` in any note draws the Home dashboard there (e.g. a Home.md)
    this.homeEmbeds = new Set();
    this.registerMarkdownCodeBlockProcessor("typefold-home", (src, el, ctx) => ctx.addChild(new HomeEmbed(el, this)));
    this.addRibbonIcon("house", "Home", () => this.openHome()).addClass("ot-ribbon");
    this.addCommand({ id: "open-home", name: "Open home dashboard", callback: () => this.openHome() });
    this.addCommand({ id: "quick-open", name: "Search and open a page…", callback: () => new QuickOpenModal(this, null).open() });
    this.addCommand({ id: "reveal-file", name: "Reveal current file in navigator", callback: () => this.revealFile(this.app.workspace.getActiveFile()) });
    this.addCommand({ id: "toggle-default-explorer", name: "Toggle: use as default file explorer", callback: async () => {
      this.settings.replaceExplorer = !this.settings.replaceExplorer;
      await this.saveSettings(false);
      new Notice(this.settings.replaceExplorer ? "Typefold is now your file explorer." : "Core file explorer restored.");
    } });
    this.addRibbonIcon("shapes", "Typefold", () => this.activateView()).addClass("ot-ribbon");
    this.addCommand({ id: "open-sidebar", name: "Open object types navigator", callback: () => this.activateView() });
    this.addCommand({ id: "new-object", name: "Create new object…", callback: () => this.newObjectFlow() });
    this.addCommand({ id: "new-type", name: "Create new object type…", callback: () => new NewTypeModal(this).open() });
    this.addCommand({ id: "edit-type", name: "Edit object type…", callback: () => new TypePickerModal(this, (key) => new TypeConfigModal(this, key).open()).open() });
    this.addCommand({ id: "toggle-properties", name: "Toggle properties in object notes", callback: () => this.toggleProps() });
    this.addCommand({
      id: "make-folder-note",
      name: "Make folder note for current note",
      checkCallback: (checking) => {
        const f = this.app.workspace.getActiveFile();
        if (!this.canMakeFolderNoteForFile(f)) return false;
        if (!checking) this.makeFolderNoteForFile(f);
        return true;
      },
    });
    this.addSettingTab(new TypefoldSettingTab(this.app, this));

    this.requestRebuild = debounce(() => this.rebuild(), 300, true);
    this.requestDecorate = debounce(() => this.decorateAll(), 150, true);
    this._dirtyFiles = new Set();
    const soft = debounce(() => this.softRefresh(), 900, true);
    this.registerEvent(this.app.metadataCache.on("changed", (file) => {
      if (file) this._dirtyFiles.add(file);
      soft();
    }));
    // TaskNotes updates its cache right after the metadata cache; give it a moment
    const tasksSoft = debounce(() => this.refreshTasks(), 500, true);
    this.registerEvent(this.app.metadataCache.on("changed", () => {
      if (this.app.workspace.getLeavesOfType(TASKS_VIEW).length || this.app.workspace.getLeavesOfType(VIEW_TYPE).some((l) => ["smart:tasks", "smart:calendar"].includes(l.view?.selected))) tasksSoft();
    }));
    this.registerEvent(this.app.vault.on("delete", () => tasksSoft()));
    let firstResolve = true;
    this.registerEvent(this.app.metadataCache.on("resolved", () => {
      if (!firstResolve) return;
      firstResolve = false;
      this.requestRebuild();
      this.repairFolderBase().catch((e) => console.warn("Typefold: Folder.base", e));
      this.maybeShowWhatsNew();
    }));
    this.registerEvent(this.app.vault.on("create", () => this.requestRebuild()));
    this.registerEvent(this.app.vault.on("delete", (f) => {
      let dirty = false;
      for (const k of ["defaultBanners", "tabAliasNotes", "bannerStyles", "parentIcons", "noteColors", "folderBoxOpenMap", "folderBoxViewMap", "folderBoxPreviewMap", "folderBoxBoardGroup"]) if (this.settings[k] && f.path in this.settings[k]) { delete this.settings[k][f.path]; dirty = true; }
      if (dirty) this.saveData(this.settings);
      this.requestRebuild();
    }));
    // Home redraws only while it's on screen; a hidden Home is marked and redrawn when shown again
    const refreshHome = debounce(() => this.app.workspace.getLeavesOfType(HOME_VIEW).forEach((l) => {
      if (l.view?.containerEl?.isShown?.() === false) { if (l.view) l.view._stale = true; return; }
      l.view?.render?.();
    }), 1500, true);
    this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
      const vt = leaf?.view?.getViewType?.();
      if (leaf?.view?._stale && (vt === HOME_VIEW || vt === TAG_VIEW || vt === COLLECTION_VIEW)) { leaf.view._stale = false; leaf.view.render(); }
    }));
    this.registerEvent(this.app.vault.on("modify", () => refreshHome()));
    this.registerEvent(this.app.vault.on("rename", (f, old) => { this.renamePinned(old, f.path); this.requestRebuild(); }));
    this.registerEvent(this.app.workspace.on("file-open", (file) => {
      // draw the opened note's header right away; only schedule a sweep if no active MarkdownView matched
      const v = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (v && v.file === file) this.decorate(v);
      else this.requestDecorate();
      this.refreshViews(true); this.autoReveal(file); this.noteRecent(file);
    }));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.requestDecorate()));
    // light / dark banners follow the theme
    this.registerEvent(this.app.workspace.on("css-change", () => {
      const dark = document.body.classList.contains("theme-dark");
      if (dark !== this._wasDark) { this._wasDark = dark; this.rethemeBanners(); }
      this.applyNoteWidths(); // the new theme may or may not bring its own block widths
    }));
    const resetTwins = (f) => { if (f && IMG_EXT.includes(String(f.extension || "").toLowerCase())) { this._twins = null; IMG_SRC_CACHE.clear(); } };
    this.registerEvent(this.app.vault.on("create", resetTwins));
    this.registerEvent(this.app.vault.on("delete", resetTwins));
    this.registerEvent(this.app.vault.on("rename", resetTwins));
    // hide Obsidian's vault bar while the navigator is the visible left-sidebar tab (our footer replaces it)
    const navShown = () => {
      const ws = this.app.workspace;
      document.body.toggleClass("ot-nav-shown", ws.getLeavesOfType(VIEW_TYPE)
        .some((l) => l.getRoot?.() === ws.leftSplit && l.containerEl?.style.display !== "none"));
    };
    this.registerEvent(this.app.workspace.on("layout-change", navShown));
    this.registerEvent(this.app.workspace.on("active-leaf-change", navShown));
    this.app.workspace.onLayoutReady(navShown);
    this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
      if (leaf?.view instanceof MarkdownView && leaf.view.containerEl.isShown?.() !== false) this.decorate(leaf.view);
    }));
    // the note's ⋯ menu: turn this note into a folder note
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file, source) => {
      if (source !== "more-options" || !this.canMakeFolderNoteForFile(file)) return;
      menu.addItem((i) => {
        i.setTitle("Make folder note for this").setIcon("folder-plus").onClick(() => this.makeFolderNoteForFile(file));
        i.setSection?.("action");
      });
    }));
    // the note's ⋯ menu: note width & font (cssclasses)
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file, source) => {
      if (source !== "more-options" || !file || file.extension !== "md" || this.settings.enableNoteStyle === false) return;
      menu.addItem((i) => {
        i.setTitle("Note style").setIcon("sliders-horizontal");
        i.setSection?.("view");
        const sub = i.setSubmenu?.();
        const target = sub || menu;
        const fOpts = this.noteFontOpts(), wOpts = this.noteWidthOpts();
        const curFont = this.activeStyleOption(file, fOpts), curWidth = this.activeStyleOption(file, wOpts);
        for (const o of fOpts) {
          target.addItem((s2) => s2.setTitle(sub ? `Font: ${o.label}` : `Note font: ${o.label}`).setChecked(curFont === o)
            .onClick(() => this.setNoteStyleClass(file, fOpts.map((x) => ({ cls: this.fontOptClass(x) })), this.fontOptClass(o))));
        }
        if (sub) sub.addSeparator();
        for (const o of wOpts) {
          target.addItem((s2) => s2.setTitle(sub ? `Width: ${o.label}` : `Note width: ${o.label}`).setChecked(curWidth === o)
            .onClick(() => this.setNoteStyleClass(file, wOpts, o.cls)));
        }
      });
    }));
    // the note's ⋯ menu: choose which properties show under the title (opens its type's settings there)
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file, source) => {
      if (source !== "more-options" || !file || file.extension !== "md") return;
      const tk = this.typeOfFile(file);
      if (!tk) return;
      menu.addItem((i) => {
        i.setTitle("Properties under the title…").setIcon("list").onClick(() =>
          new TypeConfigModal(this, tk, () => this.decorateAll(), { tab: "props", focus: "propDisplay" }).open());
        i.setSection?.("view");
      });
    }));
    // the note's ⋯ menu: show / hide its alias in the tab, for this note only
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file, source) => {
      if (source !== "more-options" || !file || file.extension !== "md") return;
      const mode = this.tabAliasMode();
      if (mode === "off" || !this.aliasOf(file)) return;
      const shown = this.showsTabAlias(file);
      menu.addItem((i) => {
        i.setTitle(shown ? "Hide alias in tab" : "Show alias in tab").setIcon(shown ? "eye-off" : "eye").onClick(async () => {
          this.settings.tabAliasNotes ||= {};
          const want = !shown;
          // store only what differs from the setting
          if ((mode === "all" && want) || (mode === "picked" && !want)) delete this.settings.tabAliasNotes[file.path];
          else this.settings.tabAliasNotes[file.path] = want;
          await this.saveData(this.settings);
          this.updateTabAliases();
        });
        i.setSection?.("view");
      });
    }));
    // tab titles: show a note's first alias next to its name
    const tabAliases = debounce(() => this.updateTabAliases(), 200, true);
    this.registerEvent(this.app.workspace.on("layout-change", tabAliases));
    this.registerEvent(this.app.workspace.on("file-open", tabAliases));
    this.registerEvent(this.app.metadataCache.on("changed", tabAliases));
    this.registerEvent(this.app.vault.on("rename", tabAliases));
    this.app.workspace.onLayoutReady(() => this.updateTabAliases());
    this.register(() => this.app.workspace.iterateAllLeaves((l) => { if (l.tabHeaderInnerTitleEl) delete l.tabHeaderInnerTitleEl.dataset.otAlias; }));
    // leaving Home for another tab closes the Home tab (it's one click away in the sidebar)
    this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
      const prev = this._lastMainLeaf;
      const inMain = leaf && leaf.getRoot?.() === this.app.workspace.rootSplit;
      if (!inMain) return; // sidebars, popovers: not leaving
      this._lastMainLeaf = leaf;
      if (!this.settings.closeHomeOnLeave || !prev || prev === leaf) return;
      if (prev.view?.getViewType?.() !== HOME_VIEW) return;
      if (prev.getRoot?.() !== this.app.workspace.rootSplit) return; // already moved or closed
      window.setTimeout(() => { if (prev.view?.getViewType?.() === HOME_VIEW && this.app.workspace.activeLeaf !== prev) prev.detach(); }, 0);
    }));
    // the sidebar's highlight follows the main area (Home, the tasks view, a type page) as you switch tabs
    this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
      if (leaf && leaf.view?.getViewType?.() === VIEW_TYPE) return; // clicking the sidebar itself
      for (const l of this.app.workspace.getLeavesOfType(VIEW_TYPE)) { if (l.view) l.view._preferSelected = false; l.view?.markActive?.(); }
    }));
    // default-explorer mode: if something shows the core File explorer, show this panel instead
    this.registerEvent(this.app.workspace.on("layout-change", () => {
      if (!this.settings.replaceExplorer) return;
      const fe = this.app.workspace.getLeavesOfType("file-explorer")[0];
      const ours = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
      if (fe && ours && fe.view?.containerEl?.isShown?.() && fe.parent === ours.parent) this.app.workspace.revealLeaf(ours);
    }));

    this.registerEditorExtension(this.linkIconExtension());
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (!(file instanceof TFolder) || file.path === "/") return;
      const owner = Object.keys(this.settings.types).find((k) => this.typeFolders(k).includes(file.path));
      menu.addItem((i) => i.setTitle(owner ? `Object type: ${this.labelFor(owner)}` : "Register as object type…")
        .setIcon("shapes").onClick(() => owner
          ? this.activateView().then(() => this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view?.select(owner))
          : new NewTypeModal(this, { folder: file.path, label: file.name }).open()));
    }));
    this.registerMarkdownPostProcessor((el, ctx) => {
      if (this.settings.linkIcons) this.addLinkIconsToDom(el, ctx.sourcePath);
      if (el.querySelector?.(".inline-title")) this.requestDecorate();
      if (this.settings.pdfExportHeader !== "off" && ctx?.sourcePath) {
        const pr = el.closest?.(".print") || ctx?.containerEl?.closest?.(".print");
        if (pr) this.decoratePrint(pr, ctx.sourcePath);
        else {
          const bodyPrint = document.body.querySelector(":scope > .print");
          if (bodyPrint) {
            queueMicrotask(() => {
              const pr2 = el.closest?.(".print") || ctx?.containerEl?.closest?.(".print") || (bodyPrint.isConnected ? bodyPrint : null);
              if (pr2) this.decoratePrint(pr2, ctx.sourcePath);
            });
          }
        }
      }
    });

    this.applyBodyClasses();
    if (this.settings.devAutoReload) this.watchOwnFiles();
    this.app.workspace.onLayoutReady(() => {
      this.registerEvent(this.app.vault.on("create", (f) => { if (f instanceof TFolder) this.onFolderCreated(f); }));
      this.setupViewTabs();
      const bmi = this.app.internalPlugins?.getPluginById?.("bookmarks")?.instance;
      if (bmi?.on) this.registerEvent(bmi.on("changed", () => this.refreshViews()));
      this.rebuild();
      this.cleanupLeaves();
      setTimeout(() => this.cleanupLeaves(), 1200);
      setTimeout(() => this.cleanupLeaves(), 4000);
      if (this.settings.replaceExplorer) {
        const ours = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
        // show this panel instead of the file explorer (without opening a collapsed sidebar)
        if (ours && !this.app.workspace.leftSplit?.collapsed) this.app.workspace.revealLeaf(ours);
      }
      // tabs restored before this plugin loaded show their raw view id until loaded
      this.app.workspace.iterateAllLeaves((l) => {
        if (l.getViewState?.().type !== HOME_VIEW) return;
        if (l.view instanceof HomeView) return;
        if (l.isDeferred) l.loadIfDeferred?.();
        else if (l.rebuildView) l.rebuildView(); // re-attach a Home tab left over from a previous load
        else l.setViewState(l.getViewState());
      });
      if (this.settings.openHomeOnStartup && !this._startedOnce) {
        this._startedOnce = true;
        const existing = this.homeLeaf();
        if (existing) this.app.workspace.setActiveLeaf(existing, { focus: true });
        else {
          const root = this.app.workspace.getMostRecentLeaf?.(this.app.workspace.rootSplit);
          this.openHome(!(root && root.view?.getViewType?.() === "empty"));
        }
      }
      // every empty leaf that exists now isn't "new"; only tabs opened from here on get the search panel
      this._seenLeaves = new WeakSet();
      this.app.workspace.iterateAllLeaves((l) => this._seenLeaves.add(l));
      this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => this.onLeafActive(leaf)));
      this.hookNewTabCommand();
      if (!this.settings.welcomed) {
        this.settings.welcomed = true;
        this.saveData(this.settings);
        const missing = COMPANIONS.slice(0, 3).filter((c) => !this.pluginOn(c.id)).map((c) => c.name);
        new Notice(`Typefold is ready — right-click a folder in the file explorer → “Register as object type…”.${missing.length ? `\nWorks even better with: ${missing.join(", ")} (see settings).` : ""}`, 12000);
      }
    });
  }

  /** reload this plugin automatically when its main.js or styles.css changes on disk */
  watchOwnFiles() {
    if (this._watchingFiles) return;
    this._watchingFiles = true;
    const files = ["main.js", "styles.css"].map((f) => `${this.manifest.dir}/${f}`);
    const stamp = async () => (await Promise.all(files.map((f) => this.app.vault.adapter.stat(f)))).map((s) => s?.mtime || 0).join(",");
    stamp().then((initial) => {
      this.registerInterval(window.setInterval(async () => {
        const plugins = this.app.plugins, id = this.manifest.id;
        if (plugins.plugins[id] !== this || !this._loaded || !this.settings.devAutoReload) return; // a replaced copy must not keep reloading the live one
        if ((await stamp()) === initial) return;
        if (this._reloading) return;
        this._reloading = true;
        await plugins.disablePlugin(id);
        await plugins.enablePlugin(id);
      }, 2500));
    });
  }

  onunload() {
    if (this._saveDefPending) { this._saveDefPending = false; this.saveData(this.settings); }
    document.getElementById("ot-note-fonts")?.remove();
    document.getElementById("ot-note-widths")?.remove();
    this.closeTypePopover?.();
    this.closeNoteStylePopover?.();
    this.closePropChipPopover?.();
    this._excerptIO?.disconnect();
    this._excerptIO = null;
    for (const ro of this._coverROs || []) { try { ro.disconnect(); } catch (e) {} }
    for (const mo of this._modeMOs || []) { try { mo.disconnect(); } catch (e) {} }
    document.querySelectorAll(".ot-header-crumbs").forEach((el) => el.remove());
    document.querySelectorAll(".ot-crumbs-in-header").forEach((el) => el.removeClass("ot-crumbs-in-header"));
    for (const m of [...OPEN_MODALS]) { try { m.close(); } catch (e) {} }
    OPEN_MODALS.clear();
    document.body.removeClass(
      "ot-theme", "ot-hide-props", "ot-replace-explorer", "ot-nav-shown",
      "ot-no-chips", "ot-no-page-icons", "ot-no-ribbon", "ot-no-navfoot", "ot-no-navtop",
      "ot-hide-iz-typepages", "ot-tab-aliases", "ot-crumbs-header",
      "ot-pdf-off", "ot-pdf-banner", "ot-pdf-all",
      "ot-home-no-greeting", "ot-home-no-types", "ot-home-no-pinned", "ot-home-no-recent",
      "ot-no-home-banner-dim"
    );
    if (this.settings) { this.settings.replaceExplorer = false; this.applyExplorerMode(); }
    document.querySelectorAll(".ot-note-header, .ot-related").forEach((el) => el.remove());
    document.querySelectorAll(".workspace-leaf-content").forEach((el) => {
      el.removeClass(
        "ot-object-note", "ot-folder-note", "ot-type-page",
        "ot-cover-full", "ot-cover-inset", "ot-cover-top", "ot-has-banner",
        "ot-show-props", "ot-tf-props", "ot-hide-iz-icon", "ot-iz-colored",
        "ot-icon-inline", "ot-scrolled"
      );
      el.style.removeProperty("--ot-title-icon-color");
    });
  }

  async onExternalSettingsChange() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.settings.types ||= {};
    this.settings.pinned ||= [];
    if (!Array.isArray(this.settings.enabledPalettePresets)) this.settings.enabledPalettePresets = [];
    if (!Array.isArray(this.settings.customPalettes)) this.settings.customPalettes = [];
    if (this.settings.palette && THEME_PALETTE_PRESETS[this.settings.palette] && !this.settings.enabledPalettePresets.includes(this.settings.palette)) {
      this.settings.enabledPalettePresets.push(this.settings.palette);
    }
    this.applyBodyClasses();
    this.rebuild();
    this.syncViewTabs?.();
  }

  migrateToFolderTypes() {
    const st = this.settings;
    if (st.folderTypesV >= 1) return;
    for (const [key, seed] of Object.entries(FOLDER_TYPE_SEED)) {
      const c = (st.types[key] ||= {});
      c.label ||= seed.label;
      c.folders = [...new Set([...(c.folders || []), ...(c.folder ? [c.folder] : []), ...seed.folders])];
      c.registered = true;
      delete c.folder;
    }
    for (const c of Object.values(st.types)) {
      if (c.folder) { c.folders = [...new Set([...(c.folders || []), c.folder])]; delete c.folder; }
    }
    st.folderTypesV = 1;
    this.saveData(st);
  }

  migrateV2() {
    const st = this.settings;
    if (st.folderTypesV >= 2) return;
    const t = st.types.tags;
    if (t && (t.folders || []).length === 1 && normalizePath(t.folders[0]) === "Tags") {
      delete st.types.tags;
      st.typeOrder = (st.typeOrder || []).filter((k) => k !== "tags");
    }
    st.folderTypesV = 2;
    this.saveData(st);
  }

  /** folders a type is defined by (cached) */
  typeFolders(key) {
    const m = (this._typeFoldersCache ||= new Map());
    if (m.has(key)) return m.get(key);
    const res = (this.settings.types[key]?.folders || []).map((f) => normalizePath(f));
    m.set(key, res);
    return res;
  }

  saveSettingsDeferred() {
    this._saveDefPending = true;
    (this._saveDef ||= debounce(() => { this._saveDefPending = false; this.saveData(this.settings); }, 8000, true))();
  }
  async saveSettings(rebuild = true) {
    this.bumpDeco();
    this._folderStyles = null;
    this._nearestFolderIcon = null;
    this._typeFoldersCache = null;
    this._typeRootCache = null;
    await this.saveData(this.settings);
    if (this.settings.devAutoReload) this.watchOwnFiles(); // works as soon as it's switched on
    this.applyBodyClasses();
    if (rebuild) this.rebuild();
  }

  /** exactly one navigator panel: keep the live one, re-attach or drop leftovers from earlier loads */
  cleanupLeaves() {
    // tabs saved under the old plugin id: turn them into this plugin's views
    this.app.workspace.iterateAllLeaves((l) => {
      const st = l.getViewState?.();
      if (st && LEGACY_VIEWS[st.type]) l.setViewState({ ...st, type: LEGACY_VIEWS[st.type] });
    });
    const ours = [];
    const mainOnlyTypes = new Set([HOME_VIEW, TASKS_VIEW, TAG_VIEW, COLLECTION_VIEW]);
    const strayMain = [];
    this.app.workspace.iterateAllLeaves((l) => {
      const vt = l.getViewState?.().type;
      if (vt === VIEW_TYPE) ours.push(l);
      else if (mainOnlyTypes.has(vt) && l.getRoot?.() !== this.app.workspace.rootSplit) strayMain.push(l);
    });
    strayMain.forEach((l) => { try { l.detach(); } catch (e) {} });
    ours.sort((a, b) => (b.view instanceof TypefoldView) - (a.view instanceof TypefoldView));
    ours.slice(1).forEach((l) => l.detach());
    const keep = ours[0];
    if (keep && !(keep.view instanceof TypefoldView)) keep.setViewState(keep.getViewState());
    if (!keep) this.activateView(false);
    else if (this.settings.replaceExplorer && !this.app.workspace.leftSplit?.collapsed && keep.view instanceof TypefoldView && !this._revealedOnce) {
      this._revealedOnce = true;
      this.app.workspace.revealLeaf(keep);
    }
  }

  /* ── view tabs for Bases (standalone .base files and bases embedded in notes) ── */
  setupViewTabs() {
    this._tabControllers = new Set();
    this._ctrlFile = new WeakMap();
    const reg = this.app.embedRegistry;
    const orig = reg?.embedByExtension?.base;
    if (orig && !orig.__otWrapped) {
      const plugin = this;
      const wrapped = function (...args) {
        const comp = orig.apply(this, args);
        if (comp?.controller) {
          plugin._tabControllers.add(comp.controller);
          if (comp.file?.path) plugin._ctrlFile.set(comp.controller, comp.file.path);
          setTimeout(() => plugin.syncViewTabs(), 60);
        }
        return comp;
      };
      wrapped.__otWrapped = true;
      reg.embedByExtension.base = wrapped;
      this.register(() => { if (reg.embedByExtension.base === wrapped) reg.embedByExtension.base = orig; });
    }
    const sync = debounce(() => this.syncViewTabs(), 80, true);
    this.registerEvent(this.app.workspace.on("layout-change", sync));
    this.registerEvent(this.app.workspace.on("active-leaf-change", sync));
    this.registerEvent(this.app.workspace.on("file-open", sync));
    this.registerEvent(this.app.vault.on("modify", (f) => { if (f.extension === "base") setTimeout(sync, 150); }));
    this.register(() => {
      document.querySelectorAll(".ot-view-tabs").forEach((e) => e.remove());
      document.querySelectorAll(".ot-has-view-tabs").forEach((e) => e.removeClass("ot-has-view-tabs"));
    });
    // embeds already on screen were created before the hook: redraw visible notes that contain a base once
    for (const l of this.app.workspace.getLeavesOfType("markdown")) {
      if (l.view?.containerEl?.isShown?.() && l.view.contentEl.querySelector(".bases-embed")) l.rebuildView?.();
    }
    // tabs are built in now: switch off the separate View Tabs plugin so there's one tab bar
    const other = "view-tabs-for-bases";
    if (this.settings.viewTabs && this.pluginOn(other)) {
      this.app.plugins.disablePluginAndSave(other).then(() => new Notice("View tabs are now built into Typefold — turned off “View Tabs for Bases”."));
    }
    sync();
  }

  syncViewTabs() {
    if (!this.settings.viewTabs) { document.querySelectorAll(".ot-view-tabs").forEach((e) => e.remove()); return; }
    const ctrls = new Set();
    for (const l of this.app.workspace.getLeavesOfType("bases")) if (l.view?.controller) {
      ctrls.add(l.view.controller);
      if (l.view.file?.path) this._ctrlFile.set(l.view.controller, l.view.file.path);
    }
    for (const c of this._tabControllers || []) {
      if (c.viewHeaderEl?.isConnected) ctrls.add(c); else this._tabControllers.delete(c);
    }
    for (const c of ctrls) this.renderViewTabs(c);
  }

  renderViewTabs(c) {
    let names = [];
    try { names = c.getQueryViewNames?.() || []; } catch (e) {}
    const toolbar = c.viewHeaderEl?.querySelector(".bases-toolbar");
    if (!toolbar) return;
    let bar = toolbar.querySelector(":scope > .ot-view-tabs");
    toolbar.toggleClass("ot-has-view-tabs", names.length >= 2);
    if (names.length < 2) { bar?.remove(); return; }
    if (!bar) {
      bar = createDiv("ot-view-tabs");
      bar.setAttr("role", "tablist");
      const count = toolbar.querySelector(".bases-toolbar-result-count");
      if (count) count.after(bar); else toolbar.prepend(bar); // right after "N results"
      if (!c.__otTabsHooked && c.events?.on) {
        c.__otTabsHooked = true;
        c.events.on("view-changed", () => this.renderViewTabs(c));
      }
    }
    const basePath = this._ctrlFile?.get(c) || "";
    const styles = this.settings.tabStyles?.[basePath] || {};
    const sig = names.join("\u0000") + "|" + c.viewName + "|" + JSON.stringify(styles);
    if (bar.dataset.sig === sig) return;
    bar.dataset.sig = sig;
    bar.empty();
    const views = c.query?.views || [];
    for (const name of names) {
      const tab = bar.createDiv("ot-view-tab" + (name === c.viewName ? " is-active" : ""));
      tab.setAttr("role", "tab"); tab.setAttr("aria-selected", String(name === c.viewName)); tab.setAttr("tabindex", "0");
      tab.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); tab.click(); } };
      const v = views.find((x) => x.name === name);
      let icon = null;
      try { icon = c.plugin?.getRegistration?.(v?.type)?.icon; } catch (e) {}
      const st = styles[name] || {};
      if (st.icon) icon = st.icon;
      if (st.color && st.color !== NO_COLOR) { tab.addClass("has-color"); tab.style.setProperty("--tab-color", st.color); }
      if (icon) setIcon(tab.createSpan("ot-view-tab-icon"), icon.replace(/^lucide-/, ""));
      tab.createSpan({ text: name });
      tab.onclick = () => { try { c.selectView(name); } catch (e) {} this.renderViewTabs(c); };
      tab.oncontextmenu = (evt) => {
        evt.preventDefault();
        if (!basePath) return;
        const m = new Menu();
        m.addItem((i) => i.setTitle("Icon & color…").setIcon("palette").onClick(() => new IconColorModal(this, {
          title: `Tab “${name}”`, icon: st.icon || (icon || "table").replace(/^lucide-/, ""), color: st.color || NO_COLOR,
          onSave: (ic, col) => this.setTabStyle(basePath, name, { icon: ic, color: col }),
          onRemove: (st.icon || st.color) ? () => this.setTabStyle(basePath, name, null) : null,
        }).open()));
        if (st.icon || st.color) m.addItem((i) => i.setTitle("Reset tab style").setIcon("rotate-ccw").onClick(() => this.setTabStyle(basePath, name, null)));
        m.showAtMouseEvent(evt);
      };
    }
  }

  async setTabStyle(basePath, viewName, style) {
    const all = (this.settings.tabStyles ||= {});
    const per = (all[basePath] ||= {});
    if (style) per[viewName] = style; else delete per[viewName];
    if (!Object.keys(per).length) delete all[basePath];
    await this.saveSettings(false);
    this.syncViewTabs();
  }

  onLeafActive(leaf) {
    if (!this.settings.newTabSearch || !leaf || this._qoOpen) return;
    if (leaf.view?.getViewType?.() !== "empty" || leaf.getRoot?.() !== this.app.workspace.rootSplit) return;
    new QuickOpenModal(this, leaf).open();
  }

  /** ⌘T / "New tab": open the tab and the search panel in one step */
  hookNewTabCommand() {
    const cmd = this.app.commands?.commands?.["workspace:new-tab"];
    if (!cmd || cmd.__otHooked) return;
    const orig = { callback: cmd.callback, checkCallback: cmd.checkCallback };
    cmd.__otHooked = true;
    cmd.checkCallback = undefined;
    cmd.callback = () => {
      if (!this.settings.newTabSearch) {
        if (orig.callback) return orig.callback();
        return orig.checkCallback?.(false);
      }
      const ws = this.app.workspace;
      const cur = ws.getMostRecentLeaf?.(ws.rootSplit);
      const leaf = cur && cur.view?.getViewType?.() === "empty" ? cur : ws.getLeaf("tab");
      this._qoOpen = true; // keep the leaf-change listener from opening a second panel
      ws.setActiveLeaf(leaf, { focus: false });
      new QuickOpenModal(this, leaf).open();
    };
    this.register(() => { cmd.callback = orig.callback; cmd.checkCallback = orig.checkCallback; delete cmd.__otHooked; });
  }

  isTemplate(f) {
    if (!this._tplFolders) {
      const a = this.app.internalPlugins?.getPluginById?.("templates")?.instance?.options?.folder;
      const b = this.app.plugins?.plugins?.["templater-obsidian"]?.settings?.templates_folder;
      this._tplFolders = [a, b].filter(Boolean).map((x) => normalizePath(x) + "/");
    }
    return this._tplFolders.some((t) => f.path.startsWith(t));
  }

  /** Always return a leaf in the main editor area (rootSplit), never inside a sidebar */
  getMainLeaf(newTab = false) {
    const ws = this.app.workspace;
    const inRoot = (l) => !!l && l.getRoot?.() === ws.rootSplit;
    if (!newTab) {
      const recent = ws.getMostRecentLeaf?.(ws.rootSplit);
      if (inRoot(recent) && !recent.pinned) return recent;
      let firstRoot = null;
      ws.iterateRootLeaves?.((l) => { if (!firstRoot && !l.pinned) firstRoot = l; });
      if (firstRoot) return firstRoot;
    }
    if (typeof ws.createLeafInParent === "function" && ws.rootSplit) {
      const recent = ws.getMostRecentLeaf?.(ws.rootSplit);
      const parent = inRoot(recent) && recent.parent ? recent.parent : ws.rootSplit;
      if (parent && parent !== ws.rootSplit) {
        const created = ws.createLeafInParent(parent, (parent.children?.length || 0));
        if (inRoot(created)) return created;
      }
    }
    const tab = ws.getLeaf("tab");
    if (inRoot(tab)) return tab;
    if (typeof ws.createLeafInParent === "function" && ws.rootSplit) {
      const created = ws.createLeafInParent(ws.rootSplit, 0);
      if (inRoot(created)) return created;
    }
    return ws.getLeaf(true);
  }
  collapseMobileDrawer() {
    if (Platform.isPhone || (Platform.isMobile && window.innerWidth < 768)) {
      this.app.workspace.leftSplit?.collapse?.();
      this.app.workspace.rightSplit?.collapse?.();
    }
  }
  /** open a note from the panel / Home; on a phone, close the sidebar drawer so the note is visible */
  openFromPanel(file, evt) {
    if (file?.path) this._openedFromPanel = { path: file.path, at: Date.now() };
    const p = this.getMainLeaf(evt ? Keymap.isModEvent(evt) : false).openFile(file);
    this.collapseMobileDrawer();
    return p;
  }

  /* ── note icons ── */
  usesParentIcon(file) { return !!(file && this.settings.parentIcons?.[file.path]); }
  /** icons a note can borrow, nearest first: parent folders with an icon, then its object types */
  iconSources(file) {
    const out = [];
    if (!file) return out;
    const typeKey = this.typeOfFile(file);
    const fallbackColor = typeKey ? this.colorFor(typeKey) : NO_COLOR;
    const seenFolder = new Set();
    for (let fo = file.parent; fo && fo.path && fo.path !== "/"; fo = fo.parent) {
      const fi = this.crumbIconInfo(fo.path, null, null);
      if (!fi) continue;
      seenFolder.add(fo.path);
      const info = fi.iconize
        ? { iconize: fi.iconize, color: fi.iconize.color || fallbackColor }
        : { icon: fi.icon, color: fi.color || fallbackColor };
      out.push({ id: "folder:" + fo.path, label: fo.name, kind: "Parent folder", info });
    }
    for (const tk of this.typesOfFile(file)) {
      const tc = this.settings.types[tk];
      const tColor = this.colorFor(tk);
      const tFolders = this.typeFolders(tk);
      const tIz = !tc?.icon && tFolders.length === 1 ? this.iconizeInfo(tFolders[0]) : null;
      const info = tIz?.name
        ? { iconize: tIz, color: tIz.color || tColor }
        : { icon: this.iconFor(tk), color: tColor };
      out.push({ id: "type:" + tk, label: this.labelFor(tk), kind: "Object type", info });
    }
    return out;
  }
  parentIconSource(file) {
    const want = file && this.settings.parentIcons?.[file.path];
    if (!want) return null;
    const all = this.iconSources(file);
    return all.find((x) => x.id === want) || all[0] || null;
  }
  resolvedParentIcon(file) {
    return this.parentIconSource(file)?.info || null;
  }
  async setParentIcon(file, sourceId) {
    if (!file) return;
    this.settings.parentIcons ||= {};
    if (sourceId) {
      if (this.iconizePlugin()) await this.writeIconize(file.path, null);
      if (this.settings.noteIcons?.[file.path]) delete this.settings.noteIcons[file.path];
      this.settings.parentIcons[file.path] = sourceId;
    } else {
      delete this.settings.parentIcons[file.path];
    }
    await this.saveSettings(false);
    this.afterIconChange(file);
  }
  noteIcon(file) {
    const own = this.settings.noteIcons?.[file.path];
    if (own && isImageIcon(own.icon)) return { own };
    const iz = this.iconizeInfo(file.path);
    if (iz) return { iconize: iz };
    if (own) return { own };
    const pSrc = this.parentIconSource(file);
    return pSrc ? { parent: pSrc } : null;
  }
  async setNoteIcon(file, icon, color) {
    let clearedParent = false;
    if (this.settings.parentIcons?.[file.path]) { delete this.settings.parentIcons[file.path]; clearedParent = true; }
    if (this.settings.noteColors?.[file.path]) delete this.settings.noteColors[file.path];
    if (icon && isImageIcon(icon)) {
      if (this.iconizePlugin()) await this.writeIconize(file.path, null);
      this.settings.noteIcons ||= {};
      this.settings.noteIcons[file.path] = { icon, color: color || NO_COLOR };
      await this.saveSettings(false);
    } else if (!icon) {
      if (this.iconizePlugin()) await this.writeIconize(file.path, null);
      if (this.settings.noteIcons?.[file.path]) { delete this.settings.noteIcons[file.path]; await this.saveSettings(false); }
      else if (clearedParent) await this.saveSettings(false);
    } else if (this.iconizePlugin()) {
      await this.writeIconize(file.path, icon, color);
      if (this.settings.noteIcons?.[file.path]) { delete this.settings.noteIcons[file.path]; await this.saveSettings(false); }
      else if (clearedParent) await this.saveSettings(false);
    } else {
      this.settings.noteIcons ||= {};
      this.settings.noteIcons[file.path] = { icon, color };
      await this.saveSettings(false);
    }
    await this.syncNoteColorToPP(file, icon && color && color !== NO_COLOR ? color : null);
    this.afterIconChange(file);
  }
  pageIconPos() {
    const v = this.settings.pageIconPosition;
    if (v === "above" || v === "inline" || v === "none") return v;
    return this.settings.showPageIcons === false ? "none" : "above";
  }
  afterIconChange(file) {
    this.bumpDeco();
    SVG_CACHE.clear();
    this._linkInfo = new Map();
    this._folderStyles = null;
    this._nearestFolderIcon = null;
    this.refreshViews();
    this.decorateAll();
    this.app.workspace.updateOptions(); // refresh CM link icons
  }

  /* ── Iconize integration ── */
  iconizePlugin() {
    if (this.settings.iconize === "ignore") return null;
    const pl = this.app.plugins?.plugins?.["obsidian-icon-folder"];
    return pl?.data && pl.api ? pl : null;
  }
  /** the Iconize custom rule that gives this file an icon above its title (null if none, or set by hand) */
  iconizeRuleFor(file) {
    const pl = this.app.plugins?.plugins?.["obsidian-icon-folder"];
    const st = pl?.data?.settings;
    if (!file || !st || !st.iconInTitleEnabled || pl.data[file.path]) return null;
    for (const r of st.rules || []) {
      if (!r?.rule || (r.for && r.for !== "everything" && r.for !== "files")) continue;
      let hit = false;
      try { hit = new RegExp(r.rule).test(file.basename); } catch (e) { hit = file.basename.includes(r.rule); }
      if (hit) return r;
    }
    return null;
  }
  iconizeInfo(path) {
    const pl = this.iconizePlugin();
    const v = pl?.data?.[path];
    if (!v || path === "settings") return null;
    return typeof v === "object" ? { name: v.iconName, color: v.iconColor } : { name: v };
  }
  /** draw an Iconize icon (any pack or emoji) into el; false if it couldn't */
  drawIconize(el, info) {
    const pl = this.iconizePlugin();
    if (!info?.name) return false;
    if (pl) {
      const k = info.name + "|" + (info.color || "");
      const cached = SVG_CACHE.get(k);
      if (cached) { el.innerHTML = cached; el.addClass("ot-iconize"); return true; }
      try {
        el.empty();
        pl.api.setIconForNode(info.name, el, info.color);
        if (el.firstChild || el.textContent) {
          SVG_CACHE.set(k, el.innerHTML);
          el.addClass("ot-iconize");
          return true;
        }
      } catch (e) {}
    }
    const luc = TypefoldPlugin.iconizeToLucide(info.name);
    if (luc) {
      el.empty();
      obsidianSetIcon(el, luc);
      if (el.firstChild) {
        if (info.color && !String(info.color).startsWith("var(")) el.style.color = info.color;
        el.addClass("ot-iconize");
        return true;
      }
    }
    if (/\p{Extended_Pictographic}/u.test(info.name) && !/^[\w-]+$/.test(info.name)) {
      el.empty();
      el.createSpan({ cls: "ot-emoji", text: info.name });
      return true;
    }
    return false;
  }
  static lucideToIconize(id) { return "Li" + id.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(""); }
  static iconizeToLucide(name) {
    if (!name?.startsWith("Li")) return null;
    return name.slice(2).replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Za-z])([0-9])/g, "$1-$2").toLowerCase();
  }
  async writeIconize(path, lucideIcon, color) {
    const pl = this.iconizePlugin();
    if (!pl || !path) return;
    if (isImageIcon(lucideIcon)) lucideIcon = null;
    try {
      if (!lucideIcon) { pl.removeFolderIcon?.(path); delete pl.data[path]; }
      else {
        const isEmoji = /\p{Extended_Pictographic}/u.test(lucideIcon) && !/^[\w-]+$/.test(lucideIcon);
        const name = isEmoji || /^[A-Z]/.test(lucideIcon) ? lucideIcon : TypefoldPlugin.lucideToIconize(lucideIcon);
        const realColor = color && !String(color).startsWith("var(") ? color : null;
        pl.data[path] = realColor ? { iconName: name, iconColor: realColor } : name;
      }
      await pl.saveIconFolderData();
      SVG_CACHE.clear();
    } catch (e) { console.warn("[typefold] Iconize write failed", e); }
  }

  /* ── act as the default file explorer ── */
  applyExplorerMode() {
    const on = !!this.settings.replaceExplorer;
    document.body.toggleClass("ot-replace-explorer", on);
    const cmds = this.app.commands?.commands || {};
    this._origCmds ||= {};
    const patch = (id, fn) => {
      const c = cmds[id];
      if (!c) return;
      if (!this._origCmds[id]) this._origCmds[id] = { callback: c.callback, checkCallback: c.checkCallback };
      if (on) { c.checkCallback = undefined; c.callback = fn; }
      else { c.callback = this._origCmds[id].callback; c.checkCallback = this._origCmds[id].checkCallback; }
    };
    patch("file-explorer:open", () => this.activateView());
    // breadcrumbs in the note title bar, "Reveal in folder", etc. all go through File explorer's revealInFolder
    const fe = this.app.internalPlugins?.getPluginById?.("file-explorer")?.instance;
    if (fe) {
      if (!this._origReveal) this._origReveal = fe.revealInFolder;
      fe.revealInFolder = on ? (af) => this.revealPath(af) : this._origReveal;
    }
    patch("file-explorer:reveal-active-file", () => this.revealFile(this.app.workspace.getActiveFile()));
  }

  /** follow the opened note in the panel (breadcrumbs, links, search, quick switcher…) */
  autoReveal(file) {
    if (!this.settings.autoReveal || !file || this._revealing) return;
    const view = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view;
    if (!(view instanceof TypefoldView)) return;
    // clicking a note directly inside the sidebar shouldn't scroll or re-render the sidebar under the pointer
    if (this._openedFromPanel && this._openedFromPanel.path === file.path && Date.now() - this._openedFromPanel.at < 500) {
      this._openedFromPanel = null;
      return view.markActive();
    }
    const fnFolder = this.folderOfFolderNote(file);
    if (fnFolder) return this.quietReveal(view, fnFolder.path);
    if (view.selected && this.filesFor(view.selected).includes(file)) { // already in the list: just open its folder in the tree
      if (this.expandTo(file.parent?.path)) { this.saveSettingsDeferred(); view.render(); }
      return view.markActive();
    }
    if (file.parent) this.quietReveal(view, file.parent.path, file);
  }

  /** the panel key for a folder inside a registered type (the type itself for its root), or null */
  folderSelectKey(path) {
    let best = null, bestLen = -1;
    for (const k of Object.keys(this.settings.types)) {
      if (k.includes(":") || !this.settings.types[k].registered || this.settings.types[k].hidden) continue;
      for (const f of this.typeFolders(k)) if ((path === f || path.startsWith(f + "/")) && f.length > bestLen) { best = k; bestLen = f.length; }
    }
    if (!best) return null;
    return path === this.typeRoot(best) ? best : this.folderKey(best, path);
  }

  /** “One folder open at a time”: close every open type/folder except this one and the folders above it; returns true if anything changed */
  collapseOthers(typeKey, path) {
    if (!this.settings.oneFolderOpen) return false;
    const ex = this.settings.expanded || {};
    let changed = false;
    for (const k of Object.keys(ex)) {
      if (k.includes(":") && !k.startsWith("fold:")) continue; // tags, archive, … aren't folders
      if (k === typeKey) continue;
      const fk = this.parseFolderKey(k);
      if (fk && fk.type === typeKey && path && (path === fk.path || path.startsWith(fk.path + "/"))) continue;
      delete ex[k];
      changed = true;
    }
    return changed;
  }

  expandTo(path) {
    if (!path) return false;
    let best = null, bestLen = -1;
    for (const k of Object.keys(this.settings.types)) {
      if (k.includes(":") || !this.settings.types[k].registered || this.settings.types[k].hidden) continue;
      for (const f of this.typeFolders(k)) if ((path === f || path.startsWith(f + "/")) && f.length > bestLen) { best = k; bestLen = f.length; }
    }
    if (!best) return false;
    const root = this.typeRoot(best);
    let changed = this.collapseOthers(best, path);
    const open = (k) => { if (!this.settings.expanded[k]) { this.settings.expanded[k] = true; changed = true; } };
    open(best);
    let cur = path;
    while (cur && cur !== root && (!root || cur.startsWith(root))) {
      open(this.folderKey(best, cur));
      if (!cur.includes("/")) break;
      cur = cur.split("/").slice(0, -1).join("/");
    }
    return changed;
  }

  /** select a folder in the panel without opening pages or forcing the sidebar open */
  quietReveal(view, path, file) {
    let best = null, bestLen = -1;
    for (const k of Object.keys(this.settings.types)) {
      if (k.includes(":") || !this.settings.types[k].registered || this.settings.types[k].hidden) continue;
      for (const f of this.typeFolders(k)) if ((path === f || path.startsWith(f + "/")) && f.length > bestLen) { best = k; bestLen = f.length; }
    }
    if (!best) return;
    const root = this.typeRoot(best);
    const key = path === root ? best : this.folderKey(best, path);
    if (view.selected === key) return view.markActive();
    let expChanged = this.collapseOthers(best, path);
    const open = (k) => { if (!this.settings.expanded[k]) { this.settings.expanded[k] = true; expChanged = true; } };
    open(best);
    let cur = path;
    while (cur.includes("/") && cur !== root) {
      cur = cur.split("/").slice(0, -1).join("/");
      if (cur && cur !== root && (!root || cur.startsWith(root))) open(this.folderKey(best, cur));
    }
    if (file && this.expandTo(path)) expChanged = true;
    this._revealing = true;
    view.select(key, { noOpen: true, expChanged });
    this._revealing = false;
    this.saveSettingsDeferred();
    if (file) setTimeout(() => view.contentEl.querySelectorAll(`[data-path="${CSS.escape(file.path)}"]`).forEach((el) => el.scrollIntoView({ block: "nearest" })), 30);
  }

  /** open a folder (or a file's folder) in the navigator */
  async revealPath(af) {
    if (!af) return;
    if (af.extension) return this.revealFile(af);
    const path = af.path;
    // the most specific type whose folders contain this folder
    let best = null, bestLen = -1;
    for (const k of Object.keys(this.settings.types)) {
      if (k.includes(":") || !this.settings.types[k].registered) continue;
      for (const f of this.typeFolders(k)) {
        if ((path === f || path.startsWith(f + "/")) && f.length > bestLen) { best = { k, f }; bestLen = f.length; }
      }
    }
    await this.activateView();
    const view = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view;
    if (!view) return;
    if (!best) return; // folder outside every type: nothing to select
    const { k } = best;
    const root = this.typeRoot(k);
    let key = path === root ? k : this.folderKey(k, path);
    this.collapseOthers(k, path);
    this.settings.expanded[k] = true;
    let cur = path;
    while (cur.includes("/") && cur !== root) {
      cur = cur.split("/").slice(0, -1).join("/");
      if (cur && cur !== root && (!root || cur.startsWith(root))) this.settings.expanded[this.folderKey(k, cur)] = true;
    }
    await this.saveSettings(false);
    view.select(key, { noOpen: true });
  }

  /** select the active file's folder in the navigator and highlight it */
  async revealFile(file) {
    await this.activateView();
    const view = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view;
    if (!view || !file) return;
    const tk = this.typeOfFile(file);
    let key = tk || "smart:inbox";
    if (tk && file.parent && file.parent.path !== this.typeRoot(tk) && file.parent.path !== "/") {
      key = this.folderKey(tk, file.parent.path);
      // open the tree down to that folder
      const root = this.typeRoot(tk);
      let cur = file.parent.path;
      this.collapseOthers(tk, file.parent.path);
      this.settings.expanded[tk] = true;
      while (cur && cur !== root && cur.includes("/")) {
        cur = cur.split("/").slice(0, -1).join("/");
        if (cur && cur !== root) this.settings.expanded[this.folderKey(tk, cur)] = true;
      }
    }
    await this.saveSettings(false);
    view.select(key, { noOpen: true });
    setTimeout(() => view.contentEl.querySelector(`.ot-item[data-path="${CSS.escape(file.path)}"]`)?.scrollIntoView({ block: "center" }), 50);
  }

  applyBodyClasses() {
    this.applyExplorerMode();
    this.applyNoteFonts();
    this.applyNoteWidths();
    const setBodyCls = (cls, on) => { const b = !!on; if (document.body.classList.contains(cls) !== b) document.body.classList.toggle(cls, b); };
    setBodyCls("ot-theme", this.settings.themeTweaks);
    setBodyCls("ot-hide-props", !this.propsVisible);
    const s = this.settings;
    for (const [cls, on] of [["ot-no-chips", !s.showNoteChips], ["ot-no-page-icons", this.pageIconPos() === "none"],
      ["ot-no-ribbon", !s.showRibbon], ["ot-no-navfoot", !s.showNavFooter], ["ot-no-navtop", !s.showNavTop],
      ["ot-hide-iz-typepages", !!s.hideIconizeOnTypePages],
      ["ot-tab-aliases", this.tabAliasMode() !== "off"],
      ["ot-crumbs-header", s.showBreadcrumb !== false && s.breadcrumbPlace !== "title"],
      ["ot-pdf-off", s.pdfExportHeader === "off"],
      ["ot-pdf-banner", s.pdfExportHeader === "banner"],
      ["ot-pdf-all", !s.pdfExportHeader || s.pdfExportHeader === "all"],
      ["ot-home-no-greeting", !s.homeGreeting], ["ot-home-no-types", !s.homeTypes], ["ot-home-no-pinned", !s.homePinned], ["ot-home-no-recent", !s.homeRecent],
      ["ot-no-home-banner-dim", s.homeBannerDim === false]])
      setBodyCls(cls, on);
  }

  toggleProps() {
    this.propsVisible = !this.propsVisible;
    this.applyBodyClasses();
  }

  /* ── type data ── */
  get prop() { return this.settings.property.trim() || "type"; }
  conf(key) { return (this.settings.types[key] ||= {}); }
  special(key) { return FILE_COLLECTIONS.find((c) => c.key === key) || SMART.find((c) => c.key === key); }

  iconFor(key) {
    if (key === "smart:archive") return "archive";
    if (key?.startsWith("tag:")) return this.settings.types[key]?.icon || "hash";
    if (this.parseFolderKey(key)) return this.settings.types[key]?.icon || "folder";
    const c = this.settings.types[key];
    if (c?.icon) return c.icon;
    const sp = this.special(key);
    if (sp) return sp.icon;
    const label = this.labelFor(key).toLowerCase();
    for (const [re, icon] of ICON_GUESS) if (re.test(label)) return icon;
    return "box";
  }
  colorFor(key) {
    const fk = this.parseFolderKey(key);
    if (fk) return this.settings.types[key]?.color || this.colorFor(fk.type);
    if (key?.startsWith("tag:")) return this.propChipColor("tags", key.slice(4)) || this.settings.types[key]?.color || "#8E8E93";
    const c = this.settings.types[key];
    if (c?.color) return c.color;
    const sp = this.special(key);
    if (sp) return sp.color || "#8E8E93";
    return hashColor(key);
  }
  labelFor(key) {
    if (key === "smart:archive") return "Archive";
    if (key?.startsWith("tag:")) return "#" + key.slice(4);
    const fk = this.parseFolderKey(key);
    if (fk) return fk.path.split("/").pop();
    const sp = this.special(key);
    if (sp) return sp.label;
    return this.settings.types[key]?.label || this.index.get(key)?.label || key;
  }

  compileTypeRules() {
    const reg = Object.entries(this.settings.types).filter(([k, c]) => c.registered && !k.includes(":"));
    return reg.map(([key, c]) => ({
      key,
      label: c.label || key,
      labelLow: (c.label || key).toLowerCase(),
      keyLow: key.toLowerCase(),
      folders: this.typeFolders(key).map((f) => ({ prefix: f + "/", depth: f.split("/").length })),
    }));
  }

  matchFileTypes(file, rules) {
    let fmVals = null;
    const hits = [];
    for (const r of rules) {
      let depth = -1;
      for (const fo of r.folders) {
        if (file.path.startsWith(fo.prefix) && fo.depth > depth) depth = fo.depth;
      }
      if (depth < 0) {
        if (fmVals === null) fmVals = typeValues(this.app.metadataCache.getFileCache(file)?.frontmatter?.[this.prop]).map((v) => v.toLowerCase());
        if (fmVals.includes(r.labelLow) || fmVals.includes(r.keyLow)) depth = 0;
      }
      if (depth >= 0) hits.push({ key: r.key, depth });
    }
    if (hits.length > 1) hits.sort((a, b) => b.depth - a.depth);
    return hits.map((x) => x.key);
  }

  /** Fast fingerprint of header-relevant note metadata (frontmatter + tags); ignores body edits */
  noteHeaderFp(file) {
    if (!file) return "";
    const cache = this.app.metadataCache.getFileCache(file);
    const fm = cache?.frontmatter;
    let fp = file.basename;
    if (fm) {
      for (const k of Object.keys(fm)) {
        if (k === "position") continue;
        const v = fm[k];
        fp += "\u001f" + k + "=" + (Array.isArray(v) ? v.join("\u001e") : String(v ?? ""));
      }
    }
    const tags = cache ? getAllTags(cache) : null;
    if (tags?.length) fp += "\u001d#" + tags.join(",");
    return fp;
  }

  noteTagsFp(file) {
    if (!file) return "";
    const cache = this.app.metadataCache.getFileCache(file);
    const tags = cache ? getAllTags(cache) : null;
    return tags?.length ? tags.join(",") : "";
  }

  rebuild() {
    this.bumpDeco();
    // A note belongs to every registered type whose folder contains it (nested folders → several types).
    // Optionally a type also matches notes whose `type` property equals its name (matchProperty).
    const index = new Map(), fileType = new Map(), fileTypes = new Map();
    const rules = this.compileTypeRules();
    for (const r of rules) index.set(r.key, { label: r.label, files: [] });
    const metaFp = (this._metaFp = new Map());
    const tagsFp = (this._tagsFp = new Map());
    for (const file of this.app.vault.getMarkdownFiles()) {
      const matched = this.matchFileTypes(file, rules);
      if (matched.length) {
        fileType.set(file.path, matched[0]);
        fileTypes.set(file.path, matched);
        for (const k of matched) index.get(k).files.push(file);
      }
      metaFp.set(file.path, this.noteHeaderFp(file));
      tagsFp.set(file.path, this.noteTagsFp(file));
    }
    this.index = index;
    this.fileType = fileType;
    this.fileTypes = fileTypes;
    this.clearCaches();
    this.refreshViews();
    this.decorateAll();
    let sig = 0;
    for (const [p, k] of fileType) for (let i = 0; i < p.length; i += 7) sig = (sig * 31 + p.charCodeAt(i) + k.length) | 0;
    sig = `${fileType.size}:${sig}`;
    if (sig !== this._typeSig) { this._typeSig = sig; this.app.workspace.updateOptions(); } // refresh CM link icons
  }

  /** Fast fingerprint of a file's resolved outgoing links so plain text edits don't rebuild the vault reverse-link graph */
  noteLinksFp(path) {
    const dests = this.app.metadataCache.resolvedLinks?.[path];
    if (!dests) return "";
    const keys = Object.keys(dests);
    if (!keys.length) return "";
    keys.sort();
    return keys.join("\u001f");
  }

  /** Incremental refresh when metadataCache changes: avoids full vault rebuild & DOM teardown on plain body edits */
  softRefresh() {
    const dirty = this._dirtyFiles ? [...this._dirtyFiles] : [];
    this._dirtyFiles?.clear();
    if (!dirty.length || !this.index || !this.fileTypes) {
      this.bumpDeco();
      this._tagIndex = null; this.backlinkCache = null; this._revLinks = null; this._linkInfo = new Map(); this._destIconCache = new Map(); this._nearestFolderIcon = null;
      return this.rebuild();
    }
    const rules = this.compileTypeRules();
    const metaFp = (this._metaFp ||= new Map());
    const tagsFp = (this._tagsFp ||= new Map());
    const linksFp = (this._linksFp ||= new Map());
    let typesChanged = false;
    let tagsChanged = false;
    let linksChanged = false;
    const metaDirtyPaths = new Set();

    for (const file of dirty) {
      if (!file || file.extension !== "md") continue;
      const nextTypes = this.matchFileTypes(file, rules);
      const prevTypes = this.fileTypes.get(file.path) || [];
      if (nextTypes.length !== prevTypes.length || nextTypes.some((k, i) => k !== prevTypes[i])) {
        typesChanged = true;
      }
      const ntf = this.noteTagsFp(file);
      if (tagsFp.get(file.path) !== ntf) {
        tagsFp.set(file.path, ntf);
        tagsChanged = true;
      }
      const nmf = this.noteHeaderFp(file);
      if (metaFp.get(file.path) !== nmf) {
        metaFp.set(file.path, nmf);
        metaDirtyPaths.add(file.path);
      }
      const nlf = this.noteLinksFp(file.path);
      if (!linksFp.has(file.path) || linksFp.get(file.path) !== nlf) {
        linksChanged = true; // also on a note's first edit, when there is nothing to compare with yet
        linksFp.set(file.path, nlf);
      }
    }

    if (typesChanged) return this.rebuild();

    if (linksChanged) {
      this.backlinkCache = null;
      this._revLinks = null;
    }
    if (tagsChanged) {
      this._tagIndex = null;
      this._filesCache?.clear();
      for (const leaf of this.app.workspace.getLeavesOfType(TAG_VIEW)) {
        if (leaf.view?.containerEl?.isShown?.() === false) { if (leaf.view) leaf.view._stale = true; }
        else leaf.view?.render?.();
      }
    }
    if (metaDirtyPaths.size || linksChanged) {
      if (metaDirtyPaths.size) {
        this._propValCache = null;
        this._linkInfo = new Map();
        this._destIconCache = new Map();
      }
      this.app.workspace.getLeavesOfType("markdown").forEach((leaf) => {
        if (leaf.view instanceof MarkdownView && leaf.view.file && leaf.view.containerEl.isShown?.() !== false) {
          if (metaDirtyPaths.has(leaf.view.file.path) || linksChanged) {
            if (linksChanged) leaf.view._otSig = null;
            this.decorate(leaf.view);
          }
        }
      });
    }
    if (tagsChanged || metaDirtyPaths.size) {
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
        if (!(leaf.view instanceof TypefoldView)) continue;
        const needNav = tagsChanged && (this.settings.expanded?.["file:tags"] || leaf.view.selected === "file:tags" || leaf.view.selected?.startsWith("tag:"));
        if (needNav) leaf.view.render();
        else if (!this.settings.listClosed) leaf.view.renderListOnly();
      }
    }
  }

  isTypeProp(name) { return String(name || "").toLowerCase() === this.prop.toLowerCase(); }
  isCssClassProp(name) { const l = String(name || "").toLowerCase(); return l === "cssclasses" || l === "cssclass"; }
  isHiddenProp(name) { return this.isTypeProp(name) || (this.settings.enableNoteStyle !== false && this.isCssClassProp(name)); }

  static normalizeCssWidth(raw) {
    const v = String(raw || "").trim();
    if (!v) return "";
    if (/^\d+(?:\.\d+)?$/.test(v)) return `${v}px`;
    if (/^(?:\d+(?:\.\d+)?(?:px|em|rem|%|ch|vw|vh|cqw|cm|mm|in|pt)|(?:min|max|clamp|calc)\([0-9a-zA-Z%.,+\-*/\s]+\))$/i.test(v)) return v;
    return "";
  }
  widthOptClass(o) {
    if (o.cls) return o.cls;
    const w = TypefoldPlugin.normalizeCssWidth(o.width);
    if (!w) return "";
    return "tf-width-" + w.toLowerCase().replace(/%/g, "pct").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  }
  noteWidthOpts() {
    const list = this.settings.noteWidthOptions;
    const legacy = { wide: "50em", max: "100%", "study-guide": "50rem" };
    return (Array.isArray(list) && list.length ? list : DEFAULT_SETTINGS.noteWidthOptions).map((o) => {
      const width = o.width != null ? String(o.width) : (legacy[String(o.cls || "").toLowerCase()] || "");
      const merged = { ...o, width };
      return { ...merged, cls: this.widthOptClass(merged) };
    });
  }
  /** block widths: the cssclasses many themes share (table-wide, bases-max, img-100…); kind: "table" | "bases" | "img" */
  blockWidthOpts(kind) {
    return [
      { label: "Default", cls: "", tip: "Same as the text" },
      { label: "Wide", cls: `${kind}-wide`, tip: "Wide line width", width: "min(calc(PANE * .9), var(--line-width-wide, 50em))" },
      { label: "Max", cls: `${kind}-max`, tip: "Max line width (90% of the pane)", width: "calc(PANE * .9)" },
      { label: "100%", cls: `${kind}-100`, tip: "The whole pane", width: "PANE" },
    ];
  }
  /** does the theme (or a snippet) already style these classes? Then Typefold only sets the class */
  themeHasBlockWidths() {
    if (document.body.classList.contains("block-width-off")) return false; // turned off in Style Settings
    const cc = this.app.customCss;
    const styles = [cc?.styleEl, ...(cc?.extraStyleEls || [])];
    return styles.some((el) => el?.textContent?.includes(".table-100"));
  }
  /** tables, bases and images can be wider than the text: keep the pane's width in --ot-pane-w */
  watchPaneWidth(view) {
    if (view._otPaneRO) return;
    const ro = new ResizeObserver(() => {
      const sc = [...view.contentEl.querySelectorAll(".cm-scroller, .markdown-preview-view")].find((x) => x.clientWidth);
      if (sc) view.contentEl.style.setProperty("--ot-pane-w", `${sc.clientWidth}px`);
    });
    ro.observe(view.contentEl);
    view._otPaneRO = ro;
    (this._coverROs ||= new Set()).add(ro);
  }
  /** fallback CSS for themes without block widths */
  blockWidthCss() {
    if (this.themeHasBlockWidths()) return [];
    const css = [];
    const live = (c) => `.markdown-source-view.mod-cm6.${c} > .cm-editor > .cm-scroller > .cm-sizer > .cm-contentContainer > .cm-content >`;
    const read = (c) => `.markdown-reading-view > .markdown-preview-view.${c} > .markdown-preview-sizer >`;
    const pane = "var(--ot-pane-w, 100%)";
    // centred on the text column
    const box = (w) => `{ --ot-block-w: ${w}; box-sizing: border-box !important; max-width: none !important; width: var(--ot-block-w) !important; margin-inline: calc((100% - var(--ot-block-w)) / 2) !important; }`;
    for (const kind of ["table", "bases", "img"]) for (const o of this.blockWidthOpts(kind)) {
      if (!o.cls) continue;
      const c = o.cls, w = o.width.replace(/PANE/g, pane);
      if (kind === "table") css.push(
        // the editor's table widget has 16px of room on each side for its handles
        `${live(c)} .cm-table-widget ${box(`min(${pane}, calc(${w} + 32px))`)}`,
        `${read(c)} .el-table ${box(w)}`,
        `${live(c)} .cm-table-widget :is(.table-wrapper, table), ${read(c)} .el-table > table { width: 100% !important; max-width: none !important; }`);
      else if (kind === "bases") css.push(`${live(c)} :is(.cm-lang-base, .bases-embed), ${read(c)} .el-pre > .bases-embed, ${read(c)} .el-p > p > .bases-embed ${box(w)}`);
      else css.push(
        `${live(c)} .image-embed, ${live(c)} * > .image-embed:not(.bases-embed *, .markdown-embed *, .callout *, table *, li *), ${read(c)} .el-p > p > .image-embed:not([width]), ${read(c)} .el-p > p > img:not([width]) ${box(w)}`,
        `${live(c)} .image-embed img, ${live(c)} * > .image-embed:not(.bases-embed *, .markdown-embed *, .callout *, table *, li *) img, ${read(c)} .el-p > p > .image-embed:not([width]) img { width: 100% !important; max-width: none !important; }`,
        `${read(c)} .el-p > p > :is(.image-embed, img):not([width]) { display: block; }`);
    }
    return css;
  }
  applyNoteWidths() {
    const existing = document.getElementById("ot-note-widths");
    if (this.settings.enableNoteStyle === false) { existing?.remove(); return; }
    const css = [];
    for (const o of this.noteWidthOpts()) {
      const cls = this.widthOptClass(o);
      const w = TypefoldPlugin.normalizeCssWidth(o.width);
      if (!cls || !w || !/^[A-Za-z0-9_가-힣-]+$/.test(cls)) continue;
      const c = "." + cls;
      css.push(
        `${c} { --file-line-width: ${w} !important; --line-width: ${w} !important; }`,
        `.markdown-source-view.mod-cm6${c} .cm-sizer, .markdown-preview-view${c} .markdown-preview-sizer { max-width: ${w} !important; width: 100% !important; margin-inline: auto !important; }`,
      );
    }
    css.push(...this.blockWidthCss());
    const text = css.join("\n");
    if (!text) { existing?.remove(); return; }
    if (existing) { if (existing.textContent !== text) existing.textContent = text; return; }
    document.head.createEl("style", { attr: { id: "ot-note-widths" }, text });
  }
  noteFontOpts() {
    const list = this.settings.noteFontOptions;
    // every option carries the class it toggles (made from its font when it has none)
    return (Array.isArray(list) && list.length ? list : DEFAULT_SETTINGS.noteFontOptions).map((o) => ({ ...o, cls: this.fontOptClass(o) }));
  }
  /** "Georgia, KoPub Batang" → '"Georgia", "KoPub Batang"' (generic families stay bare) */
  static fontStack(font) {
    const generic = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-serif", "ui-sans-serif", "ui-monospace", "ui-rounded"]);
    return String(font || "").split(",").map((x) => x.trim().replace(/^["']|["']$/g, "")).filter(Boolean)
      .map((x) => generic.has(x.toLowerCase()) ? x : `"${x.replace(/"/g, "")}"`).join(", ");
  }
  static elementFontTargets() {
    return [
      { key: "title", label: "Title", desc: "Note title" },
      { key: "headings", label: "Headings", desc: "H1 – H6" },
      { key: "quote", label: "Quote", desc: "Blockquotes" },
      { key: "callout", label: "Callout", desc: "Callouts" },
      { key: "code", label: "Code", desc: "Inline & code blocks" },
      { key: "table", label: "Table", desc: "Tables" },
      { key: "list", label: "List", desc: "Lists" },
      { key: "props", label: "Properties", desc: "Properties panel" },
    ];
  }
  static hasElementFonts(elMap) {
    if (!elMap || typeof elMap !== "object") return false;
    return Object.values(elMap).some((v) => typeof v === "string" && v.trim().length > 0);
  }
  /** resolve an element font value ("@Serif" → Serif option's font, or a direct font family string) */
  resolveElementFont(val) {
    const raw = String(val || "").trim();
    if (!raw) return "";
    if (raw.startsWith("@")) {
      const ref = raw.slice(1).trim().toLowerCase();
      const opts = Array.isArray(this.settings.noteFontOptions) && this.settings.noteFontOptions.length
        ? this.settings.noteFontOptions : DEFAULT_SETTINGS.noteFontOptions;
      const hit = opts.find((o) => String(o.label || "").trim().toLowerCase() === ref);
      return hit?.font ? String(hit.font).trim() : "";
    }
    return raw;
  }
  /** a font option's cssclass: the one it was given, or one made from its font or label (when element overrides exist) */
  fontOptClass(o) {
    if (o.cls) return o.cls;
    const seed = o.font || (TypefoldPlugin.hasElementFonts(o.elements) ? o.label : "");
    if (!seed) return "";
    return "tf-font-" + String(seed).toLowerCase().replace(/[^a-z0-9가-힣]+/g, "-").replace(/^-|-$/g, "");
  }
  /** Home's banner as an <img> src, or null */
  homeBannerSrc() {
    const v = String(this.settings.homeBanner || "").trim();
    if (!v) return null;
    if (/^https?:\/\//.test(v)) return v;
    const f = this.app.vault.getAbstractFileByPath(v.replace(/^\[\[|\]\]$/g, ""));
    return f && !(f instanceof TFolder) ? this.app.vault.getResourcePath(f) : null;
  }
  async setHomeLook(patch) {
    Object.assign(this.settings, patch);
    await this.saveSettings(false);
    this.app.workspace.getLeavesOfType(HOME_VIEW).forEach((l) => l.view?.render?.());
    this.homeEmbeds?.forEach((h) => h.render?.());
  }
  /** menu of fonts for Home: your note font options that name a font, plus your default */
  homeFontMenu(evt) {
    const m = new Menu(), cur = this.settings.homeFont || "";
    m.addItem((i) => i.setTitle("Default font").setChecked(!cur).onClick(() => this.setHomeLook({ homeFont: "" })));
    const seen = new Set();
    for (const o of this.noteFontOpts()) {
      if (!o.font || seen.has(o.font)) continue;
      seen.add(o.font);
      m.addItem((i) => { i.setTitle(`${o.label} · ${o.font}`).setChecked(cur === o.font).onClick(() => this.setHomeLook({ homeFont: o.font })); });
    }
    m.addSeparator();
    m.addItem((i) => i.setTitle("Other font…").setIcon("type").onClick(() =>
      new TextPromptModal(this, "Font for Home", cur, (v) => this.setHomeLook({ homeFont: String(v || "").trim() })).open()));
    m.showAtMouseEvent(evt);
  }
  /** build fast, inheritance-based CSS rules for per-element font overrides (no universal * selectors) */
  elementFontCss(scope, elMap) {
    if (!elMap || typeof elMap !== "object") return [];
    const out = [];
    const s = scope ? `body ${scope}` : "body";
    const sels = {
      title: (p) => `${p} .inline-title`,
      headings: (p) => `${p} .markdown-preview-view h1, ${p} .markdown-preview-view h2, ${p} .markdown-preview-view h3, ${p} .markdown-preview-view h4, ${p} .markdown-preview-view h5, ${p} .markdown-preview-view h6, ${p} .cm-header, ${p} .HyperMD-header`,
      quote: (p) => `${p} .markdown-preview-view blockquote, ${p} .markdown-preview-view blockquote p, ${p} .HyperMD-quote, ${p} .cm-quote`,
      callout: (p) => `${p} .callout, ${p} .callout-title, ${p} .callout-title-inner, ${p} .callout-content, ${p} .callout-content p`,
      code: (p) => `${p} .markdown-preview-view code, ${p} .markdown-preview-view pre, ${p} .cm-inline-code, ${p} .HyperMD-codeblock, ${p} .cm-hmd-codeblock`,
      table: (p) => `${p} .markdown-preview-view table, ${p} .markdown-preview-view th, ${p} .markdown-preview-view td, ${p} .cm-table-widget`,
      list: (p) => `${p} .markdown-preview-view li, ${p} .HyperMD-list-line`,
      props: (p) => `${p} .ot-propbox, ${p} .metadata-container`,
    };
    for (const [k, makeSel] of Object.entries(sels)) {
      const fam = this.resolveElementFont(elMap[k]);
      const stack = TypefoldPlugin.fontStack(fam);
      if (!stack) continue;
      if (scope) {
        const direct = k === "title" ? `body .markdown-preview-view${scope} .inline-title, body .markdown-source-view${scope} .inline-title`
          : k === "quote" ? `body .markdown-preview-view${scope} blockquote, body .markdown-preview-view${scope} blockquote p, body .markdown-source-view${scope} .HyperMD-quote, body .markdown-source-view${scope} .cm-quote`
          : k === "headings" ? `body .markdown-preview-view${scope} h1, body .markdown-preview-view${scope} h2, body .markdown-preview-view${scope} h3, body .markdown-preview-view${scope} h4, body .markdown-preview-view${scope} h5, body .markdown-preview-view${scope} h6, body .markdown-source-view${scope} .cm-header, body .markdown-source-view${scope} .HyperMD-header`
          : "";
        out.push(`${makeSel(s)}${direct ? ", " + direct : ""} { font-family: ${stack} !important; }`);
      } else {
        out.push(`${makeSel(s)} { font-family: ${stack} !important; }`);
      }
    }
    return out;
  }
  /** CSS for every font option (fast container inheritance + per-element overrides, diff-guarded) */
  applyNoteFonts() {
    const existing = document.getElementById("ot-note-fonts");
    if (this.settings.enableNoteStyle === false) { existing?.remove(); return; }
    const css = [];
    const opts = this.noteFontOpts();
    // 1. Note-wide base fonts per option (uses CSS inheritance instead of expensive :not(pre *) wildcards)
    for (const o of opts) {
      const cls = this.fontOptClass(o), stack = TypefoldPlugin.fontStack(o.font);
      if (!cls || !stack || !/^[A-Za-z0-9_가-힣-]+$/.test(cls)) continue;
      const c = "." + cls;
      css.push(
        `${c} { --font-text: ${stack} !important; --font-text-override: ${stack} !important; }`,
        `${c} .markdown-preview-view, ${c}.markdown-preview-view, ${c} .cm-content, ${c}.markdown-source-view .cm-content, ${c} .inline-title, ${c} h1, ${c} h2, ${c} h3, ${c} h4, ${c} h5, ${c} h6, ${c} .cm-header, ${c} .HyperMD-header, ${c} .ot-propbox { font-family: ${stack} !important; }`,
        `${c} pre, ${c} code, ${c} .cm-inline-code, ${c} .HyperMD-codeblock, ${c} .cm-hmd-codeblock { font-family: var(--font-monospace) !important; }`
      );
    }
    // 2. Global default per-element fonts (apply across all notes unless overridden by a note's own option)
    css.push(...this.elementFontCss("", this.settings.elementFonts));
    // 3. Per-option element overrides (highest priority on notes with that font option)
    for (const o of opts) {
      const cls = this.fontOptClass(o);
      if (!cls || !/^[A-Za-z0-9_가-힣-]+$/.test(cls) || !TypefoldPlugin.hasElementFonts(o.elements)) continue;
      css.push(...this.elementFontCss("." + cls, o.elements));
    }
    const text = css.join("\n");
    if (!text) { existing?.remove(); return; }
    if (existing) { if (existing.textContent !== text) existing.textContent = text; return; }
    document.head.createEl("style", { attr: { id: "ot-note-fonts" }, text });
  }
  /** installed font families, for the font picker (Local Font Access when allowed, otherwise a check of common fonts) */
  async installedFonts() {
    if (this._fonts) return this._fonts;
    let names = [];
    try {
      if (window.queryLocalFonts) {
        const list = await Promise.race([window.queryLocalFonts(), new Promise((r) => setTimeout(() => r([]), 1500))]);
        names = [...new Set(list.map((f) => f.family))];
      }
    } catch (e) {}
    if (!names.length) {
      const common = ["Arial", "Avenir", "Avenir Next", "Baskerville", "Bradley Hand", "Charter", "Courier New", "Didot", "Futura", "Garamond", "Georgia", "Gill Sans", "Helvetica", "Helvetica Neue",
        "Hoefler Text", "Inter", "Iowan Old Style", "Lucida Grande", "Marker Felt", "Menlo", "Monaco", "New York", "Noteworthy", "Optima", "Palatino", "SF Mono", "SF Pro", "Times New Roman", "Trebuchet MS", "Verdana",
        "Calibri", "Cambria", "Consolas", "Segoe UI", "Segoe Print", "Comic Sans MS", "Roboto", "Noto Sans", "Noto Serif", "JetBrains Mono", "Fira Code", "Source Serif Pro", "IBM Plex Sans", "IBM Plex Mono",
        "Apple SD Gothic Neo", "AppleMyungjo", "Nanum Gothic", "Nanum Myeongjo", "Nanum Pen Script", "Pretendard", "Spoqa Han Sans Neo", "KoPubWorldBatang", "KoPubWorldDotum", "Malgun Gothic", "Batang", "Gulim",
        "Hiragino Sans", "Hiragino Mincho ProN", "PingFang SC", "Songti SC"];
      const ctx = document.createElement("canvas").getContext("2d");
      const w = (f) => { ctx.font = `32px ${f}`; return ctx.measureText("mmmmmmmmmmlli 한글 Ag").width; };
      const base = ["monospace", "serif", "sans-serif"].map((g) => [g, w(g)]);
      names = common.filter((n) => base.some(([g, bw]) => w(`"${n}", ${g}`) !== bw));
    }
    return (this._fonts = names.sort((a, b) => a.localeCompare(b)));
  }
  noteCssClasses(file) {
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter || {};
    const raw = fm.cssclasses ?? fm.cssclass;
    if (Array.isArray(raw)) return raw.map((x) => String(x ?? "").trim()).filter(Boolean);
    if (typeof raw === "string") return raw.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
    return [];
  }
  activeStyleOption(file, opts) {
    const cur = new Set(this.noteCssClasses(file));
    return opts.find((o) => o.cls && cur.has(o.cls)) || opts.find((o) => !o.cls) || opts[0];
  }
  async setNoteStyleClass(file, groupOpts, targetCls) {
    if (!file) return;
    const groupSet = new Set(groupOpts.map((o) => (o.cls || "").trim()).filter(Boolean));
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      const raw = fm.cssclasses ?? fm.cssclass;
      let cur = Array.isArray(raw) ? raw.map((x) => String(x ?? "").trim()).filter(Boolean)
        : typeof raw === "string" ? raw.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean) : [];
      cur = cur.filter((c) => !groupSet.has(c));
      const add = (targetCls || "").trim();
      if (add && !cur.includes(add)) cur.push(add);
      delete fm.cssclass;
      if (cur.length) fm.cssclasses = cur;
      else delete fm.cssclasses;
    });
    this.bumpDeco();
    this.decorateAll();
    window.setTimeout(() => { this.bumpDeco(); this.decorateAll(); }, 100);
  }
  /** close a popover when another pane takes over. Obsidian can report the click that opened it as a pane change
      a moment later, so a change to the pane the button sits in (still on the same note) leaves it open */
  closeOnPaneChange(anchorEl, close, filePath) {
    const host = anchorEl.closest(".workspace-leaf");
    return this.app.workspace.on("active-leaf-change", (leaf) => {
      if (host && leaf?.containerEl === host && (!filePath || leaf.view?.file?.path === filePath)) return;
      close();
    });
  }
  closeNoteStylePopover() {
    if (!this._stylePop) return;
    this._stylePop.cleanup();
    this._stylePop = null;
  }
  openNoteStylePopover(anchorEl, file) {
    // the bar under the title is redrawn after a change, so compare the pane and note rather than the button element
    const host = anchorEl.closest(".workspace-leaf");
    const cur = this._stylePop;
    if (cur && (cur.anchor === anchorEl || (host && cur.host === host && cur.path === file.path))) { this.closeNoteStylePopover(); return; }
    this.closeNoteStylePopover();
    this.closeTypePopover?.();
    const pop = document.body.createDiv("ot-style-popover");
    for (const t of ["mousedown", "click", "keydown"]) pop.addEventListener(t, (e) => e.stopPropagation());
    const fOpts = this.noteFontOpts(), wOpts = this.noteWidthOpts();
    let curFont = this.activeStyleOption(file, fOpts)?.cls || "";
    let curWidth = this.activeStyleOption(file, wOpts)?.cls || "";
    const blocks = [["table", "Tables"], ["bases", "Bases"], ["img", "Images"]].map(([kind, name]) => {
      const opts = this.blockWidthOpts(kind);
      return { kind, name, opts, cur: this.activeStyleOption(file, opts)?.cls || "" };
    });
    let advOpen = false; // always starts folded

    const render = () => {
      pop.empty();
      if (fOpts.length) {
        pop.createDiv({ cls: "ot-type-pop-head", text: "Font" });
        const fGrid = pop.createDiv("ot-style-font-grid");
        for (const o of fOpts) {
          const oc = this.fontOptClass(o);
          const active = oc === curFont;
          const btn = fGrid.createDiv("ot-style-font-btn" + (active ? " is-active" : ""));
          const sample = btn.createDiv({ cls: "ot-style-font-sample", text: "Ag" });
          const sampleFont = o.font || (o.elements ? Object.values(o.elements).map((v) => this.resolveElementFont(v)).find(Boolean) : "");
          if (sampleFont) sample.style.fontFamily = TypefoldPlugin.fontStack(sampleFont);
          btn.createDiv({ cls: "ot-style-font-label", text: o.label });
          btn.onclick = async () => {
            curFont = oc;
            render();
            await this.setNoteStyleClass(file, fOpts.map((x) => ({ cls: this.fontOptClass(x) })), curFont);
          };
        }
      }
      if (wOpts.length) {
        pop.createDiv({ cls: "ot-type-pop-head", text: "Note width" });
        const wSeg = pop.createDiv("ot-style-width-seg");
        for (const o of wOpts) {
          const active = (o.cls || "") === curWidth;
          const btn = wSeg.createDiv({ cls: "ot-style-width-btn" + (active ? " is-active" : ""), text: o.label });
          if (o.width) btn.setAttr("aria-label", `${o.label} (${o.width})`);
          btn.onclick = async () => {
            curWidth = o.cls || "";
            render();
            await this.setNoteStyleClass(file, wOpts, curWidth);
          };
        }
      }
      {
        const adv = pop.createDiv("ot-style-adv" + (advOpen ? " is-open" : ""));
        adv.setAttr("role", "button");
        adv.setAttr("aria-expanded", String(advOpen));
        setIcon(adv.createSpan("ot-style-adv-chev"), "chevron-right");
        adv.createSpan({ text: "Advanced" });
        const set = blocks.filter((b) => b.cur).map((b) => `${b.name}: ${b.opts.find((o) => o.cls === b.cur)?.label || ""}`);
        if (!advOpen && set.length) adv.createSpan({ cls: "ot-style-adv-sum", text: set.join(" · ") });
        adv.onclick = () => { advOpen = !advOpen; render(); place(); };
        for (const b of advOpen ? blocks : []) {
          pop.createDiv({ cls: "ot-type-pop-head", text: b.name });
          const seg = pop.createDiv("ot-style-width-seg");
          for (const o of b.opts) {
            const btn = seg.createDiv({ cls: "ot-style-width-btn" + (o.cls === b.cur ? " is-active" : ""), text: o.label });
            btn.setAttr("aria-label", o.tip);
            btn.onclick = async () => { b.cur = o.cls; render(); await this.setNoteStyleClass(file, b.opts, o.cls); };
          }
        }
      }
    };

    const r = anchorEl.getBoundingClientRect();
    const pw = 256;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - pw - 8));
    pop.style.left = `${left}px`;
    pop.style.top = `${r.bottom + 6}px`;
    const place = () => window.requestAnimationFrame(() => {
      if (!pop.isConnected) return;
      const pr = pop.getBoundingClientRect();
      if (pr.bottom > window.innerHeight - 8) pop.style.top = `${Math.max(8, Math.min(r.top - pr.height - 6, window.innerHeight - pr.height - 8))}px`;
    });
    render();
    place();

    const onDown = (e) => {
      if (pop.contains(e.target) || anchorEl.contains(e.target)) return;
      const btn = e.target.closest?.(".ot-style-btn");
      if (btn && host && btn.closest(".workspace-leaf") === host) return; // its own click closes it
      this.closeNoteStylePopover();
    };
    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); this.closeNoteStylePopover(); } };
    const leafRef = this.closeOnPaneChange(anchorEl, () => this.closeNoteStylePopover(), file.path);
    window.setTimeout(() => {
      document.addEventListener("mousedown", onDown, true);
      document.addEventListener("keydown", onKey, true);
    }, 0);
    this._stylePop = {
      anchor: anchorEl,
      host,
      path: file.path,
      el: pop,
      cleanup: () => {
        document.removeEventListener("mousedown", onDown, true);
        document.removeEventListener("keydown", onKey, true);
        this.app.workspace.offref(leafRef);
        pop.remove();
      },
    };
  }

  /** registered type keys whose folder contains this file */
  folderTypesOf(file) {
    const out = [];
    if (!file) return out;
    for (const [key, c] of Object.entries(this.settings.types)) {
      if (!c.registered || key.includes(":")) continue;
      for (const f of this.typeFolders(key)) {
        if (file.path.startsWith(f + "/")) { out.push(key); break; }
      }
    }
    return out;
  }

  /** toggle a registered type on/off in the note's `type` frontmatter property (supports multi-select) */
  async toggleFileType(file, key) {
    if (!file) return false;
    const folderKeys = this.folderTypesOf(file);
    if (folderKeys.includes(key)) {
      new Notice(`“${this.labelFor(key)}” comes from this note's folder.`);
      return false;
    }
    const label = this.labelFor(key);
    const targets = new Set([key.toLowerCase(), label.toLowerCase()]);
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      const existingKey = Object.keys(fm).find((k) => this.isTypeProp(k)) || this.prop;
      const cur = typeValues(fm[existingKey]);
      const has = cur.some((v) => targets.has(v.toLowerCase()));
      let next;
      if (has) {
        next = cur.filter((v) => !targets.has(v.toLowerCase()));
      } else {
        const base = cur.length ? [...cur] : folderKeys.map((k) => this.labelFor(k));
        const seen = new Set(base.map((v) => v.toLowerCase()));
        if (!seen.has(label.toLowerCase())) base.push(label);
        next = base;
      }
      if (!next.length) delete fm[existingKey];
      else fm[existingKey] = next.length === 1 ? next[0] : next;
    });
    this.rebuild();
    window.setTimeout(() => this.rebuild(), 120);
    return true;
  }

  closeTypePopover() {
    if (!this._typePop) return;
    this._typePop.cleanup();
    this._typePop = null;
  }

  /** multi-select toggle popover for choosing a note's types from the bar under the title */
  openTypePopover(anchorEl, file) {
    if (this._typePop?.anchor === anchorEl) { this.closeTypePopover(); return; }
    this.closeTypePopover();
    const pop = document.body.createDiv("ot-type-popover");
    for (const t of ["mousedown", "click", "keydown"]) pop.addEventListener(t, (e) => e.stopPropagation());
    pop.createDiv({ cls: "ot-type-pop-head", text: "Types" });
    const list = pop.createDiv("ot-type-pop-list");
    const types = this.visibleTypes({ all: true });
    const folderSet = new Set(this.folderTypesOf(file));
    const activeSet = new Set(this.typesOfFile(file));

    const renderRows = () => {
      list.empty();
      for (const t of types) {
        const isFolder = folderSet.has(t.key);
        const isOn = isFolder || activeSet.has(t.key);
        const row = list.createDiv("ot-type-opt" + (isOn ? " is-on" : "") + (isFolder ? " is-locked" : ""));
        row.style.setProperty("--ot-color", this.colorFor(t.key));
        paintIcon(row.createSpan("ot-icon"), this.iconFor(t.key), this.colorFor(t.key));
        row.createSpan({ cls: "ot-type-opt-label", text: t.label });
        if (isFolder) row.createSpan({ cls: "ot-type-opt-from", text: "Folder" });
        const sw = row.createDiv("ot-type-switch" + (isOn ? " is-on" : ""));
        sw.createDiv("ot-type-switch-knob");
        row.onclick = async () => {
          if (isFolder) { new Notice(`“${t.label}” comes from this note's folder.`); return; }
          if (activeSet.has(t.key)) activeSet.delete(t.key);
          else activeSet.add(t.key);
          renderRows();
          await this.toggleFileType(file, t.key);
        };
      }
      if (!types.length) list.createDiv({ cls: "ot-empty", text: "No object types yet." });
    };
    renderRows();

    const r = anchorEl.getBoundingClientRect();
    const pw = 224;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - pw - 8));
    pop.style.left = `${left}px`;
    pop.style.top = `${r.bottom + 6}px`;
    window.requestAnimationFrame(() => {
      if (!pop.isConnected) return;
      const pr = pop.getBoundingClientRect();
      if (pr.bottom > window.innerHeight - 8) pop.style.top = `${Math.max(8, r.top - pr.height - 6)}px`;
    });

    const onDown = (e) => {
      if (pop.contains(e.target) || anchorEl.contains(e.target)) return;
      this.closeTypePopover();
    };
    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); this.closeTypePopover(); } };
    const leafRef = this.closeOnPaneChange(anchorEl, () => this.closeTypePopover(), file.path);
    window.setTimeout(() => {
      document.addEventListener("mousedown", onDown, true);
      document.addEventListener("keydown", onKey, true);
    }, 0);
    this._typePop = {
      anchor: anchorEl,
      el: pop,
      cleanup: () => {
        document.removeEventListener("mousedown", onDown, true);
        document.removeEventListener("keydown", onKey, true);
        this.app.workspace.offref(leafRef);
        pop.remove();
      },
    };
  }

  /** types listed under "Files" instead of "Object Types" (e.g. Templates) */
  isFilesSectionType(key) {
    const c = this.settings.types[key];
    if (c?.section) return c.section === "files";
    return key === "templates" || (c?.label || "").toLowerCase() === "templates";
  }

  visibleTypes(opts = {}) {
    const all = this._visibleTypes();
    if (opts.all) return all;
    return all.filter((t) => opts.files ? this.isFilesSectionType(t.key) : !this.isFilesSectionType(t.key));
  }

  _visibleTypes() {
    const out = [];
    for (const [key, entry] of this.index) {
      if (this.settings.types[key]?.hidden) continue;
      if (entry.files.length < this.settings.minCount && !this.settings.types[key]?.registered) continue;
      out.push({ key, label: this.labelFor(key), count: entry.files.length });
    }
    for (const [key, c] of Object.entries(this.settings.types)) {
      if (c.registered && !c.hidden && !this.index.has(key)) out.push({ key, label: this.labelFor(key), count: 0 });
    }
    if (this.settings.sortTypes === "count") out.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    else if (this.settings.sortTypes === "manual") {
      const order = this.settings.typeOrder || [];
      const rank = (k) => { const i = order.indexOf(k); return i === -1 ? Infinity : i; };
      out.sort((a, b) => rank(a.key) - rank(b.key) || a.label.localeCompare(b.label));
    } else out.sort((a, b) => a.label.localeCompare(b.label));
    return out;
  }

  filesFor(key) {
    if (key === "smart:archive") return this.archivedFiles();
    if (key !== "smart:recent") {
      const cache = (this._filesCache ||= new Map());
      if (cache.has(key)) return cache.get(key);
      const out = this._filesFor(key).filter((f) => !this.isArchived(f.path));
      const res = key.startsWith("file:") || key.startsWith("tag:") ? out : out.filter((f) => !this.isFolderNote(f));
      cache.set(key, res);
      return res;
    }
    return this._filesFor(key).filter((f) => !this.isArchived(f.path));
  }

  /** tag (without #) → notes, including notes of child tags */
  tagIndex() {
    if (this._tagIndex) return this._tagIndex;
    const idx = new Map();
    for (const f of this.app.vault.getMarkdownFiles()) {
      const cache = this.app.metadataCache.getFileCache(f);
      if (!cache) continue;
      for (const raw of new Set(getAllTags(cache) || [])) {
        const parts = raw.replace(/^#/, "").split("/");
        for (let i = 1; i <= parts.length; i++) {
          const t = parts.slice(0, i).join("/");
          if (!idx.has(t)) idx.set(t, new Set());
          idx.get(t).add(f);
        }
      }
    }
    this._tagIndex = idx;
    return idx;
  }
  childTags(parent) {
    const out = [];
    for (const [t, files] of this.tagIndex()) {
      const depth = parent ? parent.split("/").length + 1 : 1;
      if (t.split("/").length !== depth) continue;
      if (parent && !t.startsWith(parent + "/")) continue;
      out.push([t, files.size]);
    }
    return out.sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
  }

  _filesFor(key) {
    if (key === "file:tags") { const all = new Set(); for (const [t, fs] of this.tagIndex()) if (!t.includes("/")) fs.forEach((f) => all.add(f)); return [...all]; }
    if (key.startsWith("tag:")) return [...(this.tagIndex().get(key.slice(4)) || [])];
    const fc = FILE_COLLECTIONS.find((c) => c.key === key);
    if (fc) {
      if (!this._collBuilt) {
        const c = (this._coll = new Map());
        const extMap = new Map();
        for (const col of FILE_COLLECTIONS) {
          if (!col.ext?.length) continue;
          const arr = [];
          c.set(col.key, arr);
          for (const e of col.ext) extMap.set(e, arr);
        }
        for (const f of this.app.vault.getFiles()) {
          const bucket = extMap.get(f.extension.toLowerCase());
          if (bucket) bucket.push(f);
        }
        this._collBuilt = true;
      }
      return this._coll.get(key) || [];
    }
    const fk = this.parseFolderKey(key);
    if (fk) return [...(this.index.get(fk.type)?.files || []).filter((f) => f.path.startsWith(fk.path + "/")), ...this.nonNoteFiles([fk.path])];
    if (key === "smart:inbox") {
      // every document that isn't in an object type: notes, PDFs, Office files, canvases…
      const root = normalizePath(this.settings.basesFolder || "Typefold") + "/";
      const typeFolders = Object.keys(this.settings.types).filter((k) => !k.includes(":") && this.settings.types[k].registered)
        .flatMap((k) => this.typeFolders(k).map((f) => f + "/"));
      const docExt = new Set(["md", "canvas", ...DOC_EXT]);
      return this.app.vault.getFiles().filter((f) => {
        if (!docExt.has(f.extension.toLowerCase())) return false;
        if (f.path.startsWith(root) || f.path.split("/").some((seg) => seg.startsWith("."))) return false;
        if (f.extension === "md" ? this.fileType.has(f.path) : typeFolders.some((d) => f.path.startsWith(d))) return false;
        if (f.extension === "md" && (this.isFolderNote(f) || this.isTemplate(f))) return false;
        return true;
      });
    }
    if (key === "smart:recent") {
      return (this.settings.recentFiles || []).map((path) => this.app.vault.getAbstractFileByPath(path)).filter((f) => f && f.extension);
    }
    if (key === "smart:tasks") return this.app.vault.getMarkdownFiles().filter((f) =>
      (this.app.metadataCache.getFileCache(f)?.listItems || []).some((li) => li.task === " "));
    if (key === "smart:calendar") return this.app.vault.getMarkdownFiles().filter((f) => this.dailyDate(f));
    const notes = this.index.get(key)?.files || [];
    return this.settings.types[key]?.registered ? [...notes, ...this.nonNoteFiles(this.typeFolders(key))] : notes;
  }

  /** should this file be listed? Known kinds always; anything else when Obsidian can open it or “Detect all file extensions” is on */
  showsFile(f) {
    const e = String(f?.extension || "").toLowerCase();
    if (!e) return false;
    if (KNOWN_EXT.has(e)) return true;
    return !!this.app.vault.getConfig?.("showUnsupportedFiles") || !!this.app.viewRegistry?.isExtensionRegistered?.(e);
  }

  /** every other file inside these folders: PDFs, canvases, bases, images, code… (types only index notes, but the list should show them too) */
  nonNoteFiles(folders) {
    if (!folders.length) return [];
    if (!this._nonNotes) {
      const bases = normalizePath(this.settings.basesFolder || "Typefold") + "/";
      this._nonNotes = this.app.vault.getFiles().filter((f) => f.extension !== "md" && this.showsFile(f) && !f.path.startsWith(bases));
    }
    const prefixes = folders.map((d) => d + "/");
    return this._nonNotes.filter((f) => prefixes.some((p) => f.path.startsWith(p)));
  }

  /* ── object types: create / assign ── */
  async registerType({ label, icon, color, folder, assign, folderNote, typePage }) {
    const key = label.trim().toLowerCase();
    const c = this.conf(key);
    Object.assign(c, { label: label.trim(), icon, color, registered: true });
    // remember the folder-note choice: new subfolders follow it later ("all" only)
    c.folderNotes = folderNote === true || folderNote === "subs" ? "all" : ["all", "root", "none"].includes(folderNote) ? folderNote : "none";
    if (typePage === false) c.noPage = true; else if (typePage === true) delete c.noPage;
    delete c.hidden;
    if (folder) c.folders = [...new Set([...(c.folders || []), normalizePath(folder)])];
    const order = (this.settings.typeOrder ||= []);
    if (!order.includes(key)) order.push(key);
    await this.saveSettings(false);
    let changed = 0;
    if (folder) {
      // creating the folder fires onFolderCreated: keep that from adding a folder note behind our back
      (this._creatingTypeFolders ||= new Set()).add(normalizePath(folder));
      try { await this.ensureFolder(normalizePath(folder)); }
      finally { window.setTimeout(() => this._creatingTypeFolders?.delete(normalizePath(folder)), 3000); }
      if (assign) changed = await this.assignFolder(folder, label.trim());
      // folderNote: "all" (folder + subfolders), "root" (only this folder), anything else = none
      if (folderNote === "all" || folderNote === true) await this.ensureFolderNotesUnder(folder, label.trim());
      else if (folderNote === "subs") await this.ensureFolderNotesUnder(folder, label.trim(), true);
      else if (folderNote === "root") await this.ensureFolderNote(normalizePath(folder), label.trim());
    }
    this.rebuild();
    return { key, changed };
  }

  /** set `type` on every markdown note under a folder, keeping modification times */
  async assignFolder(folder, label) {
    const prefix = normalizePath(folder) + "/";
    const files = this.app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(prefix));
    let n = 0;
    for (const f of files) {
      const cur = typeValues(this.app.metadataCache.getFileCache(f)?.frontmatter?.[this.prop]);
      if (cur.length === 1 && cur[0] === label) continue;
      await this.app.fileManager.processFrontMatter(f, (fm) => { fm[this.prop] = label; }, { mtime: f.stat.mtime });
      n++;
    }
    return n;
  }

  folderBasePath() { return normalizePath(`${normalizePath(this.settings.basesFolder || "Typefold")}/Folder.base`); }
  /** the shared base folder notes embed: lists the notes in the embedding note's folder (and below) */
  async ensureFolderBase() {
    const path = this.folderBasePath();
    if (this.app.vault.getAbstractFileByPath(path)) return;
    await this.ensureFolder(path.split("/").slice(0, -1).join("/"));
    const ext = this.hasExtendedBase();
    const yaml = [
      "filters:",
      "  and:",
      "    - file.inFolder(this.file.folder)",
      "    - file.path != this.file.path",
      "    - file.basename != file.folder.split(\"/\")[-1]", // hide subfolders' folder notes
      "views:",
      `  - type: ${ext ? "bases" : "table"}`,
      "    name: Table",
      "    groupBy:",
      "      property: file.folder",
      "      direction: ASC",
      "    order:",
      "      - file.name",
      "      - file.mtime",
      "    sort:",
      "      - property: file.mtime",
      "        direction: DESC",
      ...(ext ? ["  - type: notion-list", "    name: List", "    order:", "      - file.name", "      - file.mtime"]
              : ["  - type: cards", "    name: Cards", "    order:", "      - file.name", "      - file.mtime"]),
      "",
    ].join("\n");
    try { await this.app.vault.create(path, yaml); } catch (e) { if (!this.app.vault.getAbstractFileByPath(path)) throw e; }
  }
  /** folder notes made by earlier versions point at a Folder.base that was never created: create it once */
  async repairFolderBase() {
    const path = this.folderBasePath();
    if (this.app.vault.getAbstractFileByPath(path)) return;
    const unresolved = this.app.metadataCache.unresolvedLinks || {};
    const want = path.replace(/\.base$/, "").toLowerCase();
    const broken = Object.values(unresolved).some((links) => Object.keys(links).some((l) => {
      const x = l.toLowerCase().replace(/\.base$/, "");
      return x === want;
    }));
    if (broken) await this.ensureFolderBase();
  }

  folderNoteContent(typeLabel, folderPath) {
    const lines = [];
    let best = null, bestLen = -1;
    for (const k of Object.keys(this.settings.types)) {
      if (k.includes(":")) continue;
      for (const f of this.typeFolders(k)) if (folderPath.startsWith(f + "/") && f.length > bestLen) { best = k; bestLen = f.length; }
    }
    if (best) for (const [k, v] of Object.entries(this.folderLevelProps(best, folderPath))) lines.push(`${k}: ${JSON.stringify(v)}`);
    lines.push("cssclasses:", "  - max");
    return "---\n" + lines.join("\n") + `\n---\n\n![[${this.folderBasePath()}]]\n`;
  }

  async ensureFolderNote(folderPath, typeLabel) {
    const st = this.fnSettings();
    if (!st.enabled || !folderPath) return null;
    const existing = this.folderNoteOf(folderPath);
    await this.ensureFolderBase();
    const content = this.folderNoteContent(typeLabel, folderPath);
    if (existing) {
      if (existing.extension === "md" && !(await this.app.vault.read(existing)).trim())
        await this.app.vault.modify(existing, content); // fill an empty auto-created folder note
      return existing;
    }
    const name = st.name.replace("{{folder_name}}", folderPath.split("/").pop());
    const dir = st.location === "parentFolder" ? folderPath.split("/").slice(0, -1).join("/") : folderPath;
    return await this.app.vault.create(normalizePath(`${dir ? dir + "/" : ""}${name}.md`), content);
  }

  /** whether a file can be turned into a folder note (creates a matching folder and moves the note into it) */
  canMakeFolderNoteForFile(file) {
    const st = this.fnSettings();
    if (!st.enabled || !file || !file.extension || !st.types.includes(file.extension)) return false;
    if (this.isFolderNote(file) || this.typePageKey(file)) return false;
    return true;
  }

  /** create a folder for an existing note and move the note into it as that folder's folder note */
  async makeFolderNoteForFile(file) {
    const st = this.fnSettings();
    if (!st.enabled) { new Notice("Enable Folder notes to create folder notes."); return null; }
    if (!file || !file.extension || !st.types.includes(file.extension)) return null;
    if (this.isFolderNote(file)) { new Notice(`“${file.basename}” is already a folder note.`); return file; }
    if (this.typePageKey(file)) { new Notice("Type pages cannot be converted to folder notes."); return null; }
    const parentDir = file.parent && !file.parent.isRoot() ? file.parent.path : "";
    const folderPath = normalizePath(parentDir ? `${parentDir}/${file.basename}` : file.basename);
    const existingAtFolder = this.app.vault.getAbstractFileByPath(folderPath);
    if (existingAtFolder && !(existingAtFolder instanceof TFolder)) {
      new Notice(`A file named “${file.basename}” already exists.`);
      return null;
    }
    const existingNote = existingAtFolder instanceof TFolder ? this.folderNoteOf(folderPath) : null;
    if (existingNote && existingNote !== file) {
      new Notice(`“${file.basename}” already has a folder note.`);
      return null;
    }
    const noteName = st.name.replace("{{folder_name}}", file.basename);
    const destDir = st.location === "parentFolder" ? parentDir : folderPath;
    const destPath = normalizePath(`${destDir ? destDir + "/" : ""}${noteName}.${file.extension}`);
    if (destPath !== file.path && this.app.vault.getAbstractFileByPath(destPath)) {
      new Notice(`“${destPath}” already exists.`);
      return null;
    }
    (this._creatingTypeFolders ||= new Set()).add(folderPath);
    try {
      await this.ensureFolder(folderPath);
      if (destPath !== file.path) await this.app.fileManager.renameFile(file, destPath);
    } finally {
      window.setTimeout(() => this._creatingTypeFolders?.delete(folderPath), 1500);
    }
    this.clearCaches();
    this.rebuild();
    this.bumpDeco();
    this.decorateAll();
    if (this.app.workspace.getActiveFile() !== file) await this.app.workspace.getLeaf(false).openFile(file);
    this.autoReveal(file);
    new Notice(`“${file.basename}” is now a folder note.`);
    return file;
  }

  /** create a folder note for an existing folder and open it */
  async createAndOpenFolderNote(folderPath, typeKey = null) {
    const st = this.fnSettings();
    if (!st.enabled || !folderPath) return null;
    const note = await this.ensureFolderNote(folderPath, typeKey ? this.labelFor(typeKey) : null);
    if (!note) return null;
    this.clearCaches();
    this.rebuild();
    await this.app.workspace.getLeaf(false).openFile(note);
    this.bumpDeco();
    this.decorateAll();
    return note;
  }

  async ensureFolderNotesUnder(folder, typeLabel, skipRoot = false) {
    const root = this.app.vault.getAbstractFileByPath(normalizePath(folder));
    if (!(root instanceof TFolder)) return;
    const walk = async (fo) => {
      if (fo.name.startsWith(".") || fo.name.startsWith("_")) return;
      if (!(skipRoot && fo === root)) await this.ensureFolderNote(fo.path, typeLabel);
      for (const c of fo.children) if (c instanceof TFolder) await walk(c);
    };
    await walk(root);
  }

  /** type a brand-new folder belongs to: nearest ancestor folder note's type, else a type rooted above it */
  typeForNewFolder(folder) {
    let cur = folder.parent;
    while (cur && cur.path !== "/") {
      const note = this.folderNoteOf(cur.path);
      const t = note && typeValues(this.app.metadataCache.getFileCache(note)?.frontmatter?.[this.prop])[0];
      if (t) return t;
      cur = cur.parent;
    }
    for (const [key, c] of Object.entries(this.settings.types)) {
      if (c.folder && folder.path.startsWith(normalizePath(c.folder) + "/")) return this.labelFor(key);
    }
    for (const key of this.index.keys()) {
      const r = this.typeRoot(key);
      if (r && folder.path.startsWith(r + "/")) return this.labelFor(key);
    }
    return null;
  }

  async onFolderCreated(folder) {
    if (!this.settings.autoFolderNotes || !(folder instanceof TFolder)) return;
    if (folder.name.startsWith(".") || folder.name.startsWith("_")) return;
    await new Promise((r) => setTimeout(r, 900)); // let Folder Notes create its own first
    if (!this.app.vault.getAbstractFileByPath(folder.path)) return;
    if ([...(this._creatingTypeFolders || [])].some((d) => folder.path === d || d.startsWith(folder.path + "/"))) return;
    // the nearest type this folder sits in decides: only types set to "Folder + subfolders" get notes for new folders
    let owner = null, len = -1;
    for (const [k, c] of Object.entries(this.settings.types)) {
      if (k.includes(":") || !c.registered) continue;
      for (const f of this.typeFolders(k)) if (folder.path.startsWith(f + "/") && f.length > len) { owner = c; len = f.length; }
    }
    if (!owner) return;
    const choice = owner.folderNotes || "all"; // types made before this choice existed keep the old behaviour
    if (choice !== "all") return;
    await this.ensureFolderNote(folder.path, null);
  }

  /** custom icon / colour for a folder path, whichever type's tree it was set in */
  folderStyle(path) {
    if (!path) return null;
    if (!this._folderStyles) {
      const m = new Map();
      for (const [k, c] of Object.entries(this.settings.types)) {
        if (!k.startsWith("fold:") || (!c.icon && !c.color)) continue;
        const i = k.indexOf("::");
        if (i >= 0) m.set(k.slice(i + 2), c);
      }
      this._folderStyles = m;
    }
    return this._folderStyles.get(path) || null;
  }

  /* ── type pages: a note per type, styled like folder notes ── */
  typeNotePath(key) {
    const root = normalizePath(this.settings.basesFolder || "Typefold");
    return normalizePath(`${root}/${this.labelFor(key).replace(/[\\/:*?"<>|#^[\]]/g, "-")}.md`);
  }
  async typeNoteFor(key) {
    const path = this.typeNotePath(key);
    const existing = this.app.vault.getAbstractFileByPath(path)
      || this.app.vault.getFiles().find((f) => f.path.toLowerCase() === path.toLowerCase());
    if (existing) return existing;
    const base = await this.baseFileFor(key);
    await this.ensureFolder(path.split("/").slice(0, -1).join("/"));
    return await this.app.vault.create(path, `---\nobject-type: ${key}\ncssclasses:\n  - max\n---\n\n![[${base.path}]]\n`);
  }
  typePageKey(file) {
    const k = this.app.metadataCache.getFileCache(file)?.frontmatter?.["object-type"];
    return k && this.settings.types[String(k)] ? String(k) : null;
  }

  /* ── Folder Notes plugin integration ── */
  clearCaches() { this._fn = new Map(); this._fnByFolder = new Map(); this._fnSt = null; this._coll = new Map(); this._collBuilt = false; this._nonNotes = null; this._linkInfo = new Map(); this._destIconCache = new Map(); this._tagIndex = null; this.backlinkCache = null; this._revLinks = null; this._folderStyles = null; this._nearestFolderIcon = null; this._propValCache = null; this._filesCache = new Map(); this._subfoldersCache = new Map(); this._typeFoldersCache = null; this._typeRootCache = null; this._archSet = null; this._archPrefs = null; }

  fnSettings() {
    if (this._fnSt) return this._fnSt;
    const st = this.app.plugins?.plugins?.["folder-notes"]?.settings || {};
    return this._fnSt = {
      name: st.folderNoteName || "{{folder_name}}",
      location: st.storageLocation || "insideFolder",
      types: (st.supportedFileTypes || ["md", "canvas", "base"]).map((t) => t.replace(/^\./, "")),
      main: (st.folderNoteType || ".md").replace(/^\./, ""),
      enabled: this.settings.useFolderNotes !== false && this.pluginOn("folder-notes"),
    };
  }

  /** the folder note file of a folder, or null (cached) */
  folderNoteOf(folderPath) {
    const st = this.fnSettings();
    if (!st.enabled || !folderPath) return null;
    const cache = (this._fnByFolder ||= new Map());
    if (cache.has(folderPath)) return cache.get(folderPath);
    const folderName = folderPath.split("/").pop();
    const name = st.name.replace("{{folder_name}}", folderName);
    const dir = st.location === "parentFolder" ? folderPath.split("/").slice(0, -1).join("/") : folderPath;
    const exts = [st.main, ...st.types.filter((t) => t !== st.main)];
    let found = null;
    for (const ext of exts) {
      const f = this.app.vault.getAbstractFileByPath(normalizePath(`${dir ? dir + "/" : ""}${name}.${ext}`));
      if (f && f.extension) { found = f; break; }
    }
    cache.set(folderPath, found);
    return found;
  }

  /** the folder a file is the folder note of, or null */
  folderOfFolderNote(file) {
    const st = this.fnSettings();
    if (!st.enabled || !file?.parent || !st.types.includes(file.extension)) return null;
    if (st.location === "parentFolder") {
      const dir = file.parent.path === "/" ? "" : file.parent.path;
      const cand = this.app.vault.getAbstractFileByPath(normalizePath(`${dir ? dir + "/" : ""}${file.basename}`));
      return cand && !cand.extension && this.folderNoteOf(cand.path) === file ? cand : null;
    }
    const folder = file.parent;
    if (!folder || folder.path === "/") return null;
    return this.folderNoteOf(folder.path) === file ? folder : null;
  }
  isFolderNote(file) {
    if (!file) return false;
    const m = (this._fn ||= new Map());
    if (!m.has(file.path)) m.set(file.path, !!this.folderOfFolderNote(file));
    return m.get(file.path);
  }

  /* ── folders inside a type ── */
  parseFolderKey(key) {
    if (!key || !key.startsWith("fold:")) return null;
    const i = key.indexOf("::");
    return { type: key.slice(5, i), path: key.slice(i + 2) };
  }
  folderKey(type, path) { return `fold:${type}::${path}`; }

  typeRoot(typeKey) {
    const cache = (this._typeRootCache ||= new Map());
    if (cache.has(typeKey)) return cache.get(typeKey);
    const folders = this.typeFolders(typeKey);
    let res = "";
    if (folders.length === 1) res = folders[0];
    else if (folders.length <= 1) {
      const files = this.index?.get(typeKey)?.files || [];
      if (files.length) {
        let parts = files[0].parent?.path.split("/") || [];
        for (const f of files) {
          const fp = (f.parent?.path || "").split("/");
          let i = 0;
          while (i < parts.length && parts[i] === fp[i]) i++;
          parts = parts.slice(0, i);
          if (!parts.length) break;
        }
        res = parts.join("/");
      }
    }
    cache.set(typeKey, res);
    return res;
  }

  /** true if another registered type owns this folder (e.g. a sub-type inside a type's folder) */
  claimedByOtherType(path, typeKey) {
    for (const [k, c] of Object.entries(this.settings.types)) {
      if (k !== typeKey && c.registered && c.folder && normalizePath(c.folder) === path) return true;
    }
    return false;
  }

  /** fast check for collapsed tree nodes: returns true on the first visible child folder */
  hasSubfolders(typeKey, folder) {
    const roots = this.typeFolders(typeKey);
    if (!folder && roots.length > 1) return roots.some((r) => !this.isArchived(r));
    const tf = folder && this.app.vault.getAbstractFileByPath(folder);
    if (tf instanceof TFolder) {
      for (const c of tf.children) {
        if (c instanceof TFolder && !c.name.startsWith(".") && !this.isArchived(c.path)) return true;
      }
    }
    const prefix = folder ? folder + "/" : "";
    for (const f of this.index.get(typeKey)?.files || []) {
      const fp = f.parent?.path || "";
      if (!fp.startsWith(prefix) || fp === folder) continue;
      if (this.isFolderNote(f) || this.isArchived(f.path)) continue;
      const child = prefix + fp.slice(prefix.length).split("/")[0];
      if (!this.isArchived(child)) return true;
    }
    return false;
  }

  /** child folder paths directly under `folder` that contain notes of this type */
  subfolders(typeKey, folder) {
    const ck = typeKey + "\u0000" + (folder || "");
    const cache = (this._subfoldersCache ||= new Map());
    if (cache.has(ck)) return cache.get(ck);
    const out = new Map();
    const roots = this.typeFolders(typeKey);
    if (!folder && roots.length > 1) {
      // a type made of several folders: those folders are its first level
      const files = this.index.get(typeKey)?.files || [];
      for (const r of roots) out.set(r, files.filter((f) => f.path.startsWith(r + "/") && !this.isFolderNote(f)).length);
      const res = [...out.entries()].sort((a, b) => a[0].split("/").pop().localeCompare(b[0].split("/").pop(), undefined, { numeric: true }));
      cache.set(ck, res);
      return res;
    }
    const prefix = folder ? folder + "/" : "";
    for (const f of this.index.get(typeKey)?.files || []) {
      const fp = f.parent?.path || "";
      if (!fp.startsWith(prefix) || fp === folder) continue;
      if (this.isFolderNote(f) || this.isArchived(f.path)) continue;
      const child = prefix + fp.slice(prefix.length).split("/")[0];
      out.set(child, (out.get(child) || 0) + 1);
    }
    // also show every real subfolder of this folder (even ones without notes of this type yet)
    const tf = folder && this.app.vault.getAbstractFileByPath(folder);
    if (tf instanceof TFolder) {
      for (const c of tf.children) {
        if (c instanceof TFolder && !c.name.startsWith(".") && !out.has(c.path)) out.set(c.path, 0);
      }
    }
    for (const k of [...out.keys()]) if (this.isArchived(k)) out.delete(k);
    const res = [...out.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
    cache.set(ck, res);
    return res;
  }

  typeOfFile(file) { return file ? this.fileType.get(file.path) : null; }
  typesOfFile(file) { return (file && this.fileTypes?.get(file.path)) || []; }

  resolveImage(p, sourcePath) {
    if (!p) return null;
    p = cleanLink(Array.isArray(p) ? p[0] : p);
    if (/^https?:\/\//.test(p)) return p;
    const dest = this.app.metadataCache.getFirstLinkpathDest(p, sourcePath);
    return dest && IMG_EXT.includes(dest.extension.toLowerCase()) ? this.app.vault.getResourcePath(dest) : null;
  }
  thumbnailFor(file, frontmatterOnly = false) {
    if (IMG_EXT.includes(file.extension.toLowerCase())) return this.app.vault.getResourcePath(file);
    const cache = this.app.metadataCache.getFileCache(file);
    const fm = cache?.frontmatter;
    if (fm) for (const k of THUMB_KEYS) { const r = this.resolveImage(fm[k], file.path); if (r) return r; }
    if (frontmatterOnly) return null;
    for (const e of cache?.embeds || []) { const r = this.resolveImage(e.link, file.path); if (r) return r; }
    return null;
  }

  backlinksOf(file) {
    const cache = (this.backlinkCache ||= new Map());
    if (cache.has(file.path)) return cache.get(file.path);
    if (!this._revLinks) {
      const rev = new Map();
      const rl = this.app.metadataCache.resolvedLinks;
      for (const src in rl) {
        const dests = rl[src];
        for (const dest in dests) {
          if (dest === src || !dests[dest]) continue;
          let arr = rev.get(dest);
          if (!arr) rev.set(dest, (arr = []));
          arr.push(src);
        }
      }
      this._revLinks = rev;
    }
    const srcs = this._revLinks.get(file.path) || [];
    const out = [];
    for (const src of srcs) {
      const f = this.app.vault.getAbstractFileByPath(src);
      if (f && f.extension === "md") out.push(f);
    }
    cache.set(file.path, out);
    return out;
  }


  /* ── archive: hidden from the panel, nothing is moved ── */
  isArchived(path) {
    const raw = this.settings.archived;
    if (!raw || !raw.length) return false;
    if (!this._archSet) {
      this._archSet = new Set(raw);
      this._archPrefs = raw.map((a) => a + "/");
    }
    if (this._archSet.has(path)) return true;
    for (let i = 0; i < this._archPrefs.length; i++) if (path.startsWith(this._archPrefs[i])) return true;
    return false;
  }
  async setArchived(path, on) {
    const list = new Set(this.settings.archived || []);
    on ? list.add(path) : list.delete(path);
    this.settings.archived = [...list].sort();
    this._archSet = null; this._archPrefs = null;
    await this.saveSettings();
  }
  archivedFiles() {
    return this.app.vault.getMarkdownFiles().filter((f) => this.isArchived(f.path) && !this.isFolderNote(f));
  }

  /* ── delete a type: unregister it, so its chip disappears from every note ── */
  async deleteType(key, { removeProperty, removePage }) {
    const label = this.labelFor(key);
    let changed = 0;
    if (removeProperty) {
      for (const f of this.app.vault.getMarkdownFiles()) {
        const vals = typeValues(this.app.metadataCache.getFileCache(f)?.frontmatter?.[this.prop]);
        if (!vals.some((v) => v.toLowerCase() === key)) continue;
        await this.app.fileManager.processFrontMatter(f, (fm) => {
          const v = fm[this.prop];
          if (Array.isArray(v)) { const rest = v.filter((x) => String(x).toLowerCase() !== key); if (rest.length) fm[this.prop] = rest; else delete fm[this.prop]; }
          else delete fm[this.prop];
        }, { mtime: f.stat.mtime });
        changed++;
      }
    }
    if (removePage) {
      // the type's page is two files: the note you open and the .base it embeds
      for (const path of [this.typeNotePath(key), this.basePath(key, null)]) {
        const f = this.app.vault.getAbstractFileByPath(path);
        if (f) await this.app.vault.trash(f, false);
      }
    }
    delete this.settings.types[key];
    for (const k of Object.keys(this.settings.types)) if (k.startsWith(`fold:${key}::`)) delete this.settings.types[k];
    for (const k of Object.keys(this.settings.expanded || {})) if (k === key || k.startsWith(`fold:${key}::`)) delete this.settings.expanded[k];
    this.settings.typeOrder = (this.settings.typeOrder || []).filter((k) => k !== key);
    this.settings.pinned = this.settings.pinned.filter((x) => !(x.kind === "type" && x.id === key));
    if ((this.settings.lastSelected || "").startsWith(key) || (this.settings.lastSelected || "").startsWith(`fold:${key}::`)) this.settings.lastSelected = null;
    await this.saveSettings();
    return { label, changed };
  }

  calendarMerged() { return !this.settings.splitCalendarTasks; }
  hasDailyNotes() { return this.app.vault.getMarkdownFiles().some((f) => this.dailyDate(f)); }

  /** Recents: remember opened files, newest first */
  noteRecent(file) {
    if (!file || !file.extension) return;
    const list = (this.settings.recentFiles ||= []);
    if (list[0] === file.path) return;
    const i = list.indexOf(file.path);
    if (i >= 0) list.splice(i, 1);
    list.unshift(file.path);
    list.length = Math.min(list.length, 60);
    this.saveSettingsDeferred();
    if (this.settings.showRecents && !this.settings.closedSections?.recents) {
      (this._drawRecents ||= debounce(() => {
        if (this.settings.showRecents && !this.settings.closedSections?.recents) {
          for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) leaf.view?.updateRecents?.();
        }
      }, 600, true))();
    }
  }

  /** once per version: the guide on a fresh install, what's new after an update */
  async maybeShowWhatsNew() {
    const s = this.settings, v = this.manifest.version;
    if (s.lastSeenVersion === v) return;
    // patch releases (1.1.0 → 1.1.1) update quietly; the window is for x.y releases
    const minor = (x) => String(x).split(".").slice(0, 2).join(".");
    if (s.lastSeenVersion && minor(s.lastSeenVersion) === minor(v)) { s.lastSeenVersion = v; await this.saveData(s); return; }
    const fresh = !s.lastSeenVersion && !Object.values(s.types || {}).some((c) => c.registered);
    s.lastSeenVersion = v;
    await this.saveData(s);
    if (!s.showWhatsNew) return;
    window.setTimeout(() => new WhatsNewModal(this, fresh ? "start" : "new").open(), 800);
  }

  /* ── tasks: TaskNotes tasks when that plugin is on, otherwise `- [ ]` checkboxes in notes ── */
  taskNotes() {
    const t = this.app.plugins?.plugins?.tasknotes;
    return t?.cacheManager?.getAllTasks && t?.taskService ? t : null;
  }
  taskPrefs(scope = "all") {
    this.settings.taskViews ||= {};
    return (this.settings.taskViews[scope] ||= { mode: "list", bg: null });
  }
  async collectTasks() {
    const out = [];
    const day = (v) => (v && /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null);
    const hm = (v) => String(v || "").match(/T(\d{2}:\d{2})/)?.[1] || null;
    const tn = this.settings.taskSource === "tasknotes" ? this.taskNotes() : null;
    if (tn) {
      const taskTag = String(tn.settings.taskTag || "task").toLowerCase();
      const statuses = tn.settings.customStatuses || [];
      const prios = tn.settings.customPriorities || [];
      const baseWeight = prios.find((x) => x.value === tn.settings.defaultTaskPriority)?.weight ?? 0;
      let all = [];
      try { all = await tn.cacheManager.getAllTasks(); } catch (e) { console.warn("Typefold: TaskNotes tasks", e); }
      for (const t of all) {
        if (t.archived) continue;
        const file = this.app.vault.getAbstractFileByPath(t.path);
        if (!file) continue;
        const notes = (t.projects || []).map((pr) => this.app.metadataCache.getFirstLinkpathDest(cleanLink(pr), t.path)).filter(Boolean);
        const prio = prios.find((x) => x.value === t.priority);
        out.push({
          kind: "tn", raw: t, file, notes, title: t.title || file.basename,
          done: tn.statusManager?.isCompletedStatus?.(t.status) ?? !!statuses.find((s) => s.value === t.status)?.isCompleted,
          due: day(t.due), scheduled: day(t.scheduled), time: hm(t.scheduled) || hm(t.due),
          tags: (t.tags || []).filter((x) => String(x).toLowerCase() !== taskTag),
          prioColor: prio && prio.weight > baseWeight ? prio.color : null,
          prioLabel: prio && prio.weight > baseWeight ? prio.label || prio.value : null,
          statusColor: statuses.find((s) => s.value === t.status)?.color || null,
        });
      }
    }
    if (this.settings.taskSource === "tasks" && this.tasksPlugin()?.cache) out.push(...this.tasksPluginTasks());
    else if (this.settings.taskSource !== "tasknotes") out.push(...await this.checkboxTasks(this.taskNotes()));
    return out;
  }
  tasksPlugin() { return this.app.plugins?.plugins?.["obsidian-tasks-plugin"] || null; }
  /** tasks from the Tasks plugin's own cache (respects its global filter); falls back to the checkbox parser */
  tasksPluginTasks() {
    const tp = this.tasksPlugin();
    let list = [];
    try { list = tp.cache.getTasks?.() || []; } catch (e) { console.warn("Typefold: Tasks plugin cache", e); }
    const day = (m) => (m && typeof m.format === "function" && m.isValid?.() !== false ? m.format("YYYY-MM-DD") : null);
    const prio = { "0": ["#FF3B30", "Highest"], "1": ["#FF9500", "High"], "2": ["#FFCC00", "Medium"] };
    const gf = String(this.tasksGlobalFilter() || "").trim();
    const out = [];
    for (const t of list) {
      const path = t.taskLocation?.path ?? t.path;
      const line = t.taskLocation?.lineNumber ?? t.lineNumber;
      const file = path && this.app.vault.getAbstractFileByPath(path);
      if (!file || line == null) continue;
      const tags = (t.tags || []).map((x) => String(x).replace(/^#/, "")).filter((x) => !gf || "#" + x !== gf);
      let title = String(t.description || "");
      if (gf) title = title.split(gf).join(" ");
      title = title.replace(/(?:^|\s)#[^\s#]+/g, " ").replace(/\s+/g, " ").trim();
      if (!title) continue;
      const done = typeof t.status?.isCompleted === "function" ? t.status.isCompleted() : (t.isDone ?? ["x", "X"].includes(t.status?.symbol));
      const pr = prio[String(t.priority)] || null;
      out.push({ kind: "tp", raw: t, file, line, notes: [file], title, done: !!done, due: day(t.dueDate), scheduled: day(t.scheduledDate),
        time: null, tags, prioColor: pr?.[0] || null, prioLabel: pr?.[1] || null });
    }
    return out;
  }
  tasksGlobalFilter() {
    const tp = this.tasksPlugin();
    try { return tp?.settings?.globalFilter ?? tp?.getSettings?.()?.globalFilter ?? ""; } catch (e) { return ""; }
  }
  async checkboxTasks(tn) {
    const out = [];
    this._taskLines ||= new Map(); // path -> { mtime, lines }
    const day = /(\d{4}-\d{2}-\d{2})/.source;
    for (const file of this.app.vault.getMarkdownFiles()) {
      const items = (this.app.metadataCache.getFileCache(file)?.listItems || []).filter((li) => li.task !== undefined);
      if (!items.length) continue;
      if (tn && tn.cacheManager.isTaskFile?.(this.app.metadataCache.getFileCache(file)?.frontmatter)) continue;
      let c = this._taskLines.get(file.path);
      if (!c || c.mtime !== file.stat.mtime) {
        c = { mtime: file.stat.mtime, lines: (await this.app.vault.cachedRead(file)).split("\n") };
        this._taskLines.set(file.path, c);
      }
      for (const li of items) {
        const lineNo = li.position.start.line;
        const raw = (c.lines[lineNo] || "").replace(/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[.\]\s?/, "");
        const due = raw.match(new RegExp(`📅\\s*${day}`))?.[1] || raw.match(new RegExp(`\\[?due::\\s*${day}`))?.[1] || null;
        const scheduled = raw.match(new RegExp(`⏳\\s*${day}`))?.[1] || raw.match(new RegExp(`\\[?scheduled::\\s*${day}`))?.[1] || null;
        const tags = [...raw.matchAll(/(?:^|\s)#([^\s#]+)/g)].map((m) => m[1]);
        const title = raw
          .replace(/\[?\w+::[^\]]*\]?/g, "")
          .replace(/[📅⏳🛫✅➕❌]️?\s*\d{4}-\d{2}-\d{2}/gu, "")
          .replace(/🔁️?[^📅⏳🛫✅➕❌🔺⏫🔼🔽⏬]*/gu, "")
          .replace(/[🔺⏫🔼🔽⏬]️?/gu, "")
          .replace(/(?:^|\s)#[^\s#]+/g, " ")
          .replace(/\s+/g, " ").trim();
        if (!title) continue;
        const pe = raw.match(/[🔺⏫🔼]/u)?.[0];
        const prioColor = pe ? { "🔺": "#FF3B30", "⏫": "#FF9500", "🔼": "#FFCC00" }[pe] : null;
        out.push({ kind: "cb", file, line: lineNo, notes: [file], title, done: li.task !== " ", due, scheduled, time: null, tags, prioColor,
          prioLabel: pe ? { "🔺": "Highest", "⏫": "High", "🔼": "Medium" }[pe] : null });
      }
    }
    return out;
  }
  /** does a task belong to this object type? (its file, a linked project note, or a tag with the type's name) */
  taskInType(task, key) {
    if (!key || key === "all") return true;
    const label = this.labelFor(key).toLowerCase();
    return [task.file, ...task.notes].some((f) => this.typesOfFile(f).includes(key) || this.typeOfFile(f) === key)
      || task.tags.some((t) => String(t).toLowerCase() === label || String(t).toLowerCase().endsWith("/" + label));
  }
  async toggleTask(task) {
    if (task.kind === "tp") {
      // let the Tasks plugin do it (done date, recurrence); otherwise flip the box ourselves
      const api = this.tasksPlugin()?.apiV1;
      if (api?.executeToggleTaskDoneCommand) {
        let ok = false;
        await this.app.vault.process(task.file, (data) => {
          const lines = data.split("\n");
          const l = lines[task.line];
          if (l == null) return data;
          const next = api.executeToggleTaskDoneCommand(l, task.file.path);
          if (typeof next !== "string") return data;
          lines.splice(task.line, 1, ...next.split("\n"));
          ok = true;
          return lines.join("\n");
        });
        if (ok) return;
      }
    }
    if (task.kind === "tn") {
      const tn = this.taskNotes();
      if (tn) return tn.taskService.toggleStatus(task.raw);
    }
    await this.app.vault.process(task.file, (data) => {
      const lines = data.split("\n");
      const l = lines[task.line];
      if (l == null) return data;
      lines[task.line] = l.replace(/^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+)\[(.)\]/, (m, pre, ch) => `${pre}[${ch === " " ? "x" : " "}]`);
      return lines.join("\n");
    });
  }
  async deleteTask(task) {
    if (task.kind === "tn") {
      const tn = this.taskNotes();
      if (!tn) throw new Error("TaskNotes isn't enabled");
      return tn.api.deleteTask(task.file.path);
    }
    await this.app.vault.process(task.file, (data) => {
      const lines = data.split("\n");
      const l = lines[task.line];
      // only remove the line if it is still that task (the note may have changed meanwhile)
      if (l == null || !/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[.\]/.test(l) || !l.includes(task.title.slice(0, 20))) throw new Error("The task line moved; open the note and delete it there.");
      lines.splice(task.line, 1);
      return lines.join("\n");
    });
  }
  /** add a task: a TaskNotes task (natural language: "Call mom tomorrow 3pm #family"), or a checkbox in today's daily note */
  async addTask(text, { date = null, tag = null, field = "any" } = {}) {
    text = text.trim();
    if (!text) return;
    const tn = this.settings.taskSource === "tasknotes" ? this.taskNotes() : null;
    if (tn) {
      let parsed = {};
      try { parsed = tn.api.parseNaturalLanguage(text) || {}; } catch (e) {}
      const at = (d, t) => (d ? (t ? `${d}T${t}` : d) : undefined);
      const data = { title: parsed.title || text, tags: [...(parsed.tags || [])], contexts: parsed.contexts || [], projects: parsed.projects || [] };
      if (parsed.priority) data.priority = parsed.priority;
      if (parsed.status) data.status = parsed.status;
      if (parsed.dueDate) data.due = at(parsed.dueDate, parsed.dueTime);
      if (parsed.scheduledDate) data.scheduled = at(parsed.scheduledDate, parsed.scheduledTime);
      if (!data.due && !data.scheduled && date) data[field === "due" || field === "scheduled" ? field : tn.settings.nlpDefaultToScheduled === false ? "due" : "scheduled"] = date;
      if (tag && !data.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) data.tags.push(tag);
      return tn.api.createTask(data);
    }
    const gf = this.settings.taskSource === "tasks" ? String(this.tasksGlobalFilter() || "").trim() : "";
    let line = `- [ ] ${gf && !text.includes(gf) ? gf + " " : ""}${text}`;
    if (tag && !new RegExp(`(^|\\s)#${tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`, "i").test(text)) line += ` #${tag}`;
    if (date && !/📅|⏳|due::|scheduled::/.test(text)) line += field === "scheduled" ? ` ⏳ ${date}` : ` 📅 ${date}`;
    const file = await this.ensureDaily(moment());
    await this.app.vault.process(file, (data) => (data && !data.endsWith("\n") ? data + "\n" : data) + line + "\n");
  }
  async openTask(task, newLeaf = false) {
    const leaf = this.app.workspace.getLeaf(newLeaf);
    if (task.kind === "cb") await leaf.openFile(task.file, { eState: { line: task.line } });
    else await leaf.openFile(task.file);
  }
  async openTasks(scope = "all") {
    const ws = this.app.workspace;
    const all = ws.getLeavesOfType(TASKS_VIEW);
    for (const l of all) { if (l.getRoot?.() !== ws.rootSplit) { try { l.detach(); } catch (e) {} } }
    const existing = all.find((l) => l.getRoot?.() === ws.rootSplit);
    const leaf = existing || this.getMainLeaf(false);
    await leaf.setViewState({ type: TASKS_VIEW, active: true, state: { scope } });
    ws.setActiveLeaf(leaf, { focus: true });
    ws.revealLeaf(leaf);
    this.collapseMobileDrawer();
  }
  refreshTasks() {
    for (const leaf of this.app.workspace.getLeavesOfType(TASKS_VIEW)) leaf.view?.render?.();
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      const sel = leaf.view?.selected;
      if (sel === "smart:tasks" || (sel === "smart:calendar" && this.calendarMerged() && this.settings.taskPanelView !== "daily")) leaf.view.render();
    }
  }

  /* ── pins ── */
  isPinned(kind, id) { return this.settings.pinned.some((p) => p.kind === kind && p.id === id); }
  async togglePin(kind, id) {
    if (this.isPinned(kind, id)) this.settings.pinned = this.settings.pinned.filter((p) => !(p.kind === kind && p.id === id));
    else this.settings.pinned.push({ kind, id });
    await this.saveSettings(false);
    this.refreshViews();
  }
  renamePinned(oldPath, newPath) {
    for (const p of this.settings.pinned) if (p.kind === "note" && p.id === oldPath) p.id = newPath;
    const ri = (this.settings.recentFiles || []).indexOf(oldPath);
    if (ri >= 0) this.settings.recentFiles[ri] = newPath;
    for (const k of ["defaultBanners", "hiddenBanners", "noteIcons", "parentIcons", "bannerStyles", "tabAliasNotes", "folderBoxOpenMap", "folderBoxExpanded", "folderBoxViewMap", "folderBoxPreviewMap", "folderBoxBoardGroup"]) {
      const m = this.settings[k];
      if (m && oldPath in m) { m[newPath] = m[oldPath]; delete m[oldPath]; }
    }
    for (const mapKey of ["treeOrder", "listOrder"]) {
      const om = this.settings[mapKey];
      if (!om) continue;
      for (const [k, arr] of Object.entries(om)) {
        if (!Array.isArray(arr)) continue;
        const idx = arr.indexOf(oldPath);
        if (idx >= 0) arr[idx] = newPath;
      }
      if (mapKey === "treeOrder") {
        for (const k of Object.keys(om)) {
          if (k.startsWith("fold:") && k.endsWith("::" + oldPath)) {
            const nk = k.slice(0, k.length - oldPath.length) + newPath;
            om[nk] = om[k];
            delete om[k];
          }
        }
      }
    }
    this.saveData(this.settings);
  }

  /** sort sidebar children (folders + files) by saved manual order for `containerKey`, preserving default order for unordered items */
  sortByTreeOrder(containerKey, items, getPath) {
    const order = this.settings.treeOrder?.[containerKey];
    if (!Array.isArray(order) || !order.length) return items;
    const rank = new Map(order.map((p, i) => [p, i]));
    return items
      .map((it, idx) => ({ it, idx, r: rank.has(getPath(it)) ? rank.get(getPath(it)) : Infinity }))
      .sort((a, b) => (a.r - b.r) || (a.idx - b.idx))
      .map((x) => x.it);
  }
  async saveTreeOrder(containerKey, paths) {
    this.settings.treeOrder ||= {};
    this.settings.treeOrder[containerKey] = [...paths];
    await this.saveSettings(false);
  }
  async resetTreeOrder(containerKey) {
    if (this.settings.treeOrder && containerKey in this.settings.treeOrder) {
      delete this.settings.treeOrder[containerKey];
      await this.saveSettings(false);
    }
  }

  /* ── per-type / per-folder .base pages (Extended Base notion views) ── */
  typeValuesFor(key) {
    const label = this.labelFor(key);
    const vals = [...new Set((this.index.get(key)?.files || []).map((f) =>
      typeValues(this.app.metadataCache.getFileCache(f)?.frontmatter?.[this.prop]).find((v) => v.toLowerCase() === key)).filter(Boolean))];
    return vals.length ? vals : [label];
  }

  typeFilterConds(typeKey) {
    const q = (v) => JSON.stringify(v);
    const conds = this.typeFolders(typeKey).map((f) => `file.inFolder(${q(f)})`);
    if (this.settings.types[typeKey]?.matchProperty || !conds.length)
      conds.push(...this.typeValuesFor(typeKey).map((v) => `note[${q(this.prop)}] == ${q(v)}`));
    return conds;
  }

  filtersBlock(typeKey, folder) {
    const q = (v) => JSON.stringify(v);
    const conds = this.typeFilterConds(typeKey);
    const lines = ["filters:", "  and:"];
    if (conds.length === 1) lines.push(`    - '${conds[0]}'`);
    else { lines.push("    - or:"); conds.forEach((c) => lines.push(`        - '${c}'`)); }
    if (folder) lines.push(`    - 'file.inFolder(${q(folder)})'`);
    lines.push(`    - 'file.basename != file.folder.split("/")[-1]'`);
    return lines.join("\n");
  }

  /** Extended Base (Notion-style views) installed and enabled? Otherwise use core Bases views. */
  /** a companion plugin counts only when it's really installed (has a manifest) and switched on —
   *  community-plugins.json can list plugins whose folders aren't there (e.g. a copied or demo vault) */
  pluginOn(id) { const pl = this.app.plugins; return !!(pl?.manifests?.[id] && pl?.enabledPlugins?.has?.(id)); }
  hasExtendedBase() { return this.pluginOn("extended-base"); }

  baseYaml(typeKey, folder) {
    const c = this.settings.types[typeKey] || {};
    const lines = this.filtersBlock(typeKey, folder).split("\n");
    const levels = (c.folderProps || []).map((x) => (typeof x === "string" ? x : x.name)).filter(Boolean);
    const extra = Object.keys(c.defaultProps || {});
    const cols = [...new Set(["file.name", ...levels, ...extra, ...(c.columns || []), "file.mtime"])];
    // group the table by the next folder level below what's shown
    const depth = folder ? folder.split("/").length - (this.typeRoot(typeKey) || "").split("/").filter(Boolean).length : 0;
    const group = levels[depth] || "file.folder";
    const board = (extra.includes("status") && "status") || levels[depth] || "file.folder";
    const order = (indent) => cols.map((x) => `${indent}- ${x}`);
    const ext = this.hasExtendedBase();
    lines.push(
      "views:",
      `  - type: ${ext ? "bases" : "table"}`,
      "    name: Table",
      "    groupBy:",
      `      property: ${group}`,
      "      direction: ASC",
      "    order:", ...order("      "),
      "    sort:",
      "      - property: file.mtime",
      "        direction: DESC");
    if (ext) lines.push(
      "  - type: notion-board",
      "    name: Board",
      "    groupBy:",
      `      property: ${board}`,
      "      direction: ASC",
      "    order:", ...order("      "),
      "  - type: notion-list",
      "    name: List",
      "    order:", ...order("      "),
      "  - type: notion-feed",
      "    name: Feed",
      "    order:",
      "      - file.name");
    else lines.push(
      "  - type: cards",
      "    name: Cards",
      "    order:",
      "      - file.name",
      "      - file.mtime");
    lines.push("");
    return lines.join("\n");
  }

  basePath(typeKey, folder) {
    const clean = (s) => s.replace(/[\\:*?"<>|#^[\]]/g, "-");
    const root = normalizePath(this.settings.basesFolder || "Typefold");
    const label = clean(this.labelFor(typeKey));
    if (!folder) return normalizePath(`${root}/${label}.base`);
    const tr = this.typeRoot(typeKey);
    const rel = folder.startsWith(tr + "/") ? folder.slice(tr.length + 1) : folder;
    return normalizePath(`${root}/${label}/${rel.split("/").map(clean).join("/")}.base`);
  }

  async ensureFolder(path) {
    const parts = path.split("/"); let cur = "";
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      if (!this.app.vault.getAbstractFileByPath(cur)) await this.app.vault.createFolder(cur);
    }
  }

  async baseFileFor(key) {
    const fk = this.parseFolderKey(key);
    const typeKey = fk ? fk.type : key;
    const path = this.basePath(typeKey, fk?.path);
    const existing = this.app.vault.getAbstractFileByPath(path)
      || this.app.vault.getFiles().find((f) => f.path.toLowerCase() === path.toLowerCase()); // e.g. templates.base vs Templates.base
    if (existing) {
      // upgrade pages generated by the first version (plain table/cards) to notion views
      let txt = await this.app.vault.cachedRead(existing);
      // keep the page's views, but switch its filter to the type's folders
      const vi = txt.indexOf("\nviews:");
      if (!fk && vi > 0 && txt.startsWith("filters:")) {
        const nf = this.filtersBlock(typeKey, null);
        if (txt.slice(0, vi) !== nf) { txt = nf + txt.slice(vi); await this.app.vault.modify(existing, txt); }
      }
      if (/name: By folder\n/.test(txt) && /type: cards/.test(txt) && !/notion-/.test(txt))
        await this.app.vault.modify(existing, this.baseYaml(typeKey, fk?.path));
      return existing;
    }
    await this.ensureFolder(path.split("/").slice(0, -1).join("/"));
    return await this.app.vault.create(path, this.baseYaml(typeKey, fk?.path));
  }

  /* ── daily notes (core Daily notes settings) ── */
  dailySettings() {
    const o = this.app.internalPlugins?.getPluginById?.("daily-notes")?.instance?.options || {};
    return { folder: (o.folder || "").trim().replace(/^\/+|\/+$/g, ""), format: (o.format || "").trim() || "YYYY-MM-DD", template: (o.template || "").trim() };
  }
  /** the date a daily note stands for, or null */
  dailyDate(f) {
    if (!f || f.extension !== "md") return null;
    const { folder, format } = this.dailySettings();
    if (folder && !f.path.startsWith(folder + "/")) return null;
    const rel = (folder ? f.path.slice(folder.length + 1) : f.path).replace(/\.md$/, "");
    let m = moment(rel, format, true);
    if (!m.isValid() && !format.includes("/")) m = moment(f.basename, format, true);
    return m.isValid() ? m : null;
  }
  dailyPath(m) {
    const { folder, format } = this.dailySettings();
    return normalizePath((folder ? folder + "/" : "") + m.format(format) + ".md");
  }
  async openDaily(m, evt) {
    return this.openFromPanel(await this.ensureDaily(m), evt);
  }
  /** the daily note for this date, created (from the daily template) if missing */
  async ensureDaily(m) {
    const path = this.dailyPath(m);
    let file = this.app.vault.getAbstractFileByPath(path);
    if (!file) {
      const dir = path.split("/").slice(0, -1).join("/");
      if (dir && !this.app.vault.getAbstractFileByPath(dir)) await this.app.vault.createFolder(dir).catch(() => {});
      let body = "";
      const tpl = this.dailySettings().template;
      const tf = tpl && this.app.metadataCache.getFirstLinkpathDest(tpl, "");
      if (tf) {
        const now = moment();
        body = (await this.app.vault.cachedRead(tf))
          .replace(/{{\s*date\s*:\s*([^}]+?)\s*}}/gi, (_, f) => m.format(f))
          .replace(/{{\s*time\s*:\s*([^}]+?)\s*}}/gi, (_, f) => now.format(f))
          .replace(/{{\s*date\s*}}/gi, m.format(this.dailySettings().format))
          .replace(/{{\s*time\s*}}/gi, now.format("HH:mm"))
          .replace(/{{\s*title\s*}}/gi, m.format(this.dailySettings().format));
      }
      file = await this.app.vault.create(path, body);
    }
    return file;
  }

  /** type pages (a note + .base listing the type's notes) are made only when allowed: globally and for this type */
  typePagesAllowed(key) { return this.settings.openBaseOnClick !== false && !this.settings.types[key]?.noPage; }
  async openTypeBase(key, newTab = false) {
    if (!this.typePagesAllowed(key)) return false;
    try {
      const note = this.app.vault.getAbstractFileByPath(this.typeNotePath(key));
      if (note && this.app.vault.getAbstractFileByPath(this.basePath(key, null))) {
        // open right away; bring the page's filter in line with the type's folders afterwards
        await this.getMainLeaf(newTab).openFile(note);
        this.collapseMobileDrawer();
        this.baseFileFor(key).catch((e) => console.warn("[typefold] base sync", e));
        return;
      }
      await this.baseFileFor(key);
      const file = await this.typeNoteFor(key);
      await this.getMainLeaf(newTab).openFile(file);
      this.collapseMobileDrawer();
    } catch (e) { console.error("[typefold] could not open base", e); }
  }

  /* ── template: properties for new notes ── */
  /** properties a type fills in: one per folder level below the type's folder, plus fixed defaults */
  folderLevelProps(typeKey, folder) {
    const c = this.settings.types[typeKey] || {};
    const tr = this.typeRoot(typeKey);
    const rel = folder && tr && folder.startsWith(tr + "/") ? folder.slice(tr.length + 1).split("/") : [];
    const out = {};
    (c.folderProps || []).forEach((lv, i) => {
      const name = typeof lv === "string" ? lv : lv?.name;
      const match = typeof lv === "object" && lv?.match ? new RegExp(lv.match) : null;
      if (name && rel[i] && (!match || match.test(rel[i]))) out[name] = rel[i];
    });
    return out;
  }

  templateProps(typeKey, folder) {
    const c = this.settings.types[typeKey] || {};
    const today = moment().format("YYYY-MM-DD");
    const out = this.folderLevelProps(typeKey, folder);
    for (const [k, v] of Object.entries(c.defaultProps || {})) {
      out[k] = typeof v === "string" ? v.replace(/\{\{date\}\}/g, today) : v;
    }
    return out;
  }

  /* ── creation ── */
  newObjectFlow() { new TypePickerModal(this, (key) => this.createObject(key)).open(); }

  async createObject(key, extra = {}, opts = {}) {
    let fk = this.parseFolderKey(key);
    if (fk) key = fk.type;
    const conf = this.settings.types[key] || {};
    if (conf.newIn === "root" && !opts.here) fk = null; // “Always the type's folder” (unless you picked the folder yourself)
    const label = this.labelFor(key);
    const folder = normalizePath(fk?.path || this.typeFolders(key)[0] || this.settings.defaultFolder || "/");
    if (folder !== "/" && !this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
    const base = `Untitled ${label}`.replace(/[\\/:*?"<>|#^[\]]/g, "-");
    let path, i = 0;
    do {
      path = normalizePath(`${folder === "/" ? "" : folder + "/"}${base}${i ? " " + i : ""}.md`);
      i++;
    } while (this.app.vault.getAbstractFileByPath(path));
    const props = Object.assign(this.templateProps(key, folder === "/" ? "" : folder), extra);
    // template note: its text, and its properties under ours
    const tpl = conf.template && this.app.vault.getAbstractFileByPath(normalizePath(conf.template));
    let body = "";
    if (tpl && tpl.extension === "md") {
      const raw = await this.app.vault.cachedRead(tpl);
      const fmEnd = raw.startsWith("---") ? raw.indexOf("\n---", 3) : -1;
      const after = fmEnd > 0 ? raw.indexOf("\n", fmEnd + 4) : -1;
      body = (fmEnd > 0 ? (after < 0 ? "" : raw.slice(after + 1)) : raw)
        .replace(/\{\{\s*date\s*\}\}/gi, moment().format("YYYY-MM-DD"))
        .replace(/\{\{\s*time\s*\}\}/gi, moment().format("HH:mm"))
        .replace(/\{\{\s*title\s*\}\}/gi, base);
    }
    const lines = conf.matchProperty || !this.typeFolders(key).length ? [`${this.prop}: ${JSON.stringify(label)}`] : [];
    for (const [k, v] of Object.entries(props)) lines.push(`${k}: ${JSON.stringify(v)}`);
    const file = await this.app.vault.create(path, (lines.length ? `---\n${lines.join("\n")}\n---\n\n` : "") + body.replace(/^\n+/, ""));
    if (tpl) {
      const tfm = this.app.metadataCache.getFileCache(tpl)?.frontmatter || {};
      const extraFm = Object.entries(tfm).filter(([k]) => k !== "position" && !(k in props) && k !== this.prop);
      if (extraFm.length) await this.app.fileManager.processFrontMatter(file, (fm) => {
        for (const [k, v] of extraFm) if (!(k in fm)) fm[k] = typeof v === "string" ? v.replace(/\{\{\s*date\s*\}\}/gi, moment().format("YYYY-MM-DD")) : v;
      });
    }
    await this.getMainLeaf(false).openFile(file, { eState: { rename: "all" } });
    this.collapseMobileDrawer();
    return file;
  }

  /* ── tabs: a note's first alias, faintly after the title (v7 · Final report) ── */
  aliasOf(file) {
    const fm = file && this.app.metadataCache.getFileCache(file)?.frontmatter;
    const a = fm?.aliases ?? fm?.alias;
    const first = Array.isArray(a) ? a.find((x) => x != null && String(x).trim()) : a;
    return first != null && String(first).trim() ? String(first).trim() : "";
  }
  tabAliasMode() {
    const s = this.settings;
    return s.tabAliasMode || (s.showTabAliases === false ? "off" : "all");
  }
  /** should this note's tab show its alias? the setting, or the note's own ⋯-menu choice */
  showsTabAlias(file) {
    if (!file) return false;
    const mode = this.tabAliasMode();
    if (mode === "off") return false;
    const own = this.settings.tabAliasNotes?.[file.path];
    return mode === "picked" ? own === true : own !== false;
  }
  updateTabAliases() {
    const off = this.tabAliasMode() === "off";
    if (off && this._tabAliasesCleared) return;
    this._tabAliasesCleared = off;
    this.app.workspace.iterateAllLeaves((leaf) => {
      const el = leaf.tabHeaderInnerTitleEl;
      if (!el) return;
      const f = !off && leaf.view?.file;
      const alias = f && this.showsTabAlias(f) ? this.aliasOf(f) : "";
      const next = alias && alias !== f.basename ? alias : "";
      if (next) {
        if (el.dataset.otAlias !== next) el.dataset.otAlias = next;
      } else if ("otAlias" in el.dataset) {
        delete el.dataset.otAlias;
      }
    });
  }

  /* ── new note / folder from the sidebar's context menus & top New button ── */
  /** resolve the folder for the sidebar "New" button based on settings.newNoteLocation */
  resolveNewNoteFolder(view = null) {
    const loc = this.settings.newNoteLocation || "current";
    if (loc === "root") return "/";
    if (loc === "custom") {
      const raw = String(this.settings.newNoteFolder || "").trim();
      return raw ? normalizePath(raw) : "/";
    }
    // "current": active note's folder (or type root if on a type page), else selected sidebar folder/type, else vault root
    const af = this.app.workspace.getActiveFile();
    if (af) {
      const tp = this.typePageKey(af);
      if (tp && this.typeRoot(tp)) return this.typeRoot(tp);
      return af.parent?.path || "/";
    }
    const sel = view?.selected;
    if (sel) {
      const fk = this.parseFolderKey(sel);
      if (fk?.path) return fk.path;
      if (!sel.includes(":") && this.typeRoot(sel)) return this.typeRoot(sel);
    }
    return "/";
  }
  async createNoteFromNewButton(view = null) {
    return this.newNoteIn(this.resolveNewNoteFolder(view));
  }
  /** a new note in this folder: an object of its type (with its properties) when the folder is in one, else a blank note */
  async newNoteIn(folderPath) {
    const path = normalizePath(folderPath || "/");
    let typeKey = null, len = -1;
    for (const [k, c] of Object.entries(this.settings.types)) {
      if (k.includes(":") || !c.registered) continue;
      for (const f of this.typeFolders(k)) if ((path === f || path.startsWith(f + "/")) && f.length > len) { typeKey = k; len = f.length; }
    }
    if (typeKey) {
      const root = this.typeRoot(typeKey);
      return this.createObject(path === root ? typeKey : this.folderKey(typeKey, path), {}, { here: true });
    }
    if (path !== "/" && !this.app.vault.getAbstractFileByPath(path)) await this.ensureFolder(path);
    const folder = this.app.vault.getAbstractFileByPath(path);
    const file = await this.app.fileManager.createNewMarkdownFile(folder instanceof TFolder ? folder : this.app.vault.getRoot(), "Untitled");
    await this.getMainLeaf(false).openFile(file, { eState: { rename: "all" } });
    this.collapseMobileDrawer();
    return file;
  }
  /** a new folder inside this one, named "Untitled" (then rename it) */
  async newFolderIn(folderPath) {
    const parent = normalizePath(folderPath || "/");
    const base = parent === "/" ? "Untitled" : `${parent}/Untitled`;
    let path = base, i = 1;
    while (this.app.vault.getAbstractFileByPath(path)) path = `${base} ${i++}`;
    await this.app.vault.createFolder(path);
    const tf = this.app.vault.getAbstractFileByPath(path);
    if (tf) this.app.fileManager.promptForFileRename(tf);
    return tf;
  }

  /** Detect OS-level external file drags (e.g. from Finder / Explorer), excluding Typefold's internal drags */
  hasExternalFiles(e) {
    const types = e?.dataTransfer?.types;
    if (!types) return false;
    const list = Array.from(types);
    if (!list.includes("Files")) return false;
    for (const internal of ["text/ot-files", "text/ot-tree", "text/ot-type", "text/ot-fb-card", "text/ot-prop"]) {
      if (list.includes(internal)) return false;
    }
    return true;
  }

  /** Import external files or folders dropped from Finder/OS into a vault folder (non-destructive, auto-deduplicates names) */
  async importDroppedFiles(dataTransfer, targetFolderPath) {
    if (!dataTransfer) return 0;
    const baseDir = !targetFolderPath || targetFolderPath === "/" ? "" : normalizePath(targetFolderPath);
    if (baseDir) await this.ensureFolder(baseDir);

    const uniquePath = (dir, fileName) => {
      const cleanName = String(fileName || "Untitled").replace(/[\\/:*?"<>|]/g, "_").trim() || "Untitled";
      const dot = cleanName.lastIndexOf(".");
      const stem = dot > 0 ? cleanName.slice(0, dot) : cleanName;
      const ext = dot > 0 ? cleanName.slice(dot) : "";
      const prefix = dir ? `${dir}/` : "";
      let dest = normalizePath(`${prefix}${cleanName}`);
      let i = 1;
      while (this.app.vault.getAbstractFileByPath(dest)) {
        dest = normalizePath(`${prefix}${stem} ${i++}${ext}`);
      }
      return dest;
    };

    const isJunk = (name) => !name || name === ".DS_Store" || name === "Thumbs.db" || name.startsWith("._");
    let imported = 0;

    const writeFileObj = async (fileObj, dir) => {
      if (!fileObj || isJunk(fileObj.name)) return;
      const buf = await fileObj.arrayBuffer();
      const dest = uniquePath(dir, fileObj.name);
      await this.app.vault.createBinary(dest, buf);
      imported++;
    };

    const readEntry = async (entry, dir) => {
      if (!entry || isJunk(entry.name)) return;
      if (entry.isFile) {
        const fileObj = await new Promise((resolve, reject) => entry.file(resolve, reject));
        await writeFileObj(fileObj, dir);
      } else if (entry.isDirectory) {
        const subDir = normalizePath(dir ? `${dir}/${entry.name}` : entry.name);
        await this.ensureFolder(subDir);
        const reader = entry.createReader();
        const children = [];
        while (true) {
          const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
          if (!batch || !batch.length) break;
          children.push(...batch);
        }
        for (const ch of children) await readEntry(ch, subDir);
      }
    };

    const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
    const entries = items
      .filter((it) => it.kind === "file" && typeof it.webkitGetAsEntry === "function")
      .map((it) => it.webkitGetAsEntry())
      .filter(Boolean);

    try {
      if (entries.length) {
        for (const ent of entries) await readEntry(ent, baseDir);
      } else if (dataTransfer.files?.length) {
        for (const f of Array.from(dataTransfer.files)) await writeFileObj(f, baseDir);
      }
    } catch (err) {
      console.warn("[typefold] external drop import error", err);
      new Notice(`Import error: ${err?.message || err}`);
    }

    if (imported > 0) {
      const destLabel = baseDir ? baseDir.split("/").pop() : "vault root";
      new Notice(`Imported ${imported} ${imported === 1 ? "file" : "files"} into “${destLabel}”.`);
      this.rebuild();
    }
    return imported;
  }

  /** Bind a container element to accept external OS file drops */
  bindExternalDrop(el, getTargetFolder, { cls = "ot-drop-area", onDone } = {}) {
    el.addEventListener("dragover", (e) => {
      if (!this.hasExternalFiles(e)) return;
      const target = getTargetFolder();
      if (target == null) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
      el.addClass(cls);
    });
    el.addEventListener("dragleave", (e) => {
      if (!el.contains(e.relatedTarget)) el.removeClass(cls);
    });
    el.addEventListener("drop", async (e) => {
      el.removeClass(cls);
      if (!this.hasExternalFiles(e)) return;
      const target = getTargetFolder();
      if (target == null) return;
      e.preventDefault();
      e.stopPropagation();
      const n = await this.importDroppedFiles(e.dataTransfer, target);
      if (n > 0) onDone?.();
    });
  }

  /* ── views ── */
  /* ── property types (Obsidian keeps one type per property name, vault-wide) ── */
  propType(name) {
    if (!name) return "text";
    const low = String(name).toLowerCase();
    if (low === "tags" || low === "tag") return "tags";
    if (low === "aliases" || low === "alias") return "aliases";
    const m = this.app.metadataTypeManager;
    try {
      return m?.getAssignedType?.(name)
        || m?.getAssignedType?.(low)
        || m?.getPropertyInfo?.(name)?.type
        || m?.getPropertyInfo?.(low)?.type
        || m?.properties?.[low]?.type
        || m?.types?.[name]
        || m?.types?.[low]
        || "text";
    } catch (e) { return "text"; }
  }
  resolvedPropType(name) {
    if (!name) return "text";
    const low = String(name).toLowerCase();
    if (low === "tags" || low === "tag") return "tags";
    if (low === "aliases" || low === "alias") return "aliases";
    const m = this.app.metadataTypeManager;
    try {
      const assigned = m?.getAssignedType?.(name)
        || m?.getAssignedType?.(low)
        || m?.getPropertyInfo?.(name)?.type
        || m?.getPropertyInfo?.(low)?.type
        || m?.properties?.[low]?.type
        || m?.types?.[name]
        || m?.types?.[low];
      if (assigned) return assigned;
    } catch (e) {}
    return this.inferPropType(name);
  }
  setPropType(name, type) {
    const m = this.app.metadataTypeManager;
    if (!name || !type || this.propType(name) === type) return;
    this._propTypeIdx = null;
    try { m?.setType?.(name, type); } catch (e) { console.warn("Typefold: property type", name, e); }
  }
  /** the type most notes already use for this property (from their values); "text" when no note has it */
  inferPropType(name) {
    if (!name) return "text";
    const now = Date.now();
    if (!this._propTypeIdx || now - this._propTypeIdx.at > 5000) {
      const idx = new Map(); // name(lowercase) → Map(type → count)
      const kind = (v) => {
        if (Array.isArray(v)) return "multitext";
        if (typeof v === "boolean") return "checkbox";
        if (typeof v === "number") return "number";
        if (typeof v === "string") {
          if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return "datetime";
          if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return "date";
          return "text";
        }
        return null; // null / empty values say nothing about the type
      };
      for (const f of this.app.vault.getMarkdownFiles()) {
        const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
        if (!fm) continue;
        for (const [k, v] of Object.entries(fm)) {
          if (k === "position") continue;
          const t = kind(v);
          if (!t) continue;
          const m = idx.get(k.toLowerCase()) || new Map();
          m.set(t, (m.get(t) || 0) + 1);
          idx.set(k.toLowerCase(), m);
        }
      }
      this._propTypeIdx = { at: now, idx };
    }
    const m = this._propTypeIdx.idx.get(String(name).toLowerCase());
    if (!m || !m.size) return "text";
    return [...m.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }

  /** a value as typed in the dialog → what goes into frontmatter for that property type */
  coerceProp(type, raw) {
    const v = raw == null ? "" : String(raw).trim();
    if (type === "checkbox") return v === "true" || v === "1" || v === "yes";
    if (type === "number") return v === "" ? "" : Number.isFinite(Number(v)) ? Number(v) : v;
    if (type === "multitext" || type === "tags" || type === "aliases") return v ? v.split(",").map((x) => x.trim()).filter(Boolean) : [];
    return v;
  }

  /** the note chosen as Home in settings, if Home is set to a note */
  homeFile() {
    if (this.settings.homeMode !== "note" || !this.settings.homeNote) return null;
    const f = this.app.vault.getAbstractFileByPath(normalizePath(this.settings.homeNote))
      || this.app.metadataCache.getFirstLinkpathDest(this.settings.homeNote.replace(/\.md$/, ""), "");
    return f && f.extension ? f : null;
  }
  homeLeaf() {
    const ws = this.app.workspace;
    const f = this.homeFile();
    if (!f) return ws.getLeavesOfType(HOME_VIEW).find((l) => l.getRoot?.() === ws.rootSplit) || null;
    let found = null;
    ws.iterateRootLeaves((l) => { if (!found && l.view?.file?.path === f.path) found = l; });
    return found;
  }
  async openHome(newTab = false) {
    const ws = this.app.workspace;
    // never leave or reuse a Home view trapped inside a sidebar split
    for (const l of ws.getLeavesOfType(HOME_VIEW)) {
      if (l.getRoot?.() !== ws.rootSplit) { try { l.detach(); } catch (e) {} }
    }
    const f = this.homeFile();
    if (f) {
      const there = this.homeLeaf();
      if (there && !newTab) {
        ws.setActiveLeaf(there, { focus: true });
        ws.revealLeaf(there);
        this.collapseMobileDrawer();
        return;
      }
      const leaf = this.getMainLeaf(newTab);
      await leaf.openFile(f);
      ws.setActiveLeaf(leaf, { focus: true });
      ws.revealLeaf(leaf);
      this.collapseMobileDrawer();
      return;
    }
    if (this.settings.homeMode === "note" && this.settings.homeNote) new Notice(`Home note “${this.settings.homeNote}” wasn't found, so the Typefold Home opened instead.`);
    const existing = ws.getLeavesOfType(HOME_VIEW).find((l) => l.getRoot?.() === ws.rootSplit);
    if (existing && !newTab) {
      ws.setActiveLeaf(existing, { focus: true });
      ws.revealLeaf(existing);
      this.collapseMobileDrawer();
      return;
    }
    const leaf = this.getMainLeaf(newTab);
    await leaf.setViewState({ type: HOME_VIEW, active: true });
    ws.setActiveLeaf(leaf, { focus: true });
    ws.revealLeaf(leaf);
    this.collapseMobileDrawer();
  }

  async openTagView(tag, newTab = false) {
    tag = String(tag || "").replace(/^#/, "").trim();
    if (!tag) return;
    const ws = this.app.workspace;
    const leaf = this.getMainLeaf(newTab);
    await leaf.setViewState({ type: TAG_VIEW, active: true, state: { tag } });
    ws.setActiveLeaf(leaf, { focus: true });
    ws.revealLeaf(leaf);
    this.collapseMobileDrawer();
  }

  async openCollectionView(key, newTab = false) {
    key = String(key || "").trim();
    if (!key) return;
    const ws = this.app.workspace;
    const leaf = this.getMainLeaf(newTab);
    await leaf.setViewState({ type: COLLECTION_VIEW, active: true, state: { key } });
    ws.setActiveLeaf(leaf, { focus: true });
    ws.revealLeaf(leaf);
    this.collapseMobileDrawer();
  }

  refreshViews(activeOnly = false) {
    if (!activeOnly) {
      for (const leaf of this.app.workspace.getLeavesOfType(HOME_VIEW)) {
        if (leaf.view?.containerEl?.isShown?.() === false) { if (leaf.view) leaf.view._stale = true; continue; }
        leaf.view?.render?.();
      }
      for (const leaf of this.app.workspace.getLeavesOfType(TAG_VIEW)) {
        if (leaf.view?.containerEl?.isShown?.() === false) { if (leaf.view) leaf.view._stale = true; continue; }
        leaf.view?.render?.();
      }
      for (const leaf of this.app.workspace.getLeavesOfType(COLLECTION_VIEW)) {
        if (leaf.view?.containerEl?.isShown?.() === false) { if (leaf.view) leaf.view._stale = true; continue; }
        leaf.view?.render?.();
      }
      for (const h of this.homeEmbeds || []) h.render();
    } else {
      for (const leaf of this.app.workspace.getLeavesOfType(HOME_VIEW)) { if (leaf.view) leaf.view._stale = true; }
    }
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (!(leaf.view instanceof TypefoldView)) continue;
      activeOnly ? leaf.view.markActive() : leaf.view.render();
    }
  }

  async activateView(reveal = true) {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) workspace.iterateAllLeaves((l) => { if (!leaf && l.getViewState?.().type === VIEW_TYPE) leaf = l; });
    if (!leaf) {
      leaf = workspace.getLeftLeaf(false);
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
      // size the sidebar to what's shown: just the tree, or tree + a compact note list
      try {
        const st = this.settings;
        workspace.leftSplit?.setSize?.(st.listClosed ? st.navWidth + 16 : st.navWidth + 300);
      } catch (e) {}
    }
    if (reveal) workspace.revealLeaf(leaf);
  }

  /* ───────── note decoration (banner, chips, related cards) ───────── */
  decorateAll() {
    this.app.workspace.getLeavesOfType("markdown").forEach((leaf) => {
      if (leaf.view instanceof MarkdownView && leaf.view.containerEl.isShown?.() !== false) this.decorate(leaf.view);
    });
  }

  bumpDeco() { this._decoVer = (this._decoVer || 0) + 1; }
  /** distinguish Reading View ("reading"), Live Preview ("live"), and Source Mode ("source") */
  viewModeOf(view) {
    if (view?.getMode?.() === "preview") return "reading";
    const st = view?.getState?.();
    if (st && typeof st.source === "boolean") return st.source ? "source" : "live";
    const srcEl = view?.contentEl?.querySelector(".markdown-source-view");
    if (srcEl) return srcEl.classList.contains("is-live-preview") ? "live" : "source";
    return "live";
  }
  noteDisplayForMode(vmode) {
    if (vmode === "reading") return this.settings.noteDisplayReading || "all";
    if (vmode === "source") return this.settings.noteDisplaySource || "off";
    return this.settings.noteDisplayLive || "all";
  }
  shouldDecorateFile(file, typeKey = this.typeOfFile(file), fnFolder = this.folderOfFolderNote(file), typePage = this.typePageKey(file)) {
    if (!file || file.extension !== "md") return false;
    return !!(typeKey || fnFolder || typePage || this.settings.decorateAllNotes);
  }
  /** watch .markdown-source-view class flips between Live Preview and Source Mode */
  watchViewMode(view) {
    if (!view || view._otModeMO) return;
    const srcEl = view.contentEl?.querySelector(".markdown-source-view");
    if (!srcEl) return;
    let wasLive = srcEl.classList.contains("is-live-preview");
    const mo = new MutationObserver(() => {
      const nowLive = srcEl.classList.contains("is-live-preview");
      if (nowLive !== wasLive) {
        wasLive = nowLive;
        if (view.file && view.getMode?.() !== "preview") this.decorate(view);
      }
    });
    mo.observe(srcEl, { attributes: true, attributeFilter: ["class"] });
    view._otModeMO = mo;
    (this._modeMOs ||= new Set()).add(mo);
  }
  decorate(view) {
    const file = view.file;
    const root = view.contentEl;
    this.watchViewMode(view);
    this.watchPaneWidth(view);
    const mode = view.getMode?.() || "source";
    const vmode = this.viewModeOf(view);
    const modePref = this.noteDisplayForMode(vmode);
    const iconPos = this.pageIconPos();
    const wantAny = modePref !== "off";
    const wantBanner = this.settings.showBanner && (modePref === "all" || modePref === "banner");
    const wantHeader = (modePref === "all" || modePref === "header");
    const modeRoot = root.querySelector(mode === "preview" ? ".markdown-reading-view" : ".markdown-source-view") || root;
    // skip views whose note, mode, settings and data haven't changed since they were last drawn
    // _otRun: a reloaded plugin redraws everything once, even notes the old instance drew
    this._otRun = this._otRun || Math.random().toString(36).slice(2);
    const sig = file
      ? `${file.path}|${this.noteHeaderFp(file)}|${vmode}|${modePref}|${iconPos}|${this.settings.decorateAllNotes ? 1 : 0}|${this.settings.showBanner ? 1 : 0}|${this._decoVer || 0}|${this._otRun}`
      : "";
    if (file && view._otSig === sig) {
      if (!view._otObj) return;
      const hasChips = !wantHeader || !!modeRoot.querySelector(".ot-note-chipsrow");
      const hasBanner = !wantBanner || !view._otHadBanner || !!modeRoot.querySelector(".ot-note-top");
      if (hasChips && hasBanner) return;
    }
    // remove any stray orphaned Iconize title icons outside the title wrapper (prevents duplicate icons below properties)
    modeRoot.querySelectorAll(".iconize-title-icon").forEach((el) => {
      if (!el.closest(".iconize-inline-title-wrapper")) el.remove();
    });
    if (view._otRelTimer) { window.clearTimeout(view._otRelTimer); view._otRelTimer = null; }
    const activeScroller = modeRoot.querySelector(".cm-scroller, .markdown-preview-view")
      || (modeRoot.matches?.(".cm-scroller, .markdown-preview-view") ? modeRoot : null);
    const savedScroll = activeScroller ? activeScroller.scrollTop : 0;
    root.querySelectorAll(".ot-note-header, .ot-related").forEach((el) => el.remove());
    view.headerEl?.querySelectorAll(".ot-header-crumbs").forEach((el) => el.remove());
    view.headerEl?.querySelector(".view-header-title-container")?.removeClass("ot-crumbs-in-header");
    view._otCrumbsDone = false;
    view._otSig = sig;
    if (!file) return;
    const typeKey = this.typeOfFile(file);
    const fnFolder = this.folderOfFolderNote(file);
    const typePage = this.typePageKey(file);
    const eligible = this.shouldDecorateFile(file, typeKey, fnFolder, typePage);
    // breadcrumb in the header bar, in place of Obsidian's own path; it fades out once you scroll
    if (this.settings.showBreadcrumb !== false && this.settings.breadcrumbPlace !== "title") {
      const tc = view.headerEl?.querySelector(".view-header-title-container");
      const crumbs = tc && this.renderBreadcrumb(file, typeKey, fnFolder);
      if (crumbs) {
        crumbs.removeClass("ot-note-header");
        crumbs.addClass("ot-header-crumbs");
        tc.prepend(crumbs);
        tc.addClass("ot-crumbs-in-header");
      }
      if (!view._otScrollHooked) {
        view._otScrollHooked = true;
        this.registerDomEvent(view.contentEl, "scroll", (e) => {
          const t = e.target;
          if (t instanceof HTMLElement && t.matches(".cm-scroller, .markdown-preview-view")) view.containerEl.toggleClass("ot-scrolled", t.scrollTop > 8);
        }, { capture: true, passive: true });
      }
      view.containerEl.toggleClass("ot-scrolled", savedScroll > 8);
    }
    const active = eligible && wantAny;
    view.containerEl.toggleClass("ot-object-note", active);
    view.containerEl.toggleClass("ot-folder-note", active && (!!fnFolder || !!typePage));
    view.containerEl.toggleClass("ot-type-page", active && !!typePage);
    view._otObj = active;
    if (!active) {
      view.containerEl.removeClass("ot-cover-full", "ot-cover-inset", "ot-cover-top", "ot-has-banner", "ot-show-props", "ot-tf-props", "ot-hide-iz-icon", "ot-iz-colored", "ot-icon-inline");
      view.containerEl.style.removeProperty("--ot-title-icon-color");
      view._otHadBanner = false;
      return;
    }
    // the editor may not have drawn the title yet: try again on the next frames; if inline title is hidden, fall back to sizer
    const activeTitle = modeRoot.querySelector(".inline-title");
    const fallbackSizer = !activeTitle ? modeRoot.querySelector(".cm-sizer, .markdown-preview-sizer") : null;
    const inlineTitleOn = document.body.classList.contains("show-inline-title");
    if (!activeTitle && (!fallbackSizer || (inlineTitleOn && (view._otTries || 0) < 4))) {
      view._otSig = null;
      const n = (view._otTries || 0) + 1;
      view._otTries = n;
      if (n <= 12) requestAnimationFrame(() => { if (view.file === file) this.decorate(view); });
      return;
    }
    view._otTries = 0;

    if (active && (activeTitle || fallbackSizer)) {
      const title = activeTitle;
      const anchor = title ? (title.parentElement?.classList.contains("iconize-inline-title-wrapper") ? title.parentElement : title) : null;
      const fallbackRef = !anchor && fallbackSizer
        ? (fallbackSizer.querySelector(":scope > .metadata-container, :scope > .cm-contentContainer, :scope > .mod-header, :scope > div") || fallbackSizer.firstChild)
        : null;
      const insertBeforeAnchor = (node) => {
        if (anchor) anchor.before(node);
        else if (fallbackSizer) fallbackSizer.insertBefore(node, fallbackRef);
      };
      // layout: [banner] → [Iconize title icon] → title → [chips]
      const header = createDiv("ot-note-header ot-note-chipsrow");
      // keep clicks on chips/buttons inside Live Preview from bubbling to CodeMirror and jumping scroll to the cursor
      header.addEventListener("mousedown", (e) => { e.stopPropagation(); });
      const opts = { showBanner: wantBanner, showHeader: wantHeader };
      if (typePage) this.renderTypePageHeader(header, file, typePage, view, opts);
      else this.renderNoteHeader(header, file, typeKey, fnFolder, view, opts);
      const banner = header.querySelector(":scope > .ot-banner");
      let top = null;
      if (banner) {
        // a cover across the whole pane, Notion-style
        top = createDiv("ot-note-header ot-note-top");
        top.addEventListener("mousedown", (e) => { e.stopPropagation(); });
        top.appendChild(banner);
        const icon = anchor?.previousElementSibling?.classList.contains("iconize-title-icon") ? anchor.previousElementSibling : null;
        if (icon) icon.before(top);
        else insertBeforeAnchor(top);
        top.dataset.otPage = file.path;
        // generated banners (no image) get the width items on right-click too
        top.addEventListener("contextmenu", (evt) => {
          if (evt.defaultPrevented) return;
          evt.preventDefault();
          const m = new Menu();
          this.addBannerWidthItems(m, file.path);
          m.showAtMouseEvent(evt);
        });
      }
      const coverW = this.bannerWidthFor(file.path);
      view.containerEl.toggleClass("ot-cover-full", !!top && coverW === "full");
      view.containerEl.toggleClass("ot-cover-inset", !top || coverW !== "full");
      // any banner starts right at the top of the pane; the header bar floats over it
      view.containerEl.toggleClass("ot-cover-top", !!top);
      view._otHadBanner = !!top;
      if (top) {
        this.fitCover(top);
        this.watchCover(view);
        requestAnimationFrame(() => { if (top.isConnected) this.fitCover(top); });
        const bImg = top.querySelector("img");
        if (bImg && !bImg.complete) bImg.addEventListener("load", () => { if (top.isConnected) this.fitCover(top); }, { once: true });
      }
      view.containerEl.toggleClass("ot-has-banner", !!top);
      if (wantHeader) {
        if (anchor) anchor.after(header);
        else insertBeforeAnchor(header);
      } else {
        view.containerEl.removeClass("ot-tf-props", "ot-show-props");
      }
      // icon / cover buttons stay next to the properties chip under the title
      // the colour picked for this note's icon also colours Iconize's big icon above the title
      const izColor = this.iconizeInfo(fnFolder ? fnFolder.path : file.path)?.color;
      view.containerEl.toggleClass("ot-iz-colored", !!izColor);
      if (izColor) view.containerEl.style.setProperty("--ot-title-icon-color", izColor);
      else view.containerEl.style.removeProperty("--ot-title-icon-color");
      // Typefold owns in-note page icon rendering on decorated notes so Iconize never creates duplicate/misplaced icons
      view.containerEl.toggleClass("ot-hide-iz-icon", true);

      let crumbs = null;
      if (this.settings.showBreadcrumb !== false && this.settings.breadcrumbPlace === "title" && !typePage) {
        crumbs = this.renderBreadcrumb(file, typeKey, fnFolder);
      }

      const fIcon = fnFolder ? this.folderStyle(fnFolder.path) : null;
      const fIz = fnFolder ? this.iconizeInfo(fnFolder.path) : null;
      const fileIz = this.iconizeInfo(file.path);
      const izRule = !fileIz?.name && !fnFolder && !(typePage && this.settings.hideIconizeOnTypePages) ? this.iconizeRuleFor(file) : null;
      const fFallbackColor = fIcon?.color || (typeKey ? this.colorFor(typeKey) : NO_COLOR);
      let ownRaw = null;
      let borrowedIcon = false;
      if (iconPos !== "none") {
        if (fnFolder) {
          if (fIcon?.icon && isImageIcon(fIcon.icon)) ownRaw = { icon: fIcon.icon, color: fIcon.color };
          else if (this.settings.noteIcons?.[file.path]) ownRaw = this.settings.noteIcons[file.path];
          else if (fIcon?.icon) ownRaw = { icon: fIcon.icon, color: fIcon.color };
          else if (fIz?.name) ownRaw = { iconize: fIz, color: fIz.color || fFallbackColor };
          else if (fileIz?.name) ownRaw = { iconize: fileIz, color: fileIz.color || fFallbackColor };
        } else if (!typePage) {
          const pIc = !this.settings.noteIcons?.[file.path] && !fileIz?.name ? this.resolvedParentIcon(file) : null;
          if (pIc) borrowedIcon = true;
          ownRaw = this.settings.noteIcons?.[file.path]
            || (fileIz?.name ? { iconize: fileIz, color: fileIz.color || NO_COLOR } : null)
            || pIc
            || (izRule?.icon ? { iconize: { name: izRule.icon, color: izRule.color }, color: izRule.color || NO_COLOR } : null);
        } else if (!this.settings.hideIconizeOnTypePages && fileIz?.name) {
          ownRaw = { iconize: fileIz, color: fileIz.color || NO_COLOR };
        }
      }
      const isImg = !!(ownRaw?.icon && isImageIcon(ownRaw.icon));
      const own = ownRaw;
      const isInlineIcon = iconPos === "inline" && !!own;
      view.containerEl.toggleClass("ot-icon-inline", isInlineIcon);

      let pi = null;
      if (own) {
        pi = createDiv("ot-note-header ot-page-icon" + (isInlineIcon ? " is-inline" : "") + (isImg ? " ot-page-icon-img" : ""));
        const pColor = own.color && own.color !== NO_COLOR ? own.color : "var(--text-normal)";
        pi.style.setProperty("--ot-color", pColor);
        if (own.iconize) {
          const izCol = own.color && own.color !== NO_COLOR && !String(own.color).startsWith("var(") ? own.color : own.iconize.color;
          if (!this.drawIconize(pi, { name: own.iconize.name, color: izCol })) {
            setIcon(pi, TypefoldPlugin.iconizeToLucide(own.iconize.name) || own.iconize.name, izCol);
          }
        } else {
          setIcon(pi, own.icon, own.color && own.color !== NO_COLOR ? own.color : undefined);
        }
        if (isImg) {
          pi.setAttr("aria-label", borrowedIcon ? "Right-click to change icon" : "Right-click to resize, reposition or change icon");
          pi.oncontextmenu = (evt) => {
            evt.preventDefault();
            if (borrowedIcon) new NoteIconModal(this, file).open();
            else this.pageIconMenu(evt, pi, file, fnFolder, typeKey, own.icon);
          };
        } else {
          pi.setAttr("aria-label", "Right-click to change icon");
          pi.oncontextmenu = (evt) => {
            evt.preventDefault();
            if (fnFolder && typeKey) new TypeConfigModal(this, this.folderKey(typeKey, fnFolder.path), () => this.afterIconChange(file)).open();
            else new NoteIconModal(this, file).open();
          };
        }
      }

      // Order:
      // - above:  [top banner] → [pi] → [crumbs] → [anchor title] → [header chips]
      // - inline: [top banner] → [crumbs] → [pi.is-inline] [anchor title] → [header chips]
      const placeBeforeTitle = (node) => {
        if (!node) return;
        if (anchor) anchor.before(node);
        else if (wantHeader && header.isConnected) header.before(node);
        else insertBeforeAnchor(node);
      };
      if (isInlineIcon) {
        placeBeforeTitle(crumbs);
        placeBeforeTitle(pi);
      } else {
        placeBeforeTitle(pi);
        placeBeforeTitle(crumbs);
      }
      if (activeScroller && savedScroll > 0 && Math.abs(activeScroller.scrollTop - savedScroll) >= 1) {
        activeScroller.scrollTop = savedScroll;
      }
    }
  }

  renderTypePageHeader(header, file, key, view, opts = {}) {
    const showBanner = opts.showBanner !== undefined ? opts.showBanner : this.settings.showBanner;
    const showHeader = opts.showHeader !== undefined ? opts.showHeader : true;
    const color = this.colorFor(key);
    const rule = showHeader && !this.settings.hideIconizeOnTypePages && !this.settings.iconizeHintDismissed ? this.iconizeRuleFor(file) : null;
    if (rule) {
      const hint = header.createDiv("ot-hint");
      setIcon(hint.createSpan("ot-hint-icon"), "info");
      const tx = hint.createDiv("ot-hint-text");
      tx.createSpan({ text: `The icon above the title comes from your Iconize rule “${rule.rule}”, which also matches “${file.basename}”. ` });
      tx.createSpan({ cls: "ot-hint-sub", text: "Hide it on type pages, or narrow the rule in Iconize (e.g. ^" + rule.rule + "$)." });
      const acts = hint.createDiv("ot-hint-acts");
      const btn = (text, fn, cta) => { const b = acts.createEl("button", { text, cls: cta ? "mod-cta" : "" }); b.onclick = fn; };
      btn("Hide on type pages", async () => { this.settings.hideIconizeOnTypePages = true; await this.saveSettings(false); this.decorateAll(); }, true);
      btn("Open Iconize settings", () => { try { this.app.setting.open(); this.app.setting.openTabById("obsidian-icon-folder"); } catch (e) {} });
      btn("Don't show again", async () => { this.settings.iconizeHintDismissed = true; await this.saveSettings(false); this.decorateAll(); });
    }
    if (showBanner) {
      const src = this.thumbnailFor(file, true);
      if (src) this.bannerImage(header, src, file.path, file);
      else this.drawTypeBanner(header, key, file);
    }
    if (!showHeader) return;
    const chips = header.createDiv("ot-chips");
    const openInNav = () => this.activateView().then(() => this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view?.select(key, { noOpen: true }));
    const tchip = chips.createDiv("ot-chip ot-type-chip");
    tchip.style.setProperty("--ot-color", color);
    setIcon(tchip.createSpan("ot-chip-icon"), this.iconFor(key));
    tchip.createSpan({ text: "Object type" });
    tchip.onclick = openInNav;
    const n = this.filesFor(key).length;
    const rootFolders = this.typeFolders(key)
      .map((fp) => this.app.vault.getAbstractFileByPath(fp))
      .filter((af) => af instanceof TFolder);
    const subCount = rootFolders.length === 1
      ? rootFolders[0].children.filter((c) => c instanceof TFolder && !c.name.startsWith(".") && !this.isArchived(c.path)).length
      : rootFolders.length;
    const fOpen = this.isFolderBoxOpen(file);
    const fchip = chips.createDiv("ot-chip ot-folder-chip" + (rootFolders.length && fOpen ? " is-open" : ""));
    setIcon(fchip.createSpan("ot-chip-icon"), "files");
    fchip.createSpan({ text: `${n} notes` });
    if (subCount > 0) { fchip.createSpan({ cls: "ot-dot", text: "·" }); fchip.createSpan({ text: `${subCount} folders` }); }
    fchip.setAttr("aria-label", rootFolders.length
      ? (fOpen ? "Hide folder contents" : "Show subfolders & files") + " · ⌘-click opens in sidebar"
      : "Show in sidebar");
    fchip.onclick = (evt) => {
      evt.stopPropagation();
      if (!rootFolders.length || Keymap.isModEvent(evt)) return openInNav();
      this.toggleFolderBoxOpen(file, fchip, header, true);
    };
    const add = chips.createDiv("ot-chip ot-folder-chip");
    setIcon(add.createSpan("ot-chip-icon"), "plus");
    add.createSpan({ text: `New ${this.labelFor(key)}` });
    add.onclick = () => this.createObject(key);
    const edit = chips.createDiv("ot-chip-btn");
    setIcon(edit, "palette");
    edit.setAttr("aria-label", "Icon, colour & folders");
    edit.onclick = () => new TypeConfigModal(this, key, () => this.decorateAll()).open();
    const hasCustomBanner = !!this.bannerKey(file);
    const bbtn = chips.createDiv("ot-chip-btn");
    setIcon(bbtn, "image");
    bbtn.setAttr("aria-label", hasCustomBanner ? "Banner" : "Change banner");
    bbtn.onclick = (evt) => {
      if (!hasCustomBanner) return new BannerPickerModal(this, file).open();
      const m = new Menu();
      const box = view?.containerEl.querySelector(".ot-banner");
      const bpath = box?.dataset.bannerPath;
      if (box && bpath) {
        const st = this.bannerStyle(bpath);
        m.addItem((i) => i.setTitle("Fill").setIcon("maximize").setChecked(st.fit === "fill").onClick(async () => { await this.setBannerStyle(bpath, { fit: "fill" }); this.applyBannerStyle(box, bpath); }));
        m.addItem((i) => i.setTitle("Fit").setIcon("minimize").setChecked(st.fit === "fit").onClick(async () => { await this.setBannerStyle(bpath, { fit: "fit" }); this.applyBannerStyle(box, bpath); }));
        m.addItem((i) => i.setTitle("Reposition & crop").setIcon("crop").onClick(() => this.repositionBanner(box, bpath)));
        this.addBannerBgItems(m, box, bpath);
        m.addSeparator();
      }
      m.addItem((i) => i.setTitle("Change banner").setIcon("image").onClick(() => new BannerPickerModal(this, file).open()));
      m.addItem((i) => i.setTitle("Use default banner").setIcon("rotate-ccw").onClick(() => this.setBanner(file, null)));
      m.showAtMouseEvent(evt);
    };
    if (rootFolders.length) {
      this.renderFolderBox(header, file, rootFolders.length === 1 ? rootFolders[0] : rootFolders, key, view);
    }
  }

  renderNoteHeader(header, file, typeKey, fnFolder = null, view = null, opts = {}) {
    const showBanner = opts.showBanner !== undefined ? opts.showBanner : this.settings.showBanner;
    const showHeader = opts.showHeader !== undefined ? opts.showHeader : true;
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter || {};
    const fstyle = fnFolder ? this.folderStyle(fnFolder.path) : null;
    const color = fstyle?.color || (typeKey ? this.colorFor(typeKey) : "var(--ot-accent)");
    const bannerHidden = this.isBannerHidden(file);
    if (showBanner && !bannerHidden) {
      const src = this.thumbnailFor(file, true);
      if (src) this.bannerImage(header, src, file.path, file);
      else if (this.usesDefaultBanner(file)) this.drawDefaultBanner(header, file);
    }
    if (!showHeader) return;
    const chips = header.createDiv("ot-chips");
    const openInNav = (k) => this.activateView().then(() => this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view?.select(k));
    const fileTypes = this.typesOfFile(file);
    const typeGroup = chips.createDiv("ot-type-chips");
    if (fileTypes.length) {
      fileTypes.forEach((tk, idx) => {
        const tchip = typeGroup.createDiv("ot-chip ot-type-chip");
        tchip.style.setProperty("--ot-color", this.colorFor(tk));
        setIcon(tchip.createSpan("ot-chip-icon"), this.iconFor(tk));
        tchip.createSpan({ text: this.labelFor(tk) });
        if (idx === fileTypes.length - 1) setIcon(tchip.createSpan("ot-type-chip-caret"), "chevron-down");
        tchip.setAttr("aria-label", "Toggle types · ⌘-click opens in sidebar");
        tchip.onclick = (evt) => {
          evt.stopPropagation();
          if (Keymap.isModEvent(evt)) return openInNav(tk);
          this.openTypePopover(typeGroup, file);
        };
      });
    } else {
      const addType = typeGroup.createDiv("ot-chip ot-type-chip ot-type-add");
      setIcon(addType.createSpan("ot-chip-icon"), "plus");
      addType.createSpan({ text: "Type" });
      setIcon(addType.createSpan("ot-type-chip-caret"), "chevron-down");
      addType.setAttr("aria-label", "Choose types");
      addType.onclick = (evt) => { evt.stopPropagation(); this.openTypePopover(typeGroup, file); };
    }
    if (fnFolder) {
      const notes = [], subs = fnFolder.children.filter((c) => !c.extension && !c.name.startsWith(".") && !this.isArchived(c.path)).length;
      const walk = (fo) => fo.children.forEach((c) => c.extension ? (c.extension === "md" && c !== file && !this.isFolderNote(c) && !this.isArchived(c.path) && notes.push(c)) : (!c.name.startsWith(".") && !this.isArchived(c.path) && walk(c)));
      walk(fnFolder);
      const fOpen = this.isFolderBoxOpen(file);
      const fchip = chips.createDiv("ot-chip ot-folder-chip" + (fOpen ? " is-open" : ""));
      const fchipIc = fchip.createSpan("ot-chip-icon");
      const fChipInfo = this.crumbIconInfo(fnFolder.path, null, null);
      if (fChipInfo?.iconize) {
        const izCol = fstyle?.color && fstyle.color !== NO_COLOR && !String(fstyle.color).startsWith("var(") ? fstyle.color : fChipInfo.iconize.color;
        if (!this.drawIconize(fchipIc, { name: fChipInfo.iconize.name, color: izCol })) {
          setIcon(fchipIc, TypefoldPlugin.iconizeToLucide(fChipInfo.iconize.name) || "folder");
        }
      } else {
        setIcon(fchipIc, fChipInfo?.icon || fstyle?.icon || "folder");
      }
      if (fstyle?.color) fchip.style.setProperty("--ot-color", fstyle.color), fchip.addClass("has-color");
      fchip.createSpan({ text: `${notes.length} notes` });
      if (subs) { fchip.createSpan({ cls: "ot-dot", text: "·" }); fchip.createSpan({ text: `${subs} folders` }); }
      fchip.setAttr("aria-label", (fOpen ? "Hide folder contents" : "Show subfolders & files") + (typeKey ? " · ⌘-click opens in sidebar" : ""));
      fchip.onclick = (evt) => {
        evt.stopPropagation();
        if (typeKey && Keymap.isModEvent(evt)) return openInNav(this.folderKey(typeKey, fnFolder.path));
        this.toggleFolderBoxOpen(file, fchip, header, !!typeKey);
      };
    }

    // collections (links to notes) and tags are shown apart, under the chips
    const listOf = (v) => (Array.isArray(v) ? v : v == null ? [] : String(v).split(/[,\s]+/)).map((x) => String(x ?? "").trim()).filter(Boolean);
    const cols = listOf(fm.collections).map(cleanLink);
    const tags = (Array.isArray(fm.tags) ? fm.tags : fm.tags == null ? [] : String(fm.tags).split(/[,\s]+/))
      .map((x) => String(x ?? "").replace(/^#/, "").trim()).filter(Boolean);
    // properties: show / edit them right here (type & cssclasses are managed in the chip bar above, so hide them here)
    this.propsOpen ||= new Set();
    const nProps = Object.keys(fm).filter((k) => k !== "position" && !this.isHiddenProp(k)).length;
    const tfProps = this.settings.propertiesView !== "obsidian";
    const open = tfProps ? this.propsOpen.has(file.path) : !this.settings.hideProperties || this.propsOpen.has(file.path);
    view?.containerEl.toggleClass("ot-show-props", !tfProps && open);
    view?.containerEl.toggleClass("ot-tf-props", tfProps);
    const pbtn = chips.createDiv("ot-chip ot-props-chip" + (open ? " is-open" : ""));
    setIcon(pbtn.createSpan("ot-chip-icon"), "list");
    pbtn.createSpan({ text: nProps === 1 ? "1 property" : nProps ? `${nProps} properties` : "Add property" });
    pbtn.setAttr("aria-label", open ? "Hide properties" : "Show and edit properties");
    pbtn.onclick = () => {
      if (tfProps) {
        // Typefold's own properties box: every property, editable in place
        const willOpen = !this.propsOpen.has(file.path);
        willOpen ? this.propsOpen.add(file.path) : this.propsOpen.delete(file.path);
        pbtn.toggleClass("is-open", willOpen);
        pbtn.setAttr("aria-label", willOpen ? "Hide properties" : "Show and edit properties");
        header._otPropBox?.redraw();
        return;
      }
      const willOpen = !view?.containerEl.hasClass("ot-show-props");
      willOpen ? this.propsOpen.add(file.path) : this.propsOpen.delete(file.path);
      view?.containerEl.toggleClass("ot-show-props", willOpen);
      pbtn.toggleClass("is-open", willOpen);
      pbtn.setAttr("aria-label", willOpen ? "Hide properties" : "Show and edit properties");
      if (willOpen && !nProps) this.app.commands.executeCommandById("markdown:add-metadata-property");
    };

    // Back links / Outgoing links toggle chip (counts only on closed notes; full group scan runs lazily when opened)
    let hasRelated = false;
    if (this.settings.showRelated !== false) {
      this.relatedOpen ||= new Set();
      let inN = 0, outN = 0;
      for (const src of this.backlinksOf(file)) {
        const k = this.typeOfFile(src);
        if (!(k && this.settings.types[k]?.hidden)) inN++;
      }
      for (const src of this.outlinksOf(file)) {
        if (this.isFolderNote?.(src)) continue;
        const k = this.typeOfFile(src);
        if (!(k && this.settings.types[k]?.hidden)) outN++;
      }
      const total = inN + outN;
      if (total) {
        hasRelated = true;
        const relOpen = this.relatedOpen.has(file.path);
        const rchip = chips.createDiv("ot-chip ot-rel-chip" + (relOpen ? " is-open" : ""));
        setIcon(rchip.createSpan("ot-chip-icon"), "link-2");
        rchip.createSpan({ text: total === 1 ? "1 link" : `${total} links` });
        const tipBase = `${inN} back links · ${outN} outgoing links`;
        rchip.setAttr("aria-label", relOpen ? `Hide links (${tipBase})` : `Show links (${tipBase})`);
        rchip.onclick = (evt) => {
          evt.stopPropagation();
          const willOpen = !this.relatedOpen.has(file.path);
          if (willOpen) this.relatedOpen.add(file.path);
          else this.relatedOpen.delete(file.path);
          rchip.toggleClass("is-open", willOpen);
          rchip.setAttr("aria-label", willOpen ? `Hide links (${tipBase})` : `Show links (${tipBase})`);
          header._otRelBox?.redraw();
        };
        header._otRelGroups = null;
      }
    }

    const ibtn = chips.createDiv("ot-chip-btn");
    const hasIcon = !!(this.iconizeInfo(fnFolder ? fnFolder.path : file.path) || this.settings.noteIcons?.[file.path]
      || this.usesParentIcon(file)
      || (fnFolder && typeKey && this.settings.types[this.folderKey(typeKey, fnFolder.path)]?.icon));
    setIcon(ibtn, hasIcon ? "smile" : "smile-plus");
    ibtn.setAttr("aria-label", fnFolder ? "Folder icon" : hasIcon ? "Change icon" : "Add icon");
    ibtn.onclick = () => {
      if (fnFolder && typeKey) new TypeConfigModal(this, this.folderKey(typeKey, fnFolder.path), () => this.afterIconChange(file)).open();
      else new NoteIconModal(this, file).open();
    };

    const hasBanner = !bannerHidden && (!!this.bannerKey(file) || (this.usesDefaultBanner(file) && !!this.defaultBannerSource(file)));
    const bbtn = chips.createDiv("ot-chip-btn");
    setIcon(bbtn, hasBanner ? "image" : "image-plus");
    bbtn.setAttr("aria-label", hasBanner ? "Banner" : "Add banner");
    bbtn.onclick = (evt) => {
      if (!hasBanner) return new BannerPickerModal(this, file).open();
      const m = new Menu();
      const box = view?.containerEl.querySelector(".ot-banner");
      const bpath = box?.dataset.bannerPath;
      if (box && bpath) {
        const st = this.bannerStyle(bpath);
        m.addItem((i) => i.setTitle("Fill").setIcon("maximize").setChecked(st.fit === "fill").onClick(async () => { await this.setBannerStyle(bpath, { fit: "fill" }); this.applyBannerStyle(box, bpath); }));
        m.addItem((i) => i.setTitle("Fit").setIcon("minimize").setChecked(st.fit === "fit").onClick(async () => { await this.setBannerStyle(bpath, { fit: "fit" }); this.applyBannerStyle(box, bpath); }));
        m.addItem((i) => i.setTitle("Reposition & crop").setIcon("crop").onClick(() => this.repositionBanner(box, bpath)));
        this.addBannerBgItems(m, box, bpath);
        m.addSeparator();
      }
      m.addItem((i) => i.setTitle("Change banner").setIcon("image").onClick(() => new BannerPickerModal(this, file).open()));
      m.addItem((i) => i.setTitle("Remove banner").setIcon("trash-2").onClick(async () => {
        if (this.usesDefaultBanner(file)) await this.setDefaultBanner(file, false);
        if (this.bannerKey(file)) await this.setBanner(file, null);
      }));
      m.showAtMouseEvent(evt);
    };
    if (!fnFolder && this.canMakeFolderNoteForFile(file)) {
      const fnBtn = chips.createDiv("ot-chip-btn");
      setIcon(fnBtn, "folder-plus");
      fnBtn.setAttr("aria-label", "Make folder note for this");
      fnBtn.onclick = () => this.makeFolderNoteForFile(file);
    }
    if (this.settings.enableNoteStyle !== false) {
      const curF = this.activeStyleOption(file, this.noteFontOpts());
      const curW = this.activeStyleOption(file, this.noteWidthOpts());
      const curBlocks = [["table", "Tables"], ["bases", "Bases"], ["img", "Images"]]
        .map(([k, name]) => ({ name, o: this.activeStyleOption(file, this.blockWidthOpts(k)) })).filter((b) => b.o?.cls);
      const hasCustom = !!(curF?.cls || curW?.cls || curBlocks.length);
      const stBtn = chips.createDiv("ot-chip-btn ot-style-btn" + (hasCustom ? " is-active" : ""));
      setIcon(stBtn, "sliders-horizontal");
      const summary = [curF?.cls && curF.label, curW?.cls && curW.label, ...curBlocks.map((b) => `${b.name}: ${b.o.label}`)].filter(Boolean).join(" · ");
      stBtn.setAttr("aria-label", summary ? `Note style (${summary})` : "Note style (font & width)");
      stBtn.onclick = (evt) => { evt.stopPropagation(); this.openNoteStylePopover(stBtn, file); };
    }
    if (cols.length) {
      const cchip = chips.createDiv("ot-chip ot-collections-chip");
      setIcon(cchip.createSpan("ot-chip-icon"), "library");
      cchip.setAttr("aria-label", "Collections this note belongs to");
      cols.forEach((c, i) => {
        if (i) cchip.createSpan({ cls: "ot-dot", text: "·" });
        const s2 = cchip.createSpan({ cls: "ot-collection", text: c.split("/").pop() });
        s2.onclick = () => {
          const linked = this.app.metadataCache.getFirstLinkpathDest(c, file.path);
          if (linked) this.app.workspace.getLeaf(false).openFile(linked);
        };
      });
    }
    // tags: one pill each, never broken across lines; click → open TagView
    if (tags.length && this.settings.showNoteTags !== false) {
      const row = header.createDiv("ot-tag-pills");
      const LIMIT = 8;
      const draw = (all) => {
        row.empty();
        for (const t of all ? tags : tags.slice(0, LIMIT)) {
          const tcol = this.propChipColor("tags", t);
          const pill = row.createSpan({ cls: "ot-tag-pill" + (tcol ? " has-color" : ""), text: "#" + t });
          if (tcol) pill.style.setProperty("--ot-chip-color", tcol);
          pill.onclick = (evt) => this.openTagView(t, Keymap.isModEvent(evt));
          pill.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); this.openPropChipPopover(pill, "tags", t); };
        }
        if (!all && tags.length > LIMIT) {
          const more = row.createSpan({ cls: "ot-tag-pill ot-tag-more", text: `+${tags.length - LIMIT}` });
          more.onclick = () => draw(true);
        }
      };
      draw(false);
    }
    if (fnFolder) this.renderFolderBox(header, file, fnFolder, typeKey, view);
    if (hasRelated) this.renderRelatedBox(header, file, header._otRelGroups, view);
    this.renderPropBox(header, file, fm, view);
  }

  /** inject banner, page icon, and optional under-title chips/properties into Obsidian's native PDF export (.print) */
  decoratePrint(printRoot, sourcePath) {
    try {
    if (!printRoot || !sourcePath || this.settings.pdfExportHeader === "off") return;
    if (printRoot.dataset.otPdfDone === sourcePath) return;
    const file = this.app.vault.getAbstractFileByPath(sourcePath);
    if (!file || file instanceof TFolder) return;
    const typeKey = this.typeOfFile(file);
    const fnFolder = this.folderOfFolderNote(file);
    const typePage = this.typePageKey(file);
    if (!this.shouldDecorateFile(file, typeKey, fnFolder, typePage)) return;
    printRoot.dataset.otPdfDone = sourcePath;

    const pdfMode = this.settings.pdfExportHeader || "all";
    const pv = printRoot.querySelector(".markdown-preview-sizer") || printRoot.querySelector(".markdown-preview-view") || printRoot;
    pv.querySelectorAll(":scope > .ot-pdf-top, :scope > .ot-pdf-icon, :scope > .ot-pdf-chipsrow").forEach((n) => n.remove());
    let titleEl = pv.querySelector(".inline-title, h1.inline-title") || null;
    if (!titleEl) {
      const h1 = pv.querySelector(":scope > h1, :scope > div > h1");
      if (h1 && h1.textContent?.trim() === file.basename) titleEl = h1;
    }

    // 1) Banner
    let top = null;
    if (this.settings.showBanner && !this.isBannerHidden(file)) {
      const src = this.thumbnailFor(file, true);
      if (src || typePage || this.usesDefaultBanner(file)) {
        top = createDiv("ot-note-header ot-note-top ot-pdf-top");
        if (src) {
          const box = top.createDiv("ot-banner");
          box.createEl("img", { attr: { src: this.themedSrc(src), loading: "eager" } });
          this.applyBannerStyle(box, file.path);
        } else if (typePage) {
          this.drawTypeBanner(top, typePage, file);
        } else if (this.usesDefaultBanner(file)) {
          this.drawDefaultBanner(top, file);
        }
        if (!top.childElementCount) top = null;
      }
    }

    // 2) Page icon
    let pi = null;
    const pdfIconPos = this.pageIconPos();
    if (pdfIconPos !== "none") {
      const fIcon = fnFolder ? this.folderStyle(fnFolder.path) : null;
      const fIz = fnFolder ? this.iconizeInfo(fnFolder.path) : null;
      const fileIz = this.iconizeInfo(file.path);
      const fFallbackColor = fIcon?.color || (typeKey ? this.colorFor(typeKey) : NO_COLOR);
      let own = null;
      if (fnFolder) {
        if (fIcon?.icon && isImageIcon(fIcon.icon)) own = { icon: fIcon.icon, color: fIcon.color };
        else if (this.settings.noteIcons?.[file.path]) own = this.settings.noteIcons[file.path];
        else if (fIcon?.icon) own = { icon: fIcon.icon, color: fIcon.color };
        else if (fIz?.name) own = { iconize: fIz, color: fIz.color || fFallbackColor };
        else if (fileIz?.name) own = { iconize: fileIz, color: fileIz.color || fFallbackColor };
      } else if (!typePage) {
        const pIc = !this.settings.noteIcons?.[file.path] && !fileIz?.name ? this.resolvedParentIcon(file) : null;
        own = this.settings.noteIcons?.[file.path] || (fileIz?.name ? { iconize: fileIz, color: fileIz.color || NO_COLOR } : null) || pIc;
      }
      if (own) {
        const isImg = !!(own.icon && isImageIcon(own.icon));
        pi = createDiv("ot-note-header ot-page-icon ot-pdf-icon" + (pdfIconPos === "inline" ? " is-inline" : "") + (isImg ? " ot-page-icon-img" : ""));
        const pColor = own.color && own.color !== NO_COLOR ? own.color : "var(--text-normal)";
        pi.style.setProperty("--ot-color", pColor);
        if (own.iconize) {
          const izCol = own.color && own.color !== NO_COLOR && !String(own.color).startsWith("var(") ? own.color : own.iconize.color;
          if (!this.drawIconize(pi, { name: own.iconize.name, color: izCol })) {
            setIcon(pi, TypefoldPlugin.iconizeToLucide(own.iconize.name) || own.iconize.name, izCol);
          }
        } else {
          setIcon(pi, own.icon, own.color && own.color !== NO_COLOR ? own.color : undefined);
        }
      }
    }

    // Place banner & icon before title (or at very top of preview container)
    if (titleEl) {
      if (top) titleEl.before(top);
      if (pi) titleEl.before(pi);
    } else {
      const first = pv.firstChild;
      if (top) pv.insertBefore(top, first);
      if (pi) pv.insertBefore(pi, first);
    }

    // 3) Under-title section (type chips, tags, properties) when pdfMode === "all"
    if (pdfMode === "all") {
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter || {};
      const hdr = createDiv("ot-note-header ot-note-chipsrow ot-pdf-chipsrow");
      const fileTypes = this.typesOfFile(file);
      if (fileTypes.length) {
        const chips = hdr.createDiv("ot-chips");
        for (const tk of fileTypes) {
          const tchip = chips.createDiv("ot-chip ot-type-chip");
          tchip.style.setProperty("--ot-color", this.colorFor(tk));
          setIcon(tchip.createSpan("ot-chip-icon"), this.iconFor(tk));
          tchip.createSpan({ text: this.labelFor(tk) });
        }
      }
      const tags = (Array.isArray(fm.tags) ? fm.tags : fm.tags == null ? [] : String(fm.tags).split(/[,\s]+/))
        .map((x) => String(x ?? "").replace(/^#/, "").trim()).filter(Boolean);
      if (tags.length && this.settings.showNoteTags !== false) {
        const row = hdr.createDiv("ot-tag-pills");
        for (const t of tags) {
          const tcol = this.propChipColor("tags", t);
          const pill = row.createSpan({ cls: "ot-tag-pill" + (tcol ? " has-color" : ""), text: "#" + t });
          if (tcol) pill.style.setProperty("--ot-chip-color", tcol);
        }
      }
      const keys = Object.keys(fm).filter((k) => k !== "position" && !this.isHiddenProp(k) && fm[k] !== null && fm[k] !== undefined && fm[k] !== "");
      if (keys.length) {
        const box = hdr.createDiv("ot-propbox ot-pdf-propbox");
        for (const k of keys) {
          const val = fm[k];
          const r = box.createDiv("ot-propbox-row");
          r.createDiv({ cls: "ot-propbox-name", text: k });
          const vEl = r.createDiv("ot-propbox-value");
          if (Array.isArray(val)) {
            const list = vEl.createDiv("ot-prop-chips");
            for (const item of val) {
              const sItem = String(item ?? "").trim();
              if (!sItem) continue;
              const col = this.propChipColor(k, sItem, file.path);
              const ch = list.createSpan({ cls: "ot-prop-chip" + (col ? " has-color" : ""), text: cleanLink(sItem) });
              if (col) ch.style.setProperty("--ot-chip-color", col);
            }
          } else if (typeof val === "boolean") {
            vEl.createSpan({ text: val ? "✓" : "—" });
          } else {
            const sVal = String(val);
            const col = this.propChipColor(k, sVal, file.path);
            if (col) {
              const ch = vEl.createSpan({ cls: "ot-prop-chip has-color", text: cleanLink(sVal) });
              ch.style.setProperty("--ot-chip-color", col);
            } else {
              vEl.setText(cleanLink(sVal));
            }
          }
        }
      }
      if (hdr.childElementCount) {
        if (titleEl) titleEl.after(hdr);
        else if (pi) pi.after(hdr);
        else if (top) top.after(hdr);
        else pv.prepend(hdr);
      }
    }
    } catch (e) { console.warn("Typefold: PDF export header", e); }
  }

  /** toggleable Linked from / Links to panel under the title chip bar */
  renderRelatedBox(header, file, groups, view) {
    const wrap = header.createDiv("ot-relbox-wrap");
    for (const t of ["mousedown", "keydown", "keyup"]) wrap.addEventListener(t, (e) => e.stopPropagation());
    const draw = () => {
      wrap.empty();
      if (!this.relatedOpen?.has(file.path)) return;
      const liveGroups = groups || { in: this.relatedGroups(file, "in"), out: this.relatedGroups(file, "out") };
      if (!liveGroups.in.length && !liveGroups.out.length) return;
      const sec = wrap.createDiv("ot-folderbox ot-relbox");
      this.renderRelated(sec, file, liveGroups, view);
    };
    wrap.redraw = draw;
    header._otRelBox = wrap;
    draw();
  }

  /** notes set to "Default banner" show their nearest object type's banner (kept in settings, not in the note) */
  usesDefaultBanner(file) { return !!(file && this.settings.defaultBanners?.[file.path]); }
  /** banners a note can borrow, nearest first: folder notes above it that have an image banner, then its object types */
  bannerSources(file) {
    const out = [];
    if (!file) return out;
    for (let fo = file.parent; fo && fo.path !== "/"; fo = fo.parent) {
      const fn = this.folderNoteOf(fo.path);
      if (!fn || fn === file) continue;
      const src = this.thumbnailFor(fn, true);
      if (src) out.push({ id: "note:" + fn.path, label: fo.name, kind: "Folder banner", src, file: fn });
    }
    for (const tk of this.typesOfFile(file)) {
      const b = this.typeBanner(tk);
      out.push({ id: "type:" + tk, label: this.labelFor(tk), kind: "Object type banner", src: b.src, typeKey: tk, banner: b });
    }
    return out;
  }
  defaultBannerSource(file) {
    const want = this.settings.defaultBanners?.[file.path];
    if (!want) return null;
    const all = this.bannerSources(file);
    return all.find((x) => x.id === want) || all.find((x) => x.typeKey) || all[0] || null;
  }
  drawDefaultBanner(parent, file) {
    const src = this.defaultBannerSource(file);
    if (!src) return false;
    if (src.typeKey) this.drawTypeBanner(parent, src.typeKey, file);
    else this.bannerImage(parent, src.src, src.file.path, src.file);
    return true;
  }
  async setDefaultBanner(file, on) {
    this.settings.defaultBanners ||= {};
    if (on) this.settings.defaultBanners[file.path] = typeof on === "string" ? on : true;
    else delete this.settings.defaultBanners[file.path];
    await this.saveSettings(false);
    this.afterIconChange(file);
  }
  /** the banner an object type's page shows: its page's cover image, or the generated one in the type colour */
  typeBanner(key) {
    const page = this.app.vault.getAbstractFileByPath(this.typeNotePath(key));
    const src = page ? this.thumbnailFor(page, true) : null;
    return { key, src, page, color: this.colorFor(key), icon: this.iconFor(key), text: this.typeFolders(key).join("  ·  ") || "Object type" };
  }
  drawTypeBanner(parent, key, file = null) {
    const b = this.typeBanner(key);
    if (b.src) { this.bannerImage(parent, b.src, b.page.path, b.page); return; }
    const el = parent.createDiv("ot-banner ot-banner-generated");
    el.style.setProperty("--ot-color", b.color);
    if (!isImageIcon(b.icon)) setIcon(el.createDiv("ot-banner-glyph"), b.icon);
    const targetFile = file || b.page;
    if (targetFile) {
      const isTP = !!this.typePageKey(targetFile);
      el.oncontextmenu = (evt) => {
        evt.preventDefault();
        const m = new Menu();
        m.addItem((i) => i.setTitle("Change banner").setIcon("image").onClick(() => new BannerPickerModal(this, targetFile).open()));
        if (!isTP && this.usesDefaultBanner(targetFile)) {
          m.addItem((i) => i.setTitle("Remove banner").setIcon("trash-2").onClick(() => this.setDefaultBanner(targetFile, false)));
        }
        m.showAtMouseEvent(evt);
      };
    }
    // no folder names on the banner: the breadcrumb already shows where the note is
  }

  /* ── banner fill / fit / position / zoom-crop / background (per note & Home, kept in settings) ── */
  bannerStyle(path) {
    const raw = this.settings.bannerStyles?.[path] || {};
    const z = Number(raw.zoom);
    return Object.assign({ fit: "fill", x: 50, y: 50, bg: "" }, raw, {
      zoom: Number.isFinite(z) && z >= 0.25 ? Math.min(4, z) : 1,
      bg: typeof raw.bg === "string" ? raw.bg.trim() : "",
    });
  }
  async setBannerStyle(path, patch) {
    this.settings.bannerStyles ||= {};
    const next = Object.assign(this.bannerStyle(path), patch);
    if (!Number.isFinite(next.zoom) || Math.abs(next.zoom - 1) < 0.005) delete next.zoom;
    else next.zoom = Math.round(Math.min(4, Math.max(0.25, next.zoom)) * 100) / 100;
    if (!next.bg) delete next.bg;
    if (next.fit === "fill" && next.x === 50 && next.y === 50 && !next.zoom && !next.width && !next.bg) delete this.settings.bannerStyles[path];
    else this.settings.bannerStyles[path] = next;
    await this.saveData(this.settings);
  }
  /** a page's banner width: its own choice, else the global default ("inset" | "full") */
  bannerWidthFor(pagePath) {
    const own = this.settings.bannerStyles?.[pagePath]?.width;
    return own === "full" || own === "inset" ? own : (this.settings.bannerWidth === "full" ? "full" : "inset");
  }
  async setBannerWidth(pagePath, width) {
    // the global default needs no per-page entry
    await this.setBannerStyle(pagePath, { width: width === (this.settings.bannerWidth === "full" ? "full" : "inset") ? undefined : width });
    this.bumpDeco();
    this.decorateAll();
    if (pagePath === "typefold:home") {
      this.app.workspace.getLeavesOfType(HOME_VIEW).forEach((l) => l.view?.render?.());
      this.homeEmbeds?.forEach((h) => h.render?.());
    }
  }
  /** "Full width / Inside the text" items for a page's banner menu */
  addBannerWidthItems(m, pagePath) {
    const w = this.bannerWidthFor(pagePath);
    m.addItem((i) => i.setTitle("Full width").setIcon("maximize-2").setChecked(w === "full").onClick(() => this.setBannerWidth(pagePath, "full")));
    m.addItem((i) => i.setTitle("Inside the text").setIcon("minimize-2").setChecked(w === "inset").onClick(() => this.setBannerWidth(pagePath, "inset")));
  }
  applyBannerStyle(box, path) {
    const st = this.bannerStyle(path), img = box.querySelector("img");
    box.toggleClass("is-fit", st.fit === "fit");
    box.toggleClass("is-zoomed-out", st.zoom < 1);
    box.toggleClass("has-custom-bg", !!st.bg);
    if (st.bg) box.style.setProperty("--ot-banner-bg", st.bg);
    else box.style.removeProperty("--ot-banner-bg");
    if (img) {
      img.style.setProperty("object-position", `${st.x}% ${st.y}%`, "important");
      if (Math.abs(st.zoom - 1) >= 0.005) {
        img.style.setProperty("transform-origin", `${st.x}% ${st.y}%`, "important");
        img.style.setProperty("transform", `scale(${st.zoom})`, "important");
      } else {
        img.style.removeProperty("transform-origin");
        img.style.removeProperty("transform");
      }
    }
  }
  /** pick a custom background colour for a banner's empty/Fit space (or reset to theme body colour) */
  pickBannerBgColor(box, path) {
    const st = this.bannerStyle(path);
    const inp = document.body.createEl("input", {
      type: "color",
      value: /^#[0-9a-f]{6}$/i.test(st.bg) ? st.bg : "#ffffff",
      attr: { style: "position:fixed;left:-9999px;top:-9999px;opacity:0;" },
    });
    let saved = false;
    const commit = async () => {
      if (saved) return;
      saved = true;
      await this.setBannerStyle(path, { bg: inp.value });
      this.applyBannerStyle(box, path);
      inp.remove();
    };
    inp.oninput = () => { box.addClass("has-custom-bg"); box.style.setProperty("--ot-banner-bg", inp.value); };
    inp.onchange = commit;
    inp.onblur = () => window.setTimeout(() => { if (inp.isConnected) inp.remove(); }, 200);
    inp.click();
  }
  addBannerBgItems(m, box, path) {
    const st = this.bannerStyle(path);
    m.addItem((i) => {
      i.setTitle("Background color").setIcon("paint-bucket");
      const sub = i.setSubmenu?.();
      const target = sub || m;
      target.addItem((s2) => s2.setTitle(sub ? "Theme background (default)" : "Background: Theme default").setChecked(!st.bg).onClick(async () => {
        await this.setBannerStyle(path, { bg: "" });
        this.applyBannerStyle(box, path);
      }));
      target.addItem((s2) => s2.setTitle(sub ? "Custom color…" : "Background: Custom color…").setIcon("palette").setChecked(!!st.bg).onClick(() => this.pickBannerBgColor(box, path)));
    });
  }
  /* ── light / dark banners: an image with a same-named copy in a "dark" folder next to it switches with the theme ── */
  lightTwinOf(f) {
    if (f?.parent?.name !== "dark") return null;
    const up = f.parent.parent;
    const t = this.app.vault.getAbstractFileByPath((up && up.path !== "/" ? up.path + "/" : "") + f.name);
    return t && !(t instanceof TFolder) ? t : null;
  }
  themeTwins() {
    if (this._twins) return this._twins;
    const map = new Map(), strip = (u) => String(u).split("?")[0];
    for (const d of this.app.vault.getFiles()) {
      if (!IMG_EXT.includes(d.extension.toLowerCase())) continue;
      const l = this.lightTwinOf(d);
      if (!l) continue;
      const pair = { light: this.app.vault.getResourcePath(l), dark: this.app.vault.getResourcePath(d) };
      map.set(strip(pair.light), pair); map.set(strip(pair.dark), pair);
    }
    return (this._twins = map);
  }
  /** whether a banner image has a matching light/dark twin in a sibling "dark" folder */
  hasThemeTwin(src) {
    return !!(src && this.themeTwins().has(String(src).split("?")[0]));
  }
  /** the light or dark copy of a banner image, whichever fits the current theme */
  themedSrc(src) {
    const pair = this.themeTwins().get(String(src).split("?")[0]);
    if (!pair) return src;
    return document.body.classList.contains("theme-dark") ? pair.dark : pair.light;
  }
  /** after a theme switch: swap every banner on screen to its matching copy */
  rethemeBanners() {
    document.querySelectorAll("img[data-ot-src]").forEach((img) => {
      const src = img.dataset.otSrc;
      const next = this.themedSrc(src);
      if (img.getAttribute("src") !== next) img.setAttribute("src", next);
      img.closest(".ot-banner")?.toggleClass("ot-banner-no-twin", !this.hasThemeTwin(src));
    });
  }
  bannerImage(parent, src, path, file) {
    const box = parent.createDiv("ot-banner");
    box.createEl("img", { attr: { src: this.themedSrc(src), "data-ot-src": src } });
    box.dataset.bannerPath = path;
    box.toggleClass("ot-banner-no-twin", !this.hasThemeTwin(src));
    this.applyBannerStyle(box, path);
    box.oncontextmenu = (evt) => { evt.preventDefault(); this.bannerMenu(evt, box, path, file); };
    return box;
  }
  bannerMenu(evt, box, path, file) {
    const st = this.bannerStyle(path);
    const m = new Menu();
    const page = box.dataset.pagePath || box.closest("[data-ot-page]")?.dataset.otPage;
    if (page) { this.addBannerWidthItems(m, page); m.addSeparator(); }
    m.addItem((i) => i.setTitle("Fill").setIcon("maximize").setChecked(st.fit === "fill").onClick(async () => { await this.setBannerStyle(path, { fit: "fill" }); this.applyBannerStyle(box, path); }));
    m.addItem((i) => i.setTitle("Fit").setIcon("minimize").setChecked(st.fit === "fit").onClick(async () => { await this.setBannerStyle(path, { fit: "fit" }); this.applyBannerStyle(box, path); }));
    m.addItem((i) => i.setTitle("Reposition & crop").setIcon("crop").onClick(() => this.repositionBanner(box, path)));
    this.addBannerBgItems(m, box, path);
    if (st.x !== 50 || st.y !== 50 || Math.abs(st.zoom - 1) >= 0.005 || st.bg) m.addItem((i) => i.setTitle("Reset crop & style").setIcon("rotate-ccw").onClick(async () => { await this.setBannerStyle(path, { x: 50, y: 50, zoom: 1, bg: "" }); this.applyBannerStyle(box, path); }));
    if (file && file.path === path && this.bannerKey(file)) {
      const isTypePage = !!this.typePageKey(file);
      m.addSeparator();
      m.addItem((i) => i.setTitle("Change banner").setIcon("image").onClick(() => new BannerPickerModal(this, file).open()));
      m.addItem((i) => i.setTitle(isTypePage ? "Use default banner" : "Remove banner").setIcon(isTypePage ? "rotate-ccw" : "trash-2").onClick(() => this.setBanner(file, null)));
    }
    m.showAtMouseEvent(evt);
  }
  /** drag & zoom-crop the image inside the banner (25%–400%, mouse, wheel, or touch), then Save */
  repositionBanner(box, path) {
    const img = box.querySelector("img");
    if (!img || box.hasClass("is-repositioning")) return;
    const start = this.bannerStyle(path);
    let { fit, x, y, zoom, bg } = start;
    if (!Number.isFinite(zoom) || zoom < 0.25) zoom = 1;
    box.addClass("is-repositioning");
    const bar = box.createDiv("ot-banner-reposition");
    const fitBtn = bar.createEl("button", { cls: "ot-banner-fit-btn", text: fit === "fit" ? "Fit" : "Fill", attr: { "aria-label": "Toggle Fill / Fit" } });
    const zoomWrap = bar.createDiv("ot-banner-zoom");
    const zIcon = zoomWrap.createSpan("ot-banner-zoom-icon");
    setIcon(zIcon, "zoom-in");
    const slider = zoomWrap.createEl("input", { type: "range", attr: { min: "25", max: "400", step: "5", value: String(Math.round(zoom * 100)) } });
    const pct = zoomWrap.createSpan({ cls: "ot-banner-zoom-pct", text: `${Math.round(zoom * 100)}%` });
    const bgWrap = bar.createEl("label", { cls: "ot-banner-bg-pick", attr: { "aria-label": "Banner background color (default matches theme body)" } });
    bgWrap.createSpan({ text: "Bg" });
    const bgInp = bgWrap.createEl("input", { type: "color", value: /^#[0-9a-f]{6}$/i.test(bg) ? bg : "#ffffff" });
    const bgReset = bar.createEl("button", { cls: "ot-banner-bg-reset", text: "Auto", attr: { "aria-label": "Match theme background" } });
    const reset = bar.createEl("button", { text: "Reset" });
    const cancel = bar.createEl("button", { text: "Cancel" });
    const save = bar.createEl("button", { cls: "mod-cta", text: "Save" });

    const paint = () => {
      box.toggleClass("is-fit", fit === "fit");
      box.toggleClass("is-zoomed-out", zoom < 1);
      fitBtn.setText(fit === "fit" ? "Fit" : "Fill");
      img.style.setProperty("object-position", `${x}% ${y}%`, "important");
      if (Math.abs(zoom - 1) >= 0.005) {
        img.style.setProperty("transform-origin", `${x}% ${y}%`, "important");
        img.style.setProperty("transform", `scale(${zoom})`, "important");
      } else {
        img.style.removeProperty("transform-origin");
        img.style.removeProperty("transform");
      }
      box.toggleClass("has-custom-bg", !!bg);
      if (bg) box.style.setProperty("--ot-banner-bg", bg);
      else box.style.removeProperty("--ot-banner-bg");
      bgReset.toggle(!!bg);
      slider.value = String(Math.round(zoom * 100));
      pct.setText(`${Math.round(zoom * 100)}%`);
    };
    paint();

    const onWheel = (e) => {
      if (e.target.closest(".ot-banner-reposition")) return;
      e.preventDefault();
      zoom = Math.min(4, Math.max(0.25, zoom + (e.deltaY < 0 ? 0.05 : -0.05)));
      paint();
    };
    box.addEventListener("wheel", onWheel, { passive: false });

    const finish = async (keep) => {
      box.removeClass("is-repositioning");
      box.removeEventListener("wheel", onWheel);
      bar.remove();
      box.onpointerdown = null;
      if (keep) await this.setBannerStyle(path, { fit, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, zoom: Math.round(zoom * 100) / 100, bg });
      else ({ fit, x, y, zoom, bg } = start);
      this.applyBannerStyle(box, path);
    };
    fitBtn.onclick = (e) => { e.stopPropagation(); fit = fit === "fit" ? "fill" : "fit"; paint(); };
    slider.oninput = (e) => { e.stopPropagation(); zoom = Math.min(4, Math.max(0.25, Number(slider.value) / 100)); paint(); };
    bgInp.oninput = (e) => { e.stopPropagation(); bg = bgInp.value; paint(); };
    bgReset.onclick = (e) => { e.stopPropagation(); bg = ""; paint(); };
    reset.onclick = (e) => { e.stopPropagation(); fit = "fill"; x = 50; y = 50; zoom = 1; bg = ""; paint(); };
    cancel.onclick = (e) => { e.stopPropagation(); finish(false); };
    save.onclick = (e) => { e.stopPropagation(); finish(true); };
    box.onpointerdown = (e) => {
      if (e.target.closest(".ot-banner-reposition")) return;
      e.preventDefault();
      try { box.setPointerCapture(e.pointerId); } catch (err) {}
      const bw = box.clientWidth, bh = box.clientHeight;
      const nw = img.naturalWidth || bw, nh = img.naturalHeight || bh;
      const baseScale = fit === "fit" ? Math.min(bw / nw, bh / nh) : Math.max(bw / nw, bh / nh);
      const effDiffX = nw * baseScale * zoom - bw;
      const effDiffY = nh * baseScale * zoom - bh;
      const sx = e.clientX, sy = e.clientY, x0 = x, y0 = y;
      const move = (ev) => {
        if (Math.abs(effDiffX) > 1) x = Math.min(100, Math.max(0, x0 - ((ev.clientX - sx) / effDiffX) * 100));
        if (Math.abs(effDiffY) > 1) y = Math.min(100, Math.max(0, y0 - ((ev.clientY - sy) / effDiffY) * 100));
        paint();
      };
      const up = () => { box.removeEventListener("pointermove", move); box.removeEventListener("pointerup", up); box.removeEventListener("pointercancel", up); };
      box.addEventListener("pointermove", move);
      box.addEventListener("pointerup", up);
      box.addEventListener("pointercancel", up);
    };
  }

  /* ── page icon image resize & reposition ── */
  async savePageImageIcon(file, fnFolder, typeKey, nextIcon) {
    if (fnFolder) {
      let fkey = null;
      for (const [k, c] of Object.entries(this.settings.types)) {
        if (k.startsWith("fold:") && k.endsWith("::" + fnFolder.path) && c.icon && isImageIcon(c.icon)) { fkey = k; break; }
      }
      if (!fkey && typeKey) fkey = this.folderKey(typeKey, fnFolder.path);
      if (fkey) {
        const c = this.conf(fkey);
        if (nextIcon) c.icon = nextIcon; else delete c.icon;
        await this.saveSettings();
        this.afterIconChange(file);
        return;
      }
    }
    await this.setNoteIcon(file, nextIcon, NO_COLOR);
  }
  pageIconMenu(evt, pi, file, fnFolder, typeKey, iconId) {
    const parsed = parseImageIcon(iconId);
    if (!parsed) return;
    const m = new Menu();
    m.addItem((i) => i.setTitle("Resize & reposition").setIcon("move").onClick(() => this.repositionPageIcon(pi, file, fnFolder, typeKey, iconId)));
    if (parsed.scale !== 1 || parsed.x !== 0 || parsed.y !== 0) {
      m.addItem((i) => i.setTitle("Reset size & position").setIcon("rotate-ccw").onClick(() =>
        this.savePageImageIcon(file, fnFolder, typeKey, formatImageIcon(parsed.raw, 1, 0, 0))));
    }
    m.addSeparator();
    m.addItem((i) => i.setTitle("Change icon…").setIcon("image").onClick(() => {
      if (fnFolder && typeKey) new TypeConfigModal(this, this.folderKey(typeKey, fnFolder.path), () => this.afterIconChange(file)).open();
      else new NoteIconModal(this, file).open();
    }));
    m.addItem((i) => {
      i.setTitle("Remove icon").setIcon("trash-2").onClick(() => this.savePageImageIcon(file, fnFolder, typeKey, null));
      i.setWarning?.(true);
    });
    m.showAtMouseEvent(evt);
  }
  /** drag & zoom the image directly inside the page icon above the title, then Save */
  repositionPageIcon(pi, file, fnFolder, typeKey, iconId) {
    const img = pi.querySelector("img");
    const parsed = parseImageIcon(iconId);
    if (!img || !parsed || pi.hasClass("is-repositioning")) return;
    let { scale, x, y } = parsed;
    const start = { scale, x, y };
    pi.addClass("is-repositioning");
    const bar = document.body.createDiv("ot-icon-reposition-bar");
    for (const t of ["mousedown", "click", "keydown"]) bar.addEventListener(t, (e) => e.stopPropagation());
    bar.createSpan({ cls: "ot-icon-rep-hint", text: "Drag icon to move" });
    const row = bar.createDiv("ot-icon-rep-row");
    row.createSpan({ cls: "ot-icon-rep-lbl", text: "Size" });
    const slider = row.createEl("input", { type: "range", attr: { min: "50", max: "300", step: "5", value: String(Math.round(scale * 100)) } });
    const pct = row.createSpan({ cls: "ot-icon-rep-pct", text: `${Math.round(scale * 100)}%` });
    const acts = bar.createDiv("ot-icon-rep-acts");
    const reset = acts.createEl("button", { text: "Reset" });
    acts.createDiv("ot-spacer");
    const cancel = acts.createEl("button", { text: "Cancel" });
    const save = acts.createEl("button", { cls: "mod-cta", text: "Save" });

    const place = () => {
      const r = pi.getBoundingClientRect();
      bar.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 250))}px`;
      bar.style.top = `${Math.min(window.innerHeight - 110, r.bottom + 8)}px`;
    };
    place();
    const paint = () => {
      applyImgIconTransform(img, { scale, x, y });
      slider.value = String(Math.round(scale * 100));
      pct.setText(`${Math.round(scale * 100)}%`);
    };
    slider.oninput = () => { scale = Number(slider.value) / 100; paint(); };
    reset.onclick = () => { scale = 1; x = 0; y = 0; paint(); };

    const onWheel = (e) => {
      e.preventDefault();
      scale = Math.min(3, Math.max(0.5, scale + (e.deltaY < 0 ? 0.08 : -0.08)));
      paint();
    };
    const onDown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      try { pi.setPointerCapture(e.pointerId); } catch (err) {}
      const bw = pi.clientWidth || 78, bh = pi.clientHeight || 78;
      const sx = e.clientX, sy = e.clientY, x0 = x, y0 = y;
      const move = (ev) => {
        x = Math.min(60, Math.max(-60, x0 + ((ev.clientX - sx) / bw) * 100));
        y = Math.min(60, Math.max(-60, y0 + ((ev.clientY - sy) / bh) * 100));
        paint();
      };
      const up = () => { pi.removeEventListener("pointermove", move); pi.removeEventListener("pointerup", up); pi.removeEventListener("pointercancel", up); };
      pi.addEventListener("pointermove", move);
      pi.addEventListener("pointerup", up);
      pi.addEventListener("pointercancel", up);
    };
    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); finish(false); } };
    const finish = async (keep) => {
      pi.removeClass("is-repositioning");
      pi.removeEventListener("pointerdown", onDown);
      pi.removeEventListener("wheel", onWheel);
      document.removeEventListener("keydown", onKey, true);
      bar.remove();
      if (keep) await this.savePageImageIcon(file, fnFolder, typeKey, formatImageIcon(parsed.raw, scale, x, y));
      else applyImgIconTransform(img, start);
    };
    pi.addEventListener("pointerdown", onDown);
    pi.addEventListener("wheel", onWheel, { passive: false });
    document.addEventListener("keydown", onKey, true);
    cancel.onclick = () => finish(false);
    save.onclick = () => finish(true);
  }

  bannerKey(file) {
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter || {};
    return THUMB_KEYS.find((k) => this.resolveImage(fm[k], file.path)) || null;
  }

  isBannerHidden(file) { return !!(file && this.settings.hiddenBanners?.[file.path]); }
  async setBannerHidden(file, hidden) {
    if (!file) return;
    this.settings.hiddenBanners ||= {};
    if (hidden) this.settings.hiddenBanners[file.path] = true;
    else delete this.settings.hiddenBanners[file.path];
    await this.saveData(this.settings);
    this.bumpDeco();
    this.decorateAll();
  }
  async setBanner(file, value) {
    if (value != null) {
      let dirty = false;
      if (this.usesDefaultBanner(file)) { delete this.settings.defaultBanners[file.path]; dirty = true; }
      if (this.isBannerHidden(file)) { delete this.settings.hiddenBanners[file.path]; dirty = true; }
      if (dirty) await this.saveData(this.settings);
    }
    const existing = this.bannerKey(file);
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      if (value == null) { if (existing) delete fm[existing]; }
      else fm[existing || "cover"] = value;
    });
  }

  /** stretch a note's cover to the full width of its pane and up to its top edge (without resetting margins mid-scroll) */
  fitCover(el) {
    const full = !!el.closest(".ot-cover-full");
    const scroller = el.closest(".cm-scroller, .markdown-preview-view");
    if (!el.closest(".ot-cover-top") || !scroller || !scroller.clientWidth) {
      if (el.style.marginLeft) el.style.marginLeft = "";
      if (el.style.marginTop) el.style.marginTop = "";
      if (el.style.width) el.style.width = "";
      return;
    }
    const prevMT = parseFloat(el.style.marginTop) || 0;
    const prevML = parseFloat(el.style.marginLeft) || 0;
    const sr = scroller.getBoundingClientRect(), er = el.getBoundingClientRect();
    const naturalTop = er.top - prevMT;
    const naturalLeft = er.left - prevML;
    // full: up to the pane's top edge · inside the text: right under the header bar
    const header = full ? 0 : (el.closest(".workspace-leaf-content")?.querySelector(":scope > .view-header")?.offsetHeight || 0);
    const nextMT = Math.round(-(naturalTop - sr.top + scroller.scrollTop) + header);
    if (Math.abs(nextMT - prevMT) >= 1) el.style.marginTop = `${nextMT}px`;
    if (full) {
      const nextML = Math.round(-(naturalLeft - sr.left));
      const nextW = `${scroller.clientWidth}px`;
      if (Math.abs(nextML - prevML) >= 1) el.style.marginLeft = `${nextML}px`;
      if (el.style.width !== nextW) el.style.width = nextW;
    } else {
      if (el.style.marginLeft) el.style.marginLeft = "";
      if (el.style.width) el.style.width = "";
    }
  }
  /** keep covers fitted when the pane is resized (one rAF-throttled observer per note view) */
  watchCover(view) {
    if (view._otCoverRO) return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        view.contentEl.querySelectorAll(".ot-note-top").forEach((t) => this.fitCover(t));
      });
    });
    view.contentEl.querySelectorAll(".cm-scroller, .markdown-preview-view").forEach((sc) => ro.observe(sc));
    view._otCoverRO = ro;
    (this._coverROs ||= new Set()).add(ro);
  }

  /** custom icon configured for a folder (or its folder note) or a single note, for breadcrumbs */
  crumbIconInfo(folderPath, file = null, skipTypeRoot = null) {
    if (folderPath) {
      if (skipTypeRoot && folderPath === skipTypeRoot) return null;
      const fs = this.folderStyle(folderPath);
      if (fs?.icon) return { icon: fs.icon, color: fs.color };
      const fn = this.folderNoteOf(folderPath);
      const fnOwn = fn && this.settings.noteIcons?.[fn.path];
      if (fnOwn?.icon) return fnOwn;
      const iz = this.iconizeInfo(folderPath) || (fn && this.iconizeInfo(fn.path));
      if (iz?.name) return { iconize: iz };
      return null;
    }
    if (!file) return null;
    const own = this.settings.noteIcons?.[file.path];
    if (own?.icon) return own;
    const iz = this.iconizeInfo(file.path);
    if (iz?.name) return { iconize: iz };
    const pIc = this.resolvedParentIcon(file);
    if (pIc) return pIc;
    return null;
  }

  /** walk up from `folderPath` to find the nearest configured folder icon (Typefold folder icon, folder note icon, or Iconize); falls back to type icon */
  nearestIconForFolder(folderPath, typeKey = null) {
    const ck = `${folderPath || ""}|${typeKey || ""}`;
    const cache = (this._nearestFolderIcon ||= new Map());
    if (cache.has(ck)) return cache.get(ck);
    const fallbackColor = typeKey ? this.colorFor(typeKey) : NO_COLOR;
    const parts = (folderPath || "").split("/").filter(Boolean);
    let res = null;
    for (let i = parts.length; i >= 1; i--) {
      const p = parts.slice(0, i).join("/");
      const info = this.crumbIconInfo(p, null, null);
      if (info) {
        res = info.iconize
          ? { iconize: info.iconize, color: info.iconize.color || fallbackColor }
          : { icon: info.icon, color: info.color || fallbackColor };
        break;
      }
    }
    if (!res && typeKey) res = { icon: this.iconFor(typeKey), color: this.colorFor(typeKey) };
    cache.set(ck, res);
    return res;
  }

  /** paint a resolved icon info ({ icon, color } or { iconize }) into `el` as an `.ot-icon` tile */
  paintResolvedIcon(el, info, fallbackIcon = "folder", fallbackColor = NO_COLOR) {
    if (info?.iconize) {
      el.empty();
      el.addClass("ot-icon");
      el.removeClass("ot-icon-img");
      el.style.setProperty("--ot-color", info.color || fallbackColor);
      if (this.drawIconize(el, info.iconize)) return el;
    }
    return paintIcon(el, info?.icon || fallbackIcon, info?.color || fallbackColor);
  }

  /** the folders a note sits in, as a clickable path above its title (Work › Projects › Report) */
  renderBreadcrumb(file, typeKey, fnFolder) {
    // a folder note's own folder is its title, so the path stops at the folder above it
    const folder = fnFolder ? fnFolder.parent : file.parent;
    if (!folder || folder.path === "/" || !folder.path) return null;
    const parts = folder.path.split("/");
    const el = createDiv("ot-note-header ot-breadcrumb");
    if (typeKey) paintIcon(el.createSpan("ot-crumb-type"), this.iconFor(typeKey), this.colorFor(typeKey));
    const typeRoot = typeKey ? this.typeRoot(typeKey) : null;
    const drawCrumbIcon = (parent, info, extraCls = "") => {
      if (!info) return;
      const ic = parent.createSpan("ot-crumb-icon" + (extraCls ? " " + extraCls : ""));
      if (info.iconize) {
        if (!this.drawIconize(ic, info.iconize)) ic.remove();
      } else {
        ic.toggleClass("ot-crumb-icon-img", isImageIcon(info.icon));
        if (info.color && !isImageIcon(info.icon)) ic.style.color = info.color;
        setIcon(ic, info.icon, info.color);
      }
    };
    const path = el.createSpan("ot-crumb-path");
    const open = async (p, evt) => {
      if (Keymap.isModEvent(evt)) {
        const fn = this.folderNoteOf(p);
        if (fn) return this.app.workspace.getLeaf(true).openFile(fn);
      }
      const key = this.folderSelectKey(p);
      await this.activateView();
      const nav = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view;
      if (!nav) return;
      if (key) {
        if (this.settings.listClosed) await nav.setListClosed(false);
        nav.select(key, { noOpen: true });
      } else this.revealFile?.(file);
    };
    const draw = (full) => {
      path.empty();
      const idx = parts.map((_, i) => i);
      const shown = full || parts.length <= 4 ? idx : [0, -1, parts.length - 2, parts.length - 1];
      shown.forEach((i, n) => {
        if (n) path.createSpan({ cls: "ot-crumb-sep", text: "/" });
        if (i === -1) {
          const more = path.createSpan({ cls: "ot-crumb-more", text: "…" });
          more.setAttr("aria-label", parts.slice(1, parts.length - 2).join(" / "));
          more.onclick = () => draw(true);
          return;
        }
        const segPath = parts.slice(0, i + 1).join("/");
        const seg = path.createSpan("ot-crumb-seg");
        drawCrumbIcon(seg, this.crumbIconInfo(segPath, null, typeRoot));
        seg.createSpan({ cls: "ot-crumb-seg-label", text: parts[i] });
        seg.setAttr("aria-label", "Show in sidebar · ⌘-click opens its folder note");
        seg.onclick = (evt) => open(segPath, evt);
      });
    };
    draw(false);
    el.createSpan({ cls: "ot-crumb-sep", text: "/" });
    const curIcon = fnFolder ? this.crumbIconInfo(fnFolder.path, file) : this.crumbIconInfo(null, file);
    drawCrumbIcon(el, curIcon, "ot-crumb-cur-icon");
    el.createSpan({ cls: "ot-crumb-current", text: fnFolder ? fnFolder.name : file.basename });
    return el;
  }

  /** Multi-line plain-text excerpt of a note for Gallery "Contents" preview (cached per mtime) */
  async noteExcerpt(file) {
    if (!file || file.extension !== "md") return "";
    const cache = (this._excerpts ||= new Map());
    const hit = cache.get(file.path);
    if (hit && hit.mtime === file.stat.mtime) return hit.text;
    let body = await this.app.vault.cachedRead(file);
    const fmEnd = this.app.metadataCache.getFileCache(file)?.frontmatterPosition?.end?.offset;
    if (fmEnd) body = body.slice(fmEnd);
    const lines = body.slice(0, 2400)
      .replace(/```[\s\S]*?(```|$)/g, "")
      .replace(/%%[\s\S]*?(%%|$)/g, "")
      .replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]+>/g, " ")
      .split("\n")
      .map((l) => l.replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+\[.\]\s+|[-*+]\s+|\d+\.\s+)/, "").replace(/[*_~=`]+/g, "").trim())
      .filter(Boolean);
    const text = lines.slice(0, 8).join("\n").slice(0, 320);
    cache.set(file.path, { mtime: file.stat.mtime, text });
    return text;
  }
  /** Lazily load a card's noteExcerpt only when it nears the viewport */
  observeExcerpt(el, file, onEmpty) {
    const run = () => {
      this.noteExcerpt(file).then((t) => {
        if (!el.isConnected) return;
        if (t) el.setText(t);
        else onEmpty?.(el);
      });
    };
    const hit = this._excerpts?.get(file?.path);
    if (hit && hit.mtime === file?.stat?.mtime) { run(); return; }
    if (typeof IntersectionObserver === "undefined") { run(); return; }
    if (!this._excerptIO) {
      this._excerptIO = new IntersectionObserver((entries) => {
        for (const ent of entries) {
          if (!ent.isIntersecting) continue;
          const target = ent.target;
          this._excerptIO.unobserve(target);
          const fn = target._otExcerptLoad;
          if (fn) { delete target._otExcerptLoad; fn(); }
        }
      }, { rootMargin: "200px 0px" });
    }
    el._otExcerptLoad = run;
    this._excerptIO.observe(el);
  }

  /** Per-page persisted open state for the folder/files contents box (works across all folder notes & object types) */
  isFolderBoxOpen(file) { return !!(file && this.settings.folderBoxOpenMap?.[file.path]); }
  async toggleFolderBoxOpen(file, fchip, header, hasSidebarKey) {
    if (!file) return;
    const map = (this.settings.folderBoxOpenMap ||= {});
    const willOpen = !map[file.path];
    if (willOpen) map[file.path] = true;
    else delete map[file.path];
    delete this.settings.folderBoxOpen;
    this.bumpDeco();
    fchip.toggleClass("is-open", willOpen);
    fchip.setAttr("aria-label", (willOpen ? "Hide folder contents" : "Show subfolders & files") + (hasSidebarKey ? " · ⌘-click opens in sidebar" : ""));
    header._otFolderBox?.redraw();
    await this.saveData(this.settings);
  }

  /** toggleable folder contents panel under a folder note / object type chip: Gallery cards or collapsible Toggle List */
  renderFolderBox(header, file, folderOrFolders, typeKey, view) {
    const wrap = header.createDiv("ot-folderbox-wrap");
    for (const t of ["mousedown", "keydown", "keyup", "beforeinput", "input", "paste", "cut", "copy"]) wrap.addEventListener(t, (e) => e.stopPropagation());
    const state = {
      tab: (view?._otFolderBox?.path === file.path && view._otFolderBox.tab) || "all",
      sort: (view?._otFolderBox?.path === file.path && view._otFolderBox.sort) || "manual",
      view: this.settings.folderBoxViewMap?.[file.path] || "gallery",
      preview: this.settings.folderBoxPreviewMap?.[file.path] || "banner",
      path: file.path,
    };
    if (view) view._otFolderBox = state;
    const bases = normalizePath(this.settings.basesFolder || "Typefold") + "/";
    const openInNav = (k) => this.activateView().then(() => this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view?.select(k));
    const isMulti = Array.isArray(folderOrFolders);
    const rootPaths = isMulti ? folderOrFolders.map((f) => f.path) : [folderOrFolders.path];

    const draw = () => {
      wrap.empty();
      if (!this.isFolderBoxOpen(file)) return;
      const liveFolders = rootPaths
        .map((fp) => this.app.vault.getAbstractFileByPath(fp))
        .filter((af) => af instanceof TFolder);
      if (!liveFolders.length) return;
      const liveFolder = liveFolders[0];
      const multiRoot = liveFolders.length > 1;

      const directOf = (dir) => {
        const subs = dir.children
          .filter((c) => c instanceof TFolder && !c.name.startsWith(".") && !this.isArchived(c.path))
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        const files = dir.children
          .filter((c) => c.extension && c !== file && this.showsFile(c) && !this.isFolderNote(c) && !this.isArchived(c.path) && !c.path.startsWith(bases))
          .sort((a, b) => a.basename.localeCompare(b.basename, undefined, { numeric: true }));
        const cKey = typeKey ? (dir.path === this.typeRoot(typeKey) ? typeKey : this.folderKey(typeKey, dir.path)) : dir.path;
        const entries = this.sortByTreeOrder(cKey, [
          ...subs.map((fo) => ({ kind: "folder", path: fo.path, fo })),
          ...files.map((f) => ({ kind: "file", path: f.path, f })),
        ], (x) => x.path);
        return { subs, files, entries };
      };

      const { subs: subFolders, files: directFiles, entries: directEntries } = multiRoot
        ? {
            subs: liveFolders,
            files: [],
            entries: this.sortByTreeOrder(typeKey || "multi", liveFolders.map((fo) => ({ kind: "folder", path: fo.path, fo })), (x) => x.path),
          }
        : directOf(liveFolder);
      const allNotes = [];
      const walk = (fo) => fo.children.forEach((c) => {
        if (c instanceof TFolder) { if (!c.name.startsWith(".") && !this.isArchived(c.path)) walk(c); }
        else if (c.extension === "md" && c !== file && !this.isFolderNote(c) && !this.isArchived(c.path) && !c.path.startsWith(bases)) allNotes.push(c);
      });
      for (const rf of liveFolders) walk(rf);

      const sidebarKey = typeKey
        ? (multiRoot || liveFolder.path === this.typeRoot(typeKey) ? typeKey : this.folderKey(typeKey, liveFolder.path))
        : null;
      const newNoteAction = () => (multiRoot && typeKey ? this.createObject(typeKey) : this.newNoteIn(liveFolder.path));
      const newFolderAction = () => this.newFolderIn(liveFolder.path);
      const relLabelFor = (f) => {
        if (!f.parent) return "";
        if (!multiRoot) return f.parent.path !== liveFolder.path ? f.parent.path.slice(liveFolder.path.length + 1) : "";
        return f.parent.path;
      };

      const tabs = [{ id: "all", label: "All", count: directEntries.length }];
      if (subFolders.length) tabs.push({ id: "folders", label: "Folders", count: subFolders.length });
      if (directFiles.length) tabs.push({ id: "files", label: "Files", count: directFiles.length });
      if (allNotes.length > directFiles.length) tabs.push({ id: "all-notes", label: "All notes", count: allNotes.length });
      if (!tabs.some((t) => t.id === state.tab)) state.tab = "all";

      const box = wrap.createDiv("ot-folderbox");
      if (!multiRoot) this.bindExternalDrop(box, () => liveFolder.path, { onDone: () => draw() });
      const bar = box.createDiv("ot-rel-tabs");
      for (const t of tabs) {
        const el = bar.createDiv("ot-rel-tab" + (state.tab === t.id ? " is-active" : ""));
        el.createSpan({ cls: "ot-rel-tab-label", text: t.label });
        el.createSpan({ cls: "ot-rel-tab-count", text: String(t.count) });
        el.onclick = () => { state.tab = t.id; draw(); };
      }
      bar.createDiv("ot-spacer");

      // List / Gallery / Board view switcher (stored per page)
      const vSeg = bar.createDiv("ot-fb-views");
      for (const [vid, vic, vtip] of [["list", "list", "List view (toggle)"], ["gallery", "layout-grid", "Gallery view"], ["board", "columns-3", "Board view"]]) {
        const vb = vSeg.createDiv("ot-fb-view-btn" + (state.view === vid ? " is-active" : ""));
        setIcon(vb, vic);
        vb.setAttr("aria-label", vtip);
        vb.onclick = () => {
          state.view = vid;
          this.settings.folderBoxViewMap ||= {};
          if (vid === "gallery") delete this.settings.folderBoxViewMap[file.path];
          else this.settings.folderBoxViewMap[file.path] = vid;
          delete this.settings.folderBoxView;
          this.saveSettingsDeferred();
          draw();
        };
      }
      if (state.view === "gallery") {
        const pSeg = bar.createDiv("ot-fb-views ot-fb-previews");
        for (const [pid, pic, ptip] of [["banner", "image", "Preview: Banner"], ["contents", "file-text", "Preview: Contents"]]) {
          const pb = pSeg.createDiv("ot-fb-view-btn" + (state.preview === pid ? " is-active" : ""));
          setIcon(pb, pic);
          pb.setAttr("aria-label", ptip);
          pb.onclick = () => {
            state.preview = pid;
            this.settings.folderBoxPreviewMap ||= {};
            if (pid === "banner") delete this.settings.folderBoxPreviewMap[file.path];
            else this.settings.folderBoxPreviewMap[file.path] = pid;
            delete this.settings.folderBoxPreview;
            this.saveSettingsDeferred();
            draw();
          };
        }
      }
      const boardGroup = (this.settings.folderBoxBoardGroup && this.settings.folderBoxBoardGroup[file.path]) || "folder";
      if (state.view === "board") {
        const gLabel = boardGroup === "folder" ? "Folder" : boardGroup.slice(5);
        const gBtn = bar.createDiv("ot-fb-group-btn");
        setIcon(gBtn.createSpan("ot-fb-group-ic"), "layers");
        gBtn.createSpan({ text: gLabel });
        setIcon(gBtn.createSpan("ot-fb-group-caret"), "chevron-down");
        gBtn.setAttr("aria-label", "Group board columns by");
        gBtn.onclick = (evt) => {
          const m = new Menu();
          const setGrp = (val) => {
            this.settings.folderBoxBoardGroup ||= {};
            if (val === "folder") delete this.settings.folderBoxBoardGroup[file.path];
            else this.settings.folderBoxBoardGroup[file.path] = val;
            this.saveSettingsDeferred();
            draw();
          };
          m.addItem((i) => i.setTitle("Folder").setIcon("folder").setChecked(boardGroup === "folder").onClick(() => setGrp("folder")));
          // discover groupable frontmatter properties from notes and subfolder folder-notes
          const skip = new Set(["position", "cssclasses", "cssclass", "aliases", "alias", "tags", "tag", "cover", "banner", "image", "thumbnail", "icon", "object-type", this.prop.toLowerCase()]);
          const propCounts = new Map();
          const sample = [...allNotes];
          for (const fo of subFolders) { const fn = this.folderNoteOf(fo.path); if (fn && fn.extension === "md") sample.push(fn); }
          for (const sf of sample) {
            const fm = this.app.metadataCache.getFileCache(sf)?.frontmatter;
            if (!fm) continue;
            for (const [pk, pv] of Object.entries(fm)) {
              if (skip.has(pk.toLowerCase()) || pv == null || pv === "") continue;
              propCounts.set(pk, (propCounts.get(pk) || 0) + 1);
            }
          }
          const props = [...propCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map((x) => x[0]).slice(0, 12);
          if (props.length) m.addSeparator();
          for (const pk of props) {
            m.addItem((i) => i.setTitle(pk).setIcon("tag").setChecked(boardGroup === "prop:" + pk).onClick(() => setGrp("prop:" + pk)));
          }
          m.showAtMouseEvent(evt);
        };
      }

      if (sidebarKey) {
        const open = bar.createDiv("ot-rel-open");
        setIcon(open.createSpan(), "arrow-up-right");
        open.createSpan({ text: "Sidebar" });
        open.onclick = () => openInNav(sidebarKey);
      }
      const sortBtn = bar.createDiv("clickable-icon ot-rel-btn");
      setIcon(sortBtn, "arrow-up-down");
      const sortLabel = state.sort === "manual" ? "Sorted by sidebar order / name" : state.sort === "name" ? "Sorted by name" : "Sorted by modified";
      sortBtn.setAttr("aria-label", sortLabel);
      sortBtn.onclick = () => {
        state.sort = state.sort === "manual" ? "modified" : state.sort === "modified" ? "name" : "manual";
        draw();
      };

      const countStats = (fo) => {
        let n = 0, s = 0;
        const w = (dir) => dir.children.forEach((c) => {
          if (c instanceof TFolder) { if (!c.name.startsWith(".") && !this.isArchived(c.path)) { s++; w(c); } }
          else if (c.extension === "md" && !this.isFolderNote(c) && !this.isArchived(c.path)) n++;
        });
        w(fo);
        const parts = [];
        if (n) parts.push(`${n} ${n === 1 ? "note" : "notes"}`);
        if (s) parts.push(`${s} ${s === 1 ? "folder" : "folders"}`);
        return parts.join(" · ") || "Empty";
      };

      const sortList = (items, getName, getMtime) => {
        if (state.sort === "name") return [...items].sort((a, b) => getName(a).localeCompare(getName(b), undefined, { numeric: true }));
        if (state.sort === "modified") return [...items].sort((a, b) => getMtime(b) - getMtime(a));
        return items;
      };
      const sortEntries = (entries) => sortList(entries, (e) => e.kind === "folder" ? e.fo.name : e.f.basename, (e) => {
        if (e.kind === "file") return e.f.stat?.mtime || 0;
        const fn = this.folderNoteOf(e.fo.path);
        return fn?.stat?.mtime || 0;
      });

      const fileKindMeta = (f) => ({
        label: f.extension === "md" ? "Note" : f.extension.toUpperCase(),
        icon: fileTypeIcon(f),
      });

      if (state.view === "list") {
        const listEl = box.createDiv("ot-fb-list");
        const renderListFile = (f, depth, showRelPath = false) => {
          const row = listEl.createDiv("ot-fb-row ot-fb-file-row");
          row.style.paddingLeft = `${6 + depth * 18}px`;
          row.createSpan("ot-fb-chev-gap");
          const km = fileKindMeta(f);
          const ic = row.createSpan("ot-fb-icon");
          const li = this.linkIconFor(f.path, "");
          if (li) this.paintResolvedIcon(ic, li, km.icon, typeKey ? this.colorFor(typeKey) : "#8E8E93");
          else setIcon(ic, km.icon);
          row.createSpan({ cls: "ot-fb-name", text: f.extension === "md" ? f.basename : f.name });
          let sub = "";
          if (showRelPath) sub = relLabelFor(f);
          else if (f.extension === "md") sub = this.subtitleFor(f);
          if (sub) row.createSpan({ cls: "ot-fb-sub", text: sub });
          const kb = row.createSpan("ot-fb-kind ot-card-kind-file");
          setIcon(kb.createSpan("ot-card-kind-icon"), km.icon);
          kb.createSpan({ text: km.label });
          row.onclick = (evt) => this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(f);
          row.onmouseover = (evt) => this.app.workspace.trigger("hover-link", {
            event: evt, source: "preview", hoverParent: view, targetEl: row, linktext: f.path,
          });
        };

        const renderListFolder = (fo, depth) => {
          const fbExp = (this.settings.folderBoxExpanded ||= {});
          const isOpen = !!fbExp[fo.path];
          const childData = directOf(fo);
          const hasKids = childData.entries.length > 0;
          const row = listEl.createDiv("ot-fb-row ot-fb-folder-row" + (isOpen ? " is-open" : ""));
          row.style.paddingLeft = `${6 + depth * 18}px`;
          const toggleOpen = (evt) => {
            evt?.stopPropagation();
            if (fbExp[fo.path]) delete fbExp[fo.path];
            else fbExp[fo.path] = true;
            this.saveSettingsDeferred();
            draw();
          };
          const chev = row.createSpan("ot-fb-chev" + (isOpen ? " is-open" : "") + (hasKids ? "" : " is-empty"));
          setIcon(chev, "chevron-right");
          chev.setAttr("aria-label", isOpen ? "Collapse folder" : "Expand folder");
          chev.onclick = toggleOpen;

          const ic = row.createSpan("ot-fb-icon");
          const info = this.nearestIconForFolder(fo.path, typeKey);
          if (info && this.crumbIconInfo(fo.path, null, null)) this.paintResolvedIcon(ic, info, "folder", typeKey ? this.colorFor(typeKey) : "#8E8E93");
          else setIcon(ic, isOpen ? "folder-open" : "folder");

          const fnote = this.folderNoteOf(fo.path);
          const nameEl = row.createSpan({ cls: "ot-fb-name", text: fo.name });
          row.createSpan({ cls: "ot-fb-sub", text: countStats(fo) });
          const kb = row.createSpan("ot-fb-kind ot-card-kind-folder");
          setIcon(kb.createSpan("ot-card-kind-icon"), "folder");
          kb.createSpan({ text: "Folder" });
          if (fnote) {
            const openBtn = row.createSpan("clickable-icon ot-fb-open");
            setIcon(openBtn, "arrow-up-right");
            openBtn.setAttr("aria-label", "Open folder note");
            openBtn.onclick = (evt) => { evt.stopPropagation(); this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(fnote); };
            nameEl.onmouseover = (evt) => this.app.workspace.trigger("hover-link", {
              event: evt, source: "preview", hoverParent: view, targetEl: row, linktext: fnote.path,
            });
          }
          // clicking the folder row toggles expand/collapse (⌘-click opens its folder note)
          row.onclick = (evt) => {
            if (fnote && Keymap.isModEvent(evt)) return this.app.workspace.getLeaf(true).openFile(fnote);
            if (hasKids) toggleOpen(evt);
            else if (fnote) this.app.workspace.getLeaf(false).openFile(fnote);
          };

          if (isOpen) {
            const kids = sortEntries(childData.entries);
            if (!kids.length) {
              const empty = listEl.createDiv({ cls: "ot-fb-empty", text: "Empty folder" });
              empty.style.paddingLeft = `${28 + (depth + 1) * 18}px`;
            } else {
              for (const e of kids) {
                if (e.kind === "folder") renderListFolder(e.fo, depth + 1);
                else renderListFile(e.f, depth + 1);
              }
            }
          }
        };

        if (state.tab === "all") {
          for (const e of sortEntries(directEntries)) e.kind === "folder" ? renderListFolder(e.fo, 0) : renderListFile(e.f, 0);
        } else if (state.tab === "folders") {
          for (const e of sortEntries(directEntries.filter((x) => x.kind === "folder"))) renderListFolder(e.fo, 0);
        } else if (state.tab === "files") {
          for (const e of sortEntries(directEntries.filter((x) => x.kind === "file"))) renderListFile(e.f, 0);
        } else {
          for (const f of sortList(allNotes, (x) => x.basename, (x) => x.stat?.mtime || 0)) renderListFile(f, 0, true);
        }

        const addRow = listEl.createDiv("ot-fb-add-row");
        const addNote = addRow.createDiv("ot-fb-add-btn");
        setIcon(addNote.createSpan(), "plus");
        addNote.createSpan({ text: "New note" });
        addNote.onclick = newNoteAction;
        const addFold = addRow.createDiv("ot-fb-add-btn");
        setIcon(addFold.createSpan(), "folder-plus");
        addFold.createSpan({ text: "New folder" });
        addFold.onclick = newFolderAction;
        return;
      }

      const showContents = state.preview === "contents";
      const renderFolderCard = (container, fo, opts = {}) => {
        const card = container.createDiv("ot-card ot-folder-card" + (opts.compact ? " ot-board-card" : ""));
        const fnote = this.folderNoteOf(fo.path);
        if (opts.compact) {
          const head = card.createDiv("ot-bcard-head");
          const ic = head.createSpan("ot-bcard-icon");
          const info = this.nearestIconForFolder(fo.path, typeKey);
          if (info && this.crumbIconInfo(fo.path, null, null)) this.paintResolvedIcon(ic, info, "folder", typeKey ? this.colorFor(typeKey) : "#8E8E93");
          else setIcon(ic, "folder");
          head.createSpan({ cls: "ot-bcard-title", text: fo.name });
          const badge = head.createSpan("ot-fb-kind ot-card-kind-folder");
          setIcon(badge.createSpan("ot-card-kind-icon"), "folder");
          badge.createSpan({ text: "Folder" });
          card.createDiv({ cls: "ot-bcard-sub", text: countStats(fo) });
        } else {
          const cover = card.createDiv("ot-card-cover" + (showContents ? " is-contents" : ""));
          const badge = cover.createDiv("ot-card-kind ot-card-kind-folder");
          setIcon(badge.createSpan("ot-card-kind-icon"), "folder");
          badge.createSpan({ text: "Folder" });
          const drawFallbackList = (boxEl) => {
            const { entries } = directOf(fo);
            if (!entries.length) {
              boxEl.createDiv({ cls: "ot-card-excerpt-empty", text: "Empty folder" });
              return;
            }
            const ul = boxEl.createDiv("ot-card-excerpt-list");
            for (const e of entries.slice(0, 4)) {
              const li = ul.createDiv("ot-card-excerpt-li");
              setIcon(li.createSpan("ot-card-excerpt-li-ic"), e.kind === "folder" ? "folder" : "file-text");
              li.createSpan({ cls: "ot-card-excerpt-li-tx", text: e.kind === "folder" ? e.fo.name : (e.f.extension === "md" ? e.f.basename : e.f.name) });
            }
          };
          if (showContents) {
            const ex = cover.createDiv("ot-card-excerpt");
            if (fnote && fnote.extension === "md") {
              this.observeExcerpt(ex, fnote, drawFallbackList);
            } else {
              drawFallbackList(ex);
            }
          } else {
            const src = fnote ? this.thumbnailFor(fnote) : null;
            if (src) cover.createEl("img", { attr: { src, loading: "lazy" } });
            else {
              const info = this.nearestIconForFolder(fo.path, typeKey);
              this.paintResolvedIcon(cover.createDiv("ot-card-placeholder"), info, "folder", typeKey ? this.colorFor(typeKey) : "#8E8E93");
            }
          }
          const txt = card.createDiv("ot-card-text");
          txt.createDiv({ cls: "ot-card-title", text: fo.name });
          txt.createDiv({ cls: "ot-card-sub", text: countStats(fo) });
        }
        card.onclick = (evt) => {
          if (fnote) this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(fnote);
          else if (typeKey) openInNav(this.folderKey(typeKey, fo.path));
        };
        if (fnote) {
          card.onmouseover = (evt) => this.app.workspace.trigger("hover-link", {
            event: evt, source: "preview", hoverParent: view, targetEl: card, linktext: fnote.path,
          });
          if (opts.draggable && !Platform.isMobile) {
            card.draggable = true;
            card.ondragstart = (e) => { e.dataTransfer.setData("text/ot-fb-card", fnote.path); e.dataTransfer.effectAllowed = "move"; card.addClass("is-dragging"); };
            card.ondragend = () => card.removeClass("is-dragging");
          }
        }
        return card;
      };

      const renderFileCard = (container, f, showRelPath = false, opts = {}) => {
        const card = container.createDiv("ot-card ot-file-card" + (opts.compact ? " ot-board-card" : ""));
        const km = fileKindMeta(f);
        let sub = "";
        if (showRelPath) sub = relLabelFor(f);
        else if (f.extension !== "md") sub = f.extension.toUpperCase();
        else sub = this.subtitleFor(f);
        if (opts.compact) {
          const head = card.createDiv("ot-bcard-head");
          const ic = head.createSpan("ot-bcard-icon");
          const li = this.linkIconFor(f.path, "");
          if (li) this.paintResolvedIcon(ic, li, km.icon, typeKey ? this.colorFor(typeKey) : "#8E8E93");
          else setIcon(ic, km.icon);
          head.createSpan({ cls: "ot-bcard-title", text: f.extension === "md" ? f.basename : f.name });
          if (f.extension !== "md") {
            const badge = head.createSpan("ot-fb-kind ot-card-kind-file");
            badge.createSpan({ text: km.label });
          }
          if (sub) card.createDiv({ cls: "ot-bcard-sub", text: sub });
        } else {
          const isImgFile = IMG_EXT.includes(f.extension.toLowerCase());
          const useContents = showContents && f.extension === "md";
          const cover = card.createDiv("ot-card-cover" + (useContents ? " is-contents" : ""));
          const badge = cover.createDiv("ot-card-kind ot-card-kind-file");
          setIcon(badge.createSpan("ot-card-kind-icon"), km.icon);
          badge.createSpan({ text: km.label });
          if (useContents) {
            const ex = cover.createDiv("ot-card-excerpt");
            this.observeExcerpt(ex, f, (el2) => el2.createDiv({ cls: "ot-card-excerpt-empty", text: "Empty note" }));
          } else {
            const src = isImgFile || !showContents ? this.thumbnailFor(f) : null;
            if (src) cover.createEl("img", { attr: { src, loading: "lazy" } });
            else {
              const li = this.linkIconFor(f.path, "");
              this.paintResolvedIcon(cover.createDiv("ot-card-placeholder"), li, km.icon, typeKey ? this.colorFor(typeKey) : "#8E8E93");
            }
          }
          const txt = card.createDiv("ot-card-text");
          txt.createDiv({ cls: "ot-card-title", text: f.extension === "md" ? f.basename : f.name });
          if (sub) txt.createDiv({ cls: "ot-card-sub", text: sub });
        }
        card.onclick = (evt) => this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(f);
        card.onmouseover = (evt) => this.app.workspace.trigger("hover-link", {
          event: evt, source: "preview", hoverParent: view, targetEl: card, linktext: f.path,
        });
        if (opts.draggable && !Platform.isMobile) {
          card.draggable = true;
          card.ondragstart = (e) => { e.dataTransfer.setData("text/ot-fb-card", f.path); e.dataTransfer.effectAllowed = "move"; card.addClass("is-dragging"); };
          card.ondragend = () => card.removeClass("is-dragging");
        }
        return card;
      };

      if (state.view === "board") {
        const board = box.createDiv("ot-fb-board");
        const wireDrop = (col, onDropPath) => {
          col.ondragover = (e) => {
            if (!e.dataTransfer?.types?.includes("text/ot-fb-card")) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            col.addClass("is-drop-target");
          };
          col.ondragleave = (e) => { if (!col.contains(e.relatedTarget)) col.removeClass("is-drop-target"); };
          col.ondrop = async (e) => {
            col.removeClass("is-drop-target");
            const fp = e.dataTransfer?.getData("text/ot-fb-card");
            if (!fp) return;
            e.preventDefault();
            await onDropPath(fp);
          };
        };

        if (boardGroup === "folder") {
          const cols = [];
          if (!multiRoot && directFiles.length && state.tab !== "folders") {
            cols.push({
              title: "In this folder",
              folder: liveFolder,
              isRoot: true,
              entries: sortEntries(directFiles.map((f) => ({ kind: "file", path: f.path, f }))),
            });
          }
          if (state.tab !== "files") {
            const orderedSubs = sortEntries(subFolders.map((fo) => ({ kind: "folder", path: fo.path, fo }))).map((x) => x.fo);
            for (const fo of orderedSubs) {
              const { entries } = directOf(fo);
              const filtered = state.tab === "folders"
                ? entries.filter((x) => x.kind === "folder")
                : state.tab === "files" ? entries.filter((x) => x.kind === "file") : entries;
              cols.push({ title: fo.name, folder: fo, isRoot: false, entries: sortEntries(filtered) });
            }
          }
          if (!cols.length) {
            board.createDiv({ cls: "ot-fb-empty", text: "No folders or notes yet." });
          } else {
            for (const c of cols) {
              const col = board.createDiv("ot-fb-col");
              const head = col.createDiv("ot-fb-col-head");
              const hic = head.createSpan("ot-fb-col-icon");
              if (c.isRoot) setIcon(hic, "file-text");
              else {
                const info = this.nearestIconForFolder(c.folder.path, typeKey);
                if (info && this.crumbIconInfo(c.folder.path, null, null)) this.paintResolvedIcon(hic, info, "folder", typeKey ? this.colorFor(typeKey) : "#8E8E93");
                else setIcon(hic, "folder");
              }
              const hTitle = head.createSpan({ cls: "ot-fb-col-title", text: c.title });
              head.createSpan({ cls: "ot-fb-col-count", text: String(c.entries.length) });
              if (!c.isRoot) {
                const fn = this.folderNoteOf(c.folder.path);
                if (fn) {
                  head.addClass("is-clickable");
                  hTitle.setAttr("aria-label", "Open folder note");
                  head.onclick = (evt) => this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(fn);
                }
              }
              const cards = col.createDiv("ot-fb-col-cards");
              for (const e of c.entries) {
                if (e.kind === "folder") renderFolderCard(cards, e.fo, { compact: true });
                else renderFileCard(cards, e.f, false, { draggable: true, compact: true });
              }
              if (!c.entries.length) cards.createDiv({ cls: "ot-fb-col-empty", text: "Empty" });
              wireDrop(col, async (fp) => {
                const af = this.app.vault.getAbstractFileByPath(fp);
                if (!af || !af.extension) return;
                const dest = normalizePath(`${c.folder.path}/${af.name}`);
                if (dest === af.path) return;
                if (this.app.vault.getAbstractFileByPath(dest)) { new Notice("A file with that name already exists there."); return; }
                await this.app.fileManager.renameFile(af, dest);
                draw();
              });
              const foot = col.createDiv("ot-fb-col-add");
              setIcon(foot.createSpan(), "plus");
              foot.createSpan({ text: "New note" });
              foot.onclick = () => this.newNoteIn(c.folder.path);
            }
          }
        } else {
          // Group by frontmatter property
          const propName = boardGroup.slice(5);
          const groupMap = new Map();
          const noVal = `No ${propName}`;
          const addToCol = (val, item) => {
            const k = val || noVal;
            if (!groupMap.has(k)) groupMap.set(k, []);
            groupMap.get(k).push(item);
          };
          const propOf = (f) => {
            const raw = this.app.metadataCache.getFileCache(f)?.frontmatter?.[propName];
            if (raw == null || raw === "") return "";
            if (Array.isArray(raw)) {
              const first = raw.map((x) => cleanLink(String(x ?? "").trim())).filter(Boolean)[0];
              return first || "";
            }
            return cleanLink(String(raw).trim());
          };
          const items = [];
          if (state.tab === "folders") {
            for (const fo of subFolders) items.push({ kind: "folder", fo, f: this.folderNoteOf(fo.path) });
          } else if (state.tab === "files") {
            for (const f of directFiles) items.push({ kind: "file", f });
          } else if (state.tab === "all-notes") {
            for (const f of allNotes) items.push({ kind: "file", f });
          } else {
            // "all": show subfolders (grouped by their folder-note's property) when subfolders carry the property, else all notes
            const subHaveProp = subFolders.some((fo) => {
              const fn = this.folderNoteOf(fo.path);
              return fn && !!propOf(fn);
            });
            if (subHaveProp) {
              for (const fo of subFolders) items.push({ kind: "folder", fo, f: this.folderNoteOf(fo.path) });
              for (const f of directFiles) items.push({ kind: "file", f });
            } else {
              for (const f of allNotes) items.push({ kind: "file", f });
            }
          }
          for (const it of items) addToCol(it.f ? propOf(it.f) : "", it);
          const colKeys = [...groupMap.keys()].sort((a, b) => (a === noVal) - (b === noVal) || a.localeCompare(b, undefined, { numeric: true }));
          if (!colKeys.length) {
            board.createDiv({ cls: "ot-fb-empty", text: "No items to group." });
          } else {
            for (const ck of colKeys) {
              const colItems = sortList(groupMap.get(ck), (it) => it.kind === "folder" ? it.fo.name : it.f.basename, (it) => it.f?.stat?.mtime || 0);
              const col = board.createDiv("ot-fb-col");
              const head = col.createDiv("ot-fb-col-head");
              const colColor = ck !== noVal ? this.propChipColor(propName, ck) : null;
              if (colColor) {
                const pill = head.createSpan({ cls: "ot-prop-chip has-color ot-fb-col-pill", text: ck });
                pill.style.setProperty("--ot-chip-color", colColor);
              } else {
                setIcon(head.createSpan("ot-fb-col-icon"), ck === noVal ? "circle-dashed" : "tag");
                head.createSpan({ cls: "ot-fb-col-title", text: ck });
              }
              head.createSpan({ cls: "ot-fb-col-count", text: String(colItems.length) });
              const cards = col.createDiv("ot-fb-col-cards");
              for (const it of colItems) {
                if (it.kind === "folder") renderFolderCard(cards, it.fo, { draggable: !!it.f, compact: true });
                else renderFileCard(cards, it.f, state.tab === "all-notes", { draggable: it.f.extension === "md", compact: true });
              }
              wireDrop(col, async (fp) => {
                const af = this.app.vault.getAbstractFileByPath(fp);
                if (!af || af.extension !== "md") return;
                await this.app.fileManager.processFrontMatter(af, (fm) => {
                  if (ck === noVal) delete fm[propName];
                  else fm[propName] = Array.isArray(fm[propName]) ? [ck] : ck;
                });
                window.setTimeout(() => draw(), 120);
              });
              const foot = col.createDiv("ot-fb-col-add");
              setIcon(foot.createSpan(), "plus");
              foot.createSpan({ text: "New note" });
              foot.onclick = () => {
                const prefill = ck === noVal ? {} : { [propName]: ck };
                if (typeKey) this.createObject(sidebarKey || typeKey, prefill, { here: !multiRoot });
                else this.newNoteIn(liveFolder.path);
              };
            }
          }
        }

        const addRow = box.createDiv("ot-fb-add-row");
        const addNote = addRow.createDiv("ot-fb-add-btn");
        setIcon(addNote.createSpan(), "plus");
        addNote.createSpan({ text: "New note" });
        addNote.onclick = newNoteAction;
        const addFold = addRow.createDiv("ot-fb-add-btn");
        setIcon(addFold.createSpan(), "folder-plus");
        addFold.createSpan({ text: "New folder" });
        addFold.onclick = newFolderAction;
        return;
      }

      const body = box.createDiv("ot-rel-grid");
      if (state.tab === "all") {
        for (const e of sortEntries(directEntries)) e.kind === "folder" ? renderFolderCard(body, e.fo) : renderFileCard(body, e.f);
      } else if (state.tab === "folders") {
        for (const e of sortEntries(directEntries.filter((x) => x.kind === "folder"))) renderFolderCard(body, e.fo);
      } else if (state.tab === "files") {
        for (const e of sortEntries(directEntries.filter((x) => x.kind === "file"))) renderFileCard(body, e.f);
      } else {
        for (const f of sortList(allNotes, (x) => x.basename, (x) => x.stat?.mtime || 0)) renderFileCard(body, f, true);
      }

      const addRow = box.createDiv("ot-fb-add-row");
      const addNote = addRow.createDiv("ot-fb-add-btn");
      setIcon(addNote.createSpan(), "plus");
      addNote.createSpan({ text: "New note" });
      addNote.onclick = newNoteAction;
      const addFold = addRow.createDiv("ot-fb-add-btn");
      setIcon(addFold.createSpan(), "folder-plus");
      addFold.createSpan({ text: "New folder" });
      addFold.onclick = newFolderAction;
    };

    wrap.redraw = draw;
    header._otFolderBox = wrap;
    draw();
  }

  /** which properties a note shows under its title: from its types' settings (show / show when filled) */
  propDisplayFor(file) {
    const out = new Map();
    for (const k of [this.typeOfFile(file), ...this.typesOfFile(file)]) {
      for (const [name, mode] of Object.entries(this.settings.types[k]?.propDisplay || {})) if (!out.has(name) && mode !== "hide" && !this.isHiddenProp(name)) out.set(name, mode);
    }
    return out;
  }
  /** the properties box under the title: chosen properties (always), or every property when opened from the chip; values render as markdown and edit in place */
  renderPropBox(header, file, fm0, view) {
    const wrap = header.createDiv("ot-propbox-wrap");
    // keep clicks and keys inside the box away from the editor around it (it would take the focus / the keystrokes)
    for (const t of ["mousedown", "keydown", "keyup", "beforeinput", "input", "paste", "cut", "copy"]) wrap.addEventListener(t, (e) => e.stopPropagation());
    const tf = this.settings.propertiesView !== "obsidian";
    const isEmpty = (v) => v == null || v === "" || (Array.isArray(v) && !v.filter((x) => x != null && x !== "").length);
    const draw = () => {
      wrap.empty();
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter || {};
      const pinned = this.propDisplayFor(file);
      const expanded = tf && this.propsOpen?.has(file.path);
      const names = expanded
        ? [...new Set([...pinned.keys(), ...Object.keys(fm).filter((k) => k !== "position")])].filter((k) => !this.isHiddenProp(k))
        : [...pinned].filter(([n, m]) => !this.isHiddenProp(n) && !(m === "filled" && isEmpty(fm[n]))).map(([n]) => n);
      if (!names.length && !expanded) return;
      const box = wrap.createDiv("ot-propbox" + (expanded ? " is-expanded" : ""));
      names.forEach((name, i) => this.propRow(box, file, name, fm[name], { expanded, redraw: draw, view, names, index: i }));
      if (expanded) {
        const add = box.createDiv("ot-propbox-add");
        setIcon(add.createSpan("ot-propbox-add-icon"), "plus");
        const inp = add.createEl("input", { type: "text", attr: { placeholder: "Add property" } });
        inp.onkeydown = async (e) => {
          const k = inp.value.trim();
          if (e.key !== "Enter" || e.isComposing || !k) return;
          e.preventDefault();
          if (this.isTypeProp(k)) {
            inp.value = "";
            const anchor = header.querySelector(".ot-type-chips");
            if (anchor) this.openTypePopover(anchor, file);
            return;
          }
          if (this.settings.enableNoteStyle !== false && this.isCssClassProp(k)) {
            inp.value = "";
            const anchor = header.querySelector(".ot-style-btn");
            if (anchor) this.openNoteStylePopover(anchor, file);
            return;
          }
          await this.app.fileManager.processFrontMatter(file, (f) => { if (!(k in f)) f[k] = null; });
          this._focusProp = { path: file.path, name: k };
        };
      }
    };
    wrap.redraw = draw;
    header._otPropBox = wrap;
    draw();
  }
  propListMode(name, type) {
    const low = String(name || "").trim().toLowerCase();
    if (type === "tags" || type === "aliases" || low === "tags" || low === "tag" || low === "aliases" || low === "alias") return "multi";
    return this.settings.propListMode?.[low] === "single" ? "single" : "multi";
  }
  async setPropListMode(name, mode) {
    const low = String(name || "").trim().toLowerCase();
    if (!low) return;
    this.settings.propListMode ||= {};
    if (mode === "single") this.settings.propListMode[low] = "single";
    else delete this.settings.propListMode[low];
    await this.saveData(this.settings);
    this.bumpDeco();
    this.decorateAll();
  }
  propChipKey(propName, item) {
    const pLow = String(propName || "").trim().toLowerCase();
    let v = cleanLink(String(item ?? "")).trim();
    if (pLow === "tags" || pLow === "tag") v = v.replace(/^#/, "");
    return `${pLow === "tag" ? "tags" : pLow}::${v.toLowerCase()}`;
  }
  prettyPropsPlugin() {
    const pl = this.app.plugins?.plugins?.["pretty-properties"];
    return pl?.settings ? pl : null;
  }
  static hexToHsl(hex) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || "").trim());
    if (!m) return null;
    const r = parseInt(m[1], 16) / 255, g = parseInt(m[2], 16) / 255, b = parseInt(m[3], 16) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0, s = 0, l = (max + min) / 2;
    if (d) {
      s = d / (1 - Math.abs(2 * l - 1));
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h = Math.round(h * 60);
      if (h < 0) h += 360;
    }
    return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) };
  }
  static hslToHex(h, s, l) {
    s /= 100; l /= 100;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r = 0, g = 0, b = 0;
    if (h < 60) [r, g, b] = [c, x, 0];
    else if (h < 120) [r, g, b] = [x, c, 0];
    else if (h < 180) [r, g, b] = [0, c, x];
    else if (h < 240) [r, g, b] = [0, x, c];
    else if (h < 300) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];
    const toHex = (v) => Math.round((v + m) * 255).toString(16).padStart(2, "0");
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  }
  ppNamedToCss(name) {
    const NAMED = new Set(["red", "orange", "yellow", "green", "cyan", "blue", "purple", "pink"]);
    if (NAMED.has(name)) return `rgb(var(--color-${name}-rgb))`;
    if (name === "accent") return "var(--interactive-accent)";
    return null;
  }
  ppSwatchName(label) {
    const l = String(label || "").trim().toLowerCase();
    const map = { red: "red", rose: "red", wine: "red", orange: "orange", peach: "orange", yellow: "yellow", butter: "yellow", green: "green", mint: "green", teal: "cyan", cyan: "cyan", sky: "blue", blue: "blue", indigo: "purple", purple: "purple", lilac: "purple", pink: "pink", blush: "pink" };
    return map[l] || null;
  }
  _ppLowerMap(obj) {
    if (!obj || typeof obj !== "object") return null;
    const wm = (this._ppKeyCache ||= new WeakMap());
    const keys = Object.keys(obj);
    let rec = wm.get(obj);
    if (!rec || rec.size !== keys.length) {
      const m = new Map();
      for (const k of keys) m.set(k.toLowerCase(), k);
      rec = { size: keys.length, m };
      wm.set(obj, rec);
    }
    return rec.m;
  }
  ppReadChipColor(propName, item) {
    const pp = this.prettyPropsPlugin();
    const all = pp?.settings?.propertyColors;
    if (!pp || !propName) return null;
    const pLow = String(propName).trim().toLowerCase();
    const resolveColor = (entry) => {
      const pc = entry?.pillColor;
      if (!pc || pc === "default" || pc === "none") return null;
      if (typeof pc === "string") return this.ppNamedToCss(pc) || (/^#|^rgb|^hsl/i.test(pc) ? pc : null);
      if (typeof pc === "object" && pc.h != null && pc.s != null && pc.l != null) {
        return TypefoldPlugin.hslToHex(Number(pc.h), Number(pc.s), Number(pc.l));
      }
      return null;
    };
    const raw = String(item ?? "").trim();
    const clean = cleanLink(raw).trim();
    const noHash = clean.replace(/^#/, "");
    const cands = [raw, clean, noHash];
    const lookupIn = (bucket) => {
      if (!bucket) return null;
      for (const c of cands) if (c && bucket[c]) return bucket[c];
      const lm = this._ppLowerMap(bucket);
      if (lm) {
        for (const c of cands) {
          const hit = c && lm.get(c.toLowerCase());
          if (hit && bucket[hit]) return bucket[hit];
        }
      }
      return null;
    };
    if (all) {
      const pKey = propName in all ? propName : this._ppLowerMap(all)?.get(pLow);
      if (pKey && all[pKey]) {
        const col = resolveColor(lookupIn(all[pKey]));
        if (col) return col;
      }
    }
    if ((pLow === "tags" || pLow === "tag") && pp.settings.tagColors) {
      const col = resolveColor(lookupIn(pp.settings.tagColors));
      if (col) return col;
    }
    return null;
  }
  async ppWriteChipColor(propName, item, color, ppName = null) {
    const pp = this.prettyPropsPlugin();
    if (!pp || !propName) return;
    const all = (pp.settings.propertyColors ||= {});
    const pLow = String(propName).trim().toLowerCase();
    const isTag = pLow === "tags" || pLow === "tag";
    const canonical = this.app.metadataTypeManager?.getPropertyInfo?.(pLow)?.name
      || Object.keys(all).find((k) => k.toLowerCase() === pLow)
      || (isTag ? "tags" : propName);
    const bucket = (all[canonical] ||= {});
    const raw = String(item ?? "").trim();
    const clean = cleanLink(raw).trim();
    const noHash = clean.replace(/^#/, "");
    const candLow = new Set([raw, clean, noHash].filter(Boolean).map((s) => s.toLowerCase()));
    const applyToBucket = (b, createIfMissing) => {
      if (!b) return;
      const matches = Object.keys(b).filter((k) => candLow.has(k.toLowerCase()));
      if (!color) {
        for (const k of matches) {
          if (b[k]?.textColor && b[k].textColor !== "default") b[k].pillColor = "default";
          else delete b[k];
        }
      } else {
        const pillVal = ppName || TypefoldPlugin.hexToHsl(color) || color;
        const targets = matches.length ? matches : (createIfMissing ? [isTag ? noHash : raw] : []);
        for (const k of targets) {
          const existing = b[k] || { textColor: "default" };
          b[k] = { ...existing, pillColor: pillVal };
        }
      }
    };
    applyToBucket(bucket, true);
    for (const pk of Object.keys(all)) {
      if (pk !== canonical && pk.toLowerCase() === pLow) applyToBucket(all[pk], false);
    }
    if (isTag && pp.settings.tagColors) applyToBucket(pp.settings.tagColors, false);
    this._ppKeyCache = new WeakMap();
    try {
      await pp.saveSettings?.();
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        const rendered = leaf.view?.metadataEditor?.rendered;
        if (Array.isArray(rendered)) for (const r of rendered) try { r.renderProperty?.(r.entry, true); } catch (e) {}
      }
      this.app.workspace.trigger("layout-change");
    } catch (e) { console.warn("[typefold] pretty-properties sync failed", e); }
  }
  resolveLinkedFile(item, sourcePath = "") {
    const m = /^\[\[([^\]|]+)(?:\|[^\]]+)?\]\]$/.exec(String(item ?? "").trim());
    if (!m) return null;
    const target = m[1].split(/[#^]/)[0].trim();
    if (!target) return null;
    return this.app.metadataCache.getFirstLinkpathDest(target, sourcePath || "") || null;
  }
  /** Global color of a note: always identical to the note's Icon & Color (type page -> folder note -> note icon/color -> inherited folder/type) */
  noteIconColorOf(file) {
    if (!file) return null;
    const valid = (c) => c && c !== NO_COLOR ? c : null;
    const tp = this.typePageKey(file);
    if (tp) return valid(this.colorFor(tp));
    const fnFolder = this.folderOfFolderNote(file);
    if (fnFolder) {
      const fCol = valid(this.folderStyle(fnFolder.path)?.color) || valid(this.iconizeInfo(fnFolder.path)?.color);
      if (fCol) return fCol;
    }
    const ownCol = valid(this.settings.noteIcons?.[file.path]?.color)
      || valid(this.iconizeInfo(file.path)?.color)
      || valid(this.settings.noteColors?.[file.path])
      || valid(this.resolvedParentIcon(file)?.color);
    if (ownCol) return ownCol;
    const li = this.linkIconFor(file.path, "");
    return valid(li?.color);
  }
  async setNoteIconColor(file, color) {
    if (!file) return;
    const hex = color && color !== NO_COLOR ? color : null;
    const tp = this.typePageKey(file);
    const fnFolder = !tp ? this.folderOfFolderNote(file) : null;
    if (tp) {
      if (hex) this.conf(tp).color = hex;
      else delete this.conf(tp).color;
      if (this.iconizePlugin()) {
        for (const fp of this.typeFolders(tp)) {
          const iz = this.iconizeInfo(fp);
          if (iz?.name) await this.writeIconize(fp, iz.name, hex || undefined);
        }
      }
    } else if (fnFolder) {
      const existingKey = Object.keys(this.settings.types || {}).find((k) => this.parseFolderKey(k)?.path === fnFolder.path);
      const fKey = existingKey || this.folderSelectKey(fnFolder.path);
      if (fKey) {
        if (hex) this.conf(fKey).color = hex;
        else delete this.conf(fKey).color;
      }
      if (this.iconizePlugin()) {
        const iz = this.iconizeInfo(fnFolder.path);
        if (iz?.name) await this.writeIconize(fnFolder.path, iz.name, hex || undefined);
      }
    } else {
      const iz = this.iconizeInfo(file.path);
      if (this.settings.noteIcons?.[file.path]) {
        this.settings.noteIcons[file.path].color = hex || NO_COLOR;
      } else if (iz?.name && this.iconizePlugin()) {
        await this.writeIconize(file.path, iz.name, hex || undefined);
      } else {
        this.settings.noteColors ||= {};
        if (hex) this.settings.noteColors[file.path] = hex;
        else delete this.settings.noteColors[file.path];
      }
    }
    this._linkInfo = new Map();
    this._folderStyles = null;
    this._nearestFolderIcon = null;
  }
  async syncNoteColorToPP(file, color, ppName = null) {
    const pp = this.prettyPropsPlugin();
    if (!pp || !file) return;
    const all = pp.settings?.propertyColors;
    if (!all) return;
    const noExt = file.path.replace(/\.md$/i, "");
    const cands = new Set([
      `[[${file.basename}]]`,
      `[[${noExt}]]`,
      file.basename,
      noExt,
    ].map((s) => s.toLowerCase()));
    let touched = false;
    for (const [pk, bucket] of Object.entries(all)) {
      if (!bucket || typeof bucket !== "object" || pk.toLowerCase() === "tags") continue;
      for (const k of Object.keys(bucket)) {
        const kClean = cleanLink(k).trim().toLowerCase();
        if (!cands.has(k.toLowerCase()) && !cands.has(kClean)) continue;
        if (!color) {
          if (bucket[k]?.textColor && bucket[k].textColor !== "default") bucket[k].pillColor = "default";
          else delete bucket[k];
        } else {
          const pillVal = ppName || TypefoldPlugin.hexToHsl(color) || color;
          bucket[k] = { ...(bucket[k] || { textColor: "default" }), pillColor: pillVal };
        }
        touched = true;
      }
    }
    if (!touched) return;
    this._ppKeyCache = new WeakMap();
    try {
      await pp.saveSettings?.();
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        const rendered = leaf.view?.metadataEditor?.rendered;
        if (Array.isArray(rendered)) for (const r of rendered) try { r.renderProperty?.(r.entry, true); } catch (e) {}
      }
    } catch (e) {}
  }
  propChipColor(propName, item, sourcePath = "") {
    const linked = this.resolveLinkedFile(item, sourcePath);
    if (linked) return this.noteIconColorOf(linked);
    const ppCol = this.ppReadChipColor(propName, item);
    if (ppCol) return ppCol;
    return this.settings.propChipColors?.[this.propChipKey(propName, item)] || null;
  }
  async setPropChipColor(propName, item, color, ppName = null, sourcePath = "") {
    const linked = this.resolveLinkedFile(item, sourcePath);
    if (linked) {
      await this.setNoteIconColor(linked, color);
      if (this.settings.propChipColors) {
        delete this.settings.propChipColors[this.propChipKey(propName, item)];
        delete this.settings.propChipColors[this.propChipKey(propName, `[[${linked.basename}]]`)];
      }
      await this.saveData(this.settings);
      await this.ppWriteChipColor(propName, item, color, ppName);
      await this.syncNoteColorToPP(linked, color, ppName);
      this.bumpDeco();
      this.decorateAll();
      this.refreshViews();
      this.app.workspace.updateOptions();
      return;
    }
    this.settings.propChipColors ||= {};
    const k = this.propChipKey(propName, item);
    if (color) this.settings.propChipColors[k] = ppName ? (this.ppNamedToCss(ppName) || color) : color;
    else delete this.settings.propChipColors[k];
    await this.saveData(this.settings);
    await this.ppWriteChipColor(propName, item, color, ppName);
    this.bumpDeco();
    this.decorateAll();
    const pLow = String(propName || "").trim().toLowerCase();
    if (pLow === "tags" || pLow === "tag") this.refreshViews();
    else {
      for (const leaf of this.app.workspace.getLeavesOfType(TAG_VIEW)) {
        if (leaf.view?.containerEl?.isShown?.() !== false) leaf.view?.render?.();
        else if (leaf.view) leaf.view._stale = true;
      }
    }
  }
  existingPropValues(propName, limit = 24) {
    const low = String(propName || "").toLowerCase();
    const cache = (this._propValCache ||= new Map());
    if (cache.has(low)) return cache.get(low).slice(0, limit);
    const counts = new Map();
    for (const f of this.app.vault.getMarkdownFiles()) {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      if (!fm) continue;
      let raw = fm[propName];
      if (raw === undefined) {
        const matchKey = Object.keys(fm).find((k) => k.toLowerCase() === low);
        if (matchKey) raw = fm[matchKey];
      }
      if (raw == null || raw === "") continue;
      const arr = Array.isArray(raw) ? raw : [raw];
      for (const v of arr) {
        const s = String(v ?? "").trim();
        if (s) counts.set(s, (counts.get(s) || 0) + 1);
      }
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map((x) => x[0]);
    cache.set(low, sorted);
    return sorted.slice(0, limit);
  }
  closePropChipPopover() {
    if (!this._chipPop) return;
    this._chipPop.cleanup();
    this._chipPop = null;
  }
  openPropChipPopover(anchorEl, propName, item, { onRemove, onEditRaw, sourcePath = "" } = {}) {
    if (this._chipPop?.anchor === anchorEl) { this.closePropChipPopover(); return; }
    this.closePropChipPopover();
    const pop = document.body.createDiv("ot-type-popover ot-chip-color-pop");
    let cur = this.propChipColor(propName, item, sourcePath) || "";
    let customTimer = null;
    let pendingCustom = null;
    const flushCustom = () => {
      if (customTimer) { window.clearTimeout(customTimer); customTimer = null; }
      if (pendingCustom) {
        const valToSave = pendingCustom;
        pendingCustom = null;
        this.setPropChipColor(propName, item, valToSave, null, sourcePath);
      }
    };
    const draw = () => {
      pop.empty();
      const head = pop.createDiv("ot-chip-pop-head");
      const preview = head.createSpan({ cls: "ot-prop-chip" + (cur ? " has-color" : ""), text: cleanLink(item) });
      if (cur) preview.style.setProperty("--ot-chip-color", cur);
      const palSel = head.createEl("select", { cls: "dropdown ot-chip-pop-pal" });
      const palId = fillPaletteSelect(this, palSel, this.settings.palette);
      palSel.onchange = async () => {
        if (palSel.value === ADD_PRESET_VALUE) {
          palSel.value = palId;
          this.closePropChipPopover();
          new PalettePresetsModal(this, {
            initialTab: "theme",
            onSelect: () => {
              if (anchorEl?.isConnected) this.openPropChipPopover(anchorEl, propName, item, { onRemove, onEditRaw, sourcePath });
            },
          }).open();
          return;
        }
        this.settings.palette = palSel.value;
        await this.saveData(this.settings);
        draw();
      };
      const swWrap = pop.createDiv("ot-chip-pop-swatches");
      const defSw = swWrap.createDiv("ot-chip-sw ot-chip-sw-default" + (!cur ? " is-selected" : ""));
      setIcon(defSw, "ban");
      defSw.setAttr("aria-label", "Default color");
      defSw.onmousedown = (e) => e.preventDefault();
      defSw.onclick = async (e) => {
        e.stopPropagation();
        pendingCustom = null;
        if (customTimer) { window.clearTimeout(customTimer); customTimer = null; }
        cur = "";
        await this.setPropChipColor(propName, item, null, null, sourcePath);
        this.closePropChipPopover();
      };
      for (const c of paletteColors(palId, this)) {
        const ppName = palId === "apple" ? this.ppSwatchName(c.name) : null;
        const ppCss = ppName && this.ppNamedToCss(ppName);
        const isSel = cur.toLowerCase() === c.hex.toLowerCase() || (ppCss && cur.toLowerCase() === ppCss.toLowerCase());
        const sw = swWrap.createDiv("ot-chip-sw" + (isSel ? " is-selected" : ""));
        sw.style.setProperty("--ot-sw-color", c.hex);
        sw.setAttr("aria-label", c.name);
        sw.onmousedown = (e) => e.preventDefault();
        sw.onclick = async (e) => {
          e.stopPropagation();
          pendingCustom = null;
          if (customTimer) { window.clearTimeout(customTimer); customTimer = null; }
          cur = ppCss || c.hex;
          await this.setPropChipColor(propName, item, c.hex, ppName, sourcePath);
          this.closePropChipPopover();
        };
      }
      const customRow = pop.createDiv("ot-chip-pop-custom");
      const lbl = customRow.createEl("label", { cls: "ot-chip-pop-custom-lbl" });
      lbl.createSpan({ text: "Custom" });
      const inp = lbl.createEl("input", { type: "color", value: /^#[0-9a-f]{6}$/i.test(cur) ? cur : "#007AFF" });
      const hexOut = customRow.createSpan({ cls: "ot-chip-pop-hex", text: /^#/.test(cur) ? cur : (cur ? "Theme" : "Default") });
      inp.oninput = () => {
        cur = inp.value;
        pendingCustom = cur;
        hexOut.setText(cur);
        preview.addClass("has-color");
        preview.style.setProperty("--ot-chip-color", cur);
        if (anchorEl?.isConnected && anchorEl.classList?.contains("ot-prop-chip")) {
          anchorEl.addClass("has-color");
          anchorEl.style.setProperty("--ot-chip-color", cur);
        }
        if (customTimer) window.clearTimeout(customTimer);
        customTimer = window.setTimeout(flushCustom, 180);
      };
      inp.onchange = () => {
        cur = inp.value;
        pendingCustom = cur;
        flushCustom();
      };
      if (onEditRaw || onRemove) {
        const acts = pop.createDiv("ot-chip-pop-acts");
        if (onEditRaw) {
          const eb = acts.createDiv("ot-chip-pop-act");
          setIcon(eb.createSpan(), "pencil");
          eb.createSpan({ text: "Edit as text" });
          eb.onmousedown = (e) => e.preventDefault();
          eb.onclick = () => { this.closePropChipPopover(); onEditRaw(); };
        }
        if (onRemove) {
          const rb = acts.createDiv("ot-chip-pop-act is-danger");
          setIcon(rb.createSpan(), "trash-2");
          rb.createSpan({ text: "Remove" });
          rb.onmousedown = (e) => e.preventDefault();
          rb.onclick = () => { this.closePropChipPopover(); onRemove(); };
        }
      }
    };
    draw();

    const r = anchorEl.getBoundingClientRect();
    const pw = 244;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - pw - 8));
    pop.style.left = `${left}px`;
    pop.style.top = `${r.bottom + 6}px`;
    window.requestAnimationFrame(() => {
      if (!pop.isConnected) return;
      const pr = pop.getBoundingClientRect();
      if (pr.bottom > window.innerHeight - 8) pop.style.top = `${Math.max(8, r.top - pr.height - 6)}px`;
    });

    const onDown = (e) => {
      if (pop.contains(e.target) || anchorEl.contains(e.target)) return;
      this.closePropChipPopover();
    };
    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); this.closePropChipPopover(); } };
    const leafRef = this.closeOnPaneChange(anchorEl, () => this.closePropChipPopover());
    window.setTimeout(() => {
      document.addEventListener("mousedown", onDown, true);
      document.addEventListener("keydown", onKey, true);
    }, 0);
    this._chipPop = {
      anchor: anchorEl,
      cleanup: () => {
        flushCustom();
        pop.remove();
        document.removeEventListener("mousedown", onDown, true);
        document.removeEventListener("keydown", onKey, true);
        this.app.workspace.offref(leafRef);
      },
    };
  }

  /** one property row; click the value to edit it (links still open), checkboxes toggle right away */
  propRow(box, file, name, value, { expanded, redraw, view, names = [name], index = 0 }) {
    const type = this.resolvedPropType(name);
    const isList = type === "multitext" || type === "tags" || type === "aliases" || Array.isArray(value);
    const row = box.createDiv("ot-propbox-row");
    const nameEl = row.createDiv({ cls: "ot-propbox-name", text: name });
    nameEl.setAttr("aria-label", `${type} · drag to reorder, right-click for options`);
    const val = row.createDiv("ot-propbox-value");
    // right-click: rename, type, visibility, move, remove
    const menu = (evt) => {
      if (evt.target.closest?.(".ot-prop-chip")) return;
      evt.preventDefault();
      this.propMenu(evt, file, name, type, names, index);
    };
    nameEl.oncontextmenu = menu;
    val.addEventListener("contextmenu", menu);
    // drag a property's name onto another row to move it there
    nameEl.draggable = !Platform.isMobile;
    nameEl.ondragstart = (e) => { e.dataTransfer.setData("text/ot-prop", name); e.dataTransfer.effectAllowed = "move"; box.addClass("is-dragging"); };
    nameEl.ondragend = () => { box.removeClass("is-dragging"); box.querySelectorAll(".is-drop-target").forEach((x) => x.removeClass("is-drop-target")); };
    for (const cell of [nameEl, val]) {
      cell.addEventListener("dragover", (e) => {
        if (!e.dataTransfer.types.includes("text/ot-prop")) return;
        e.preventDefault();
        box.querySelectorAll(".is-drop-target").forEach((x) => x.removeClass("is-drop-target"));
        nameEl.addClass("is-drop-target"); val.addClass("is-drop-target");
      });
      cell.addEventListener("drop", (e) => {
        const from = e.dataTransfer.getData("text/ot-prop");
        if (!from || from === name) return;
        e.preventDefault();
        const order = names.filter((n) => n !== from);
        order.splice(order.indexOf(name), 0, from);
        this.reorderProps(file, order);
      });
    }
    const save = async (raw) => {
      await this.app.fileManager.processFrontMatter(file, (f) => {
        const v = this.coerceProp(type, raw);
        f[name] = v === "" || (Array.isArray(v) && !v.length) ? null : v;
      });
    };
    const saveList = async (arr) => {
      const cleaned = arr.map((x) => String(x ?? "").trim()).filter(Boolean);
      await this.app.fileManager.processFrontMatter(file, (f) => {
        f[name] = cleaned.length ? cleaned : null;
      });
    };
    const isEmpty = value == null || value === "" || (Array.isArray(value) && !value.length);
    if (type === "checkbox") {
      const cb = val.createEl("input", { type: "checkbox" });
      cb.checked = value === true || value === "true";
      cb.onchange = () => save(cb.checked ? "true" : "false");
    } else if (isList) {
      let curItems = Array.isArray(value)
        ? value.map((x) => String(x ?? "").trim()).filter(Boolean)
        : (value == null || value === "" ? [] : [String(value).trim()]);
      const getMode = () => this.propListMode(name, type);
      const editRaw = () => {
        val.empty();
        val.removeClass("is-empty");
        const inp = val.createEl("textarea", { cls: "ot-propbox-input ot-propbox-textarea", attr: { rows: "2", placeholder: "item, item…" } });
        const start = curItems.join(", ");
        inp.value = start;
        const grow = () => { inp.style.height = "auto"; inp.style.height = Math.min(inp.scrollHeight + 2, 8 * 21 + 12) + "px"; };
        inp.addEventListener("input", grow);
        let done = false;
        const finish = async (keep) => {
          if (done) return;
          done = true;
          if (keep && inp.value !== start) await saveList(inp.value.split(",").map((s) => s.trim()).filter(Boolean));
          else showChips();
        };
        inp.onkeydown = (e) => {
          if (e.key === "Enter" && !e.isComposing && !e.shiftKey) { e.preventDefault(); finish(true); }
          if (e.key === "Escape") { e.preventDefault(); finish(false); }
        };
        inp.onblur = () => finish(true);
        window.setTimeout(() => { inp.focus({ preventScroll: true }); grow(); inp.setSelectionRange(inp.value.length, inp.value.length); }, 0);
      };
      const showChips = (autoFocusAdd = false) => {
        const isMulti = getMode() === "multi";
        val.empty();
        val.toggleClass("is-empty", !curItems.length && !autoFocusAdd);
        const chipsEl = val.createDiv("ot-prop-chips");
        curItems.forEach((item, idx) => {
          const col = this.propChipColor(name, item, file.path);
          const chip = chipsEl.createSpan("ot-prop-chip" + (col ? " has-color" : ""));
          if (col) chip.style.setProperty("--ot-chip-color", col);
          const wlMatch = /^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/.exec(item);
          if (wlMatch) {
            const target = wlMatch[1], labelText = wlMatch[2] || target.split("/").pop();
            if (this.settings.linkIcons) {
              const li = this.linkIconFor(target, file.path);
              const ic = li && this.renderLinkIconSpan(li);
              if (ic) chip.appendChild(ic);
            }
            const a = chip.createEl("a", { cls: "internal-link ot-prop-chip-link", text: labelText, attr: { "data-href": target } });
            a.onclick = (e) => {
              e.preventDefault(); e.stopPropagation();
              this.app.workspace.openLinkText(target, file.path, Keymap.isModEvent(e));
            };
          } else {
            const txt = type === "tags" && !item.startsWith("#") ? "#" + item : item;
            const span = chip.createSpan({ cls: "ot-prop-chip-text" + (type === "tags" ? " ot-prop-chip-link" : ""), text: txt });
            if (type === "tags") {
              span.onclick = (e) => {
                e.preventDefault(); e.stopPropagation();
                this.openTagView(item, Keymap.isModEvent(e));
              };
            }
          }
          const removeThis = async () => {
            const next = curItems.filter((_, j) => j !== idx);
            curItems = next;
            await saveList(next);
          };
          const openColor = (e) => {
            e.preventDefault(); e.stopPropagation();
            this.openPropChipPopover(chip, name, item, { onRemove: removeThis, onEditRaw: editRaw, sourcePath: file.path });
          };
          chip.setAttr("aria-label", isMulti ? "Click to select · Right-click for color" : "Click to replace · Right-click for color");
          chip.oncontextmenu = openColor;
          const x = chip.createSpan("ot-prop-chip-x");
          setIcon(x, "x");
          x.setAttr("aria-label", `Remove “${cleanLink(item)}”`);
          x.onclick = (e) => { e.stopPropagation(); removeThis(); };
        });

        const openAddInput = () => {
          if (chipsEl.querySelector(".ot-prop-chip-input")) return;
          addBtn?.remove();
          val.removeClass("is-empty");
          const inpWrap = chipsEl.createSpan("ot-prop-chip-inpwrap");
          const inp = inpWrap.createEl("input", {
            cls: "ot-prop-chip-input",
            type: "text",
            attr: { placeholder: getMode() === "multi" ? "Search or create…" : "Replace or create…" },
          });
          let sugPop = null;
          let keepOpen = false;
          const closeSug = () => { sugPop?.remove(); sugPop = null; };
          const allVals = this.existingPropValues(name, 40);
          const pickItem = async (mv) => {
            if (getMode() === "multi") {
              const idx = curItems.findIndex((x) => x.toLowerCase() === mv.toLowerCase());
              if (idx >= 0) curItems = curItems.filter((_, j) => j !== idx);
              else curItems = [...curItems, mv];
              keepOpen = true;
              await saveList(curItems);
              if (!inp.isConnected) return;
              inp.value = "";
              renderSug();
              inp.focus({ preventScroll: true });
              keepOpen = false;
            } else {
              // Single-select list: replace current value immediately
              const sameSingle = curItems.length === 1 && curItems[0].toLowerCase() === mv.toLowerCase();
              curItems = sameSingle ? [] : [mv];
              closeSug();
              await saveList(curItems);
            }
          };
          const addValue = async (raw) => {
            const parts = String(raw || "").split(",").map((s) => s.trim()).filter(Boolean);
            if (!parts.length) return;
            if (getMode() === "single") {
              curItems = [parts[0]];
              closeSug();
              await saveList(curItems);
              return;
            }
            const existingLow = new Set(curItems.map((x) => x.toLowerCase()));
            const added = parts.filter((s) => !existingLow.has(s.toLowerCase()));
            if (!added.length) { inp.value = ""; return; }
            curItems = [...curItems, ...added];
            closeSug();
            await saveList(curItems);
          };
          const renderSug = () => {
            closeSug();
            const multiNow = getMode() === "multi";
            const q = inp.value.trim();
            const ql = q.toLowerCase();
            const curSet = new Set(curItems.map((x) => x.toLowerCase()));
            const combined = [...new Set([...curItems, ...allVals])];
            const matches = combined.filter((v) => !ql || v.toLowerCase().includes(ql)).slice(0, 16);
            const exact = q && combined.some((v) => v.toLowerCase() === ql);
            if (!matches.length && !q) return;
            sugPop = document.body.createDiv("ot-type-popover ot-chip-sug-pop" + (multiNow ? " is-multi" : " is-single"));
            const headRow = sugPop.createDiv("ot-chip-sug-head");
            headRow.createSpan({ cls: "ot-type-pop-head", text: multiNow ? "Multi-select" : "Select one" });
            if (type !== "tags" && type !== "aliases") {
              const modePill = headRow.createSpan({
                cls: "ot-chip-mode-pill",
                text: multiNow ? "Switch to List" : "Switch to Multi",
              });
              modePill.setAttr("aria-label", multiNow ? "Switch property to single-select List (replaces on click)" : "Switch property to Multi-select (checkboxes)");
              modePill.onmousedown = async (e) => {
                e.preventDefault();
                e.stopPropagation();
                keepOpen = true;
                const nextMode = multiNow ? "single" : "multi";
                this.settings.propListMode ||= {};
                if (nextMode === "single") this.settings.propListMode[name.trim().toLowerCase()] = "single";
                else delete this.settings.propListMode[name.trim().toLowerCase()];
                await this.saveData(this.settings);
                inp.placeholder = nextMode === "multi" ? "Search or create…" : "Replace or create…";
                renderSug();
                inp.focus({ preventScroll: true });
                keepOpen = false;
              };
            }
            for (const mv of matches) {
              const selected = curSet.has(mv.toLowerCase());
              const row2 = sugPop.createDiv("ot-chip-sug-row" + (selected ? " is-selected" : ""));
              if (multiNow) {
                const cb = row2.createSpan("ot-chip-sug-cb" + (selected ? " is-checked" : ""));
                if (selected) setIcon(cb, "check");
              }
              const c = this.propChipColor(name, mv, file.path);
              const pill = row2.createSpan({ cls: "ot-prop-chip" + (c ? " has-color" : ""), text: cleanLink(mv) });
              if (c) pill.style.setProperty("--ot-chip-color", c);
              if (!multiNow && selected) setIcon(row2.createSpan("ot-chip-sug-check"), "check");
              row2.onmousedown = (e) => {
                if (e.button === 2) return;
                e.preventDefault();
                pickItem(mv);
              };
              row2.oncontextmenu = (e) => {
                e.preventDefault(); e.stopPropagation();
                closeSug();
                this.openPropChipPopover(val, name, mv, { sourcePath: file.path });
              };
            }
            if (q && !exact) {
              const cr = sugPop.createDiv("ot-chip-sug-row ot-chip-sug-create");
              cr.createSpan({ cls: "ot-chip-sug-create-lbl", text: multiNow ? "Create" : "Set" });
              cr.createSpan({ cls: "ot-prop-chip", text: q });
              cr.onmousedown = (e) => { e.preventDefault(); addValue(q); };
            }
            const ir = inp.getBoundingClientRect();
            const pw = 248;
            sugPop.style.left = `${Math.max(8, Math.min(ir.left, window.innerWidth - pw - 8))}px`;
            sugPop.style.top = `${ir.bottom + 4}px`;
            window.requestAnimationFrame(() => {
              if (!sugPop?.isConnected) return;
              const pr = sugPop.getBoundingClientRect();
              if (pr.bottom > window.innerHeight - 8) sugPop.style.top = `${Math.max(8, ir.top - pr.height - 4)}px`;
            });
          };
          inp.oninput = renderSug;
          inp.onfocus = renderSug;
          inp.onkeydown = async (e) => {
            if (e.key === "Enter" && !e.isComposing) {
              e.preventDefault();
              if (inp.value.trim()) await addValue(inp.value);
              else { closeSug(); showChips(); }
            } else if (e.key === "Escape") {
              e.preventDefault(); closeSug(); showChips();
            } else if (e.key === "Backspace" && !inp.value && curItems.length) {
              e.preventDefault();
              curItems = curItems.slice(0, -1);
              closeSug();
              await saveList(curItems);
            }
          };
          inp.onblur = () => {
            window.setTimeout(async () => {
              if (keepOpen) return;
              closeSug();
              if (inp.value.trim()) await addValue(inp.value);
              else if (inpWrap.isConnected) showChips();
            }, 140);
          };
          window.setTimeout(() => inp.focus({ preventScroll: true }), 0);
        };

        const addBtn = chipsEl.createSpan("ot-prop-chip-add");
        setIcon(addBtn, isMulti || !curItems.length ? "plus" : "chevrons-up-down");
        addBtn.setAttr("aria-label", isMulti ? `Select options for ${name}` : `Replace ${name}`);
        addBtn.onclick = (e) => { e.stopPropagation(); openAddInput(); };
        if (autoFocusAdd) openAddInput();
      };
      showChips();
      val.addClass("is-editable", "is-list-val");
      val.onclick = (e) => {
        if (e.target.closest("a.ot-prop-chip-link, .ot-prop-chip-link, .ot-prop-chip-x, .ot-prop-chip-add, input, textarea")) return;
        val.querySelector(".ot-prop-chip-add")?.click();
      };
      if (this._focusProp?.path === file.path && this._focusProp?.name === name) { this._focusProp = null; showChips(true); }
    } else {
      const show = () => {
        val.empty();
        val.toggleClass("is-empty", isEmpty);
        if (isEmpty) { val.setText("Empty"); return; }
        const md = Array.isArray(value) ? value.map((x) => String(x ?? "")).join(", ") : value && typeof value === "object" ? JSON.stringify(value) : String(value);
        // every line break in the value shows as one (Markdown would join single lines)
        const shown = md.replace(/\r\n?/g, "\n").replace(/([^\n])\n(?!\n)/g, "$1  \n");
        try { MarkdownRenderer.render(this.app, shown, val, file.path, view || this); } catch (e) { val.setText(md); }
      };
      const edit = () => {
        val.empty();
        val.removeClass("is-empty");
        const inputType = { number: "number", date: "date", datetime: "datetime-local" }[type];
        // text and lists get a box that grows with the content (2–8 lines), the rest a one-line input
        const inp = inputType ? val.createEl("input", { cls: "ot-propbox-input", type: inputType })
          : val.createEl("textarea", { cls: "ot-propbox-input ot-propbox-textarea", attr: { rows: "2" } });
        const grow = () => { if (inp.tagName !== "TEXTAREA") return; inp.style.height = "auto"; inp.style.height = Math.min(inp.scrollHeight + 2, 8 * 21 + 12) + "px"; };
        inp.addEventListener("input", grow);
        let start = Array.isArray(value) ? value.join(", ") : value == null ? "" : String(value);
        if (type === "date") start = start.slice(0, 10);
        if (type === "datetime") start = start.slice(0, 16);
        inp.value = start;
        if (type === "multitext" || type === "tags" || type === "aliases") inp.placeholder = "item, item…";
        let done = false;
        const finish = async (keep) => {
          if (done) return;
          done = true;
          if (keep && inp.value !== start) await save(inp.value);
          else show();
        };
        inp.onkeydown = (e) => {
          if (e.key === "Enter" && !e.isComposing && !e.shiftKey) { e.preventDefault(); finish(true); } // Shift+Enter: new line
          if (e.key === "Escape") { e.preventDefault(); finish(false); }
        };
        inp.onblur = () => finish(true);
        window.setTimeout(() => { inp.focus({ preventScroll: true }); grow(); if (inp.setSelectionRange && inp.tagName === "TEXTAREA") inp.setSelectionRange(inp.value.length, inp.value.length); }, 0);
      };
      show();
      val.addClass("is-editable");
      val.onclick = (e) => {
        const a = e.target.closest("a");
        if (a) {
          // links inside a value open instead of editing it
          if (a.hasClass("internal-link")) { e.preventDefault(); this.app.workspace.openLinkText(a.getAttr("data-href") || a.getText(), file.path, Keymap.isModEvent(e)); }
          return;
        }
        if (!val.querySelector("input, textarea")) edit();
      };
      if (this._focusProp?.path === file.path && this._focusProp?.name === name) { this._focusProp = null; edit(); }
    }
    if (expanded) {
      const x = row.createDiv("clickable-icon ot-propbox-del");
      setIcon(x, "x");
      x.setAttr("aria-label", `Remove “${name}”`);
      x.onclick = () => this.app.fileManager.processFrontMatter(file, (f) => { delete f[name]; });
    }
  }

  /** right-click on a property under the title */
  propMenu(evt, file, name, type, names, index) {
    const m = new Menu();
    m.addItem((i) => i.setTitle("Rename…").setIcon("pencil").onClick(() =>
      new TextPromptModal(this, `Rename “${name}”`, name, (next) => this.renameProp(file, name, next)).open()));
    m.addItem((i) => {
      i.setTitle("Type").setIcon("shapes");
      const sub = i.setSubmenu?.();
      const curMode = this.propListMode(name, type);
      const TYPES = [
        ["text", null, "Text", "type"],
        ["multitext", "single", "List (single select)", "list"],
        ["multitext", "multi", "Multi-select", "list-checks"],
        ["number", null, "Number", "hash"],
        ["checkbox", null, "Checkbox", "check-square"],
        ["date", null, "Date", "calendar"],
        ["datetime", null, "Date & time", "clock"],
      ];
      for (const [v, lm, t, ic] of TYPES) {
        const checked = v === "multitext"
          ? (type === "multitext" || type === "tags" || type === "aliases") && curMode === lm
          : type === v;
        (sub || m).addItem((s2) => s2.setTitle(sub ? t : `Type: ${t}`).setIcon(ic).setChecked(checked).onClick(async () => {
          this.setPropType(name, v);
          if (lm) await this.setPropListMode(name, lm);
          else { this.bumpDeco(); this.decorateAll(); }
          new Notice(`“${name}” is now ${t.toLowerCase()} — property types apply to the whole vault.`);
        }));
      }
    });
    const tk = this.typeOfFile(file);
    if (tk) m.addItem((i) => {
      i.setTitle("Visibility").setIcon("eye");
      const sub = i.setSubmenu?.();
      const cur = this.settings.types[tk]?.propDisplay?.[name] || "hide";
      for (const [v, t] of [["show", "Show under the title"], ["filled", "Show when filled"], ["hide", "Hide (only in the full list)"]])
        (sub || m).addItem((s2) => s2.setTitle(t).setChecked(cur === v).onClick(async () => {
          const c = this.conf(tk);
          c.propDisplay ||= {};
          if (v === "hide") delete c.propDisplay[name]; else c.propDisplay[name] = v;
          await this.saveSettings(false);
          this.decorateAll();
        }));
    });
    m.addSeparator();
    const move = (d) => { const order = [...names]; const [x] = order.splice(index, 1); order.splice(index + d, 0, x); this.reorderProps(file, order); };
    if (index > 0) m.addItem((i) => i.setTitle("Move up").setIcon("arrow-up").onClick(() => move(-1)));
    if (index < names.length - 1) m.addItem((i) => i.setTitle("Move down").setIcon("arrow-down").onClick(() => move(1)));
    m.addSeparator();
    m.addItem((i) => { i.setTitle("Remove from this note").setIcon("trash-2").onClick(() => this.app.fileManager.processFrontMatter(file, (f) => { delete f[name]; })); i.setWarning?.(true); });
    m.showAtMouseEvent(evt);
  }
  /** put a note's properties (and its type's shown-under-the-title list) in this order */
  async reorderProps(file, order) {
    await this.app.fileManager.processFrontMatter(file, (f) => {
      const keys = Object.keys(f);
      const sorted = [...order.filter((k) => keys.includes(k)), ...keys.filter((k) => !order.includes(k))];
      const copy = { ...f };
      for (const k of keys) delete f[k];
      for (const k of sorted) f[k] = copy[k];
    });
    const tk = this.typeOfFile(file);
    const pd = tk && this.settings.types[tk]?.propDisplay;
    if (pd) {
      const keys = Object.keys(pd);
      const next = {};
      for (const k of [...order.filter((k) => keys.includes(k)), ...keys.filter((k) => !order.includes(k))]) next[k] = pd[k];
      this.settings.types[tk].propDisplay = next;
      await this.saveSettings(false);
    }
    this.decorateAll();
  }
  /** rename a property in this note, keeping its place; the type's settings follow */
  async renameProp(file, from, to) {
    to = String(to || "").trim();
    if (!to || to === from) return;
    await this.app.fileManager.processFrontMatter(file, (f) => {
      if (to in f) { new Notice(`“${to}” already exists in this note.`); return; }
      const keys = Object.keys(f), copy = { ...f };
      for (const k of keys) delete f[k];
      for (const k of keys) f[k === from ? to : k] = copy[k];
    });
    const tk = this.typeOfFile(file);
    const pd = tk && this.settings.types[tk]?.propDisplay;
    if (pd && from in pd && !(to in pd)) {
      const next = {};
      for (const [k, v] of Object.entries(pd)) next[k === from ? to : k] = v;
      this.settings.types[tk].propDisplay = next;
      await this.saveSettings(false);
    }
    this.decorateAll();
  }

  /** notes this one links to (resolved, markdown only) */
  outlinksOf(file) {
    const out = [];
    for (const path of Object.keys(this.app.metadataCache.resolvedLinks[file.path] || {})) {
      if (path === file.path) continue;
      const f = this.app.vault.getAbstractFileByPath(path);
      if (f && f.extension === "md") out.push(f);
    }
    return out;
  }
  /** related notes grouped by type; dir "in" = notes linking here, "out" = notes this one links to */
  relatedGroups(file, dir = "in") {
    const groups = new Map();
    for (const src of dir === "out" ? this.outlinksOf(file) : this.backlinksOf(file)) {
      if (this.isFolderNote?.(src) && dir === "out") continue;
      let key = this.typeOfFile(src);
      if (key && this.settings.types[key]?.hidden) continue;
      if (!key) key = "_other";
      if (!groups.has(key)) groups.set(key, { key, files: [], backKey: null });
      const g = groups.get(key);
      g.files.push(src);
      if (!g.backKey) {
        const fl = this.app.metadataCache.getFileCache(src)?.frontmatterLinks || [];
        const hit = fl.find((l) => this.app.metadataCache.getFirstLinkpathDest(l.link, src.path) === file);
        if (hit) g.backKey = hit.key.replace(/\.\d+$/, "");
      }
    }
    return [...groups.values()].sort((a, b) => (a.key === "_other") - (b.key === "_other") || b.files.length - a.files.length);
  }

  subtitleFor(file, skipKey) {
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter || {};
    const parts = [];
    for (const [k, v] of Object.entries(fm)) {
      if (k === this.prop || k === skipKey || HIDDEN_SUBTITLE_KEYS.includes(k.toLowerCase())) continue;
      if (typeof v !== "string" && typeof v !== "number") continue;
      const s = String(v).trim();
      if (!s || s.length > 28 || /^\[\[|^https?:/.test(s)) continue;
      parts.push(s);
      if (parts.length === 2) break;
    }
    return parts.join(" · ");
  }

  renderRelated(sec, file, both, view) {
    const state = (view._otRelated ||= { dir: null, tab: null, sort: "modified" });
    if (!state.dir || !both[state.dir]?.length) state.dir = both.in.length ? "in" : "out";
    const label = (k) => (k === "_other" ? "Other notes" : this.labelFor(k));
    const storeKey = "rel:" + file.path;

    const head = sec.createDiv("ot-rel-head");
    head.createDiv({ cls: "ot-rel-title", text: "Links" });
    const seg = head.createDiv("ot-rel-dirs");
    const bar = sec.createDiv("ot-rel-tabs");
    const contentWrap = sec.createDiv("ot-rel-content");

    const draw = () => {
      seg.empty(); bar.empty(); contentWrap.empty();
      for (const [d, text, icon] of [["in", "Back links", "arrow-down-left"], ["out", "Outgoing links", "arrow-up-right"]]) {
        const n = both[d].reduce((acc, g) => acc + g.files.length, 0);
        const b = seg.createDiv("ot-rel-dir" + (state.dir === d ? " is-active" : "") + (n ? "" : " is-empty"));
        setIcon(b.createSpan("ot-rel-dir-icon"), icon);
        b.createSpan({ text });
        b.createSpan({ cls: "ot-rel-tab-count", text: String(n) });
        b.setAttr("aria-label", d === "in" ? "Notes linking to this note" : "Notes this note links to");
        if (n) b.onclick = () => { state.dir = d; state.tab = null; draw(); };
      }

      const groups = both[state.dir] || [];
      const allDirFiles = [];
      const seenPaths = new Set();
      for (const g of groups) {
        for (const f of g.files) {
          if (!seenPaths.has(f.path)) { seenPaths.add(f.path); allDirFiles.push(f); }
        }
      }

      const tabs = groups.length > 1
        ? [{ key: "_all", label: "All", files: allDirFiles, backKey: null }, ...groups.map((g) => ({ ...g, label: label(g.key) }))]
        : groups.map((g) => ({ ...g, label: label(g.key) }));
      if (!tabs.some((t) => t.key === state.tab)) state.tab = tabs[0]?.key || "_all";

      for (const t of tabs) {
        const tb = bar.createDiv("ot-rel-tab" + (t.key === state.tab ? " is-active" : ""));
        tb.createSpan({ cls: "ot-rel-tab-label", text: t.label });
        tb.createSpan({ cls: "ot-rel-tab-count", text: String(t.files.length) });
        tb.onclick = () => { state.tab = t.key; draw(); };
      }
      bar.createDiv("ot-spacer");

      const activeTab = tabs.find((x) => x.key === state.tab) || tabs[0];
      const viewMode = this.settings.folderBoxViewMap?.[storeKey] || "gallery";
      const previewMode = this.settings.folderBoxPreviewMap?.[storeKey] || "banner";
      const boardGroup = this.settings.folderBoxBoardGroup?.[storeKey] || "folder";
      const showContents = previewMode === "contents";

      // View switcher: List / Gallery / Board (matching notes · folders)
      const vSeg = bar.createDiv("ot-fb-views");
      for (const [vid, vic, vtip] of [["list", "list", "List view (toggle)"], ["gallery", "layout-grid", "Gallery view"], ["board", "columns-3", "Board view"]]) {
        const vb = vSeg.createDiv("ot-fb-view-btn" + (viewMode === vid ? " is-active" : ""));
        setIcon(vb, vic);
        vb.setAttr("aria-label", vtip);
        vb.onclick = () => {
          this.settings.folderBoxViewMap ||= {};
          if (vid === "gallery") delete this.settings.folderBoxViewMap[storeKey];
          else this.settings.folderBoxViewMap[storeKey] = vid;
          this.saveSettingsDeferred();
          draw();
        };
      }
      if (viewMode === "gallery") {
        const pSeg = bar.createDiv("ot-fb-views ot-fb-previews");
        for (const [pid, pic, ptip] of [["banner", "image", "Preview: Banner"], ["contents", "file-text", "Preview: Contents"]]) {
          const pb = pSeg.createDiv("ot-fb-view-btn" + (previewMode === pid ? " is-active" : ""));
          setIcon(pb, pic);
          pb.setAttr("aria-label", ptip);
          pb.onclick = () => {
            this.settings.folderBoxPreviewMap ||= {};
            if (pid === "banner") delete this.settings.folderBoxPreviewMap[storeKey];
            else this.settings.folderBoxPreviewMap[storeKey] = pid;
            this.saveSettingsDeferred();
            draw();
          };
        }
      }
      if (viewMode === "board") {
        const gLabel = boardGroup === "folder" ? "Folder" : boardGroup === "type" ? "Object type" : boardGroup.slice(5);
        const gBtn = bar.createDiv("ot-fb-group-btn");
        setIcon(gBtn.createSpan("ot-fb-group-ic"), "layers");
        gBtn.createSpan({ text: gLabel });
        setIcon(gBtn.createSpan("ot-fb-group-caret"), "chevron-down");
        gBtn.setAttr("aria-label", "Group board columns by");
        gBtn.onclick = (evt) => {
          const m = new Menu();
          const setGrp = (val) => {
            this.settings.folderBoxBoardGroup ||= {};
            if (val === "folder") delete this.settings.folderBoxBoardGroup[storeKey];
            else this.settings.folderBoxBoardGroup[storeKey] = val;
            this.saveSettingsDeferred();
            draw();
          };
          m.addItem((i) => i.setTitle("Folder").setIcon("folder").setChecked(boardGroup === "folder").onClick(() => setGrp("folder")));
          m.addItem((i) => i.setTitle("Object type").setIcon("shapes").setChecked(boardGroup === "type").onClick(() => setGrp("type")));
          const skip = new Set(["position", "cssclasses", "cssclass", "aliases", "alias", "tags", "tag", "cover", "banner", "image", "thumbnail", "icon", "object-type", this.prop.toLowerCase()]);
          const propCounts = new Map();
          for (const sf of allDirFiles) {
            const fm = this.app.metadataCache.getFileCache(sf)?.frontmatter;
            if (!fm) continue;
            for (const [pk, pv] of Object.entries(fm)) {
              if (skip.has(pk.toLowerCase()) || pv == null || pv === "") continue;
              propCounts.set(pk, (propCounts.get(pk) || 0) + 1);
            }
          }
          const props = [...propCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map((x) => x[0]).slice(0, 12);
          if (props.length) m.addSeparator();
          for (const pk of props) {
            m.addItem((i) => i.setTitle(pk).setIcon("tag").setChecked(boardGroup === "prop:" + pk).onClick(() => setGrp("prop:" + pk)));
          }
          m.showAtMouseEvent(evt);
        };
      }

      const sort = bar.createDiv("clickable-icon ot-rel-btn");
      setIcon(sort, "arrow-up-down");
      sort.setAttr("aria-label", state.sort === "name" ? "Sorted by name" : "Sorted by modified");
      sort.onclick = () => { state.sort = state.sort === "name" ? "modified" : "name"; draw(); };

      const sortFiles = (list) => [...list].sort(state.sort === "name"
        ? (a, b) => a.basename.localeCompare(b.basename, undefined, { numeric: true })
        : (a, b) => (b.stat?.mtime || 0) - (a.stat?.mtime || 0));

      const visibleFiles = sortFiles(activeTab?.files || []);
      const renderCard = (container, f, opts = {}) => {
        const tk = this.typeOfFile(f);
        const card = container.createDiv("ot-card ot-file-card" + (opts.compact ? " ot-board-card" : ""));
        const sub = this.subtitleFor(f, activeTab?.backKey) || (f.parent && f.parent.path !== "/" ? f.parent.path : "");
        if (opts.compact) {
          const head2 = card.createDiv("ot-bcard-head");
          const ic = head2.createSpan("ot-bcard-icon");
          const li = this.linkIconFor(f.path, "");
          if (li) this.paintResolvedIcon(ic, li, "file-text", tk ? this.colorFor(tk) : "#8E8E93");
          else setIcon(ic, "file-text");
          head2.createSpan({ cls: "ot-bcard-title", text: f.basename });
          if (sub) card.createDiv({ cls: "ot-bcard-sub", text: sub });
        } else {
          const cover = card.createDiv("ot-card-cover" + (showContents ? " is-contents" : ""));
          if (showContents) {
            const ex = cover.createDiv("ot-card-excerpt");
            this.observeExcerpt(ex, f, (el2) => el2.createDiv({ cls: "ot-card-excerpt-empty", text: "Empty note" }));
          } else {
            const src = this.thumbnailFor(f);
            if (src) cover.createEl("img", { attr: { src: this.themedSrc(src), "data-ot-src": src, loading: "lazy", decoding: "async" } });
            else {
              const li = this.linkIconFor(f.path, "");
              this.paintResolvedIcon(cover.createDiv("ot-card-placeholder"), li, tk ? this.iconFor(tk) : "file-text", tk ? this.colorFor(tk) : "#8E8E93");
            }
          }
          const txt = card.createDiv("ot-card-text");
          txt.createDiv({ cls: "ot-card-title", text: f.basename });
          if (sub) txt.createDiv({ cls: "ot-card-sub", text: sub });
        }
        card.onclick = (evt) => this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(f);
        card.onmouseover = (evt) => this.app.workspace.trigger("hover-link", {
          event: evt, source: "preview", hoverParent: view, targetEl: card, linktext: f.path,
        });
        if (opts.draggable && !Platform.isMobile) {
          card.draggable = true;
          card.ondragstart = (e) => { e.dataTransfer.setData("text/ot-fb-card", f.path); e.dataTransfer.effectAllowed = "move"; card.addClass("is-dragging"); };
          card.ondragend = () => card.removeClass("is-dragging");
        }
        return card;
      };

      if (!visibleFiles.length) {
        contentWrap.createDiv({ cls: "ot-fb-empty", text: state.dir === "in" ? "No back links." : "No outgoing links." });
      } else if (viewMode === "list") {
        const listEl = contentWrap.createDiv("ot-fb-list");
        const byFolder = new Map();
        for (const f of visibleFiles) {
          const fp = f.parent?.path || "/";
          if (!byFolder.has(fp)) byFolder.set(fp, []);
          byFolder.get(fp).push(f);
        }
        const folders = [...byFolder.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
        const fbExp = (this.settings.folderBoxExpanded ||= {});
        const drawFileRow = (f, depth) => {
          const tk = this.typeOfFile(f);
          const row = listEl.createDiv("ot-fb-row ot-fb-file-row");
          row.style.paddingLeft = `${6 + depth * 18}px`;
          row.createSpan("ot-fb-chev-gap");
          const ic = row.createSpan("ot-fb-icon");
          const li = this.linkIconFor(f.path, "");
          if (li) this.paintResolvedIcon(ic, li, "file-text", tk ? this.colorFor(tk) : "#8E8E93");
          else setIcon(ic, "file-text");
          row.createSpan({ cls: "ot-fb-name", text: f.basename });
          const sub = this.subtitleFor(f, activeTab?.backKey);
          if (sub) row.createSpan({ cls: "ot-fb-sub", text: sub });
          const kb = row.createSpan("ot-fb-kind ot-card-kind-file");
          setIcon(kb.createSpan("ot-card-kind-icon"), "file-text");
          kb.createSpan({ text: "Note" });
          row.onclick = (evt) => this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(f);
          row.onmouseover = (evt) => this.app.workspace.trigger("hover-link", {
            event: evt, source: "preview", hoverParent: view, targetEl: row, linktext: f.path,
          });
        };
        if (folders.length === 1) {
          for (const f of folders[0][1]) drawFileRow(f, 0);
        } else {
          for (const [fp, flist] of folders) {
            const expKey = `${storeKey}::${state.dir}::${fp}`;
            const isOpen = fbExp[expKey] !== false;
            const row = listEl.createDiv("ot-fb-row ot-fb-folder-row" + (isOpen ? " is-open" : ""));
            const toggle = (evt) => {
              evt?.stopPropagation();
              fbExp[expKey] = !isOpen;
              this.saveSettingsDeferred();
              draw();
            };
            const chev = row.createSpan("ot-fb-chev" + (isOpen ? " is-open" : ""));
            setIcon(chev, "chevron-right");
            chev.onclick = toggle;
            const ic = row.createSpan("ot-fb-icon");
            const info = fp !== "/" ? this.nearestIconForFolder(fp, null) : null;
            if (info && this.crumbIconInfo(fp, null, null)) this.paintResolvedIcon(ic, info, "folder", "#8E8E93");
            else setIcon(ic, isOpen ? "folder-open" : "folder");
            row.createSpan({ cls: "ot-fb-name", text: fp === "/" ? "Vault root" : fp });
            row.createSpan({ cls: "ot-fb-sub", text: `${flist.length} ${flist.length === 1 ? "note" : "notes"}` });
            const kb = row.createSpan("ot-fb-kind ot-card-kind-folder");
            setIcon(kb.createSpan("ot-card-kind-icon"), "folder");
            kb.createSpan({ text: "Folder" });
            row.onclick = toggle;
            if (isOpen) for (const f of flist) drawFileRow(f, 1);
          }
        }
      } else if (viewMode === "board") {
        const board = contentWrap.createDiv("ot-fb-board");
        const wireDrop = (col, onDropPath) => {
          col.ondragover = (e) => {
            if (!e.dataTransfer?.types?.includes("text/ot-fb-card")) return;
            e.preventDefault(); e.dataTransfer.dropEffect = "move"; col.addClass("is-drop-target");
          };
          col.ondragleave = (e) => { if (!col.contains(e.relatedTarget)) col.removeClass("is-drop-target"); };
          col.ondrop = async (e) => {
            col.removeClass("is-drop-target");
            const fp = e.dataTransfer?.getData("text/ot-fb-card");
            if (!fp) return;
            e.preventDefault();
            await onDropPath(fp);
          };
        };
        const propName = boardGroup.startsWith("prop:") ? boardGroup.slice(5) : null;
        const noVal = propName ? `No ${propName}` : "Other";
        const propOf = (f) => {
          const raw = this.app.metadataCache.getFileCache(f)?.frontmatter?.[propName];
          if (raw == null || raw === "") return "";
          if (Array.isArray(raw)) return cleanLink(String(raw[0] ?? "").trim());
          return cleanLink(String(raw).trim());
        };
        const groupMap = new Map();
        for (const f of visibleFiles) {
          const gk = boardGroup === "folder" ? (f.parent?.path || "/")
            : boardGroup === "type" ? (this.typeOfFile(f) || "_other")
            : (propOf(f) || noVal);
          if (!groupMap.has(gk)) groupMap.set(gk, []);
          groupMap.get(gk).push(f);
        }
        const colKeys = [...groupMap.keys()].sort((a, b) => (a === noVal || a === "_other") - (b === noVal || b === "_other") || a.localeCompare(b, undefined, { numeric: true }));
        for (const ck of colKeys) {
          const flist = groupMap.get(ck);
          const col = board.createDiv("ot-fb-col");
          const head2 = col.createDiv("ot-fb-col-head");
          if (propName && ck !== noVal && this.propChipColor(propName, ck)) {
            const pill = head2.createSpan({ cls: "ot-prop-chip has-color ot-fb-col-pill", text: ck });
            pill.style.setProperty("--ot-chip-color", this.propChipColor(propName, ck));
          } else if (boardGroup === "type") {
            const hic = head2.createSpan("ot-fb-col-icon");
            if (ck === "_other") setIcon(hic, "file-text");
            else paintIcon(hic, this.iconFor(ck), this.colorFor(ck));
            head2.createSpan({ cls: "ot-fb-col-title", text: ck === "_other" ? "Other" : this.labelFor(ck) });
          } else if (boardGroup === "folder") {
            const hic = head2.createSpan("ot-fb-col-icon");
            const info = ck !== "/" ? this.nearestIconForFolder(ck, null) : null;
            if (info && this.crumbIconInfo(ck, null, null)) this.paintResolvedIcon(hic, info, "folder", "#8E8E93");
            else setIcon(hic, "folder");
            head2.createSpan({ cls: "ot-fb-col-title", text: ck === "/" ? "Vault root" : ck.split("/").pop() });
          } else {
            setIcon(head2.createSpan("ot-fb-col-icon"), ck === noVal ? "circle-dashed" : "tag");
            head2.createSpan({ cls: "ot-fb-col-title", text: ck });
          }
          head2.createSpan({ cls: "ot-fb-col-count", text: String(flist.length) });
          const cards = col.createDiv("ot-fb-col-cards");
          for (const f of flist) renderCard(cards, f, { compact: true, draggable: !!propName || boardGroup === "folder" });
          if (propName) {
            wireDrop(col, async (fp) => {
              const af = this.app.vault.getAbstractFileByPath(fp);
              if (!af || af.extension !== "md") return;
              await this.app.fileManager.processFrontMatter(af, (fm) => {
                if (ck === noVal) delete fm[propName];
                else fm[propName] = Array.isArray(fm[propName]) ? [ck] : ck;
              });
              window.setTimeout(() => draw(), 120);
            });
          } else if (boardGroup === "folder" && ck !== "/") {
            wireDrop(col, async (fp) => {
              const af = this.app.vault.getAbstractFileByPath(fp);
              if (!af || !af.extension) return;
              const dest = normalizePath(`${ck}/${af.name}`);
              if (dest === af.path || this.app.vault.getAbstractFileByPath(dest)) return;
              await this.app.fileManager.renameFile(af, dest);
              draw();
            });
          }
        }
      } else {
        const body = contentWrap.createDiv("ot-rel-grid");
        for (const f of visibleFiles) renderCard(body, f);
        if (state.dir === "in" && activeTab && activeTab.key !== "_all" && activeTab.key !== "_other") {
          const add = body.createDiv("ot-card ot-card-add");
          setIcon(add.createDiv("ot-card-add-icon"), "plus");
          add.createDiv({ text: `Add ${label(activeTab.key).toLowerCase()}` });
          add.onclick = () => this.createObject(activeTab.key, { [activeTab.backKey || "related"]: `[[${file.basename}]]` });
        }
      }
    };
    draw();
  }

  /* ───────── link type icons ───────── */
  /** resolve the most specific icon for a linked file: note's own icon → deepest folder along its path with an icon → its object type */
  linkIconFor(linktext, sourcePath) {
    const id = sourcePath + "\u0000" + linktext;
    const m = (this._linkInfo ||= new Map());
    if (m.has(id)) return m.get(id);
    const dest = this.app.metadataCache.getFirstLinkpathDest(linktext.split(/[#^|]/)[0], sourcePath);
    if (!dest) { m.set(id, null); return null; }
    const dm = (this._destIconCache ||= new Map());
    if (dm.has(dest.path)) {
      const hit = dm.get(dest.path);
      m.set(id, hit);
      return hit;
    }
    const key = this.typeOfFile(dest);
    const noteCol = this.settings.noteColors?.[dest.path];
    const fallbackColor = (noteCol && noteCol !== NO_COLOR ? noteCol : null) || (key ? this.colorFor(key) : NO_COLOR);
    let info = null;
    const own = this.crumbIconInfo(null, dest);
    if (own) info = own.iconize ? { iconize: own.iconize, color: own.iconize.color || fallbackColor, key } : { icon: own.icon, color: (own.color && own.color !== NO_COLOR ? own.color : fallbackColor), key };
    if (!info) {
      for (let fo = dest.parent; fo && fo.path && fo.path !== "/"; fo = fo.parent) {
        const fi = this.crumbIconInfo(fo.path, null, null);
        if (fi) {
          info = fi.iconize ? { iconize: fi.iconize, color: (noteCol && noteCol !== NO_COLOR ? noteCol : fi.iconize.color) || fallbackColor, key } : { icon: fi.icon, color: (noteCol && noteCol !== NO_COLOR ? noteCol : fi.color) || fallbackColor, key };
          break;
        }
      }
    }
    if (!info && key) info = { icon: this.iconFor(key), color: fallbackColor, key };
    if (!info && noteCol && noteCol !== NO_COLOR) info = { icon: "file-text", color: noteCol, key };
    dm.set(dest.path, info);
    m.set(id, info);
    return info;
  }

  renderLinkIconSpan(info) {
    const s = createSpan("ot-link-icon");
    if (info.iconize) {
      if (!this.drawIconize(s, info.iconize)) return null;
      return s;
    }
    s.toggleClass("ot-link-icon-img", isImageIcon(info.icon));
    s.style.setProperty("--ot-color", info.color);
    setIcon(s, info.icon, info.color);
    return s;
  }

  addLinkIconsToDom(el, sourcePath) {
    el.querySelectorAll("a.internal-link").forEach((a) => {
      if (a.querySelector(".ot-link-icon")) return;
      const info = this.linkIconFor(a.getAttr("data-href") || a.textContent, sourcePath);
      if (!info) return;
      const s = this.renderLinkIconSpan(info);
      if (s) a.prepend(s);
    });
  }

  linkIconExtension() {
    const plugin = this;
    class IconWidget extends WidgetType {
      constructor(info) { super(); this.info = info; }
      eq(o) {
        return o.info.icon === this.info.icon
          && o.info.color === this.info.color
          && o.info.iconize?.name === this.info.iconize?.name
          && o.info.iconize?.color === this.info.iconize?.color;
      }
      toDOM() {
        return plugin.renderLinkIconSpan(this.info) || createSpan("ot-link-icon");
      }
      ignoreEvent() { return false; }
    }
    const re = /\[\[([^\]|#^]+)[^\]]*\]\]/g;
    const build = (view) => {
      const b = new RangeSetBuilder();
      if (!plugin.settings.linkIcons) return b.finish();
      const info = editorInfoField ? view.state.field(editorInfoField, false) : null;
      const sourcePath = info?.file?.path || "";
      for (const { from, to } of view.visibleRanges) {
        const text = view.state.doc.sliceString(from, to);
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(text))) {
          if (from + m.index > 0 && view.state.doc.sliceString(from + m.index - 1, from + m.index) === "!") continue;
          const li = plugin.linkIconFor(m[1], sourcePath);
          if (li) b.add(from + m.index, from + m.index, Decoration.widget({ widget: new IconWidget(li), side: -1 }));
        }
      }
      return b.finish();
    };
    return ViewPlugin.fromClass(class {
      constructor(view) { this.decorations = build(view); }
      update(u) {
        if (u.viewportChanged || u.transactions.some((t) => t.reconfigured)) {
          this.decorations = build(u.view);
          return;
        }
        if (!u.docChanged) return;
        // fast path: plain prose typing that doesn't touch wikilink syntax just shifts existing widgets
        let touchesLink = false;
        u.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
          if (touchesLink) return;
          const ins = inserted.toString();
          if (ins.includes("[") || ins.includes("]")) { touchesLink = true; return; }
          if (toA > fromA) {
            const del = u.startState.doc.sliceString(fromA, toA);
            if (del.includes("[") || del.includes("]")) { touchesLink = true; return; }
          }
          const line = u.state.doc.lineAt(fromB);
          if (line.text.includes("[[")) touchesLink = true;
        });
        this.decorations = touchesLink ? build(u.view) : this.decorations.map(u.changes);
      }
    }, { decorations: (v) => v.decorations });
  }
}

/* ───────────────────────────── Tag view (reuses notes/folders box structure) ───────────────────────────── */

class TagView extends ItemView {
  constructor(leaf, plugin) { super(leaf); this.plugin = plugin; this.tag = ""; this._tab = "all"; this._sort = "modified"; }
  getViewType() { return TAG_VIEW; }
  getDisplayText() { return this.tag ? `#${this.tag}` : "Tag"; }
  getIcon() { return "hash"; }
  getState() { return { tag: this.tag }; }
  async setState(state, result) {
    this.tag = String(state?.tag || "").replace(/^#/, "").trim();
    this._tab = "all";
    await super.setState(state, result);
    this.render();
  }
  async onOpen() {
    this.contentEl.addClass("ot-tag-root");
    this.render();
  }
  async onClose() {
    if (this._qTimer) { window.clearTimeout(this._qTimer); this._qTimer = null; }
  }

  render() {
    const p = this.plugin;
    const el = this.contentEl;
    const scrollTop = el.scrollTop;
    el.empty();
    const tag = this.tag;
    if (!tag) {
      el.createDiv({ cls: "ot-empty", text: "Select a tag from the sidebar." });
      return;
    }

    const wrap = el.createDiv("ot-tag-page");
    const tagCol = p.propChipColor("tags", tag);
    const key = "tag:" + tag;
    const allFiles = p.filesFor(key);
    const subTags = p.childTags(tag);

    // Nested tag breadcrumb (e.g. #study › hci)
    const parts = tag.split("/");
    if (parts.length > 1) {
      const bc = wrap.createDiv("ot-breadcrumb ot-tag-crumbs");
      parts.slice(0, -1).forEach((seg, i) => {
        if (i) bc.createSpan({ cls: "ot-crumb-sep", text: "/" });
        const parentTag = parts.slice(0, i + 1).join("/");
        const s = bc.createSpan({ cls: "ot-crumb-seg", text: "#" + seg });
        s.onclick = (evt) => p.openTagView(parentTag, Keymap.isModEvent(evt));
      });
    }

    // Header title + icon
    const titleRow = wrap.createDiv("ot-tag-page-head");
    const tIcon = titleRow.createSpan("ot-tag-page-icon");
    if (tagCol) paintIcon(tIcon, "hash", tagCol);
    else paintIcon(tIcon, "hash", "#8E8E93");
    titleRow.createDiv({ cls: "ot-tag-page-title", text: parts[parts.length - 1] });

    // Chip bar (matching note/object-type header chips)
    const chips = wrap.createDiv("ot-chips ot-tag-page-chips");
    const tagChip = chips.createDiv("ot-chip ot-type-chip" + (tagCol ? "" : " ot-tag-chip-neutral"));
    if (tagCol) tagChip.style.setProperty("--ot-color", tagCol);
    setIcon(tagChip.createSpan("ot-chip-icon"), "hash");
    tagChip.createSpan({ text: tag });
    tagChip.setAttr("aria-label", "Click to change tag color");
    tagChip.onclick = (e) => { e.stopPropagation(); p.openPropChipPopover(tagChip, "tags", tag); };
    tagChip.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); p.openPropChipPopover(tagChip, "tags", tag); };

    const statChip = chips.createDiv("ot-chip ot-folder-chip is-open");
    setIcon(statChip.createSpan("ot-chip-icon"), "files");
    statChip.createSpan({ text: `${allFiles.length} ${allFiles.length === 1 ? "note" : "notes"}` });
    if (subTags.length) {
      statChip.createSpan({ cls: "ot-dot", text: "·" });
      statChip.createSpan({ text: `${subTags.length} ${subTags.length === 1 ? "subtag" : "subtags"}` });
    }

    const createTaggedNote = async (extraProps = {}) => {
      const folder = p.settings.defaultFolder || "/";
      const parentFolder = this.app.vault.getAbstractFileByPath(normalizePath(folder));
      const base = parentFolder instanceof TFolder && parentFolder.path !== "/" ? `${parentFolder.path}/Untitled` : "Untitled";
      let path = `${base}.md`, i = 1;
      while (this.app.vault.getAbstractFileByPath(path)) path = `${base} ${i++}.md`;
      const f = await this.app.vault.create(path, "");
      await this.app.fileManager.processFrontMatter(f, (fm) => {
        fm.tags = [tag];
        for (const [k, v] of Object.entries(extraProps)) if (v != null && v !== "") fm[k] = v;
      });
      await this.app.workspace.getLeaf(false).openFile(f, { eState: { rename: "all" } });
    };

    const addChip = chips.createDiv("ot-chip ot-folder-chip");
    setIcon(addChip.createSpan("ot-chip-icon"), "plus");
    addChip.createSpan({ text: "New note" });
    addChip.onclick = () => createTaggedNote();

    const palBtn = chips.createDiv("ot-chip-btn");
    setIcon(palBtn, "palette");
    palBtn.setAttr("aria-label", "Change tag color");
    palBtn.onclick = (e) => { e.stopPropagation(); p.openPropChipPopover(palBtn, "tags", tag); };

    const searchBtn = chips.createDiv("ot-chip-btn");
    setIcon(searchBtn, "search");
    searchBtn.setAttr("aria-label", `Search tag:#${tag}`);
    searchBtn.onclick = () => this.app.internalPlugins?.getPluginById?.("global-search")?.instance?.openGlobalSearch(`tag:#${tag}`);

    // Subtags bar
    if (subTags.length) {
      const srow = wrap.createDiv("ot-tag-pills ot-tag-subtags");
      for (const [st, cnt] of subTags) {
        const scol = p.propChipColor("tags", st);
        const pill = srow.createSpan({ cls: "ot-tag-pill" + (scol ? " has-color" : "") });
        if (scol) pill.style.setProperty("--ot-chip-color", scol);
        pill.createSpan({ text: "#" + st.split("/").pop() });
        pill.createSpan({ cls: "ot-tag-sub-cnt", text: String(cnt) });
        pill.onclick = (evt) => p.openTagView(st, Keymap.isModEvent(evt));
        pill.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); p.openPropChipPopover(pill, "tags", st); };
      }
    }

    // Main contents box (same .ot-folderbox structure as under note titles: List / Gallery / Board)
    const storeKey = key;
    const viewMode = p.settings.folderBoxViewMap?.[storeKey] || "gallery";
    const previewMode = p.settings.folderBoxPreviewMap?.[storeKey] || "banner";
    const boardGroup = p.settings.folderBoxBoardGroup?.[storeKey] || "folder";
    const showContents = previewMode === "contents";

    // Build Object Type filter tabs
    const byType = new Map();
    for (const f of allFiles) {
      const tk = p.typeOfFile(f) || "_other";
      if (!byType.has(tk)) byType.set(tk, []);
      byType.get(tk).push(f);
    }
    const tabs = [{ id: "all", label: "All", count: allFiles.length }];
    const typeTabs = [...byType.entries()].sort((a, b) => (a[0] === "_other") - (b[0] === "_other") || b[1].length - a[1].length);
    if (typeTabs.length > 1) {
      for (const [tk, flist] of typeTabs) tabs.push({ id: tk, label: tk === "_other" ? "Other" : p.labelFor(tk), count: flist.length });
    }
    if (!tabs.some((t) => t.id === this._tab)) this._tab = "all";
    const visibleFiles = this._tab === "all" ? allFiles : (byType.get(this._tab) || []);

    const sortFiles = (list) => {
      const arr = [...list];
      if (this._sort === "name") return arr.sort((a, b) => a.basename.localeCompare(b.basename, undefined, { numeric: true }));
      return arr.sort((a, b) => (b.stat?.mtime || 0) - (a.stat?.mtime || 0));
    };

    const box = wrap.createDiv("ot-folderbox ot-tag-folderbox");
    const bar = box.createDiv("ot-rel-tabs");
    for (const t of tabs) {
      const tb = bar.createDiv("ot-rel-tab" + (this._tab === t.id ? " is-active" : ""));
      tb.createSpan({ cls: "ot-rel-tab-label", text: t.label });
      tb.createSpan({ cls: "ot-rel-tab-count", text: String(t.count) });
      tb.onclick = () => { this._tab = t.id; this.render(); };
    }
    bar.createDiv("ot-spacer");

    // List / Gallery / Board view switcher (persisted per tag)
    const vSeg = bar.createDiv("ot-fb-views");
    for (const [vid, vic, vtip] of [["list", "list", "List view (toggle)"], ["gallery", "layout-grid", "Gallery view"], ["board", "columns-3", "Board view"]]) {
      const vb = vSeg.createDiv("ot-fb-view-btn" + (viewMode === vid ? " is-active" : ""));
      setIcon(vb, vic);
      vb.setAttr("aria-label", vtip);
      vb.onclick = () => {
        p.settings.folderBoxViewMap ||= {};
        if (vid === "gallery") delete p.settings.folderBoxViewMap[storeKey];
        else p.settings.folderBoxViewMap[storeKey] = vid;
        p.saveSettingsDeferred();
        this.render();
      };
    }
    if (viewMode === "gallery") {
      const pSeg = bar.createDiv("ot-fb-views ot-fb-previews");
      for (const [pid, pic, ptip] of [["banner", "image", "Preview: Banner"], ["contents", "file-text", "Preview: Contents"]]) {
        const pb = pSeg.createDiv("ot-fb-view-btn" + (previewMode === pid ? " is-active" : ""));
        setIcon(pb, pic);
        pb.setAttr("aria-label", ptip);
        pb.onclick = () => {
          p.settings.folderBoxPreviewMap ||= {};
          if (pid === "banner") delete p.settings.folderBoxPreviewMap[storeKey];
          else p.settings.folderBoxPreviewMap[storeKey] = pid;
          p.saveSettingsDeferred();
          this.render();
        };
      }
    }
    if (viewMode === "board") {
      const gLabel = boardGroup === "folder" ? "Folder" : boardGroup === "type" ? "Object type" : boardGroup.slice(5);
      const gBtn = bar.createDiv("ot-fb-group-btn");
      setIcon(gBtn.createSpan("ot-fb-group-ic"), "layers");
      gBtn.createSpan({ text: gLabel });
      setIcon(gBtn.createSpan("ot-fb-group-caret"), "chevron-down");
      gBtn.setAttr("aria-label", "Group board columns by");
      gBtn.onclick = (evt) => {
        const m = new Menu();
        const setGrp = (val) => {
          p.settings.folderBoxBoardGroup ||= {};
          if (val === "folder") delete p.settings.folderBoxBoardGroup[storeKey];
          else p.settings.folderBoxBoardGroup[storeKey] = val;
          p.saveSettingsDeferred();
          this.render();
        };
        m.addItem((i) => i.setTitle("Folder").setIcon("folder").setChecked(boardGroup === "folder").onClick(() => setGrp("folder")));
        m.addItem((i) => i.setTitle("Object type").setIcon("shapes").setChecked(boardGroup === "type").onClick(() => setGrp("type")));
        const skip = new Set(["position", "cssclasses", "cssclass", "aliases", "alias", "tags", "tag", "cover", "banner", "image", "thumbnail", "icon", "object-type", p.prop.toLowerCase()]);
        const propCounts = new Map();
        for (const sf of allFiles) {
          const fm = this.app.metadataCache.getFileCache(sf)?.frontmatter;
          if (!fm) continue;
          for (const [pk, pv] of Object.entries(fm)) {
            if (skip.has(pk.toLowerCase()) || pv == null || pv === "") continue;
            propCounts.set(pk, (propCounts.get(pk) || 0) + 1);
          }
        }
        const props = [...propCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map((x) => x[0]).slice(0, 12);
        if (props.length) m.addSeparator();
        for (const pk of props) {
          m.addItem((i) => i.setTitle(pk).setIcon("tag").setChecked(boardGroup === "prop:" + pk).onClick(() => setGrp("prop:" + pk)));
        }
        m.showAtMouseEvent(evt);
      };
    }

    const sortBtn = bar.createDiv("clickable-icon ot-rel-btn");
    setIcon(sortBtn, "arrow-up-down");
    sortBtn.setAttr("aria-label", this._sort === "name" ? "Sorted by name" : "Sorted by modified");
    sortBtn.onclick = () => { this._sort = this._sort === "name" ? "modified" : "name"; this.render(); };

    const renderFileCard = (container, f, opts = {}) => {
      const card = container.createDiv("ot-card ot-file-card" + (opts.compact ? " ot-board-card" : ""));
      const tk = p.typeOfFile(f);
      const km = f.extension === "md" ? { icon: "file-text", label: "Note" } : { icon: "file", label: (f.extension || "File").toUpperCase() };
      const sub = (f.parent && f.parent.path !== "/" ? f.parent.path : "") || p.subtitleFor(f);
      if (opts.compact) {
        const head = card.createDiv("ot-bcard-head");
        const ic = head.createSpan("ot-bcard-icon");
        const li = p.linkIconFor(f.path, "");
        if (li) p.paintResolvedIcon(ic, li, km.icon, tk ? p.colorFor(tk) : "#8E8E93");
        else setIcon(ic, km.icon);
        head.createSpan({ cls: "ot-bcard-title", text: f.extension === "md" ? f.basename : f.name });
        if (sub) card.createDiv({ cls: "ot-bcard-sub", text: sub });
      } else {
        const useContents = showContents && f.extension === "md";
        const cover = card.createDiv("ot-card-cover" + (useContents ? " is-contents" : ""));
        const badge = cover.createDiv("ot-card-kind ot-card-kind-file");
        setIcon(badge.createSpan("ot-card-kind-icon"), km.icon);
        badge.createSpan({ text: km.label });
        if (useContents) {
          const ex = cover.createDiv("ot-card-excerpt");
          p.observeExcerpt(ex, f, (el2) => el2.createDiv({ cls: "ot-card-excerpt-empty", text: "Empty note" }));
        } else {
          const src = p.thumbnailFor(f);
          if (src) cover.createEl("img", { attr: { src, loading: "lazy" } });
          else {
            const li = p.linkIconFor(f.path, "");
            p.paintResolvedIcon(cover.createDiv("ot-card-placeholder"), li, km.icon, tk ? p.colorFor(tk) : "#8E8E93");
          }
        }
        const txt = card.createDiv("ot-card-text");
        txt.createDiv({ cls: "ot-card-title", text: f.extension === "md" ? f.basename : f.name });
        if (sub) txt.createDiv({ cls: "ot-card-sub", text: sub });
      }
      card.onclick = (evt) => this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(f);
      card.onmouseover = (evt) => this.app.workspace.trigger("hover-link", {
        event: evt, source: TAG_VIEW, hoverParent: this, targetEl: card, linktext: f.path,
      });
      if (opts.draggable && !Platform.isMobile) {
        card.draggable = true;
        card.ondragstart = (e) => { e.dataTransfer.setData("text/ot-fb-card", f.path); e.dataTransfer.effectAllowed = "move"; card.addClass("is-dragging"); };
        card.ondragend = () => card.removeClass("is-dragging");
      }
      return card;
    };

    if (!visibleFiles.length) {
      box.createDiv({ cls: "ot-fb-empty", text: `No notes tagged with #${tag}.` });
    } else if (viewMode === "list") {
      // Grouped by folder with collapsible toggles
      const listEl = box.createDiv("ot-fb-list");
      const byFolder = new Map();
      for (const f of sortFiles(visibleFiles)) {
        const fp = f.parent?.path || "/";
        if (!byFolder.has(fp)) byFolder.set(fp, []);
        byFolder.get(fp).push(f);
      }
      const folders = [...byFolder.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
      const fbExp = (p.settings.folderBoxExpanded ||= {});
      const drawFileRow = (f, depth) => {
        const tk = p.typeOfFile(f);
        const row = listEl.createDiv("ot-fb-row ot-fb-file-row");
        row.style.paddingLeft = `${6 + depth * 18}px`;
        row.createSpan("ot-fb-chev-gap");
        const ic = row.createSpan("ot-fb-icon");
        const li = p.linkIconFor(f.path, "");
        if (li) p.paintResolvedIcon(ic, li, "file-text", tk ? p.colorFor(tk) : "#8E8E93");
        else setIcon(ic, "file-text");
        row.createSpan({ cls: "ot-fb-name", text: f.extension === "md" ? f.basename : f.name });
        const sub = p.subtitleFor(f);
        if (sub) row.createSpan({ cls: "ot-fb-sub", text: sub });
        const kb = row.createSpan("ot-fb-kind ot-card-kind-file");
        setIcon(kb.createSpan("ot-card-kind-icon"), "file-text");
        kb.createSpan({ text: "Note" });
        row.onclick = (evt) => this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(f);
        row.onmouseover = (evt) => this.app.workspace.trigger("hover-link", {
          event: evt, source: TAG_VIEW, hoverParent: this, targetEl: row, linktext: f.path,
        });
      };
      if (folders.length === 1) {
        for (const f of folders[0][1]) drawFileRow(f, 0);
      } else {
        for (const [fp, flist] of folders) {
          const expKey = `${storeKey}::${fp}`;
          const isOpen = fbExp[expKey] !== false; // default expanded in TagView list
          const row = listEl.createDiv("ot-fb-row ot-fb-folder-row" + (isOpen ? " is-open" : ""));
          const toggle = (evt) => {
            evt?.stopPropagation();
            fbExp[expKey] = isOpen ? false : true;
            p.saveSettingsDeferred();
            this.render();
          };
          const chev = row.createSpan("ot-fb-chev" + (isOpen ? " is-open" : ""));
          setIcon(chev, "chevron-right");
          chev.onclick = toggle;
          const ic = row.createSpan("ot-fb-icon");
          const info = fp !== "/" ? p.nearestIconForFolder(fp, null) : null;
          if (info && p.crumbIconInfo(fp, null, null)) p.paintResolvedIcon(ic, info, "folder", "#8E8E93");
          else setIcon(ic, isOpen ? "folder-open" : "folder");
          row.createSpan({ cls: "ot-fb-name", text: fp === "/" ? "Vault root" : fp });
          row.createSpan({ cls: "ot-fb-sub", text: `${flist.length} ${flist.length === 1 ? "note" : "notes"}` });
          const kb = row.createSpan("ot-fb-kind ot-card-kind-folder");
          setIcon(kb.createSpan("ot-card-kind-icon"), "folder");
          kb.createSpan({ text: "Folder" });
          row.onclick = toggle;
          if (isOpen) for (const f of flist) drawFileRow(f, 1);
        }
      }
    } else if (viewMode === "board") {
      const board = box.createDiv("ot-fb-board");
      const wireDrop = (col, onDropPath) => {
        col.ondragover = (e) => {
          if (!e.dataTransfer?.types?.includes("text/ot-fb-card")) return;
          e.preventDefault(); e.dataTransfer.dropEffect = "move"; col.addClass("is-drop-target");
        };
        col.ondragleave = (e) => { if (!col.contains(e.relatedTarget)) col.removeClass("is-drop-target"); };
        col.ondrop = async (e) => {
          col.removeClass("is-drop-target");
          const fp = e.dataTransfer?.getData("text/ot-fb-card");
          if (!fp) return;
          e.preventDefault();
          await onDropPath(fp);
        };
      };
      const groupMap = new Map();
      const propName = boardGroup.startsWith("prop:") ? boardGroup.slice(5) : null;
      const noVal = propName ? `No ${propName}` : "Other";
      const propOf = (f) => {
        const raw = this.app.metadataCache.getFileCache(f)?.frontmatter?.[propName];
        if (raw == null || raw === "") return "";
        if (Array.isArray(raw)) return cleanLink(String(raw[0] ?? "").trim());
        return cleanLink(String(raw).trim());
      };
      for (const f of visibleFiles) {
        let gk = "";
        if (boardGroup === "folder") gk = f.parent?.path || "/";
        else if (boardGroup === "type") gk = p.typeOfFile(f) || "_other";
        else gk = propOf(f) || noVal;
        if (!groupMap.has(gk)) groupMap.set(gk, []);
        groupMap.get(gk).push(f);
      }
      const colKeys = [...groupMap.keys()].sort((a, b) => (a === noVal || a === "_other") - (b === noVal || b === "_other") || a.localeCompare(b, undefined, { numeric: true }));
      for (const ck of colKeys) {
        const flist = sortFiles(groupMap.get(ck));
        const col = board.createDiv("ot-fb-col");
        const head = col.createDiv("ot-fb-col-head");
        if (propName && ck !== noVal && p.propChipColor(propName, ck)) {
          const pill = head.createSpan({ cls: "ot-prop-chip has-color ot-fb-col-pill", text: ck });
          pill.style.setProperty("--ot-chip-color", p.propChipColor(propName, ck));
        } else if (boardGroup === "type") {
          const lbl = ck === "_other" ? "Other" : p.labelFor(ck);
          const hic = head.createSpan("ot-fb-col-icon");
          if (ck === "_other") setIcon(hic, "file-text");
          else paintIcon(hic, p.iconFor(ck), p.colorFor(ck));
          head.createSpan({ cls: "ot-fb-col-title", text: lbl });
        } else if (boardGroup === "folder") {
          const hic = head.createSpan("ot-fb-col-icon");
          const info = ck !== "/" ? p.nearestIconForFolder(ck, null) : null;
          if (info && p.crumbIconInfo(ck, null, null)) p.paintResolvedIcon(hic, info, "folder", "#8E8E93");
          else setIcon(hic, "folder");
          head.createSpan({ cls: "ot-fb-col-title", text: ck === "/" ? "Vault root" : ck.split("/").pop() });
        } else {
          setIcon(head.createSpan("ot-fb-col-icon"), ck === noVal ? "circle-dashed" : "tag");
          head.createSpan({ cls: "ot-fb-col-title", text: ck });
        }
        head.createSpan({ cls: "ot-fb-col-count", text: String(flist.length) });
        const cards = col.createDiv("ot-fb-col-cards");
        for (const f of flist) renderFileCard(cards, f, { compact: true, draggable: !!propName || boardGroup === "folder" });
        if (propName) {
          wireDrop(col, async (fp) => {
            const af = this.app.vault.getAbstractFileByPath(fp);
            if (!af || af.extension !== "md") return;
            await this.app.fileManager.processFrontMatter(af, (fm) => {
              if (ck === noVal) delete fm[propName];
              else fm[propName] = Array.isArray(fm[propName]) ? [ck] : ck;
            });
            window.setTimeout(() => this.render(), 120);
          });
        } else if (boardGroup === "folder" && ck !== "/") {
          wireDrop(col, async (fp) => {
            const af = this.app.vault.getAbstractFileByPath(fp);
            if (!af || !af.extension) return;
            const dest = normalizePath(`${ck}/${af.name}`);
            if (dest === af.path || this.app.vault.getAbstractFileByPath(dest)) return;
            await this.app.fileManager.renameFile(af, dest);
            this.render();
          });
        }
        const foot = col.createDiv("ot-fb-col-add");
        setIcon(foot.createSpan(), "plus");
        foot.createSpan({ text: "New note" });
        foot.onclick = () => createTaggedNote(propName && ck !== noVal ? { [propName]: ck } : {});
      }
    } else {
      const body = box.createDiv("ot-rel-grid");
      for (const f of sortFiles(visibleFiles)) renderFileCard(body, f);
    }

    const addRow = box.createDiv("ot-fb-add-row");
    const addNote = addRow.createDiv("ot-fb-add-btn");
    setIcon(addNote.createSpan(), "plus");
    addNote.createSpan({ text: `New #${parts[parts.length - 1]} note` });
    addNote.onclick = () => createTaggedNote();

    el.scrollTop = scrollTop;
  }
}

/* ───────────────────────────── File Collection view (PDFs, Images, Videos, Audio, Tags) ───────────────────────────── */

class FileCollectionView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.key = "";
    this._tab = "all";
    this._sort = "modified";
    this._query = "";
    this._limit = 80;
  }
  getViewType() { return COLLECTION_VIEW; }
  getDisplayText() { return this.key ? this.plugin.labelFor(this.key) : "Files"; }
  getIcon() { return this.key ? this.plugin.iconFor(this.key) : "files"; }
  getState() { return { key: this.key }; }
  async setState(state, result) {
    const next = String(state?.key || "").trim();
    if (next !== this.key) {
      this.key = next;
      this._tab = "all";
      this._query = "";
      this._limit = 80;
    }
    await super.setState(state, result);
    this.render();
  }
  async onOpen() {
    this.contentEl.addClass("ot-tag-root");
    this.render();
  }
  async onClose() {
    if (this._qTimer) { window.clearTimeout(this._qTimer); this._qTimer = null; }
  }

  static fmtSize(bytes) {
    const b = Number(bytes) || 0;
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KB`;
    return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  }

  render() {
    const p = this.plugin;
    const el = this.contentEl;
    const scrollTop = el.scrollTop;
    const key = this.key;
    const wasSearchFocused = el.querySelector(".ot-col-search input") === document.activeElement;
    const selStart = wasSearchFocused ? document.activeElement.selectionStart : null;
    el.empty();
    if (!key) {
      el.createDiv({ cls: "ot-empty", text: "Select a file collection from the sidebar." });
      return;
    }

    const fc = FILE_COLLECTIONS.find((c) => c.key === key);
    const label = p.labelFor(key);
    const colColor = p.colorFor(key);
    const colIcon = p.iconFor(key);
    const allFiles = p.filesFor(key);
    const isImages = key === "file:images";
    const isTags = key === "file:tags";
    const imgExtSet = new Set(IMG_EXT);

    const folderSet = new Set();
    for (const f of allFiles) folderSet.add(f.parent?.path || "/");

    const wrap = el.createDiv("ot-tag-page");

    // Header title + icon
    const titleRow = wrap.createDiv("ot-tag-page-head");
    const tIcon = titleRow.createSpan("ot-tag-page-icon");
    paintIcon(tIcon, colIcon, colColor);
    titleRow.createDiv({ cls: "ot-tag-page-title", text: label });

    // Chips bar (matching notes/folders & TagView style)
    const chips = wrap.createDiv("ot-chips ot-tag-page-chips");
    const statChip = chips.createDiv("ot-chip ot-folder-chip is-open");
    setIcon(statChip.createSpan("ot-chip-icon"), "files");
    const unit = isTags ? (allFiles.length === 1 ? "note" : "notes") : (allFiles.length === 1 ? "file" : "files");
    statChip.createSpan({ text: `${allFiles.length} ${unit}` });
    if (folderSet.size) {
      statChip.createSpan({ cls: "ot-dot", text: "·" });
      statChip.createSpan({ text: `${folderSet.size} ${folderSet.size === 1 ? "folder" : "folders"}` });
    }

    // Inline filter search input
    const searchWrap = chips.createDiv("ot-col-search");
    setIcon(searchWrap.createSpan("ot-col-search-ic"), "search");
    const searchInp = searchWrap.createEl("input", {
      type: "text",
      value: this._query,
      attr: { placeholder: `Filter ${label.toLowerCase()}…`, "aria-label": `Filter ${label}` },
    });
    if (this._query) {
      const clr = searchWrap.createSpan("ot-col-search-clr");
      setIcon(clr, "x");
      clr.onclick = () => { this._query = ""; this._limit = 80; this.render(); };
    }
    searchInp.oninput = () => {
      this._query = searchInp.value;
      this._limit = 80;
      if (this._qTimer) window.clearTimeout(this._qTimer);
      this._qTimer = window.setTimeout(() => { this._qTimer = null; this.render(); }, 120);
    };
    if (wasSearchFocused) {
      searchInp.focus();
      if (selStart != null) try { searchInp.setSelectionRange(selStart, selStart); } catch (e) {}
    }

    // Top-level tag pills when viewing file:tags
    if (isTags) {
      const topTags = p.childTags(null);
      if (topTags.length) {
        const srow = wrap.createDiv("ot-tag-pills ot-tag-subtags");
        for (const [st, cnt] of topTags) {
          const scol = p.propChipColor("tags", st);
          const pill = srow.createSpan({ cls: "ot-tag-pill" + (scol ? " has-color" : "") });
          if (scol) pill.style.setProperty("--ot-chip-color", scol);
          pill.createSpan({ text: "#" + st });
          pill.createSpan({ cls: "ot-tag-sub-cnt", text: String(cnt) });
          pill.onclick = (evt) => p.openTagView(st, Keymap.isModEvent(evt));
          pill.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); p.openPropChipPopover(pill, "tags", st); };
        }
      }
    }

    const storeKey = key;
    const viewMode = p.settings.folderBoxViewMap?.[storeKey] || "gallery";
    const previewMode = p.settings.folderBoxPreviewMap?.[storeKey] || "banner";
    const boardGroup = p.settings.folderBoxBoardGroup?.[storeKey] || "folder";
    const showContents = isTags && previewMode === "contents";

    // Filter by query first
    const q = this._query.trim().toLowerCase();
    const matchedFiles = q
      ? allFiles.filter((f) => f.name.toLowerCase().includes(q) || (f.parent?.path || "").toLowerCase().includes(q))
      : allFiles;

    // Precompute folder -> object type lookup once per render
    const typeFolderRules = [];
    for (const [tk] of p.index) {
      for (const d of p.typeFolders(tk)) typeFolderRules.push({ tk, dir: d, prefix: d + "/" });
    }
    const folderTypeCache = new Map();
    const typeForAsset = (f) => {
      const own = p.typeOfFile(f);
      if (own) return own;
      const fp = f.parent?.path || "";
      if (fp && fp !== "/") {
        if (!folderTypeCache.has(fp)) {
          let hit = null;
          for (const r of typeFolderRules) {
            if (fp === r.dir || fp.startsWith(r.prefix)) { hit = r.tk; break; }
          }
          folderTypeCache.set(fp, hit);
        }
        const ft = folderTypeCache.get(fp);
        if (ft) return ft;
      }
      const bl = p.backlinksOf(f);
      if (bl.length) {
        const bt = p.typeOfFile(bl[0]);
        if (bt) return bt;
      }
      return "_other";
    };

    // Tabs: for multi-extension collections (Images/Videos/Audio), offer All + Embedded + extensions; for PDFs/Tags, Object types
    const multiExt = !isTags && (fc?.ext?.length || 0) > 1;
    const byTab = new Map();
    const embeddedFiles = [];
    for (const f of matchedFiles) {
      if (!isTags && p.backlinksOf(f).length) embeddedFiles.push(f);
      const tk = multiExt ? (f.extension || "file").toUpperCase() : typeForAsset(f);
      if (!byTab.has(tk)) byTab.set(tk, []);
      byTab.get(tk).push(f);
    }
    const tabs = [{ id: "all", label: "All", count: matchedFiles.length }];
    if (!isTags && embeddedFiles.length && embeddedFiles.length < matchedFiles.length) {
      tabs.push({ id: "_embedded", label: "Embedded", count: embeddedFiles.length });
    }
    const subTabs = [...byTab.entries()].sort((a, b) => (a[0] === "_other") - (b[0] === "_other") || b[1].length - a[1].length);
    if (subTabs.length > 1) {
      for (const [tk, flist] of subTabs.slice(0, 8)) {
        tabs.push({ id: tk, label: multiExt ? tk : (tk === "_other" ? "Other" : p.labelFor(tk)), count: flist.length });
      }
    }
    if (!tabs.some((t) => t.id === this._tab)) this._tab = "all";
    const visibleFiles = this._tab === "all" ? matchedFiles
      : this._tab === "_embedded" ? embeddedFiles
      : (byTab.get(this._tab) || []);

    const sortFiles = (list) => {
      const arr = [...list];
      if (this._sort === "name") return arr.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      if (this._sort === "size") return arr.sort((a, b) => (b.stat?.size || 0) - (a.stat?.size || 0));
      return arr.sort((a, b) => (b.stat?.mtime || 0) - (a.stat?.mtime || 0));
    };

    const fileMetaSub = (f) => {
      const parts = [];
      if (!isTags) {
        const bl = p.backlinksOf(f);
        if (bl.length === 1) parts.push(`in ${bl[0].basename}`);
        else if (bl.length > 1) parts.push(`in ${bl[0].basename} +${bl.length - 1}`);
      }
      if (f.parent && f.parent.path !== "/") parts.push(f.parent.path);
      if (!isTags && f.stat?.size != null) parts.push(FileCollectionView.fmtSize(f.stat.size));
      return parts.join(" · ") || (f.extension === "md" ? p.subtitleFor(f) : "");
    };

    const showFileMenu = (evt, f) => {
      evt.preventDefault();
      evt.stopPropagation();
      const m = new Menu();
      m.addItem((i) => i.setTitle("Open").setIcon("file").onClick(() => this.app.workspace.getLeaf(false).openFile(f)));
      m.addItem((i) => i.setTitle("Open in new tab").setIcon("file-plus").onClick(() => this.app.workspace.getLeaf(true).openFile(f)));
      const bl = p.backlinksOf(f);
      if (bl.length) {
        m.addSeparator();
        for (const note of bl.slice(0, 6)) {
          m.addItem((i) => i.setTitle(`Referenced in: ${note.basename}`).setIcon("link").onClick(() => this.app.workspace.getLeaf(false).openFile(note)));
        }
      }
      m.addSeparator();
      if (this.app.openWithDefaultApp) {
        m.addItem((i) => i.setTitle("Open in default app").setIcon("external-link").onClick(() => this.app.openWithDefaultApp(f.path)));
      }
      if (this.app.showInFolder) {
        m.addItem((i) => i.setTitle("Show in system explorer").setIcon("folder-open").onClick(() => this.app.showInFolder(f.path)));
      }
      m.showAtMouseEvent(evt);
    };

    const kindMeta = (f) => {
      const ext = (f.extension || "").toLowerCase();
      if (ext === "md") return { icon: "file-text", label: "Note" };
      if (ext === "pdf") return { icon: "file-text", label: "PDF" };
      if (imgExtSet.has(ext)) return { icon: "image", label: ext.toUpperCase() };
      if (["mp4", "mov", "webm", "mkv", "ogv"].includes(ext)) return { icon: "film", label: ext.toUpperCase() };
      if (["mp3", "wav", "m4a", "ogg", "flac", "3gp"].includes(ext)) return { icon: "audio-lines", label: ext.toUpperCase() };
      return { icon: "file", label: (ext || "File").toUpperCase() };
    };

    const box = wrap.createDiv("ot-folderbox ot-tag-folderbox");
    const bar = box.createDiv("ot-rel-tabs");
    for (const t of tabs) {
      const tb = bar.createDiv("ot-rel-tab" + (this._tab === t.id ? " is-active" : ""));
      tb.createSpan({ cls: "ot-rel-tab-label", text: t.label });
      tb.createSpan({ cls: "ot-rel-tab-count", text: String(t.count) });
      tb.onclick = () => { this._tab = t.id; this._limit = 80; this.render(); };
    }
    bar.createDiv("ot-spacer");

    // List / Gallery / Board switcher
    const vSeg = bar.createDiv("ot-fb-views");
    for (const [vid, vic, vtip] of [["list", "list", "List view (toggle)"], ["gallery", "layout-grid", "Gallery view"], ["board", "columns-3", "Board view"]]) {
      const vb = vSeg.createDiv("ot-fb-view-btn" + (viewMode === vid ? " is-active" : ""));
      setIcon(vb, vic);
      vb.setAttr("aria-label", vtip);
      vb.onclick = () => {
        p.settings.folderBoxViewMap ||= {};
        if (vid === "gallery") delete p.settings.folderBoxViewMap[storeKey];
        else p.settings.folderBoxViewMap[storeKey] = vid;
        p.saveSettingsDeferred();
        this.render();
      };
    }
    if (isTags && viewMode === "gallery") {
      const pSeg = bar.createDiv("ot-fb-views ot-fb-previews");
      for (const [pid, pic, ptip] of [["banner", "image", "Preview: Banner"], ["contents", "file-text", "Preview: Contents"]]) {
        const pb = pSeg.createDiv("ot-fb-view-btn" + (previewMode === pid ? " is-active" : ""));
        setIcon(pb, pic);
        pb.setAttr("aria-label", ptip);
        pb.onclick = () => {
          p.settings.folderBoxPreviewMap ||= {};
          if (pid === "banner") delete p.settings.folderBoxPreviewMap[storeKey];
          else p.settings.folderBoxPreviewMap[storeKey] = pid;
          p.saveSettingsDeferred();
          this.render();
        };
      }
    }
    if (viewMode === "board") {
      const gLabel = boardGroup === "folder" ? "Folder" : boardGroup === "ext" ? "Extension" : "Object type";
      const gBtn = bar.createDiv("ot-fb-group-btn");
      setIcon(gBtn.createSpan("ot-fb-group-ic"), "layers");
      gBtn.createSpan({ text: gLabel });
      setIcon(gBtn.createSpan("ot-fb-group-caret"), "chevron-down");
      gBtn.setAttr("aria-label", "Group board columns by");
      gBtn.onclick = (evt) => {
        const m = new Menu();
        const setGrp = (val) => {
          p.settings.folderBoxBoardGroup ||= {};
          if (val === "folder") delete p.settings.folderBoxBoardGroup[storeKey];
          else p.settings.folderBoxBoardGroup[storeKey] = val;
          p.saveSettingsDeferred();
          this.render();
        };
        m.addItem((i) => i.setTitle("Folder").setIcon("folder").setChecked(boardGroup === "folder").onClick(() => setGrp("folder")));
        m.addItem((i) => i.setTitle("Object type").setIcon("shapes").setChecked(boardGroup === "type").onClick(() => setGrp("type")));
        if (multiExt) m.addItem((i) => i.setTitle("Extension").setIcon("file").setChecked(boardGroup === "ext").onClick(() => setGrp("ext")));
        m.showAtMouseEvent(evt);
      };
    }

    const sortBtn = bar.createDiv("clickable-icon ot-rel-btn");
    setIcon(sortBtn, "arrow-up-down");
    const sortTip = this._sort === "name" ? "Sorted by name (click for size)"
      : this._sort === "size" ? "Sorted by size (click for modified)"
      : "Sorted by modified (click for name)";
    sortBtn.setAttr("aria-label", sortTip);
    sortBtn.onclick = () => {
      const order = isTags ? ["modified", "name"] : ["modified", "name", "size"];
      this._sort = order[(order.indexOf(this._sort) + 1) % order.length];
      this.render();
    };

    const renderFileCard = (container, f, opts = {}) => {
      const card = container.createDiv("ot-card ot-file-card" + (opts.compact ? " ot-board-card" : ""));
      const km = kindMeta(f);
      const isImg = imgExtSet.has((f.extension || "").toLowerCase());
      const sub = fileMetaSub(f);
      if (opts.compact) {
        const head = card.createDiv("ot-bcard-head");
        if (isImg) {
          const th = head.createEl("img", { cls: "ot-fb-thumb", attr: { src: this.app.vault.getResourcePath(f), loading: "lazy", decoding: "async" } });
          th.draggable = false;
        } else {
          const ic = head.createSpan("ot-bcard-icon");
          paintIcon(ic, km.icon, colColor);
        }
        head.createSpan({ cls: "ot-bcard-title", text: f.extension === "md" ? f.basename : f.name });
        if (sub) card.createDiv({ cls: "ot-bcard-sub", text: sub });
      } else {
        const useContents = showContents && f.extension === "md";
        const cover = card.createDiv("ot-card-cover" + (useContents ? " is-contents" : ""));
        const badge = cover.createDiv("ot-card-kind ot-card-kind-file");
        setIcon(badge.createSpan("ot-card-kind-icon"), km.icon);
        badge.createSpan({ text: km.label });
        if (useContents) {
          const ex = cover.createDiv("ot-card-excerpt");
          p.observeExcerpt(ex, f, (el2) => el2.createDiv({ cls: "ot-card-excerpt-empty", text: "Empty note" }));
        } else if (isImg) {
          const img = cover.createEl("img", { attr: { src: this.app.vault.getResourcePath(f), loading: "lazy", decoding: "async" } });
          img.draggable = false;
        } else {
          const src = f.extension === "md" ? p.thumbnailFor(f) : null;
          if (src) cover.createEl("img", { attr: { src, loading: "lazy", decoding: "async" } });
          else paintIcon(cover.createDiv("ot-card-placeholder"), km.icon, colColor);
        }
        const txt = card.createDiv("ot-card-text");
        txt.createDiv({ cls: "ot-card-title", text: f.extension === "md" ? f.basename : f.name });
        if (sub) txt.createDiv({ cls: "ot-card-sub", text: sub });
      }
      card.onclick = (evt) => this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(f);
      card.oncontextmenu = (evt) => showFileMenu(evt, f);
      card.onmouseover = (evt) => this.app.workspace.trigger("hover-link", {
        event: evt, source: COLLECTION_VIEW, hoverParent: this, targetEl: card, linktext: f.path,
      });
      if (opts.draggable && !Platform.isMobile) {
        card.draggable = true;
        card.ondragstart = (e) => { e.dataTransfer.setData("text/ot-fb-card", f.path); e.dataTransfer.effectAllowed = "move"; card.addClass("is-dragging"); };
        card.ondragend = () => card.removeClass("is-dragging");
      }
      return card;
    };

    const sorted = sortFiles(visibleFiles);
    if (!sorted.length) {
      box.createDiv({ cls: "ot-fb-empty", text: q ? `No ${label.toLowerCase()} matching “${this._query.trim()}”.` : `No ${label.toLowerCase()} found in this vault.` });
    } else if (viewMode === "list") {
      const listEl = box.createDiv("ot-fb-list");
      const byFolder = new Map();
      for (const f of sorted) {
        const fp = f.parent?.path || "/";
        if (!byFolder.has(fp)) byFolder.set(fp, []);
        byFolder.get(fp).push(f);
      }
      const folders = [...byFolder.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
      const fbExp = (p.settings.folderBoxExpanded ||= {});
      const defaultOpen = folders.length <= 6;
      const drawFileRow = (f, depth) => {
        const km = kindMeta(f);
        const isImg = imgExtSet.has((f.extension || "").toLowerCase());
        const row = listEl.createDiv("ot-fb-row ot-fb-file-row");
        row.style.paddingLeft = `${6 + depth * 18}px`;
        row.createSpan("ot-fb-chev-gap");
        if (isImg) {
          const th = row.createEl("img", { cls: "ot-fb-thumb", attr: { src: this.app.vault.getResourcePath(f), loading: "lazy", decoding: "async" } });
          th.draggable = false;
        } else {
          const ic = row.createSpan("ot-fb-icon");
          paintIcon(ic, km.icon, colColor);
        }
        row.createSpan({ cls: "ot-fb-name", text: f.extension === "md" ? f.basename : f.name });
        const bl = !isTags ? p.backlinksOf(f) : [];
        const subParts = [];
        if (bl.length === 1) subParts.push(`in ${bl[0].basename}`);
        else if (bl.length > 1) subParts.push(`in ${bl[0].basename} +${bl.length - 1}`);
        if (!isTags && f.stat?.size != null) subParts.push(FileCollectionView.fmtSize(f.stat.size));
        else if (isTags) { const st = p.subtitleFor(f); if (st) subParts.push(st); }
        if (subParts.length) row.createSpan({ cls: "ot-fb-sub", text: subParts.join(" · ") });
        const kb = row.createSpan("ot-fb-kind ot-card-kind-file");
        setIcon(kb.createSpan("ot-card-kind-icon"), km.icon);
        kb.createSpan({ text: km.label });
        row.onclick = (evt) => this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(f);
        row.oncontextmenu = (evt) => showFileMenu(evt, f);
        row.onmouseover = (evt) => this.app.workspace.trigger("hover-link", {
          event: evt, source: COLLECTION_VIEW, hoverParent: this, targetEl: row, linktext: f.path,
        });
      };
      if (folders.length === 1) {
        const list = folders[0][1];
        for (const f of list.slice(0, this._limit)) drawFileRow(f, 0);
        if (list.length > this._limit) {
          const more = box.createDiv({ cls: "ot-show-more ot-col-more", text: `Show more (${list.length - this._limit} remaining)` });
          more.onclick = () => { this._limit += 80; this.render(); };
        }
      } else {
        for (const [fp, flist] of folders) {
          const expKey = `${storeKey}::${fp}`;
          const isOpen = expKey in fbExp ? !!fbExp[expKey] : defaultOpen;
          const row = listEl.createDiv("ot-fb-row ot-fb-folder-row" + (isOpen ? " is-open" : ""));
          const toggle = (evt) => {
            evt?.stopPropagation();
            fbExp[expKey] = !isOpen;
            p.saveSettingsDeferred();
            this.render();
          };
          const chev = row.createSpan("ot-fb-chev" + (isOpen ? " is-open" : ""));
          setIcon(chev, "chevron-right");
          chev.onclick = toggle;
          const ic = row.createSpan("ot-fb-icon");
          const info = fp !== "/" ? p.nearestIconForFolder(fp, null) : null;
          if (info && p.crumbIconInfo(fp, null, null)) p.paintResolvedIcon(ic, info, "folder", "#8E8E93");
          else setIcon(ic, isOpen ? "folder-open" : "folder");
          row.createSpan({ cls: "ot-fb-name", text: fp === "/" ? "Vault root" : fp });
          row.createSpan({ cls: "ot-fb-sub", text: `${flist.length} ${flist.length === 1 ? "file" : "files"}` });
          const kb = row.createSpan("ot-fb-kind ot-card-kind-folder");
          setIcon(kb.createSpan("ot-card-kind-icon"), "folder");
          kb.createSpan({ text: "Folder" });
          row.onclick = toggle;
          if (isOpen) {
            for (const f of flist.slice(0, 100)) drawFileRow(f, 1);
            if (flist.length > 100) {
              const infoRow = listEl.createDiv({ cls: "ot-fb-row ot-fb-sub", text: `…and ${flist.length - 100} more in ${fp}` });
              infoRow.style.paddingLeft = "42px";
            }
          }
        }
      }
    } else if (viewMode === "board") {
      const board = box.createDiv("ot-fb-board");
      const wireDrop = (col, onDropPath) => {
        col.ondragover = (e) => {
          if (!e.dataTransfer?.types?.includes("text/ot-fb-card")) return;
          e.preventDefault(); e.dataTransfer.dropEffect = "move"; col.addClass("is-drop-target");
        };
        col.ondragleave = (e) => { if (!col.contains(e.relatedTarget)) col.removeClass("is-drop-target"); };
        col.ondrop = async (e) => {
          col.removeClass("is-drop-target");
          const fp = e.dataTransfer?.getData("text/ot-fb-card");
          if (!fp) return;
          e.preventDefault();
          await onDropPath(fp);
        };
      };
      const groupMap = new Map();
      for (const f of sorted) {
        const gk = boardGroup === "folder" ? (f.parent?.path || "/")
          : boardGroup === "ext" ? (f.extension || "file").toUpperCase()
          : typeForAsset(f);
        if (!groupMap.has(gk)) groupMap.set(gk, []);
        groupMap.get(gk).push(f);
      }
      const colKeys = [...groupMap.keys()].sort((a, b) => (a === "_other") - (b === "_other") || a.localeCompare(b, undefined, { numeric: true }));
      for (const ck of colKeys) {
        const flist = groupMap.get(ck);
        const col = board.createDiv("ot-fb-col");
        const head = col.createDiv("ot-fb-col-head");
        if (boardGroup === "type") {
          const lbl = ck === "_other" ? "Other" : p.labelFor(ck);
          const hic = head.createSpan("ot-fb-col-icon");
          if (ck === "_other") setIcon(hic, "file");
          else paintIcon(hic, p.iconFor(ck), p.colorFor(ck));
          head.createSpan({ cls: "ot-fb-col-title", text: lbl });
        } else if (boardGroup === "folder") {
          const hic = head.createSpan("ot-fb-col-icon");
          const info = ck !== "/" ? p.nearestIconForFolder(ck, null) : null;
          if (info && p.crumbIconInfo(ck, null, null)) p.paintResolvedIcon(hic, info, "folder", "#8E8E93");
          else setIcon(hic, "folder");
          head.createSpan({ cls: "ot-fb-col-title", text: ck === "/" ? "Vault root" : ck.split("/").pop() });
        } else {
          setIcon(head.createSpan("ot-fb-col-icon"), colIcon);
          head.createSpan({ cls: "ot-fb-col-title", text: ck });
        }
        head.createSpan({ cls: "ot-fb-col-count", text: String(flist.length) });
        const cards = col.createDiv("ot-fb-col-cards");
        for (const f of flist.slice(0, 60)) renderFileCard(cards, f, { compact: true, draggable: boardGroup === "folder" });
        if (flist.length > 60) cards.createDiv({ cls: "ot-bcard-sub", text: `+${flist.length - 60} more` });
        if (boardGroup === "folder" && ck !== "/") {
          wireDrop(col, async (fp) => {
            const af = this.app.vault.getAbstractFileByPath(fp);
            if (!af || !af.extension) return;
            const dest = normalizePath(`${ck}/${af.name}`);
            if (dest === af.path || this.app.vault.getAbstractFileByPath(dest)) return;
            await this.app.fileManager.renameFile(af, dest);
            this.render();
          });
        }
      }
    } else {
      const body = box.createDiv("ot-rel-grid");
      for (const f of sorted.slice(0, this._limit)) renderFileCard(body, f);
      if (sorted.length > this._limit) {
        const more = box.createDiv({ cls: "ot-show-more ot-col-more", text: `Show more (${sorted.length - this._limit} remaining)` });
        more.onclick = () => { this._limit += 80; this.render(); };
      }
    }

    el.scrollTop = scrollTop;
  }
}

/* ───────────────────────────── Navigator view ───────────────────────────── */

class HomeView extends ItemView {
  constructor(leaf, plugin) { super(leaf); this.plugin = plugin; }
  onPaneMenu(menu, source) {
    super.onPaneMenu?.(menu, source);
    const p = this.plugin, has = !!p.homeBannerSrc();
    menu.addSeparator();
    menu.addItem((i) => i.setTitle(has ? "Change banner" : "Add banner").setIcon("image").onClick(() => new TaskBgModal(p, (v) => p.setHomeLook({ homeBanner: v })).open()));
    if (has) menu.addItem((i) => i.setTitle("Reposition & crop banner").setIcon("crop").onClick(() => {
      const box = this.contentEl.querySelector(".ot-home-banner");
      if (box) p.repositionBanner(box, "typefold:home");
    }));
    if (has) menu.addItem((i) => i.setTitle("Remove banner").setIcon("trash-2").onClick(() => p.setHomeLook({ homeBanner: "" })));
    menu.addItem((i) => i.setTitle(p.settings.homeFont ? `Font: ${p.settings.homeFont}` : "Font").setIcon("type").onClick(() => {
      // a menu item has no mouse event to anchor to: open the font menu near the top right
      const r = this.containerEl.getBoundingClientRect();
      p.homeFontMenu({ clientX: r.right - 220, clientY: r.top + 60, preventDefault() {} });
    }));
  }
  getViewType() { return HOME_VIEW; }
  getDisplayText() { return "Home"; }
  getIcon() { return "house"; }
  async onOpen() {
    this.contentEl.addClass("ot-home-root");
    this.render();
    this.registerInterval(window.setInterval(() => { this._greet = null; this.render(); }, 15 * 60 * 1000));
  }

  recentFiles(limit) {
    const p = this.plugin;
    const bases = normalizePath(p.settings.basesFolder || "Typefold") + "/";
    const eligible = this.app.vault.getMarkdownFiles()
      .filter((f) => !f.path.startsWith(bases) && !p.isFolderNote(f) && !p.isTemplate(f) && !p.isArchived(f.path));
    return topRecentFiles(eligible, limit);
  }

  render() {
    const p = this.plugin;
    const el = this.contentEl;
    const scrollTop = el.scrollTop;
    el.empty();
    const wrap = el.createDiv("ot-home");
    if (p.settings.homeFont) wrap.style.setProperty("--ot-home-font", TypefoldPlugin.fontStack(p.settings.homeFont)), wrap.addClass("has-font");

    /* banner (Settings → Home, or the image button next to New) */
    const bsrc = p.homeBannerSrc();
    // a full-width cover runs under the header bar (Home tab only, not embedded dashboards)
    if (this instanceof HomeView) {
      this.containerEl.toggleClass("ot-cover-full", !!bsrc && p.bannerWidthFor("typefold:home") === "full");
      this.containerEl.toggleClass("ot-cover-top", !!bsrc);
    }
    if (bsrc) {
      const box = p.bannerImage(wrap, bsrc, "typefold:home", null);
      box.addClass("ot-home-banner");
      const full = p.bannerWidthFor("typefold:home") === "full";
      if (full) wrap.addClass("has-full-banner");
      if (this instanceof HomeView) {
        // full: across the whole pane up to its top · inside the text: right under the header bar
        const fit = () => {
          const cr = el.getBoundingClientRect();
          if (!cr.width) return;
          const prevMT = box.style.marginTop ? (parseFloat(box.style.marginTop) || 0) : null;
          const prevML = box.style.marginLeft ? (parseFloat(box.style.marginLeft) || 0) : null;
          if (prevMT === null) box.style.marginTop = "0px";
          if (prevML === null) box.style.marginLeft = "0px";
          const curMT = parseFloat(box.style.marginTop) || 0;
          const curML = parseFloat(box.style.marginLeft) || 0;
          const er = box.getBoundingClientRect();
          const naturalTop = er.top - curMT;
          const naturalLeft = er.left - curML;
          const header = full ? 0 : (this.containerEl.querySelector(":scope > .view-header")?.offsetHeight || 0);
          const nextMT = Math.round(-(naturalTop - cr.top + el.scrollTop) + header);
          if (Math.abs(nextMT - curMT) >= 1) box.style.marginTop = `${nextMT}px`;
          if (full) {
            const nextML = Math.round(-(naturalLeft - cr.left));
            const nextW = `${el.clientWidth}px`;
            if (Math.abs(nextML - curML) >= 1) box.style.marginLeft = `${nextML}px`;
            if (box.style.width !== nextW) box.style.width = nextW;
          } else if (box.style.width) {
            box.style.width = "";
          }
        };
        requestAnimationFrame(fit);
        if (!this._homeRO) {
          let hRaf = 0;
          this._homeRO = new ResizeObserver(() => {
            if (hRaf) return;
            hRaf = requestAnimationFrame(() => { hRaf = 0; this._homeFit?.(); });
          });
          this._homeRO.observe(el);
          (p._coverROs ||= new Set()).add(this._homeRO);
        }
        this._homeFit = fit;
      }
      box.oncontextmenu = (evt) => {
        evt.preventDefault();
        const st = p.bannerStyle("typefold:home"), m = new Menu();
        p.addBannerWidthItems(m, "typefold:home");
        m.addSeparator();
        m.addItem((i) => i.setTitle("Change banner").setIcon("image").onClick(() => new TaskBgModal(p, (v) => p.setHomeLook({ homeBanner: v })).open()));
        m.addItem((i) => i.setTitle("Fill").setIcon("maximize").setChecked(st.fit === "fill").onClick(async () => { await p.setBannerStyle("typefold:home", { fit: "fill" }); p.applyBannerStyle(box, "typefold:home"); }));
        m.addItem((i) => i.setTitle("Fit").setIcon("minimize").setChecked(st.fit === "fit").onClick(async () => { await p.setBannerStyle("typefold:home", { fit: "fit" }); p.applyBannerStyle(box, "typefold:home"); }));
        m.addItem((i) => i.setTitle("Reposition & crop").setIcon("crop").onClick(() => p.repositionBanner(box, "typefold:home")));
        p.addBannerBgItems(m, box, "typefold:home");
        if (!p.hasThemeTwin(bsrc)) {
          m.addItem((i) => i.setTitle("Dim in dark mode").setIcon("moon").setChecked(p.settings.homeBannerDim !== false).onClick(async () => {
            p.settings.homeBannerDim = p.settings.homeBannerDim === false;
            await p.saveSettings(false);
          }));
        }
        if (st.x !== 50 || st.y !== 50 || Math.abs(st.zoom - 1) >= 0.005 || st.bg) m.addItem((i) => i.setTitle("Reset crop & style").setIcon("rotate-ccw").onClick(async () => { await p.setBannerStyle("typefold:home", { x: 50, y: 50, zoom: 1, bg: "" }); p.applyBannerStyle(box, "typefold:home"); }));
        m.addSeparator();
        m.addItem((i) => i.setTitle("Remove banner").setIcon("trash-2").onClick(() => p.setHomeLook({ homeBanner: "" })));
        m.showAtMouseEvent(evt);
      };
    }

    /* header */
    const head = wrap.createDiv("ot-home-head");
    const hl = head.createDiv();
    const helloEl = hl.createDiv({ cls: "ot-home-hello", text: this.greeting() });
    helloEl.setAttr("aria-label", "Click for another greeting");
    helloEl.onclick = () => { this._greet = null; helloEl.setText(this.greeting()); };
    const sub = hl.createDiv("ot-home-date");
    sub.createSpan({ text: moment().format("dddd, MMMM D") });
    if (p.settings.showWeather && p.settings.weatherLat != null && p.settings.weatherLon != null) {
      const w = sub.createSpan("ot-home-weather");
      this.weather().then((wx) => {
        if (!wx) return w.remove();
        w.setText(`  ·  ${wx.emoji} ${Math.round(wx.temp)}°  ${p.settings.weatherPlace || ""}`);
        if (!this._greetWx) { this._greetWx = true; this._greet = null; helloEl.setText(this.greeting()); }
      });
    }
    const actions = head.createDiv("ot-home-actions");
    const sb = actions.createDiv("ot-search-btn ot-home-search");
    setIcon(sb.createSpan("ot-search-icon"), "search");
    sb.createSpan({ cls: "ot-search-label", text: "Search notes" });
    if (p.settings.newTabSearch) sb.createSpan({ cls: "ot-kbd", text: "⌘T" });
    sb.onclick = () => new QuickOpenModal(p, null).open();
    const nb = actions.createDiv("ot-new-btn");
    setIcon(nb.createSpan(), "plus");
    nb.createSpan({ text: "New" });
    nb.onclick = () => p.newObjectFlow();
    // Home's look: on the banner's corner (on hover) when there is one; always in Home's ⋯ menu and Settings → Home
    const bannerEl = wrap.querySelector(":scope > .ot-home-banner");
    if (bannerEl) {
      const look = bannerEl.createDiv("ot-home-look");
      for (const t of ["mousedown", "pointerdown", "contextmenu"]) look.addEventListener(t, (e) => e.stopPropagation());
      const lookBtn = (icon, text, onClick) => {
        const b = look.createDiv("ot-home-look-btn");
        setIcon(b.createSpan(), icon);
        b.createSpan({ text });
        b.onclick = (e) => { e.stopPropagation(); onClick(e); };
      };
      lookBtn("image", "Change banner", () => new TaskBgModal(p, (v) => p.setHomeLook({ homeBanner: v })).open());
      if (bannerEl.querySelector("img")) {
        lookBtn("crop", "Crop / Reposition", () => p.repositionBanner(bannerEl, "typefold:home"));
      }
      lookBtn("type", "Font", (evt) => p.homeFontMenu(evt));
    }

    /* object types */
    const sec1 = wrap.createDiv("ot-home-section ot-home-sec-types");
    const t1 = sec1.createDiv("ot-home-title");
    t1.createSpan({ text: "Object types" });
    const addType = t1.createDiv({ cls: "ot-home-new-type", attr: { role: "button", "aria-label": "New type" } });
    setIcon(addType.createSpan("ot-home-new-type-icon"), "plus");
    addType.createSpan({ text: "New type" });
    addType.onclick = () => new NewTypeModal(p).open();
    const toggleOnHome = async (key) => {
      const c = p.conf(key);
      if (c.hideOnHome) delete c.hideOnHome; else c.hideOnHome = true;
      await p.saveSettings(false);
      p.refreshViews();
    };
    this.sectionMenu(t1, [
      ["Notes per card", [0, 1, 3, 5].map((n) => [n ? `${n}` : "None", () => this.setHome({ typeNotes: n }), this.hs().typeNotes === n])],
      ["Show on Home", p.visibleTypes().map((t) => [t.label, () => toggleOnHome(t.key), !p.settings.types[t.key]?.hideOnHome])],
    ]);
    const grid = sec1.createDiv("ot-home-types");
    for (const t of p.visibleTypes().filter((x) => !p.settings.types[x.key]?.hideOnHome)) {
      const card = grid.createDiv("ot-home-type");
      card.style.setProperty("--ot-color", p.colorFor(t.key));
      const top = card.createDiv("ot-home-type-top");
      paintIcon(top.createSpan("ot-home-type-icon"), p.iconFor(t.key), p.colorFor(t.key));
      const nm = top.createDiv("ot-home-type-name");
      nm.createDiv({ text: t.label });
      const files = p.filesFor(t.key);
      nm.createDiv({ cls: "ot-home-type-count", text: `${files.length} notes` });
      const add = top.createDiv("clickable-icon ot-home-type-add");
      setIcon(add, "plus");
      add.setAttr("aria-label", `New ${t.label}`);
      add.onclick = (e) => { e.stopPropagation(); p.createObject(t.key); };
      const recent = card.createDiv("ot-home-type-recent");
      const nNotes = this.hs().typeNotes;
      if (!nNotes) recent.remove();
      topRecentFiles(files, nNotes).forEach((f) => {
        const r = recent.createDiv({ cls: "ot-home-type-note", text: f.basename });
        r.onclick = (e) => { e.stopPropagation(); this.plugin.openFromPanel(f, e); };
      });
      if (!files.length && nNotes) recent.createDiv({ cls: "ot-home-type-note is-empty", text: "No notes yet" });
      card.onclick = () => {
        p.openTypeBase(t.key);
        p.activateView(false).then(() => p.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view?.select?.(t.key, { noOpen: true }));
      };
    }

    /* pinned */
    const pins = p.settings.pinned.map((x) => x.kind === "note" && this.app.vault.getAbstractFileByPath(x.id)).filter(Boolean);
    if (pins.length) {
      const sec = wrap.createDiv("ot-home-section ot-home-sec-pinned");
      sec.createDiv({ cls: "ot-home-title", text: "Pinned" });
      const g = sec.createDiv("ot-home-recent");
      pins.forEach((f) => this.noteCard(g, f));
    }

    /* recently edited */
    const hs = this.hs();
    const sec2 = wrap.createDiv("ot-home-section ot-home-sec-recent");
    const t2 = sec2.createDiv("ot-home-title");
    t2.createSpan({ text: "Recently edited" });
    const vt = t2.createDiv("ot-home-viewtoggle");
    for (const [v, ic, tip] of [["list", "list", "List"], ["cards", "layout-grid", "Cards"]]) {
      const b = vt.createDiv("clickable-icon" + (hs.recentView === v ? " is-active" : ""));
      setIcon(b, ic); b.setAttr("aria-label", tip);
      b.onclick = () => this.setHome({ recentView: v });
    }
    this.sectionMenu(t2, [
      ["Show", [8, 12, 20, 40].map((n) => [`${n} notes`, () => this.setHome({ recentCount: n }), hs.recentCount === n])],
      ["Type tags", [["Show", () => this.setHome({ showTypeChips: true }), hs.showTypeChips], ["Hide", () => this.setHome({ showTypeChips: false }), !hs.showTypeChips]]],
    ]);
    const files = this.recentFiles(hs.recentCount);
    if (hs.recentView === "cards") {
      const rg = sec2.createDiv("ot-home-recent");
      files.forEach((f) => this.noteCard(rg, f));
    } else {
      const lg = sec2.createDiv("ot-home-list");
      files.forEach((f) => this.noteRow(lg, f));
    }
    el.scrollTop = scrollTop;
  }

  hs() { return Object.assign({ recentView: "list", recentCount: 12, typeNotes: 3, showTypeChips: true }, this.plugin.settings.home || {}); }
  async setHome(patch) {
    this.plugin.settings.home = Object.assign(this.hs(), patch);
    await this.plugin.saveSettings(false);
    this.render();
  }
  sectionMenu(titleEl, groups) {
    const b = titleEl.createDiv("clickable-icon ot-home-more");
    setIcon(b, "sliders-horizontal");
    b.setAttr("aria-label", "View options");
    b.onclick = (e) => {
      const m = new Menu();
      groups.forEach(([label, items], gi) => {
        if (gi) m.addSeparator();
        m.addItem((i) => i.setTitle(label).setDisabled(true));
        for (const [t, fn, on] of items) m.addItem((i) => i.setTitle(t).setChecked(!!on).onClick(fn));
      });
      m.showAtMouseEvent(e);
    };
  }

  typeChips(parent, f) {
    const p = this.plugin;
    for (const tk of p.typesOfFile(f)) {
      const chip = parent.createSpan("ot-home-mini-chip");
      chip.style.setProperty("--ot-color", p.colorFor(tk));
      setIcon(chip.createSpan(), p.iconFor(tk));
      chip.createSpan({ text: p.labelFor(tk) });
    }
  }

  noteRow(parent, f) {
    const p = this.plugin;
    const row = parent.createDiv("ot-home-row");
    const tk = p.typeOfFile(f);
    paintIcon(row.createSpan("ot-home-row-icon"), tk ? p.iconFor(tk) : "file-text", tk ? p.colorFor(tk) : "#8E8E93");
    row.createSpan({ cls: "ot-home-row-title", text: f.basename });
    if (this.hs().showTypeChips) this.typeChips(row.createSpan("ot-home-row-chips"), f);
    row.createSpan({ cls: "ot-home-row-path", text: f.parent?.path === "/" ? "" : f.parent?.path });
    row.createSpan({ cls: "ot-home-time", text: moment(f.stat.mtime).fromNow() });
    row.onclick = (e) => this.plugin.openFromPanel(f, e);
    row.onmouseover = (e) => this.app.workspace.trigger("hover-link", { event: e, source: HOME_VIEW, hoverParent: this, targetEl: row, linktext: f.path });
  }

  /* ── greeting & weather ── */
  async weather() {
    const st = this.plugin.settings;
    const c = this.plugin._wx;
    if (c && Date.now() - c.at < 30 * 60 * 1000) return c;
    try {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${st.weatherLat}&longitude=${st.weatherLon}&current=temperature_2m,weather_code,is_day`;
      const j = (await requestUrl({ url })).json?.current;
      if (!j) return null;
      const code = j.weather_code;
      const kind = code === 0 ? "clear" : code <= 3 ? "cloudy" : code <= 48 ? "fog" : code <= 67 || (code >= 80 && code <= 82) ? "rain"
        : code <= 77 || code === 85 || code === 86 ? "snow" : "storm";
      const emoji = { clear: j.is_day ? "☀️" : "🌙", cloudy: "⛅️", fog: "🌫️", rain: "🌧️", snow: "❄️", storm: "⛈️" }[kind];
      this.plugin._wx = { at: Date.now(), kind, temp: j.temperature_2m, emoji };
      return this.plugin._wx;
    } catch (e) { return null; }
  }

  greeting() {
    if (this._greet) return this._greet;
    const name = (this.plugin.settings.userName || "").trim();
    const n = name ? `, ${name}` : "";
    const h = new Date().getHours();
    const day = moment().format("dddd");
    const pool = [];
    if (h < 5) pool.push(`Still up${n}?`, `Burning the midnight oil${n}?`, `Quiet hours${n} — good for deep work.`);
    else if (h < 9) pool.push(`Good morning${n}!`, `Rise and shine${n}!`, `Fresh start${n} ☕️`, `Early bird${n}!`);
    else if (h < 12) pool.push(`Good morning${n}!`, `Hope your morning's going well${n}.`, `Morning${n} — what's first?`);
    else if (h < 14) pool.push(`Good afternoon${n}!`, `Lunch break${n}? 🍜`, `Halfway through the day${n}.`);
    else if (h < 18) pool.push(`Good afternoon${n}!`, `Afternoon focus time${n}.`, `Keep it going${n}!`, `Coffee number two${n}? ☕️`);
    else if (h < 22) pool.push(`Good evening${n}!`, `Winding down${n}?`, `Evening${n} — nice work today.`);
    else pool.push(`Good night${n} 🌙`, `Late session${n}?`, `One more note before bed${n}?`);
    if (day === "Monday") pool.push(`New week${n}. Let's go!`);
    if (day === "Friday") pool.push(`Happy Friday${n}! 🎉`);
    if (day === "Saturday" || day === "Sunday") pool.push(`Happy ${day}${n}!`, `Weekend mode${n} 🌿`);
    const wx = this.plugin._wx;
    if (wx) {
      const t = Math.round(wx.temp);
      const byKind = {
        clear: [`Clear skies today${n} ☀️`, `Lovely weather${n} — ${t}° outside.`],
        cloudy: [`A cloudy one${n} ⛅️`, `Grey skies, bright ideas${n}.`],
        fog: [`Foggy out there${n} 🌫️`],
        rain: [`Rainy day${n} — perfect for reading 🌧️`, `Stay dry${n}! ☔️`],
        snow: [`Snow day${n}! ❄️`, `Stay warm${n} — it's snowing.`],
        storm: [`Stormy out there${n} ⛈️ Stay in and write.`],
      }[wx.kind] || [];
      pool.push(...byKind, ...byKind); // weather lines twice as likely
      if (t <= 0) pool.push(`Bundle up${n} — it's ${t}° 🧣`);
      if (t >= 28) pool.push(`Hot one today${n} (${t}°) 🥵`);
    }
    this._greet = pool[Math.floor(Math.random() * pool.length)];
    return this._greet;
  }

  noteCard(parent, f) {
    const p = this.plugin;
    const card = parent.createDiv("ot-card ot-home-card");
    const cover = card.createDiv("ot-card-cover");
    const tk = p.typeOfFile(f);
    const src = p.thumbnailFor(f);
    if (src) cover.createEl("img", { attr: { src, loading: "lazy" } });
    else paintIcon(cover.createDiv("ot-card-placeholder"), tk ? p.iconFor(tk) : "file-text", tk ? p.colorFor(tk) : "#8E8E93");
    if (tk) cover.style.setProperty("--ot-color", p.colorFor(tk));
    const txt = card.createDiv("ot-card-text");
    txt.createDiv({ cls: "ot-card-title", text: f.basename });
    const meta = txt.createDiv("ot-home-card-meta");
    if (this.hs().showTypeChips) this.typeChips(meta, f);
    meta.createSpan({ cls: "ot-home-time", text: moment(f.stat.mtime).fromNow() });
    card.onclick = (e) => this.plugin.openFromPanel(f, e);
    card.onmouseover = (e) => this.app.workspace.trigger("hover-link", { event: e, source: HOME_VIEW, hoverParent: this, targetEl: card, linktext: f.path });
  }
}

/* Home drawn inside a note's ```typefold-home``` block: same rendering as HomeView */
/* ───────────── Tasks: Month / Week / Day / List, for everything or one object type ───────────── */
class TasksView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.scope = "all";
    this.cursor = moment().startOf("day");
    this.collapsed = new Set(["done"]);
  }
  getViewType() { return TASKS_VIEW; }
  getDisplayText() { return this.scope === "all" ? "Tasks" : `${this.plugin.labelFor(this.scope)} · Tasks`; }
  getIcon() { return "circle-check"; }
  getState() { return { scope: this.scope, date: this.cursor.format("YYYY-MM-DD") }; }
  async setState(state, result) {
    if (state?.scope) this.scope = state.scope;
    if (state?.date) this.cursor = moment(state.date, "YYYY-MM-DD");
    await super.setState(state, result);
    this.leaf.updateHeader?.();
    this.render();
  }
  async onOpen() {
    this.contentEl.addClass("ot-tasks-root");
    this.render();
  }
  prefs() { return this.plugin.taskPrefs(this.scope); }
  async setPref(patch) {
    Object.assign(this.prefs(), patch);
    await this.plugin.saveSettings(false);
    this.render();
  }

  async render() {
    const seq = (this._seq = (this._seq || 0) + 1);
    const p = this.plugin;
    const tasks = (await p.collectTasks()).filter((t) => p.taskInType(t, this.scope));
    if (seq !== this._seq) return; // a newer render started meanwhile
    const pr = this.prefs();
    const mode = pr.mode || "list";
    const scrollTop = this.contentEl.querySelector(".ot-tasks-body")?.scrollTop || 0;
    const root = this.contentEl;
    root.empty();
    this.applyBackground(root, pr.bg);

    const wrap = root.createDiv("ot-tasks-wrap");
    const head = wrap.createDiv("ot-tasks-head");
    const title = head.createDiv("ot-tasks-title");
    paintIcon(title.createSpan(), this.scope === "all" ? "circle-check" : p.iconFor(this.scope), this.scope === "all" ? "#34C759" : p.colorFor(this.scope));
    const name = title.createSpan({ cls: "ot-tasks-name", text: this.scope === "all" ? "Tasks" : p.labelFor(this.scope) });
    setIcon(title.createSpan("ot-tasks-caret"), "chevron-down");
    title.setAttr("aria-label", "Choose object type");
    title.onclick = (evt) => this.scopeMenu(evt);
    const open = tasks.filter((t) => !t.done).length;
    head.createSpan({ cls: "ot-tasks-count", text: `${open} open` });
    head.createDiv("ot-spacer");
    const tn = p.settings.taskSource === "tasknotes" ? p.taskNotes() : null;
    if (tn) {
      const nb = head.createDiv("ot-tasks-new");
      setIcon(nb.createSpan(), "plus");
      nb.createSpan({ text: "New task" });
      nb.onclick = () => this.app.commands.executeCommandById("tasknotes:create-new-task");
    }
    const more = head.createDiv("clickable-icon ot-tasks-more");
    setIcon(more, "more-horizontal");
    more.setAttr("aria-label", "View options");
    more.onclick = (evt) => this.optionsMenu(evt);

    const bar = wrap.createDiv("ot-tasks-bar");
    const seg = bar.createDiv("ot-tasks-seg");
    for (const [m, label] of [["month", "Month"], ["week", "Week"], ["day", "Day"], ["list", "List"]]) {
      const b = seg.createDiv({ cls: "ot-tasks-seg-btn" + (m === mode ? " is-active" : ""), text: label });
      b.onclick = () => this.setPref({ mode: m });
    }
    if (mode !== "list") {
      const nav = bar.createDiv("ot-tasks-nav");
      const unit = mode === "month" ? "month" : mode === "week" ? "week" : "day";
      const step = (n) => { this.cursor = this.cursor.clone().add(n, unit); this.render(); };
      const prev = nav.createDiv("clickable-icon"); setIcon(prev, "chevron-left"); prev.onclick = () => step(-1);
      const today = nav.createDiv({ cls: "ot-tasks-today", text: "Today" });
      today.onclick = () => { this.cursor = moment().startOf("day"); this.render(); };
      const next = nav.createDiv("clickable-icon"); setIcon(next, "chevron-right"); next.onclick = () => step(1);
      nav.createDiv({ cls: "ot-tasks-period", text: this.periodLabel(mode) });
    }

    this.addBoxes = new Map();
    this.dateField = pr.dateField || "any";
    this.addTag = this.scope !== "all" && !/\s/.test(p.labelFor(this.scope)) ? p.labelFor(this.scope) : null;
    const body = wrap.createDiv(`ot-tasks-body ot-tasks-${mode}`);
    const shown = p.settings.taskShowDone ? tasks : tasks.filter((t) => !t.done);
    if (mode === "month") this.renderMonth(body, shown);
    else if (mode === "week") this.renderWeek(body, shown);
    else if (mode === "day") this.renderDay(body, shown);
    else this.renderList(body, tasks);
    if (!tasks.length) {
      const e = body.createDiv("ot-tasks-empty");
      e.setText(tn ? "No tasks here yet."
        : p.settings.taskSource === "tasknotes" ? "Task source is TaskNotes, but the TaskNotes plugin isn't enabled."
        : "No tasks yet. Write “- [ ] something” in any note.");
    }
    body.scrollTop = scrollTop;
  }

  applyBackground(root, bg) {
    root.toggleClass("has-bg", !!bg);
    root.style.removeProperty("--ot-tasks-bg-image");
    root.style.removeProperty("--ot-tasks-bg-color");
    if (!bg) return;
    if (bg.color) root.style.setProperty("--ot-tasks-bg-color", bg.color);
    if (bg.image) {
      let src = bg.image;
      if (!/^https?:\/\//.test(src)) {
        const f = this.app.vault.getAbstractFileByPath(src);
        src = f ? this.app.vault.getResourcePath(f) : null;
      }
      if (src) root.style.setProperty("--ot-tasks-bg-image", `url("${src.replace(/"/g, '\\"')}")`);
    }
  }

  periodLabel(mode) {
    const c = this.cursor;
    if (mode === "month") return c.format("MMMM YYYY");
    if (mode === "day") return c.format("dddd, MMM D");
    const s = this.weekStart(c), e = s.clone().add(6, "day");
    return s.isSame(e, "month") ? `${s.format("MMM D")} – ${e.format("D")}` : `${s.format("MMM D")} – ${e.format("MMM D")}`;
  }
  firstDay() {
    const fd = this.plugin.taskNotes()?.settings?.calendarViewSettings?.firstDay;
    return typeof fd === "number" ? fd : 1;
  }
  weekStart(d) {
    const fd = this.firstDay();
    return d.clone().startOf("day").subtract((d.day() - fd + 7) % 7, "day");
  }
  /** which date places a task: "due", "scheduled", or "any" (due, else scheduled) */
  dateOf(t) {
    const f = this.dateField || "any";
    return f === "due" ? t.due : f === "scheduled" ? t.scheduled : t.due || t.scheduled;
  }
  dateKind(t) {
    const f = this.dateField || "any";
    return f === "any" ? (t.due ? "due" : "scheduled") : f;
  }
  byDay(tasks) {
    const m = new Map();
    for (const t of tasks) {
      const d = this.dateOf(t);
      if (!d) continue;
      if (!m.has(d)) m.set(d, []);
      m.get(d).push(t);
    }
    for (const list of m.values()) list.sort((a, b) => (a.done - b.done) || String(a.time || "99").localeCompare(String(b.time || "99")));
    return m;
  }

  renderMonth(body, tasks) {
    const days = this.byDay(tasks);
    const today = moment().format("YYYY-MM-DD");
    const first = this.cursor.clone().startOf("month");
    const start = this.weekStart(first);
    const weeks = Math.ceil((first.diff(start, "days") + first.daysInMonth()) / 7);
    const grid = body.createDiv("ot-month");
    for (let i = 0; i < 7; i++) grid.createDiv({ cls: "ot-month-dow", text: start.clone().add(i, "day").format("ddd") });
    for (let i = 0; i < weeks * 7; i++) {
      const d = start.clone().add(i, "day"), key = d.format("YYYY-MM-DD");
      const cell = grid.createDiv("ot-month-cell");
      if (!d.isSame(first, "month")) cell.addClass("is-other");
      if (key === today) cell.addClass("is-today");
      cell.createDiv({ cls: "ot-month-num", text: String(d.date()) });
      const list = days.get(key) || [];
      const pills = cell.createDiv("ot-month-pills");
      for (const t of list.slice(0, 3)) this.pill(pills, t);
      if (list.length > 3) pills.createDiv({ cls: "ot-month-more", text: `+${list.length - 3} more` });
      if (list.length) {
        const dots = cell.createDiv("ot-month-dots");
        for (const t of list.slice(0, 4)) dots.createSpan({ cls: "ot-month-dot" + (t.done ? " is-done" : "") });
      }
      cell.onclick = (evt) => {
        if (evt.target.closest(".ot-task-pill")) return;
        this.cursor = d.clone();
        this.setPref({ mode: "day" });
      };
    }
  }

  renderWeek(body, tasks) {
    const days = this.byDay(tasks);
    const today = moment().format("YYYY-MM-DD");
    const start = this.weekStart(this.cursor);
    const cols = body.createDiv("ot-week");
    for (let i = 0; i < 7; i++) {
      const d = start.clone().add(i, "day"), key = d.format("YYYY-MM-DD");
      const col = cols.createDiv("ot-week-col");
      if (key === today) col.addClass("is-today");
      const h = col.createDiv("ot-week-head");
      h.createSpan({ cls: "ot-week-dow", text: d.format("ddd") });
      h.createSpan({ cls: "ot-week-num", text: String(d.date()) });
      h.onclick = () => { this.cursor = d.clone(); this.setPref({ mode: "day" }); };
      const list = col.createDiv("ot-week-list");
      for (const t of days.get(key) || []) this.taskRow(list, t, { compact: true, hideDate: true });
      this.addSlot("w-" + key, list, key);
      col.ondblclick = (evt) => { if (!evt.target.closest(".ot-task-row, .ot-task-add, .ot-week-head")) this.startAdd("w-" + key, key); };
    }
  }

  renderDay(body, tasks) {
    const key = this.cursor.format("YYYY-MM-DD");
    const isToday = this.cursor.isSame(moment(), "day");
    if (isToday) {
      const overdue = tasks.filter((t) => !t.done && this.dateOf(t) && this.dateOf(t) < key);
      if (overdue.length) this.group(body, "overdue", "Overdue", overdue, { warn: true });
    }
    const list = this.byDay(tasks).get(key) || [];
    this.group(body, "day", isToday ? "Today" : this.cursor.format("dddd"), list, { hideDate: true, always: true, addDate: key });
  }

  renderList(body, all) {
    const p = this.plugin;
    const today = moment().startOf("day");
    const key = (d) => d.format("YYYY-MM-DD");
    const t0 = key(today), t1 = key(today.clone().add(1, "day")), t7 = key(today.clone().add(7, "day"));
    const open = all.filter((t) => !t.done);
    const sortD = (a, b) => String(this.dateOf(a)).localeCompare(String(this.dateOf(b))) || String(a.time || "99").localeCompare(String(b.time || "99"));
    const g = (fn) => open.filter(fn).sort(sortD);
    this.group(body, "overdue", "Overdue", g((t) => this.dateOf(t) && this.dateOf(t) < t0), { warn: true });
    this.group(body, "today", "Today", g((t) => this.dateOf(t) === t0), { hideDate: true, always: true, addDate: t0 });
    this.group(body, "tomorrow", "Tomorrow", g((t) => this.dateOf(t) === t1), { hideDate: true, addDate: t1 });
    this.group(body, "week", "Next 7 days", g((t) => this.dateOf(t) > t1 && this.dateOf(t) <= t7));
    this.group(body, "later", "Later", g((t) => this.dateOf(t) > t7));
    this.group(body, "nodate", "No date", open.filter((t) => !this.dateOf(t)).sort((a, b) => b.file.stat.mtime - a.file.stat.mtime), { addDate: null });
    if (p.settings.taskShowDone) {
      const done = all.filter((t) => t.done).sort((a, b) => b.file.stat.mtime - a.file.stat.mtime);
      this.group(body, "done", "Completed", done);
    }
  }

  group(body, id, label, list, opts = {}) {
    if (!list.length && !opts.always) return;
    const sec = body.createDiv("ot-tasks-group");
    const h = sec.createDiv("ot-tasks-group-head" + (opts.warn ? " is-warn" : ""));
    const chev = h.createSpan("ot-tasks-chev");
    setIcon(chev, this.collapsed.has(id) ? "chevron-right" : "chevron-down");
    h.createSpan({ text: label });
    h.createSpan({ cls: "ot-tasks-group-n", text: String(list.length) });
    h.onclick = () => { this.collapsed.has(id) ? this.collapsed.delete(id) : this.collapsed.add(id); this.render(); };
    const addable = opts.addDate !== undefined;
    if (addable) {
      const plus = h.createSpan("clickable-icon ot-tasks-group-add");
      setIcon(plus, "plus");
      plus.setAttr("aria-label", "Add a task here");
      plus.onclick = (evt) => { evt.stopPropagation(); this.startAdd(id, opts.addDate); };
      sec.ondblclick = (evt) => {
        if (evt.target.closest(".ot-task-row, .ot-task-pill, .ot-task-add, .ot-tasks-group-head")) return;
        this.startAdd(id, opts.addDate);
      };
    }
    if (this.collapsed.has(id)) return;
    const box = sec.createDiv("ot-tasks-list");
    if (!list.length) box.createDiv({ cls: "ot-tasks-none", text: addable ? "Nothing yet — double-click to add." : "Nothing scheduled." });
    for (const t of list) this.taskRow(box, t, opts);
    if (addable) this.addSlot(id, box, opts.addDate);
  }

  /* ── double-click a place to add a task there, with that place's date ── */
  addState() { return (this._addState ||= {}); }
  startAdd(id, date) {
    const st = this.addState();
    if (this.collapsed?.has(id)) { this.collapsed.delete(id); st.open = id; this.render(); return; }
    const box = this.addBoxes?.get(id);
    if (box) this.inlineAdd(box, date, id);
    else { st.open = id; this.render(); }
  }
  addSlot(id, box, date) {
    (this.addBoxes ||= new Map()).set(id, box);
    const st = this.addState();
    // reopen after adding, and survive redraws (vault changes redraw the list while you type)
    if (st.open === id || st.active === id) { st.open = null; this.inlineAdd(box, date, id); }
  }
  inlineAdd(box, date, id) {
    activeDocument.querySelectorAll(".ot-task-add.is-inline").forEach((e) => e.remove());
    if (this.addState().active && this.addState().active !== id) this.addState().draft = "";
    box.querySelector(".ot-tasks-none")?.addClass("is-hidden");
    const row = box.createDiv("ot-task-add is-inline");
    setIcon(row.createSpan("ot-task-add-icon"), "plus");
    const tnOn = this.plugin.settings.taskSource === "tasknotes" && this.plugin.taskNotes();
    const when = date ? (date === moment().format("YYYY-MM-DD") ? "today" : moment(date, "YYYY-MM-DD").format("ddd, MMM D")) : null;
    const input = row.createEl("input", { type: "text", attr: {
      placeholder: when ? `New task for ${when}${tnOn ? " — “3pm #school”" : ""}` : `New task${tnOn ? " — “Call mom tomorrow #family”" : ""}`,
      enterkeyhint: "done" } });
    const st = this.addState();
    st.active = id;
    if (st.draft) input.value = st.draft;
    input.oninput = () => { st.draft = input.value; };
    window.setTimeout(() => { input.focus(); row.scrollIntoView?.({ block: "nearest" }); }, 0);
    let busy = false;
    const close = () => { st.active = null; st.draft = ""; row.remove(); box.querySelector(".ot-tasks-none")?.removeClass("is-hidden"); };
    input.onkeydown = async (evt) => {
      if (evt.key === "Escape") { evt.preventDefault(); close(); return; }
      if (evt.key !== "Enter" || evt.isComposing || !input.value.trim()) return;
      evt.preventDefault();
      busy = true;
      const text = input.value;
      input.value = ""; st.draft = ""; input.disabled = true;
      try {
        await this.plugin.addTask(text, { date, tag: this.addTag || null, field: this.dateField });
        st.open = id; // keep the input open for the next one
      } catch (e) { new Notice(`Couldn't add the task: ${e.message || e}`); st.draft = text; }
      window.setTimeout(() => this.render(), 400);
    };
    input.onblur = () => window.setTimeout(() => {
      if (!row.isConnected) return; // redrawn: the new copy takes over
      if (busy) return;
      if (!input.value.trim()) close(); else st.active = null; // keep the draft, but don't reopen it by itself
    }, 150);
  }

  check(parent, t) {
    const c = parent.createDiv("ot-task-check" + (t.done ? " is-done" : ""));
    if (t.statusColor && !t.done) c.style.setProperty("--ot-status", t.statusColor);
    if (t.done) setIcon(c, "check");
    c.setAttr("aria-label", t.done ? "Mark as not done" : "Mark as done");
    c.onclick = async (evt) => {
      evt.stopPropagation();
      c.addClass("is-busy");
      try { await this.plugin.toggleTask(t); } catch (e) { new Notice(`Couldn't update the task: ${e.message || e}`); }
      window.setTimeout(() => this.render(), 350);
    };
    return c;
  }

  pill(parent, t) {
    const el = parent.createDiv("ot-task-pill" + (t.done ? " is-done" : ""));
    if (t.prioColor) el.style.setProperty("--ot-prio", t.prioColor);
    this.check(el, t);
    el.createSpan({ cls: "ot-task-pill-text", text: (t.time ? t.time + " " : "") + t.title });
    this.bindTask(el, t);
  }

  taskRow(parent, t, opts = {}) {
    const row = parent.createDiv("ot-task-row" + (t.done ? " is-done" : "") + (opts.compact ? " is-compact" : ""));
    this.check(row, t);
    const main = row.createDiv("ot-task-main");
    main.createDiv({ cls: "ot-task-title", text: t.title });
    const meta = main.createDiv("ot-task-meta");
    const d = this.dateOf(t);
    if (d && !opts.hideDate) {
      const m = moment(d, "YYYY-MM-DD");
      const overdue = !t.done && m.isBefore(moment(), "day");
      const de = meta.createSpan("ot-task-date" + (overdue ? " is-overdue" : ""));
      setIcon(de.createSpan("ot-task-mi"), this.dateKind(t) === "due" ? "calendar" : "calendar-clock");
      de.setAttr("aria-label", this.dateKind(t) === "due" ? "Due" : "Scheduled");
      de.createSpan({ text: m.isSame(moment(), "year") ? m.format("MMM D") : m.format("MMM D, YYYY") });
    }
    if (t.prioColor) {
      const pf = meta.createSpan("ot-task-prio");
      pf.style.setProperty("--ot-prio", t.prioColor);
      setIcon(pf, "flag");
      pf.setAttr("aria-label", `Priority: ${t.prioLabel || ""}`);
    }
    if (t.time) {
      const te = meta.createSpan("ot-task-date");
      setIcon(te.createSpan("ot-task-mi"), "clock");
      te.createSpan({ text: t.time });
    }
    const notes = t.kind === "cb" ? [t.file] : t.notes;
    for (const f of notes.slice(0, 2)) {
      const ne = meta.createSpan("ot-task-note");
      setIcon(ne.createSpan("ot-task-mi"), "file-text");
      ne.createSpan({ text: f.basename });
      ne.onclick = (evt) => { evt.stopPropagation(); this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(f); };
    }
    for (const tag of t.tags.slice(0, opts.compact ? 2 : 4)) meta.createSpan({ cls: "ot-task-tag", text: "#" + tag });
    if (!meta.childElementCount) meta.remove();
    this.bindTask(row, t);
  }

  bindTask(el, t) {
    el.onclick = (evt) => this.plugin.openTask(t, Keymap.isModEvent(evt));
    el.oncontextmenu = (evt) => {
      evt.preventDefault();
      const tn = this.plugin.taskNotes();
      if (t.kind === "tn" && tn?.api?.buildTaskContextMenu) {
        tn.api.buildTaskContextMenu({ taskPath: t.file.path, onUpdate: () => this.render() }).then((cm) => {
          cm.menu.addSeparator();
          cm.menu.addItem((i) => { i.setTitle("Delete task").setIcon("trash-2").onClick(() => this.confirmDelete(t)); i.setWarning?.(true); });
          cm.show(evt);
        }).catch(() => this.basicMenu(evt, t));
      } else this.basicMenu(evt, t);
    };
  }
  basicMenu(evt, t) {
    const m = new Menu();
    m.addItem((i) => i.setTitle(t.done ? "Mark as not done" : "Mark as done").setIcon("check").onClick(async () => { await this.plugin.toggleTask(t); this.render(); }));
    m.addItem((i) => i.setTitle("Open note").setIcon("file-text").onClick(() => this.plugin.openTask(t)));
    m.addItem((i) => i.setTitle("Open in new tab").setIcon("file-plus").onClick(() => this.plugin.openTask(t, "tab")));
    m.addSeparator();
    m.addItem((i) => { i.setTitle("Delete task").setIcon("trash-2").onClick(() => this.confirmDelete(t)); i.setWarning?.(true); });
    m.showAtMouseEvent(evt);
  }
  confirmDelete(t) {
    const what = t.kind === "tn" ? `The task note “${t.file.basename}” goes to the trash.` : `The line is removed from “${t.file.basename}”.`;
    new ConfirmModal(this.plugin, `Delete “${t.title}”?`, what, "Delete", async () => {
      try { await this.plugin.deleteTask(t); new Notice(`Deleted “${t.title}”.`); }
      catch (e) { new Notice(`Couldn't delete: ${e.message || e}`); }
      window.setTimeout(() => this.render(), 300);
    }).open();
  }

  scopeMenu(evt) {
    const p = this.plugin;
    const m = new Menu();
    const go = (k) => { this.scope = k; this.leaf.updateHeader?.(); this.app.workspace.requestSaveLayout?.(); this.render(); };
    m.addItem((i) => i.setTitle("All tasks").setIcon("circle-check").setChecked(this.scope === "all").onClick(() => go("all")));
    m.addSeparator();
    for (const t of p.visibleTypes()) m.addItem((i) => i.setTitle(t.label).setIcon(p.iconFor(t.key)).setChecked(this.scope === t.key).onClick(() => go(t.key)));
    m.showAtMouseEvent(evt);
  }

  optionsMenu(evt) {
    const p = this.plugin, pr = this.prefs();
    const m = new Menu();
    m.addItem((i) => i.setTitle("Show completed").setIcon("check-check").setChecked(!!p.settings.taskShowDone).onClick(async () => {
      p.settings.taskShowDone = !p.settings.taskShowDone;
      if (p.settings.taskShowDone) this.collapsed.delete("done");
      await p.saveSettings(false); this.render();
    }));
    m.addSeparator();
    for (const [v, t, ic] of [["due", "By due date", "calendar"], ["scheduled", "By scheduled date", "calendar-clock"], ["any", "Due, else scheduled", "calendar-range"]])
      m.addItem((i) => i.setTitle(t).setIcon(ic).setChecked((pr.dateField || "any") === v).onClick(() => this.setPref({ dateField: v })));
    m.addSeparator();
    m.addItem((i) => i.setTitle("Background image…").setIcon("image").onClick(() =>
      new TaskBgModal(p, (img) => this.setPref({ bg: { ...(pr.bg?.color ? { color: pr.bg.color } : {}), image: img } })).open()));
    m.addItem((i) => {
      i.setTitle("Background color").setIcon("palette");
      const sub = i.setSubmenu?.();
      if (!sub) { i.onClick(() => this.setPref({ bg: { color: COLORS[6].hex } })); return; }
      for (const c of COLORS) sub.addItem((s) => s.setTitle(c.name).setChecked(pr.bg?.color === c.hex && !pr.bg?.image).onClick(() => this.setPref({ bg: { color: c.hex } })));
    });
    if (pr.bg) m.addItem((i) => i.setTitle("Remove background").setIcon("x").onClick(() => this.setPref({ bg: null })));
    if (p.settings.taskSource === "tasknotes" && p.taskNotes()) {
      m.addSeparator();
      m.addItem((i) => i.setTitle("Open TaskNotes calendar").setIcon("calendar-range").onClick(() => this.app.commands.executeCommandById("tasknotes:open-advanced-calendar-view")));
    }
    m.showAtMouseEvent(evt);
  }
}

class HomeEmbed extends MarkdownRenderChild {
  constructor(el, plugin) { super(el); this.plugin = plugin; this.app = plugin.app; this.contentEl = el; }
  onload() {
    this.contentEl.addClass("ot-home-root", "ot-home-embed");
    this.plugin.homeEmbeds.add(this);
    this.render();
    this.registerInterval(window.setInterval(() => { this._greet = null; this.render(); }, 15 * 60 * 1000));
  }
  onunload() { this.plugin.homeEmbeds.delete(this); }
}
for (const k of Object.getOwnPropertyNames(HomeView.prototype)) {
  if (!["constructor", "getViewType", "getDisplayText", "getIcon", "onOpen"].includes(k)) HomeEmbed.prototype[k] = HomeView.prototype[k];
}

class TypefoldView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.selected = null;
    this.query = "";
    this.split = false;
  }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return "Typefold"; }
  getIcon() { return "layout-grid"; }
  getState() { return { selected: this.selected }; }
  async setState(state, result) {
    if (state && "selected" in state) this.selected = state.selected;
    this.render();
    return super.setState(state, result);
  }

  async onOpen() {
    this.contentEl.addClass("ot-root");
    this.multiSel = new Set();
    this.lastAnchorPath = null;
    this.registerDomEvent(document, "keydown", (e) => {
      if (e.key === "Escape" && this.multiSel?.size) this.clearMultiSel();
    });
    let resizeRaf = 0;
    this.resizeObs = new ResizeObserver(() => {
      if (resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        if (!this.contentEl.isConnected) return;
        const w = this.contentEl.clientWidth;
        const split = !Platform.isPhone && w >= 320;
        if (split !== this.split) { this.split = split; this.render(); return; }
        if (split) {
          const nav = this.contentEl.querySelector(":scope > .ot-nav-pane");
          if (nav) nav.style.width = this.clampedNavWidth(w) + "px";
        }
      });
    });
    this.resizeObs.observe(this.contentEl);
    if (!this.selected && this.plugin.settings.lastSelected) this.selected = this.plugin.settings.lastSelected;
    this.render();
  }
  async onClose() { this.resizeObs?.disconnect(); this._pvIO?.disconnect(); }

  clearMultiSel() {
    if (!this.multiSel?.size) return;
    this.multiSel.clear();
    this.syncMultiSelDom();
  }
  syncMultiSelDom() {
    this.contentEl.querySelectorAll(".ot-selectable-file").forEach((el) => {
      el.toggleClass("is-multi-selected", !!this.multiSel?.has(el.dataset.path));
    });
  }
  selectedFiles() {
    const out = [];
    for (const p of this.multiSel || []) {
      const f = this.app.vault.getAbstractFileByPath(p);
      if (f && f.extension) out.push(f);
    }
    return out;
  }
  async moveFilesToFolder(files, targetFolderPath) {
    const dir = targetFolderPath && targetFolderPath !== "/" ? normalizePath(targetFolderPath) : "";
    let moved = 0, skipped = 0;
    for (const f of files) {
      const dest = normalizePath(`${dir ? dir + "/" : ""}${f.name}`);
      if (dest === f.path) continue;
      if (this.app.vault.getAbstractFileByPath(dest)) { skipped++; continue; }
      try { await this.app.fileManager.renameFile(f, dest); moved++; } catch (e) { skipped++; }
    }
    this.clearMultiSel();
    this.plugin.rebuild();
    if (moved) new Notice(`Moved ${moved} ${moved === 1 ? "file" : "files"}${skipped ? ` (${skipped} skipped)` : ""}.`);
    else if (skipped) new Notice(`Could not move ${skipped} ${skipped === 1 ? "file" : "files"} (name conflict).`);
  }

  select(key, opts = {}) {
    if (key === "smart:tasks" && this.plugin.calendarMerged()) key = "smart:calendar";
    this._preferSelected = true;
    this.listLimit = 0;
    this.plugin.settings.lastSelected = key;
    this.plugin.saveSettingsDeferred();
    let forcedOpen = false;
    const autoExpand = key === "smart:inbox" || key === "smart:calendar" || key === "smart:tasks";
    if (autoExpand) {
      this.selected = key;
      if (this.plugin.settings.listClosed) {
        this.setListClosed(false);
        forcedOpen = true;
      } else {
        try {
          const st = this.plugin.settings;
          const ls = this.app.workspace.leftSplit;
          const minWide = Math.max(360, (st.navWidth || 230) + 180);
          if (ls && this.contentEl.closest(".mod-left-split") && (ls.size || 0) < minWide) {
            const targetWide = (st.sidebarWide && st.sidebarWide >= minWide && st.sidebarWide < 900)
              ? st.sidebarWide
              : Math.max(minWide, (st.navWidth || 230) + 220);
            ls.setSize(targetWide);
            if (!Platform.isPhone) this.split = true;
          }
        } catch (e) {}
      }
    }
    this.selected = key;
    this.query = "";
    const fk = this.plugin.parseFolderKey(key);
    if (fk) {
      const note = this.plugin.folderNoteOf(fk.path);
      if (note && !opts.noOpen) this.plugin.openFromPanel(note, opts.evt);
    } else if (key?.startsWith("tag:") && !opts.noOpen) {
      this.plugin.openTagView(key.slice(4), opts.evt ? Keymap.isModEvent(opts.evt) : false);
    } else if (key?.startsWith("file:") && !opts.noOpen) {
      this.plugin.openCollectionView(key, opts.evt ? Keymap.isModEvent(opts.evt) : false);
    } else if (key && !key.includes(":") && !opts.noOpen) {
      if (this.plugin.typePagesAllowed(key)) this.plugin.openTypeBase(key, opts.evt ? Keymap.isModEvent(opts.evt) : false);
      else {
        const root = this.plugin.typeRoot(key);
        const fnote = root && this.plugin.folderNoteOf(root);
        if (fnote) this.plugin.openFromPanel(fnote, opts.evt);
        else if (this.plugin.settings.listClosed) { this.setListClosed(false); forcedOpen = true; }
      }
    }
    if (forcedOpen) return;
    if (!opts.expChanged && this.plugin.settings.listClosed) {
      this.markActive();
      return;
    }
    if (!opts.expChanged && this.split && !this.plugin.settings.listClosed) {
      const lp = this.contentEl.querySelector(".ot-list-pane");
      if (lp && this.contentEl.querySelector(".ot-nav-pane")) { lp.empty(); this.renderList(lp); this.markActive(); return; }
    }
    this.render();
  }

  render() {
    const el = this.contentEl;
    this._pvIO?.disconnect(); this._pvIO = null; // rows from the last draw are gone
    const navScroll = el.querySelector(".ot-nav-pane .ot-scroll")?.scrollTop || 0;
    const listScroll = el.querySelector(".ot-list-pane .ot-list")?.scrollTop || 0;
    el.empty();
    el.toggleClass("ot-split", this.split);
    const listClosed = !!this.plugin.settings.listClosed;
    el.toggleClass("ot-list-closed", listClosed);
    if (this.split && !listClosed) {
      const nav = el.createDiv("ot-pane ot-nav-pane");
      nav.style.width = this.clampedNavWidth(el.clientWidth) + "px";
      this.renderNav(nav);
      this.renderDivider(el.createDiv("ot-divider"), nav);
      this.renderList(el.createDiv("ot-pane ot-list-pane"));
    } else if (listClosed) {
      this.renderNav(el.createDiv("ot-pane ot-nav-pane"));
    } else if (this.selected) {
      this.renderList(el.createDiv("ot-pane ot-list-pane"), true);
    } else {
      this.renderNav(el.createDiv("ot-pane ot-nav-pane"));
    }
    const ns = el.querySelector(".ot-nav-pane .ot-scroll"); if (ns) ns.scrollTop = navScroll;
    const ls = el.querySelector(".ot-list-pane .ot-list"); if (ls) ls.scrollTop = listScroll;
    this.markActive();
  }

  /** re-render only the right-side note list pane without tearing down the sidebar tree */
  renderListOnly() {
    const lp = this.contentEl.querySelector(":scope > .ot-list-pane");
    if (!lp) return;
    this._pvIO?.disconnect(); this._pvIO = null;
    const listScroll = lp.querySelector(".ot-list")?.scrollTop || 0;
    lp.empty();
    this.renderList(lp, !this.split);
    const ls = lp.querySelector(".ot-list"); if (ls) ls.scrollTop = listScroll;
    this.markActive();
  }

  async setListClosed(v) {
    const st = this.plugin.settings;
    if (v) this._preferSelected = false;
    try {
      const ls = this.app.workspace.leftSplit;
      if (ls && this.contentEl.closest(".mod-left-split")) {
        const navW = st.navWidth || 230;
        if (v) {
          if (ls.size && ls.size >= Math.max(320, navW + 120)) st.sidebarWide = ls.size;
          ls.setSize(navW + 16);
        } else {
          const minWide = Math.max(360, navW + 180);
          const targetWide = (st.sidebarWide && st.sidebarWide >= minWide && st.sidebarWide < 900)
            ? st.sidebarWide
            : Math.max(minWide, navW + 220);
          ls.setSize(targetWide);
          if (!Platform.isPhone && targetWide >= 320) this.split = true;
        }
      }
    } catch (e) {}
    this.plugin.settings.listClosed = v;
    await this.plugin.saveSettings(false);
    this.render();
  }

  clampedNavWidth(totalWidth) {
    const pref = this.plugin.settings.navWidth || 230;
    if (!totalWidth || totalWidth <= 0) return pref;
    const maxForSplit = Math.max(130, totalWidth - 160);
    return Math.max(130, Math.min(pref, maxForSplit));
  }

  renderDivider(div, nav) {
    div.onmousedown = (e) => {
      e.preventDefault();
      const startX = e.clientX, startW = nav.offsetWidth;
      const move = (ev) => {
        const total = this.contentEl.clientWidth || 600;
        const maxW = Math.min(400, Math.max(130, total - 150));
        const w = Math.max(130, Math.min(maxW, startW + ev.clientX - startX));
        nav.style.width = w + "px";
        this.plugin.settings.navWidth = w;
      };
      const up = () => {
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
        this.plugin.saveSettings(false);
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    };
  }

  /* ── left pane ── */
  renderNav(pane) {
    const p = this.plugin;
    const top = pane.createDiv("ot-nav-top");
    const newBtn = top.createDiv("ot-new-btn");
    setIcon(newBtn.createSpan("ot-new-icon"), "plus");
    newBtn.createSpan({ text: "New" });
    newBtn.setAttr("aria-label", "New note (right-click for options)");
    newBtn.onclick = () => p.createNoteFromNewButton(this);
    newBtn.oncontextmenu = (evt) => {
      evt.preventDefault();
      const m = new Menu();
      m.addItem((i) => i.setTitle("New note").setIcon("square-pen").onClick(() => p.createNoteFromNewButton(this)));
      m.addItem((i) => i.setTitle("New object (choose type)…").setIcon("shapes").onClick(() => p.newObjectFlow()));
      m.addItem((i) => i.setTitle("New folder").setIcon("folder-plus").onClick(() => p.newFolderIn(p.resolveNewNoteFolder(this))));
      m.showAtMouseEvent(evt);
    };
    const search = top.createDiv("ot-search-btn");
    setIcon(search.createSpan("ot-search-icon"), "search");
    search.createSpan({ cls: "ot-search-label", text: "Search" });
    if (this.plugin.settings.newTabSearch) search.createSpan({ cls: "ot-kbd", text: "⌘T" });
    // Typefold's own search panel: the core Quick switcher may be turned off
    search.onclick = () => new QuickOpenModal(this.plugin, null).open();
    if (this.plugin.settings.listClosed) {
      const open = top.createDiv("clickable-icon ot-list-toggle");
      setIcon(open, "panel-right-open");
      open.setAttr("aria-label", "Show note list");
      open.onclick = () => this.setListClosed(false);
    }

    const scroll = pane.createDiv("ot-scroll");
    p.bindExternalDrop(scroll, () => "/");
    // right-click on empty space: new note / folder at the top of the vault
    scroll.oncontextmenu = (evt) => {
      if (evt.target.closest(".ot-nav-row, .ot-section-title, .ot-fold-title")) return;
      evt.preventDefault();
      const m = new Menu();
      m.addItem((i) => i.setTitle("New note").setIcon("square-pen").onClick(() => p.newNoteIn(p.settings.defaultFolder || "/")));
      m.addItem((i) => i.setTitle("New folder").setIcon("folder-plus").onClick(() => p.newFolderIn("/")));
      m.addSeparator();
      m.addItem((i) => i.setTitle("New object type…").setIcon("shapes").onClick(() => new NewTypeModal(p).open()));
      m.showAtMouseEvent(evt);
    };
    const row = (parent, key, label, opts = {}) => {
      const r = parent.createDiv("ot-nav-row");
      if (key) r.dataset.navKey = key;
      if (key === this.selected) r.addClass("is-selected");
      const tile = paintIcon(r.createSpan(), opts.icon || p.iconFor(key), opts.color || p.colorFor(key));
      if (key && !key.includes(":") && !opts.icon && !p.settings.types[key]?.icon) {
        const folders = p.typeFolders(key);
        const iz = folders.length === 1 && p.iconizeInfo(folders[0]);
        if (iz) p.drawIconize(tile, { name: iz.name, color: iz.color || p.colorFor(key) });
      }
      r.createSpan({ cls: "ot-nav-label", text: label });
      if (p.settings.showCounts && opts.count != null) r.createSpan({ cls: "ot-count", text: String(opts.count) });
      r.onclick = opts.onClick || ((evt) => this.select(key, { evt }));
      r.oncontextmenu = (evt) => (opts.menu ? opts.menu(evt) : this.typeMenu(evt, key));
      return r;
    };
    const section = (title) => {
      const s = scroll.createDiv("ot-section");
      s.createDiv({ cls: "ot-section-title", text: title });
      return s;
    };

    if (p.settings.showSmart) {
      const s = scroll.createDiv("ot-section ot-smart");
      const shown = p.settings.smartItems || SMART.map((x) => x.key);
      for (const sm of SMART.filter((x) => shown.includes(x.key) && !(x.key === "smart:tasks" && p.calendarMerged()))) {
        const r = row(s, sm.key, p.labelFor(sm.key), { icon: sm.icon, color: "#8E8E93", menu: (e) => {
          const m = new Menu();
          m.addItem((i) => i.setTitle(`Hide “${sm.label}”`).setIcon("eye-off").onClick(async () => {
            p.settings.smartItems = shown.filter((k) => k !== sm.key); await p.saveSettings(false); this.render();
          }));
          m.showAtMouseEvent(e);
        } });
        if (sm.key === "smart:home") r.onclick = (evt) => p.openHome(Keymap.isModEvent(evt));
      }
    }

    const pins = p.settings.pinned.filter((x) => x.kind === "type" ? p.index.has(x.id) || p.special(x.id) : this.app.vault.getAbstractFileByPath(x.id));
    if (pins.length) {
      const s = section("Pinned");
      for (const pin of pins) {
        if (pin.kind === "type") row(s, pin.id, p.labelFor(pin.id));
        else {
          const f = this.app.vault.getAbstractFileByPath(pin.id);
          const tk = p.typeOfFile(f);
          const li = p.linkIconFor(f.path, "");
          const r = row(s, null, f.basename, {
            icon: li?.icon || (tk ? p.iconFor(tk) : "file-text"), color: li?.color || (tk ? p.colorFor(tk) : "#8E8E93"),
            onClick: (evt) => this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(f),
            menu: (evt) => this.noteMenu(evt, f),
          });
          if (li?.iconize) { const ic = r.querySelector(".ot-icon"); if (ic) p.paintResolvedIcon(ic, li, "file-text", "#8E8E93"); }
          r.dataset.path = f.path;
          if (this.app.workspace.getActiveFile() === f) r.addClass("is-active-note");
        }
      }
    }

    if (p.settings.showFavorites) this.renderFavorites(scroll);
    if (p.settings.showRecents) this.renderRecents(scroll);

    const ts = section("Object Types");
    const titleEl = ts.querySelector(".ot-section-title");
    const anyOpen = Object.keys(p.settings.expanded || {}).length > 0;
    const toggleAll = titleEl.createSpan("clickable-icon ot-section-add ot-toggle-all");
    setIcon(toggleAll, anyOpen ? "chevrons-down-up" : "chevrons-up-down");
    toggleAll.setAttr("aria-label", anyOpen ? "Collapse all folders" : "Expand all folders");
    toggleAll.setAttr("role", "button");
    toggleAll.onclick = async () => {
      if (anyOpen) p.settings.expanded = {};
      else {
        const ex = (p.settings.expanded = {});
        for (const t of p.visibleTypes()) {
          ex[t.key] = true;
          const walk = (folder) => {
            for (const [path] of p.subfolders(t.key, folder)) { ex[p.folderKey(t.key, path)] = true; walk(path); }
          };
          walk(p.typeRoot(t.key));
        }
      }
      await p.saveSettings(false);
      this.render();
    };
    const addType = titleEl.createSpan("clickable-icon ot-section-add");
    setIcon(addType, "plus");
    addType.setAttr("aria-label", "New object type");
    addType.setAttr("role", "button");
    addType.onclick = () => new NewTypeModal(p).open();
    const types = this.foldTitle(ts, "types") ? [] : p.visibleTypes();
    if (!types.length && !p.settings.closedSections?.types) ts.createDiv({ cls: "ot-empty", text: `No notes with a "${p.prop}" property yet.` });
    for (const t of types) {
      const r = this.makeSortable(row(ts, t.key, t.label, { count: t.count }), t.key, types) || null;
      this.renderFolderTree(ts, t.key, p.typeRoot(t.key), 1, ts.lastElementChild);
    }

    this.renderArchive(scroll);

    if (p.settings.showFiles) {
      const fs = section("Files");
      const filesClosed = this.foldTitle(fs, "files");
      for (const t of filesClosed ? [] : p.visibleTypes({ files: true })) {
        const r = row(fs, t.key, t.label, { count: t.count });
        p.bindExternalDrop(r, () => p.typeRoot(t.key), { cls: "ot-drop-folder" });
        this.renderFolderTree(fs, t.key, p.typeRoot(t.key), 1, r);
      }
      for (const fc of filesClosed ? [] : FILE_COLLECTIONS) {
        const r = row(fs, fc.key, fc.label, { count: p.settings.showCounts ? p.filesFor(fc.key).length : null });
        if (fc.key === "file:tags") this.renderTagTree(fs, null, 1, r);
      }
    }

    const foot = pane.createDiv("ot-nav-foot");
    const vault = foot.createDiv("ot-vault");
    setIcon(vault.createSpan("ot-foot-icon"), "lightbulb");
    vault.createSpan({ cls: "ot-vault-name", text: this.app.vault.getName() });
    setIcon(vault.createSpan("ot-foot-chevron"), "chevrons-up-down");
    vault.onclick = () => { try { this.app.openVaultChooser(); } catch (e) {} };
    foot.createDiv("ot-spacer");
    const btn = (icon, label, fn) => {
      const b = foot.createDiv("clickable-icon ot-foot-btn");
      setIcon(b, icon);
      b.setAttr("aria-label", label);
      b.onclick = fn;
    };
    btn("settings", "Settings", () => this.app.commands.executeCommandById("app:open-settings"));
    btn(document.body.hasClass("theme-dark") ? "sun" : "moon", "Toggle light/dark", () => {
      const dark = document.body.hasClass("theme-dark");
      try { this.app.changeTheme(dark ? "moonstone" : "obsidian"); } catch (e) {
        document.body.toggleClass("theme-dark", !dark); document.body.toggleClass("theme-light", dark);
      }
      this.render();
    });
    btn("command", "Command palette", () => this.app.commands.executeCommandById("command-palette:open"));
  }

  /** make an existing section title fold its section; returns true when it's folded */
  foldTitle(sec, id) {
    const p = this.plugin;
    const t = sec.querySelector(".ot-section-title");
    const closed = !!p.settings.closedSections?.[id];
    if (!t) return closed;
    t.addClass("ot-fold-title");
    const chev = createSpan("ot-fold-chev");
    setIcon(chev, "chevron-right");
    chev.toggleClass("is-open", !closed);
    t.insertBefore(chev, t.childNodes[1] || null);
    t.onclick = async (e) => {
      if (e.target.closest(".ot-section-add")) return; // its own buttons
      p.settings.closedSections ||= {};
      p.settings.closedSections[id] = !closed;
      await p.saveSettings(false);
      this.render();
    };
    return closed;
  }

  /** a small section title like “Object Types” that folds its section open and closed */
  foldSection(scroll, id, title) {
    const p = this.plugin;
    const closed = !!p.settings.closedSections?.[id];
    const sec = scroll.createDiv("ot-section ot-fold-section");
    const t = sec.createDiv("ot-section-title ot-fold-title");
    t.createSpan({ text: title });
    const chev = t.createSpan("ot-fold-chev");
    setIcon(chev, "chevron-right");
    chev.toggleClass("is-open", !closed);
    t.setAttr("role", "button");
    t.setAttr("aria-label", closed ? `Show ${title}` : `Hide ${title}`);
    t.onclick = async () => {
      p.settings.closedSections ||= {};
      p.settings.closedSections[id] = !closed;
      await p.saveSettings(false);
      this.render();
    };
    return closed ? null : sec;
  }

  /** "Recents": files you opened lately, as compact rows */
  renderRecents(scroll) {
    const p = this.plugin;
    const files = p.filesFor("smart:recent").slice(0, Math.max(1, p.settings.recentsCount || 7));
    if (!files.length) return;
    const sec = this.foldSection(scroll, "recents", "Recents");
    if (!sec) return;
    sec.addClass("ot-recents-sec");
    this.fillRecentsRows(sec, files);
  }
  fillRecentsRows(sec, files) {
    const p = this.plugin;
    const active = this.app.workspace.getActiveFile()?.path;
    for (const f of files) {
      const r = sec.createDiv("ot-nav-row ot-folder-row ot-fav-row ot-file-row");
      r.style.paddingLeft = "8px";
      const ic = r.createSpan("ot-folder-icon");
      const li = p.linkIconFor(f.path, "");
      if (li) p.paintResolvedIcon(ic, li, "file-text", NO_COLOR);
      else setIcon(ic, fileTypeIcon(f));
      r.createSpan({ cls: "ot-nav-label", text: f.basename });
      this.extBadge(r, f);
      if (f.path === active) r.addClass("is-active-note");
      this.bindFile(r, f);
      r.oncontextmenu = (evt) => {
        if (this.multiSel?.size > 1 && this.multiSel.has(f.path)) return this.multiNoteMenu(evt, this.selectedFiles());
        if (this.multiSel?.size) this.clearMultiSel();
        this.noteMenu(evt, f, (m) => m.addItem((i) => {
          i.setTitle("Remove from Recents").setIcon("x").onClick(async () => {
            p.settings.recentFiles = (p.settings.recentFiles || []).filter((x) => x !== f.path);
            await p.saveSettings(false); this.updateRecents();
          });
          i.setSection?.("action");
        }));
      };
    }
  }
  /** lightweight in-place update of Recents rows without rebuilding the entire sidebar */
  updateRecents() {
    const p = this.plugin;
    if (!p.settings.showRecents || p.settings.closedSections?.recents) return;
    const sec = this.contentEl.querySelector(".ot-recents-sec");
    if (!sec) { this.render(); return; }
    const files = p.filesFor("smart:recent").slice(0, Math.max(1, p.settings.recentsCount || 7));
    if (!files.length) { sec.remove(); return; }
    sec.querySelectorAll(":scope > .ot-nav-row").forEach((el) => el.remove());
    this.fillRecentsRows(sec, files);
  }

  /** "Favorites": the core Bookmarks list, drawn like subfolder rows */
  renderFavorites(s) {
    const p = this.plugin;
    const bm = this.app.internalPlugins?.getPluginById?.("bookmarks");
    const items = bm?.enabled ? bm.instance?.items || [] : [];
    if (!items.length) return;
    s = this.foldSection(s, "favorites", "Favorites");
    if (!s) return;
    const active = this.app.workspace.getActiveFile()?.path;
    const title = (it) => { try { return bm.instance.getItemTitle(it); } catch (e) { return it.title || it.path || it.query || "Bookmark"; } };
    const persistBookmarks = () => {
      try {
        if (typeof bm.instance.saveData === "function") bm.instance.saveData();
        else if (typeof bm.saveData === "function") bm.saveData();
        bm.instance.trigger?.("changed");
      } catch (e) {}
      this.render();
    };
    const containsList = (groupItem, targetList) => {
      if (!groupItem || groupItem.type !== "group" || !Array.isArray(groupItem.items)) return false;
      if (groupItem.items === targetList) return true;
      return groupItem.items.some((child) => containsList(child, targetList));
    };
    const moveInList = (list, it, dir) => {
      const i = list.indexOf(it), j = i + dir;
      if (i < 0 || j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      persistBookmarks();
    };
    const addOrderItems = (m, list, it) => {
      const idx = list.indexOf(it);
      if (idx > 0) m.addItem((i) => { i.setTitle("Move up").setIcon("arrow-up").onClick(() => moveInList(list, it, -1)); i.setSection?.("action"); });
      if (idx >= 0 && idx < list.length - 1) m.addItem((i) => { i.setTitle("Move down").setIcon("arrow-down").onClick(() => moveInList(list, it, 1)); i.setSection?.("action"); });
    };
    const bindFavDrag = (r, list, it, file = null) => {
      if (Platform.isMobile) return;
      r.draggable = true;
      r.ondragstart = (e) => {
        this._favDrag = { list, item: it };
        try { e.dataTransfer.setData("text/ot-fav", "1"); } catch (err) {}
        if (file) {
          try { e.dataTransfer.setData("text/ot-files", JSON.stringify([file.path])); } catch (err) {}
        }
        e.dataTransfer.effectAllowed = "move";
        r.addClass("is-dragging");
      };
      r.ondragend = () => { this._favDrag = null; r.removeClass("is-dragging"); };
      r.ondragover = (e) => {
        const fd = this._favDrag;
        if (!fd || fd.item === it || containsList(fd.item, list)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        r.removeClass("ot-drop-before", "ot-drop-after", "ot-drop-folder");
        const h = r.offsetHeight || 1;
        const ratio = e.offsetY / h;
        if (it.type === "group" && fd.item.type !== "group") {
          if (ratio < 0.28) r.addClass("ot-drop-before");
          else if (ratio > 0.72) r.addClass("ot-drop-after");
          else r.addClass("ot-drop-folder");
        } else {
          r.addClass(ratio > 0.5 ? "ot-drop-after" : "ot-drop-before");
        }
      };
      r.ondragleave = () => r.removeClass("ot-drop-before", "ot-drop-after", "ot-drop-folder");
      r.ondrop = (e) => {
        const dropBefore = r.hasClass("ot-drop-before");
        const dropAfter = r.hasClass("ot-drop-after");
        const dropInto = r.hasClass("ot-drop-folder");
        const fd = this._favDrag;
        this._favDrag = null;
        r.removeClass("ot-drop-before", "ot-drop-after", "ot-drop-folder");
        if (!fd || fd.item === it || containsList(fd.item, list)) return;
        if (!dropBefore && !dropAfter && !dropInto) return;
        e.preventDefault();
        const fromIdx = fd.list.indexOf(fd.item);
        if (fromIdx < 0) return;
        fd.list.splice(fromIdx, 1);
        if (dropInto && it.type === "group") {
          it.items ||= [];
          it.items.push(fd.item);
        } else {
          const toIdx = list.indexOf(it);
          if (toIdx < 0) { fd.list.splice(fromIdx, 0, fd.item); return; }
          list.splice(toIdx + (dropAfter ? 1 : 0), 0, fd.item);
        }
        persistBookmarks();
      };
    };
    const editBookmark = (it) => {
      const inst = bm?.instance;
      if (typeof inst?.editBookmark === "function") return inst.editBookmark(it);
      if (typeof inst?.openEditBookmarkModal === "function") return inst.openEditBookmarkModal(it);
      new TextPromptModal(p, "Edit bookmark", it.title || title(it), (next) => {
        const v = (next || "").trim();
        if (v) it.title = v; else delete it.title;
        persistBookmarks();
      }).open();
    };
    // right-click in Favorites: Edit bookmark, Remove bookmark, Delete file/folder + Typefold actions only
    const menuFor = (r, list, it, af = null, folderKey = null) => {
      r.oncontextmenu = (evt) => {
        evt.preventDefault();
        if (af && !(af instanceof TFolder)) {
          if (this.multiSel?.size > 1 && this.multiSel.has(af.path)) return this.multiNoteMenu(evt, this.selectedFiles());
          if (this.multiSel?.size) this.clearMultiSel();
        }
        const m = new Menu();
        const add = (section, label, icon, fn, warn) => m.addItem((i) => {
          i.setTitle(label).setIcon(icon).onClick(fn);
          i.setSection?.(section);
          if (warn) i.setWarning?.(true);
        });
        // 1. Edit bookmark & 2. Remove bookmark
        add("bookmark", "Edit bookmark", "pencil", () => editBookmark(it));
        add("bookmark", "Remove bookmark", "bookmark-minus", () => bm.instance.removeItem(it));
        // Typefold actions only
        const idx = list.indexOf(it);
        if (idx > 0) add("typefold", "Move up", "arrow-up", () => moveInList(list, it, -1));
        if (idx >= 0 && idx < list.length - 1) add("typefold", "Move down", "arrow-down", () => moveInList(list, it, 1));
        if (af && !(af instanceof TFolder)) {
          add("typefold", p.isPinned("note", af.path) ? "Unpin" : "Pin", "pin", () => p.togglePin("note", af.path));
          const arch = p.isArchived(af.path);
          add("typefold", arch ? "Unarchive" : "Archive", arch ? "archive-restore" : "archive", () => p.setArchived(af.path, !arch));
          if (af.extension === "md") add("typefold", "Icon & color…", "palette", () => new NoteIconModal(p, af).open());
          if (p.canMakeFolderNoteForFile(af)) add("typefold", "Make folder note for this", "folder-plus", () => p.makeFolderNoteForFile(af));
        } else if (af instanceof TFolder) {
          if (folderKey) {
            add("typefold", "Icon & color…", "palette", () => new TypeConfigModal(p, folderKey, () => this.render()).open());
          } else {
            add("typefold", "Register as object type…", "shapes", () => new NewTypeModal(p, { folder: af.path, label: af.name }).open());
          }
          const arch = p.isArchived(af.path);
          add("typefold", arch ? "Unarchive" : "Archive", arch ? "archive-restore" : "archive", () => p.setArchived(af.path, !arch));
        }
        // 3. Delete file / folder
        if (af) {
          add("danger", af instanceof TFolder ? "Delete folder" : "Delete file", "trash-2", () => this.app.fileManager.promptForDeletion(af), true);
        }
        m.showAtMouseEvent(evt);
      };
    };
    const draw = (parent, list, depth) => {
      for (const it of list) {
        const r = parent.createDiv("ot-nav-row ot-folder-row ot-fav-row");
        menuFor(r, list, it, null);
        r.style.paddingLeft = `${8 + depth * 16}px`;
        const ic = r.createSpan("ot-folder-icon");
        const label = () => r.createSpan({ cls: "ot-nav-label", text: it.title || title(it) });
        if (it.type === "group") {
          setIcon(ic, "folder-heart");
          label();
          r.onclick = null;
          bindFavDrag(r, list, it);
          draw(parent, it.items || [], depth + 1);
          continue;
        }
        const f = it.path ? this.app.vault.getAbstractFileByPath(it.path) : null;
        if (it.type === "folder" && f instanceof TFolder) {
          const key = p.folderSelectKey(f.path);
          const fk2 = key && p.parseFolderKey(key);
          if (!key || fk2) ic.addClass("ot-plain-icon");
          const fi = p.nearestIconForFolder(f.path, fk2 ? fk2.type : null);
          if (fi) p.paintResolvedIcon(ic, fi, "folder", NO_COLOR);
          else setIcon(ic, "folder");
          label();
          if (key) r.dataset.navKey = key;
          if (key && key === this.selected) r.addClass("is-selected");
          r.onclick = (evt) => {
            if (key) return this.select(key, { evt });
            const fn = p.folderNoteOf(f.path);
            if (fn) p.openFromPanel(fn, evt); else bm.instance.openBookmark(it, Keymap.isModEvent(evt));
          };
          bindFavDrag(r, list, it);
          menuFor(r, list, it, f, key);
          p.bindExternalDrop(r, () => f.path, { cls: "ot-drop-folder" });
          continue;
        }
        if (it.type === "file" && f && !(f instanceof TFolder)) {
          const li = p.linkIconFor(f.path, "");
          if (li) p.paintResolvedIcon(ic, li, "file-text", NO_COLOR);
          else setIcon(ic, fileTypeIcon(f));
          label();
          this.extBadge(r, f);
          this.bindFile(r, f);
          bindFavDrag(r, list, it, f);
          r.addClass("ot-file-row");
          menuFor(r, list, it, f);
          if (f.path === active) r.addClass("is-active-note");
          if (it.subpath) r.onclick = (evt) => bm.instance.openBookmark(it, Keymap.isModEvent(evt));
          continue;
        }
        // search, url, graph, or a file that no longer exists
        setIcon(ic, it.type === "search" ? "search" : it.type === "url" ? "link" : it.type === "graph" ? "git-fork" : "bookmark");
        label();
        if (it.path && !f) r.addClass("is-missing");
        r.onclick = (evt) => bm.instance.openBookmark(it, Keymap.isModEvent(evt));
        bindFavDrag(r, list, it);
      }
    };
    draw(s, items, 0);
  }

  renderArchive(scroll) {
    const p = this.plugin;
    const types = Object.entries(p.settings.types).filter(([k, c]) => c.registered && c.hidden && !k.includes(":"));
    const paths = p.settings.archived || [];
    if (!types.length && !paths.length) return;
    // placed after Files, at the very end of the list
    const sec = createDiv("ot-section ot-archive-section");
    queueMicrotask(() => scroll.appendChild(sec));
    const head = sec.createDiv("ot-nav-row");
    head.dataset.navKey = "smart:archive";
    if (this.selected === "smart:archive") head.addClass("is-selected");
    paintIcon(head.createSpan(), "archive", NO_COLOR);
    head.createSpan({ cls: "ot-nav-label", text: "Archive" });
    head.createSpan({ cls: "ot-count ot-tag-count", text: String(types.length + paths.length) });
    head.onclick = () => this.select("smart:archive");
    const open = !!p.settings.expanded["smart:archive"];
    const chev = head.createSpan("ot-chevron");
    setIcon(chev, "chevron-right");
    chev.toggleClass("is-open", open);
    chev.onclick = async (e) => {
      e.stopPropagation();
      if (open) delete p.settings.expanded["smart:archive"]; else p.settings.expanded["smart:archive"] = true;
      await p.saveSettings(false); this.render();
    };
    if (!open) return;
    const item = (icon, color, label, restore) => {
      const r = sec.createDiv("ot-nav-row ot-folder-row ot-archived-row");
      r.style.paddingLeft = "24px";
      paintIcon(r.createSpan("ot-folder-icon"), icon, color);
      r.createSpan({ cls: "ot-nav-label", text: label });
      const b = r.createSpan("clickable-icon ot-row-edit ot-row-restore");
      setIcon(b, "archive-restore");
      b.setAttr("aria-label", "Unarchive");
      b.onclick = (e) => { e.stopPropagation(); restore(); };
      r.oncontextmenu = (e) => { const m = new Menu(); m.addItem((i) => i.setTitle("Unarchive").setIcon("archive-restore").onClick(restore)); m.showAtMouseEvent(e); };
    };
    for (const [k] of types) item(p.iconFor(k), p.colorFor(k), p.labelFor(k), async () => { delete p.conf(k).hidden; await p.saveSettings(); });
    for (const path of paths) {
      const f = this.app.vault.getAbstractFileByPath(path);
      item(f instanceof TFolder ? "folder" : "file-text", NO_COLOR, path.split("/").pop().replace(/\.md$/, ""), () => p.setArchived(path, false));
    }
  }

  renderTagTree(parent, tag, depth, ownerRow) {
    const p = this.plugin;
    const nodeKey = tag ? "tag:" + tag : "file:tags";
    const open = !!p.settings.expanded[nodeKey];
    let kids = null;
    if (!open && !tag && typeof this.app.metadataCache.getTags === "function") {
      const allTags = this.app.metadataCache.getTags();
      if (!allTags || !Object.keys(allTags).length) return;
    } else {
      kids = p.childTags(tag);
      if (!kids.length) return;
    }
    ownerRow.addClass("has-children");
    const chev = ownerRow.createSpan("ot-chevron");
    setIcon(chev, "chevron-right");
    chev.toggleClass("is-open", open);
    chev.onclick = async (e) => {
      e.stopPropagation();
      if (open) delete p.settings.expanded[nodeKey]; else p.settings.expanded[nodeKey] = true;
      await p.saveSettings(false); this.render();
    };
    if (!open) return;
    for (const [t, n] of kids) {
      const key = "tag:" + t;
      const tagCol = p.propChipColor("tags", t);
      const r = parent.createDiv("ot-nav-row ot-folder-row ot-tag-row" + (tagCol ? " has-tag-color" : ""));
      r.dataset.navKey = key;
      r.style.paddingLeft = `${8 + depth * 16}px`;
      if (key === this.selected) r.addClass("is-selected");
      const ic = r.createSpan("ot-folder-icon");
      if (tagCol) {
        paintIcon(ic, "hash", tagCol);
        r.style.setProperty("--ot-tag-color", tagCol);
      } else {
        setIcon(ic, "hash");
      }
      r.createSpan({ cls: "ot-nav-label", text: t.split("/").pop() });
      r.createSpan({ cls: "ot-count ot-tag-count", text: String(n) });
      const pal = r.createSpan("clickable-icon ot-row-edit");
      setIcon(pal, "palette");
      pal.setAttr("aria-label", "Change tag color");
      pal.onclick = (e) => { e.stopPropagation(); p.openPropChipPopover(r, "tags", t); };
      r.onclick = (evt) => this.select(key, { evt });
      r.oncontextmenu = (evt) => {
        evt.preventDefault();
        const m = new Menu();
        m.addItem((i) => i.setTitle("Change color…").setIcon("palette").onClick(() => p.openPropChipPopover(r, "tags", t)));
        m.addItem((i) => i.setTitle(p.isPinned("type", key) ? "Unpin" : "Pin").setIcon("pin").onClick(() => p.togglePin("type", key)));
        m.showAtMouseEvent(evt);
      };
      this.renderTagTree(parent, t, depth + 1, r);
    }
  }

  /** files that sit directly in a folder (shown in the tree under their folder) */
  treeFiles(folder) {
    const p = this.plugin;
    const tf = folder && this.app.vault.getAbstractFileByPath(folder);
    if (!(tf instanceof TFolder)) return [];
    const bases = normalizePath(p.settings.basesFolder || "Typefold") + "/";
    return tf.children
      .filter((c) => c.extension && p.showsFile(c) && !p.isFolderNote(c) && !p.isArchived(c.path) && !c.path.startsWith(bases))
      .sort((a, b) => a.basename.localeCompare(b.basename, undefined, { numeric: true }));
  }

  /** a small DOCX / CSV / PDF tag at the right of a file row (nothing for notes) */
  extBadge(row, f) {
    if (!f?.extension || f.extension === "md" || f.extension.length > 8) return;
    row.createSpan({ cls: "ot-ext-badge ot-row-ext", text: f.extension.toUpperCase() });
  }

  renderFileRows(parent, files, depth, typeKey, treeCtx = null) {
    for (const f of files) this.renderSingleFileRow(parent, f, depth, typeKey, treeCtx);
  }

  renderSingleFileRow(parent, f, depth, typeKey, treeCtx = null) {
    const p = this.plugin;
    const active = this.app.workspace.getActiveFile()?.path;
    const r = parent.createDiv("ot-nav-row ot-file-row");
    r.style.paddingLeft = `${8 + depth * 16}px`;
    r.dataset.path = f.path;
    if (f.path === active) r.addClass("is-active-note");
    const ic = r.createSpan("ot-file-icon");
    const ownIc = p.settings.noteIcons?.[f.path];
    if (ownIc && isImageIcon(ownIc.icon)) paintIcon(ic, ownIc.icon, NO_COLOR);
    else {
      const iz = p.iconizeInfo(f.path);
      if (!(iz && p.drawIconize(ic, iz))) {
        if (ownIc) paintIcon(ic, ownIc.icon, ownIc.color || NO_COLOR);
        else {
          const pIc = p.resolvedParentIcon(f);
          if (pIc) p.paintResolvedIcon(ic, pIc, "file-text", NO_COLOR);
          else {
            const icon = fileTypeIcon(f);
            setIcon(ic, icon);
          }
        }
      }
    }
    r.createSpan({ cls: "ot-nav-label", text: f.basename });
    this.extBadge(r, f);
    this.bindFile(r, f, treeCtx ? { ...treeCtx, path: f.path } : null);
    if (treeCtx && treeCtx.siblingPaths.length > 1) {
      const { containerKey, siblingPaths } = treeCtx;
      const idx = siblingPaths.indexOf(f.path);
      const moveSibling = async (dir) => {
        const j = idx + dir;
        if (idx < 0 || j < 0 || j >= siblingPaths.length) return;
        const next = [...siblingPaths];
        [next[idx], next[j]] = [next[j], next[idx]];
        await p.saveTreeOrder(containerKey, next);
        this.render();
      };
      r.oncontextmenu = (evt) => {
        if (this.multiSel?.size > 1 && this.multiSel.has(f.path)) return this.multiNoteMenu(evt, this.selectedFiles());
        if (this.multiSel?.size) this.clearMultiSel();
        this.noteMenu(evt, f, (m) => {
          if (idx > 0) m.addItem((i) => { i.setTitle("Move up").setIcon("arrow-up").onClick(() => moveSibling(-1)); i.setSection?.("action"); });
          if (idx >= 0 && idx < siblingPaths.length - 1) m.addItem((i) => { i.setTitle("Move down").setIcon("arrow-down").onClick(() => moveSibling(1)); i.setSection?.("action"); });
        });
      };
    }
  }

  renderFolderTree(parent, typeKey, folder, depth, ownerRow) {
    const p = this.plugin;
    const nodeKey = depth === 1 ? typeKey : p.folderKey(typeKey, folder);
    const open = !!p.settings.expanded[nodeKey];
    let kids = null, files = null;
    if (!open) {
      const hasKids = p.hasSubfolders(typeKey, folder) || (folder ? this.treeFiles(folder).length > 0 : false);
      if (!hasKids) return;
    } else {
      kids = p.subfolders(typeKey, folder);
      files = folder ? this.treeFiles(folder) : [];
      if (!kids.length && !files.length) return;
    }
    const chev = ownerRow.createSpan("ot-chevron");
    setIcon(chev, "chevron-right");
    chev.toggleClass("is-open", open);
    ownerRow.addClass("has-children");
    chev.onclick = async (e) => {
      e.stopPropagation();
      if (open) delete p.settings.expanded[nodeKey];
      else { p.collapseOthers(typeKey, depth === 1 ? null : folder); p.settings.expanded[nodeKey] = true; }
      await p.saveSettings(false);
      this.render();
    };
    if (!open) return;

    const entries = p.sortByTreeOrder(nodeKey, [
      ...kids.map(([path, count]) => ({ kind: "folder", path, count })),
      ...files.map((file) => ({ kind: "file", path: file.path, file })),
    ], (it) => it.path);
    const siblingPaths = entries.map((e) => e.path);
    const reorderSibling = async (fromPath, toPath, after) => {
      if (!fromPath || fromPath === toPath) return;
      const next = siblingPaths.filter((x) => x !== fromPath);
      const ti = next.indexOf(toPath);
      if (ti < 0) return;
      next.splice(ti + (after ? 1 : 0), 0, fromPath);
      await p.saveTreeOrder(nodeKey, next);
      this.render();
    };
    const moveSiblingBy = async (path, dir) => {
      const i = siblingPaths.indexOf(path), j = i + dir;
      if (i < 0 || j < 0 || j >= siblingPaths.length) return;
      const next = [...siblingPaths];
      [next[i], next[j]] = [next[j], next[i]];
      await p.saveTreeOrder(nodeKey, next);
      this.render();
    };
    const treeCtx = { containerKey: nodeKey, siblingPaths, reorderSibling };

    for (const entry of entries) {
      if (entry.kind === "file") {
        this.renderSingleFileRow(parent, entry.file, depth, typeKey, treeCtx);
        continue;
      }
      const { path, count } = entry;
      const key = p.folderKey(typeKey, path);
      const r = parent.createDiv("ot-nav-row ot-folder-row");
      r.dataset.navKey = key;
      r.style.paddingLeft = `${8 + depth * 16}px`;
      if (key === this.selected) r.addClass("is-selected");
      const custom = p.settings.types[key];
      // only object types get a coloured tile; ordinary folders show the bare icon
      const isType = !p.parseFolderKey(p.folderSelectKey(path) || key);
      const ic = r.createSpan("ot-folder-icon" + (isType ? "" : " ot-plain-icon"));
      const iz = !custom?.icon && p.iconizeInfo(path);
      if (custom?.icon) paintIcon(ic, custom.icon, custom.color || p.colorFor(typeKey));
      else if (iz) {
        const col = iz.color || custom?.color;
        if (col && col !== NO_COLOR) {
          ic.addClass("ot-icon");
          ic.style.setProperty("--ot-color", col);
        }
        if (!p.drawIconize(ic, { name: iz.name, color: col || undefined })) {
          if (col) paintIcon(ic, "folder", col);
          else setIcon(ic, p.settings.expanded[key] ? "folder-open" : "folder");
        }
      } else if (custom?.color) paintIcon(ic, "folder", custom.color);
      else setIcon(ic, p.settings.expanded[key] ? "folder-open" : "folder");
      r.createSpan({ cls: "ot-nav-label", text: path.split("/").pop() });
      if (p.settings.showCounts) r.createSpan({ cls: "ot-count", text: String(count) });
      const pal = r.createSpan("clickable-icon ot-row-edit");
      setIcon(pal, "palette");
      pal.setAttr("aria-label", "Change icon & color");
      pal.onclick = (e) => { e.stopPropagation(); new TypeConfigModal(p, key, () => this.render()).open(); };
      r.onclick = (evt) => {
        // a folder note opens on click; a folder without one has nothing to open, so its row folds and unfolds it
        if (p.folderNoteOf(path) || !r.hasClass("has-children")) return this.select(key, { evt });
        const isOpen = !!p.settings.expanded[key];
        // with the list panel showing, the first click on an open folder only lists its notes
        if (isOpen && !p.settings.listClosed && this.selected !== key) return this.select(key, { evt });
        if (isOpen) delete p.settings.expanded[key];
        else { p.collapseOthers(typeKey, path); p.settings.expanded[key] = true; }
        this.select(key, { evt, expChanged: true });
      };

      r.draggable = !Platform.isMobile;
      r.ondragstart = (e) => {
        this._treeDrag = { containerKey: nodeKey, path, kind: "folder" };
        try { e.dataTransfer.setData("text/ot-tree", path); } catch (err) {}
        e.dataTransfer.effectAllowed = "move";
        r.addClass("is-dragging");
      };
      r.ondragend = () => { this._treeDrag = null; r.removeClass("is-dragging"); };
      r.ondragover = (e) => {
        const td = this._treeDrag;
        const sameParent = td && td.containerKey === nodeKey && td.path !== path;
        const hasFiles = e.dataTransfer?.types?.includes("text/ot-files");
        const hasExt = !td && p.hasExternalFiles(e);
        if (!sameParent && !hasFiles && !hasExt) return;
        e.preventDefault();
        if (hasExt) e.stopPropagation();
        e.dataTransfer.dropEffect = hasExt ? "copy" : "move";
        r.removeClass("ot-drop-before", "ot-drop-after", "ot-drop-folder");
        if (sameParent && td.kind === "folder") {
          const after = e.offsetY > r.offsetHeight / 2;
          r.addClass(after ? "ot-drop-after" : "ot-drop-before");
        } else if (sameParent && td.kind === "file") {
          const ratio = r.offsetHeight ? e.offsetY / r.offsetHeight : 0.5;
          if (ratio < 0.28) r.addClass("ot-drop-before");
          else if (ratio > 0.72) r.addClass("ot-drop-after");
          else r.addClass("ot-drop-folder");
        } else {
          r.addClass("ot-drop-folder");
        }
      };
      r.ondragleave = () => r.removeClass("ot-drop-before", "ot-drop-after", "ot-drop-folder");
      r.ondrop = async (e) => {
        const dropBefore = r.hasClass("ot-drop-before");
        const dropAfter = r.hasClass("ot-drop-after");
        const td = this._treeDrag;
        this._treeDrag = null;
        r.removeClass("ot-drop-before", "ot-drop-after", "ot-drop-folder");
        if (!td && p.hasExternalFiles(e)) {
          e.preventDefault();
          e.stopPropagation();
          await p.importDroppedFiles(e.dataTransfer, path);
          return;
        }
        if ((dropBefore || dropAfter) && td && td.containerKey === nodeKey && td.path !== path) {
          e.preventDefault();
          await reorderSibling(td.path, path, dropAfter);
          return;
        }
        const raw = e.dataTransfer?.getData("text/ot-files");
        if (!raw) return;
        e.preventDefault();
        let paths = [];
        try { paths = JSON.parse(raw); } catch (err) {}
        const moveList = paths.map((fp) => this.app.vault.getAbstractFileByPath(fp)).filter((f) => f && f.extension);
        if (moveList.length) await this.moveFilesToFolder(moveList, path);
      };
      r.oncontextmenu = (evt) => {
        const m = new Menu();
        m.addItem((i) => i.setTitle("New note").setIcon("square-pen").onClick(() => p.newNoteIn(path)));
        m.addItem((i) => i.setTitle("New folder").setIcon("folder-plus").onClick(() => p.newFolderIn(path)));
        m.addSeparator();
        const sIdx = siblingPaths.indexOf(path);
        if (sIdx > 0) m.addItem((i) => i.setTitle("Move up").setIcon("arrow-up").onClick(() => moveSiblingBy(path, -1)));
        if (sIdx >= 0 && sIdx < siblingPaths.length - 1) m.addItem((i) => i.setTitle("Move down").setIcon("arrow-down").onClick(() => moveSiblingBy(path, 1)));
        if (p.settings.treeOrder?.[key]?.length) {
          m.addItem((i) => i.setTitle("Reset child sort order").setIcon("rotate-ccw").onClick(async () => { await p.resetTreeOrder(key); this.render(); }));
        }
        m.addItem((i) => i.setTitle("Change icon & color…").setIcon("palette").onClick(() =>
          new TypeConfigModal(p, key, () => this.render()).open()));
        m.addItem((i) => i.setTitle("Archive folder").setIcon("archive").onClick(() => p.setArchived(path, true)));
        m.addItem((i) => i.setTitle("Make this folder its own type…").setIcon("shapes").onClick(() =>
          new NewTypeModal(p, { folder: path, label: path.split("/").pop() }).open()));
        const fnote = p.folderNoteOf(path);
        if (fnote) m.addItem((i) => i.setTitle("Open folder note").setIcon("file-text").onClick(() => this.app.workspace.getLeaf(false).openFile(fnote)));
        else if (p.fnSettings().enabled) m.addItem((i) => i.setTitle("Make folder note for this").setIcon("folder-plus").onClick(() => p.createAndOpenFolderNote(path, typeKey)));
        const tf = this.app.vault.getAbstractFileByPath(path);
        if (tf instanceof TFolder) {
          m.addSeparator();
          m.addItem((i) => i.setTitle("Rename…").setIcon("pencil").onClick(() => this.app.fileManager.promptForFileRename(tf)));
          m.addItem((i) => { i.setTitle("Delete").setIcon("trash-2").onClick(() => this.app.fileManager.promptForFolderDeletion(tf)); i.setWarning?.(true); });
          const ours = new Set(m.items || []);
          this.app.workspace.trigger("file-menu", m, tf, "file-explorer-context-menu", this.leaf);
          stripForeignIconItems(m, ours);
        }
        m.showAtMouseEvent(evt);
      };
      this.renderFolderTree(parent, typeKey, path, depth + 1, r);
    }
  }

  makeSortable(r, key, types) {
    const p = this.plugin;
    r.draggable = !Platform.isMobile; // touch: reorder with long-press → Move up / Move down
    r.dataset.key = key;
    r.ondragstart = (e) => {
      e.dataTransfer.setData("text/ot-type", key);
      e.dataTransfer.effectAllowed = "move";
      r.addClass("is-dragging");
    };
    r.ondragend = () => r.removeClass("is-dragging");
    r.ondragover = (e) => {
      const isType = e.dataTransfer.types.includes("text/ot-type");
      const hasFiles = e.dataTransfer.types.includes("text/ot-files");
      const hasExt = !isType && p.hasExternalFiles(e);
      const targetRoot = p.typeRoot(key);
      if (isType) {
        e.preventDefault();
        const after = e.offsetY > r.offsetHeight / 2;
        r.removeClass("ot-drop-folder");
        r.toggleClass("ot-drop-before", !after);
        r.toggleClass("ot-drop-after", after);
      } else if ((hasFiles || hasExt) && targetRoot) {
        e.preventDefault();
        if (hasExt) e.stopPropagation();
        e.dataTransfer.dropEffect = hasExt ? "copy" : "move";
        r.removeClass("ot-drop-before", "ot-drop-after");
        r.addClass("ot-drop-folder");
      }
    };
    r.ondragleave = () => r.removeClass("ot-drop-before", "ot-drop-after", "ot-drop-folder");
    r.ondrop = async (e) => {
      const from = e.dataTransfer.getData("text/ot-type");
      const after = r.hasClass("ot-drop-after");
      r.removeClass("ot-drop-before", "ot-drop-after", "ot-drop-folder");
      const targetRoot = p.typeRoot(key);
      if (!from && targetRoot && p.hasExternalFiles(e)) {
        e.preventDefault();
        e.stopPropagation();
        await p.importDroppedFiles(e.dataTransfer, targetRoot);
        return;
      }
      if (!from && targetRoot && e.dataTransfer?.getData("text/ot-files")) {
        e.preventDefault();
        let paths = [];
        try { paths = JSON.parse(e.dataTransfer.getData("text/ot-files")); } catch (err) {}
        const moveList = paths.map((fp) => this.app.vault.getAbstractFileByPath(fp)).filter((f) => f && f.extension);
        if (moveList.length) await this.moveFilesToFolder(moveList, targetRoot);
        return;
      }
      if (!from || from === key) return;
      e.preventDefault();
      const order = types.map((t) => t.key).filter((k) => k !== from);
      order.splice(order.indexOf(key) + (after ? 1 : 0), 0, from);
      await this.saveOrder(order);
    };
    return r;
  }

  async saveOrder(order) {
    const p = this.plugin;
    const rest = (p.settings.typeOrder || []).filter((k) => !order.includes(k));
    p.settings.typeOrder = [...order, ...rest];
    p.settings.sortTypes = "manual";
    await p.saveSettings(false);
    this.render();
  }

  async moveType(key, dir) {
    const order = this.plugin.visibleTypes().map((t) => t.key);
    const i = order.indexOf(key), j = i + dir;
    if (i < 0 || j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    await this.saveOrder(order);
  }

  typeMenu(evt, key) {
    const p = this.plugin;
    const isType = !key.includes(":");
    const menu = new Menu();
    if (isType) menu.addItem((i) => i.setTitle(`New ${p.labelFor(key)}`).setIcon("square-pen").onClick(() => p.createObject(key)));
    if (isType && p.typeRoot(key)) menu.addItem((i) => i.setTitle("New folder").setIcon("folder-plus").onClick(() => p.newFolderIn(p.typeRoot(key))));
    if (isType) menu.addSeparator();
    if (isType) {
      menu.addItem((i) => i.setTitle("Move up").setIcon("arrow-up").onClick(() => this.moveType(key, -1)));
      menu.addItem((i) => i.setTitle("Move down").setIcon("arrow-down").onClick(() => this.moveType(key, 1)));
      if (p.settings.treeOrder?.[key]?.length) {
        menu.addItem((i) => i.setTitle("Reset child sort order").setIcon("rotate-ccw").onClick(async () => { await p.resetTreeOrder(key); this.render(); }));
      }
    }
    menu.addItem((i) => i.setTitle(p.isPinned("type", key) ? "Unpin" : "Pin").setIcon("pin").onClick(() => p.togglePin("type", key)));
    menu.addItem((i) => i.setTitle("Change icon & color…").setIcon("palette").onClick(() => new TypeConfigModal(p, key).open()));
    if (isType && p.typePagesAllowed(key)) {
      menu.addItem((i) => i.setTitle("Change banner…").setIcon("image").onClick(async () => {
        const page = await p.typeNoteFor(key);
        if (page) new BannerPickerModal(p, page).open();
      }));
    }
    if (isType) menu.addItem((i) => i.setTitle("Show tasks").setIcon("circle-check").onClick(() => p.openTasks(key)));
    if (isType && p.typeRoot(key) && p.fnSettings().enabled) {
      const root = p.typeRoot(key), fn = p.folderNoteOf(root);
      if (fn) menu.addItem((i) => i.setTitle("Open folder note").setIcon("file-text").onClick(() => this.app.workspace.getLeaf(false).openFile(fn)));
      else menu.addItem((i) => i.setTitle("Make folder note for this").setIcon("folder-plus").onClick(() => p.createAndOpenFolderNote(root, key)));
    }
    if (isType && p.settings.openBaseOnClick !== false) menu.addItem((i) => {
      const off = !!p.settings.types[key]?.noPage;
      i.setTitle(off ? "Use a type page" : "Don't use a type page").setIcon(off ? "file-plus" : "file-x").onClick(async () => {
        if (off) delete p.conf(key).noPage; else p.conf(key).noPage = true;
        await p.saveSettings(false);
        new Notice(off ? `Clicking “${p.labelFor(key)}” opens its page again.` : `“${p.labelFor(key)}” won't create or open a page; its notes show in the sidebar list.`);
      });
    });
    if (isType) {
      menu.addSeparator();
      menu.addItem((i) => i.setTitle("Archive").setIcon("archive").onClick(async () => {
        p.conf(key).hidden = true;
        if (this.selected === key) this.selected = null;
        await p.saveSettings();
      }));
      menu.addItem((i) => i.setTitle("Delete type…").setIcon("trash-2").setWarning?.(true).onClick(() => new DeleteTypeModal(p, key).open()));
    }
    menu.showAtMouseEvent(evt);
  }

  noteMenu(evt, file, extra) {
    const p = this.plugin;
    const app = this.app;
    const m = new Menu();
    const add = (section, title, icon, fn, warn) => m.addItem((i) => {
      i.setTitle(title).setIcon(icon).onClick(fn);
      i.setSection?.(section);
      if (warn) i.setWarning?.(true);
    });
    // with the core File explorer's own items (new window, move, default app, Finder, copy path) added by "file-menu" below
    add("open", "Open in new tab", "file-plus", () => app.workspace.getLeaf("tab").openFile(file));
    add("open", "Open to the right", "separator-vertical", () => app.workspace.getLeaf("split").openFile(file));
    add("action", p.isPinned("note", file.path) ? "Unpin" : "Pin", "pin", () => p.togglePin("note", file.path));
    const arch = p.isArchived(file.path);
    add("action", arch ? "Unarchive" : "Archive", arch ? "archive-restore" : "archive", () => p.setArchived(file.path, !arch));
    add("action", "Duplicate", "files", async () => {
      const dir = file.parent && !file.parent.isRoot() ? file.parent.path + "/" : "";
      const path = app.vault.getAvailablePath ? app.vault.getAvailablePath(dir + file.basename, file.extension) : dir + file.basename + " 1." + file.extension;
      const copy = await app.vault.copy(file, path);
      if (file.extension === "md") app.workspace.getLeaf(false).openFile(copy);
    });
    add("action", "Rename…", "pencil", () => app.fileManager.promptForFileRename(file));
    if (file.extension === "md") add("action", "Icon & color…", "palette", () => new NoteIconModal(p, file).open());
    if (p.canMakeFolderNoteForFile(file)) add("action", "Make folder note for this", "folder-plus", () => p.makeFolderNoteForFile(file));
    extra?.(m);
    add("danger", "Delete", "trash-2", () => app.fileManager.promptForDeletion(file), true);
    const ours = new Set(m.items || []);
    app.workspace.trigger("file-menu", m, file, "file-explorer-context-menu", this.leaf);
    stripForeignIconItems(m, ours);
    m.showAtMouseEvent(evt);
  }

  /** bulk right-click menu when multiple files are selected in the sidebar or list pane */
  multiNoteMenu(evt, files) {
    if (!files.length) return;
    if (files.length === 1) return this.noteMenu(evt, files[0]);
    const p = this.plugin;
    const app = this.app;
    const m = new Menu();
    const mdFiles = files.filter((f) => f.extension === "md");
    m.addItem((i) => i.setTitle(`${files.length} items selected`).setIcon("check-square").setDisabled(true));
    m.addSeparator();
    m.addItem((i) => i.setTitle("Open in new tabs").setIcon("file-plus").onClick(async () => {
      for (const f of files) await app.workspace.getLeaf("tab").openFile(f);
    }));
    if (mdFiles.length) {
      m.addItem((i) => {
        i.setTitle("Types").setIcon("shapes");
        const sub = i.setSubmenu?.();
        const target = sub || m;
        for (const t of p.visibleTypes({ all: true })) {
          const allHave = mdFiles.every((f) => p.typesOfFile(f).includes(t.key));
          target.addItem((s2) => s2.setTitle(sub ? t.label : `Type: ${t.label}`).setIcon(p.iconFor(t.key)).setChecked(allHave).onClick(async () => {
            const wantOn = !allHave;
            for (const f of mdFiles) {
              const has = p.typesOfFile(f).includes(t.key);
              if (wantOn && !has) await p.toggleFileType(f, t.key);
              else if (!wantOn && has && !p.folderTypesOf(f).includes(t.key)) await p.toggleFileType(f, t.key);
            }
          }));
        }
      });
    }
    m.addItem((i) => i.setTitle("Move to folder…").setIcon("folder-input").onClick(() => {
      new FolderPickerModal(p, (folderPath) => this.moveFilesToFolder(files, folderPath)).open();
    }));
    const allPinned = files.every((f) => p.isPinned("note", f.path));
    m.addItem((i) => i.setTitle(allPinned ? "Unpin all" : "Pin all").setIcon("pin").onClick(async () => {
      for (const f of files) {
        const pinned = p.isPinned("note", f.path);
        if (allPinned ? pinned : !pinned) await p.togglePin("note", f.path);
      }
      this.clearMultiSel();
    }));
    const allArch = files.every((f) => p.isArchived(f.path));
    m.addItem((i) => i.setTitle(allArch ? "Unarchive all" : "Archive all").setIcon(allArch ? "archive-restore" : "archive").onClick(async () => {
      for (const f of files) await p.setArchived(f.path, !allArch);
      this.clearMultiSel();
    }));
    m.addItem((i) => i.setTitle("Duplicate").setIcon("files").onClick(async () => {
      let n = 0;
      for (const f of files) {
        const dir = f.parent && !f.parent.isRoot() ? f.parent.path + "/" : "";
        const path = app.vault.getAvailablePath ? app.vault.getAvailablePath(dir + f.basename, f.extension) : dir + f.basename + " 1." + f.extension;
        await app.vault.copy(f, path);
        n++;
      }
      this.clearMultiSel();
      new Notice(`Duplicated ${n} ${n === 1 ? "file" : "files"}.`);
    }));
    const fnEligible = files.filter((f) => p.canMakeFolderNoteForFile(f));
    if (fnEligible.length) {
      m.addItem((i) => i.setTitle("Make folder note for these").setIcon("folder-plus").onClick(async () => {
        for (const f of fnEligible) await p.makeFolderNoteForFile(f);
        this.clearMultiSel();
      }));
    }
    m.addItem((i) => i.setTitle("Clear selection").setIcon("x").onClick(() => this.clearMultiSel()));
    m.addSeparator();
    m.addItem((i) => {
      i.setTitle(`Delete ${files.length} items…`).setIcon("trash-2").onClick(() => {
        new ConfirmModal(p, `Delete ${files.length} items?`, "The selected files will be moved to the trash.", "Delete", async () => {
          for (const f of files) {
            try { await app.vault.trash(f, true); } catch (e) {}
          }
          this.clearMultiSel();
          p.rebuild();
          new Notice(`Deleted ${files.length} items.`);
        }, true).open();
      });
      i.setWarning?.(true);
    });
    m.showAtMouseEvent(evt);
  }

  /* ── right pane ── */
  /* ── list preferences (per type) ── */
  prefKey(key) { const fk = this.plugin.parseFolderKey(key); return fk ? fk.type : key; }
  listPrefs(key) {
    const all = (this.plugin.settings.listPrefs ||= {});
    const d = { sort: "edited", dir: "desc", group: "date", preview: 2, gridPreview: "banner", tags: false, props: [] };
    return Object.assign(d, all[this.prefKey(key)] || {});
  }
  async setListPref(key, patch) {
    const all = (this.plugin.settings.listPrefs ||= {});
    all[this.prefKey(key)] = Object.assign(this.listPrefs(key), patch);
    await this.plugin.saveSettings(false);
    this.render();
  }

  createdTime(f) {
    const fm = this.app.metadataCache.getFileCache(f)?.frontmatter || {};
    for (const k of ["created", "date_created", "date created", "created_at", "date"]) {
      const v = fm[k];
      if (v && typeof v !== "object") { const m = moment(String(v)); if (m.isValid()) return m.valueOf(); }
    }
    return f.stat.ctime;
  }
  sortTime(f, sort) { return sort === "created" ? this.createdTime(f) : f.stat.mtime; }

  sortedFiles(key) {
    const pr = this.listPrefs(key);
    const files = [...this.plugin.filesFor(key)];
    const sign = pr.dir === "asc" ? 1 : -1;
    if (pr.sort === "manual") {
      const order = this.plugin.settings.listOrder?.[key] || [];
      const rank = new Map(order.map((fp, i) => [fp, i]));
      files.sort((a, b) => {
        const ra = rank.has(a.path) ? rank.get(a.path) : Infinity;
        const rb = rank.has(b.path) ? rank.get(b.path) : Infinity;
        if (ra !== rb) return ra - rb;
        return a.basename.localeCompare(b.basename, undefined, { numeric: true });
      });
    } else if (pr.sort === "title") files.sort((a, b) => sign * -a.basename.localeCompare(b.basename, undefined, { numeric: true }));
    else files.sort((a, b) => sign * (this.sortTime(a, pr.sort) - this.sortTime(b, pr.sort)));
    return files;
  }

  /** frontmatter properties with short scalar values that exist in these files (group-by candidates) */
  groupableProps(files) {
    const cnt = new Map();
    const skip = new Set([this.plugin.prop, "description", "summary", "url", "doi", "aliases", "cssclasses", "title", "authors", ...THUMB_KEYS]);
    for (const f of files.slice(0, 400)) {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter || {};
      for (const [k, v] of Object.entries(fm)) {
        if (skip.has(k) || k === "position") continue;
        const ok = (typeof v === "string" && v.length < 40) || typeof v === "number" || typeof v === "boolean"
          || (Array.isArray(v) && v.length && v.every((x) => typeof x === "string" && x.length < 40));
        if (ok) cnt.set(k, (cnt.get(k) || 0) + 1);
      }
    }
    return [...cnt.entries()].filter(([, c]) => c >= Math.max(2, files.length * 0.2))
      .sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k]) => k);
  }

  groupOf(f, pr, key) {
    if (pr.group === "date") return { label: groupLabel(this.sortTime(f, pr.sort === "created" ? "created" : "edited")), order: -this.sortTime(f, pr.sort === "created" ? "created" : "edited") };
    if (pr.group === "folder") {
      const fk = this.plugin.parseFolderKey(key);
      const base = fk ? fk.path : this.plugin.typeRoot(this.prefKey(key));
      const fp = f.parent?.path || "";
      const rel = base && fp.startsWith(base + "/") ? fp.slice(base.length + 1) : (fp === base ? "" : fp);
      return { label: rel || "(this folder)", order: rel ? rel : "\uffff" };
    }
    if (pr.group.startsWith("prop:")) {
      const k = pr.group.slice(5);
      let v = this.app.metadataCache.getFileCache(f)?.frontmatter?.[k];
      if (Array.isArray(v)) v = v[0];
      v = v == null || v === "" ? null : cleanLink(v);
      return { label: v ?? "No " + k, order: v ?? "\uffff" };
    }
    return null;
  }

  /** Tasks in the sidebar: editable views (Today / Week / Month / List) with their own name, icon and filters */
  taskPanelViews() {
    const s = this.plugin.settings;
    if (!Array.isArray(s.taskPanelViews) || !s.taskPanelViews.length) s.taskPanelViews = DEFAULT_TASK_VIEWS.map((v) => ({ ...v, filter: { ...v.filter } }));
    return s.taskPanelViews;
  }
  currentTaskView() {
    const views = this.taskPanelViews();
    return views.find((v) => v.id === this.plugin.settings.taskPanelView) || views[0];
  }
  renderTaskPane(pane, withBack) {
    const p = this.plugin;
    const views = this.taskPanelViews();
    const view = this.currentTaskView();
    const f = Object.assign({ scope: "all", tags: [], status: "open", date: "any" }, view.filter || {});

    const header = pane.createDiv("ot-list-header");
    if (withBack) {
      const back = header.createDiv("clickable-icon ot-back");
      setIcon(back, "chevron-left");
      back.onclick = () => this.select(null);
    }
    const merged = p.calendarMerged();
    paintIcon(header.createSpan("ot-list-icon"), merged ? "calendar" : "circle-check", "#8E8E93");
    header.createSpan({ cls: "ot-list-title", text: merged ? "Calendar" : "Tasks" });
    const countEl = header.createSpan({ cls: "ot-list-count", text: "" });
    header.createDiv("ot-spacer");
    if (!withBack) {
      const close = header.createDiv("clickable-icon ot-list-close");
      setIcon(close, "panel-right-close");
      close.setAttr("aria-label", "Hide note list");
      close.onclick = () => this.setListClosed(true);
    }

    this.taskTabsBar(pane, view, f);
    if (merged && !p.settings.calendarTipSeen) {
      const tip = pane.createDiv("ot-hint ot-cal-tip");
      setIcon(tip.createSpan("ot-hint-icon"), "sparkles");
      tip.createDiv({ cls: "ot-hint-text", text: "Your tasks live here now: Today, Week, Month and All, next to Daily notes. Right-click a tab to edit it; double-click a day to add a task." });
      const ok = tip.createEl("button", { text: "Got it" });
      ok.onclick = async () => { p.settings.calendarTipSeen = true; await p.saveSettings(false); tip.remove(); };
    }

    const body = pane.createDiv("ot-list ot-task-pane");
    const tv = Object.create(TasksView.prototype);
    Object.assign(tv, { plugin: p, app: this.app, scope: f.scope, collapsed: (this.taskCollapsed ||= new Set(["done"])), render: () => this.render(),
      _addState: (this.taskAddState ||= {}), addBoxes: new Map(), dateField: view.dateField || "any",
      addTag: f.tags?.[0] || (f.scope !== "all" && !/\s/.test(p.labelFor(f.scope)) ? p.labelFor(f.scope) : null) });
    const seq = (this._taskSeq = (this._taskSeq || 0) + 1);
    p.collectTasks().then((all) => {
      if (seq !== this._taskSeq || !body.isConnected) return;
      const today = moment().format("YYYY-MM-DD");
      const tags = (f.tags || []).map((t) => String(t).replace(/^#/, "").toLowerCase()).filter(Boolean);
      const tasks = all.filter((t) => {
        if (!p.taskInType(t, f.scope)) return false;
        if (f.status === "open" && t.done) return false;
        if (f.status === "done" && !t.done) return false;
        if (tags.length && !t.tags.some((x) => tags.includes(String(x).toLowerCase()))) return false;
        const d = tv.dateOf(t);
        if (f.date === "dated" && !d) return false;
        if (f.date === "undated" && d) return false;
        if (f.date === "overdue" && !(d && d < today && !t.done)) return false;
        return true;
      });
      countEl.setText(String(tasks.filter((t) => !t.done).length));
      const layout = view.layout || "list";
      if (layout === "today") this.paneToday(body, tv, tasks);
      else if (layout === "week") this.paneWeek(body, tv, tasks);
      else if (layout === "month") this.paneMonth(body, tv, tasks);
      else {
        // List shows completed tasks only if the view's filter asks for them
        const keep = p.settings.taskShowDone;
        p.settings.taskShowDone = f.status !== "open";
        tv.renderList(body, tasks);
        p.settings.taskShowDone = keep;
        if (!tasks.length) body.createDiv({ cls: "ot-empty", text: this.noTasksText() });
      }
      body.ondblclick = (evt) => {
        if (evt.target !== body && !evt.target.closest(".ot-empty")) return;
        const first = { today: "p-today", month: "p-sel", list: "today" }[layout];
        if (first) tv.startAdd(first, layout === "month" ? (this.taskCursor || moment()).format("YYYY-MM-DD") : moment().format("YYYY-MM-DD"));
      };
      if (this._taskScroll && this._taskScrollView === view.id) body.scrollTop = this._taskScroll;
      body.onscroll = () => { this._taskScroll = body.scrollTop; this._taskScrollView = view.id; };
    });
  }
  /** the view tabs (and, when Calendar and Tasks are one, a Daily notes tab first) */
  taskTabsBar(pane, view, f) {
    const p = this.plugin;
    const views = this.taskPanelViews();
    const daily = p.calendarMerged() && (p.settings.taskPanelView === "daily" || p.hasDailyNotes());
    const isDaily = !view;
    const bar = pane.createDiv("ot-task-tools");
    const tabs = bar.createDiv("ot-task-tabs");
    if (daily) {
      const t = tabs.createDiv({ cls: "ot-task-tab" + (isDaily ? " is-active" : "") });
      setIcon(t.createSpan("ot-task-tab-icon"), "notebook");
      t.createSpan({ cls: "ot-task-tab-name", text: "Daily notes" });
      t.onclick = async () => { p.settings.taskPanelView = "daily"; await p.saveSettings(false); this.render(); };
    }
    for (const v of views) {
      const t = tabs.createDiv({ cls: "ot-task-tab" + (!isDaily && v.id === view.id ? " is-active" : "") });
      setIcon(t.createSpan("ot-task-tab-icon"), v.icon || "list-checks");
      t.createSpan({ cls: "ot-task-tab-name", text: v.name });
      t.onclick = async () => { p.settings.taskPanelView = v.id; this.taskCursor = null; await p.saveSettings(false); this.render(); };
      t.oncontextmenu = (evt) => this.taskViewMenu(evt, v);
    }
    const add = tabs.createDiv("clickable-icon ot-task-tab-add");
    setIcon(add, "plus");
    add.setAttr("aria-label", "New view");
    add.onclick = () => {
      const v = { id: "v" + Date.now().toString(36), name: "New view", icon: "list-checks", layout: "list", filter: { scope: "all", tags: [], status: "open", date: "any" } };
      new TaskViewModal(p, v, async (saved) => { views.push(saved); p.settings.taskPanelView = saved.id; await p.saveSettings(false); this.render(); }).open();
    };
    const acts = bar.createDiv("ot-task-acts");
    const btn = (icon, tip, fn) => {
      const b = acts.createDiv("clickable-icon ot-head-btn");
      setIcon(b, icon);
      b.setAttr("aria-label", tip);
      b.onclick = fn;
      return b;
    };
    if (isDaily) return bar;
    if (p.settings.taskSource === "tasknotes" && p.taskNotes()) btn("plus-circle", "New task", () => this.app.commands.executeCommandById("tasknotes:create-new-task"));
    btn("sliders-horizontal", "Edit this view", (evt) => this.taskViewMenu(evt, view));
    btn("maximize-2", "Open full view", () => {
      const mode = { today: "day", week: "week", month: "month", list: "list" }[view.layout] || "list";
      const pr = p.taskPrefs(f.scope); pr.mode = mode; pr.dateField = view.dateField || "any";
      p.saveSettings(false).then(() => p.openTasks(f.scope));
    });

    return bar;
  }

  /** a small link to the daily note of a date (creates it on click when missing) */
  dailyChip(parent, m) {
    const p = this.plugin;
    const file = this.app.vault.getAbstractFileByPath(p.dailyPath(m));
    const c = parent.createDiv("ot-daily-chip" + (file ? " has-note" : ""));
    setIcon(c.createSpan("ot-task-mi"), file ? "notebook" : "notebook-pen");
    c.createSpan({ text: file ? "Daily note" : "Create daily note" });
    c.setAttr("aria-label", m.format("dddd, LL"));
    c.onclick = (evt) => { evt.stopPropagation(); p.openDaily(m.clone(), evt); };
    return c;
  }

  noTasksText() {
    const p = this.plugin;
    const src = p.settings.taskSource;
    if (src === "tasknotes" && !p.taskNotes()) return "Task source is TaskNotes, but the TaskNotes plugin isn't enabled.";
    return "No tasks.";
  }
  paneToday(body, tv, tasks) {
    const today = moment();
    const key = today.format("YYYY-MM-DD");
    const head = body.createDiv("ot-pane-day-head");
    head.createDiv({ cls: "ot-pane-day-big", text: today.format("D") });
    const hd = head.createDiv();
    hd.createDiv({ cls: "ot-pane-day-dow", text: today.format("dddd") });
    hd.createDiv({ cls: "ot-pane-day-month", text: today.format("MMMM YYYY") });
    head.createDiv("ot-spacer");
    this.dailyChip(head, today);
    const overdue = tasks.filter((t) => !t.done && tv.dateOf(t) && tv.dateOf(t) < key)
      .sort((a, b) => String(tv.dateOf(a)).localeCompare(String(tv.dateOf(b))));
    if (overdue.length) tv.group(body, "p-overdue", "Overdue", overdue, { warn: true });
    tv.group(body, "p-today", "Today", tv.byDay(tasks).get(key) || [], { hideDate: true, always: true, addDate: key });
  }
  paneWeek(body, tv, tasks) {
    const base = this.taskCursor || moment().startOf("day");
    const start = tv.weekStart(base);
    const nav = body.createDiv("ot-pane-nav");
    const prev = nav.createDiv("clickable-icon"); setIcon(prev, "chevron-left");
    nav.createDiv({ cls: "ot-pane-nav-label", text: `${start.format("MMM D")} – ${start.clone().add(6, "day").format(start.clone().add(6, "day").isSame(start, "month") ? "D" : "MMM D")}` });
    const next = nav.createDiv("clickable-icon"); setIcon(next, "chevron-right");
    const go = (n) => { this.taskCursor = start.clone().add(n, "week"); this.render(); };
    prev.onclick = () => go(-1); next.onclick = () => go(1);
    if (!start.isSame(tv.weekStart(moment()), "day")) {
      const t = nav.createDiv({ cls: "ot-pane-today-btn", text: "Today" });
      t.onclick = () => { this.taskCursor = null; this.render(); };
    }
    const days = tv.byDay(tasks);
    const todayKey = moment().format("YYYY-MM-DD");
    for (let i = 0; i < 7; i++) {
      const d = start.clone().add(i, "day"), key = d.format("YYYY-MM-DD");
      const list = days.get(key) || [];
      const sec = body.createDiv("ot-pane-wday" + (key === todayKey ? " is-today" : "") + (list.length ? "" : " is-empty"));
      const h = sec.createDiv("ot-pane-wday-head");
      h.createSpan({ cls: "ot-pane-wday-num", text: d.format("D") });
      h.createSpan({ cls: "ot-pane-wday-dow", text: key === todayKey ? "Today" : d.format("dddd") });
      if (list.length) h.createSpan({ cls: "ot-tasks-group-n", text: String(list.length) });
      const dn = this.app.vault.getAbstractFileByPath(this.plugin.dailyPath(d));
      const di = h.createSpan("clickable-icon ot-pane-wday-note" + (dn ? " has-note" : ""));
      setIcon(di, dn ? "notebook" : "notebook-pen");
      di.setAttr("aria-label", dn ? "Open daily note" : "Create daily note");
      di.onclick = (evt) => { evt.stopPropagation(); this.plugin.openDaily(d.clone(), evt); };
      const plus = h.createSpan("clickable-icon ot-tasks-group-add");
      setIcon(plus, "plus");
      plus.setAttr("aria-label", "Add a task on this day");
      plus.onclick = (evt) => { evt.stopPropagation(); tv.startAdd("wd-" + key, key); };
      const box = sec.createDiv("ot-tasks-list");
      for (const t of list) tv.taskRow(box, t, { hideDate: true });
      tv.addSlot("wd-" + key, box, key);
      sec.ondblclick = (evt) => { if (!evt.target.closest(".ot-task-row, .ot-task-add")) tv.startAdd("wd-" + key, key); };
    }
  }
  paneMonth(body, tv, tasks) {
    const sel = this.taskCursor || moment().startOf("day");
    const first = sel.clone().startOf("month");
    const nav = body.createDiv("ot-pane-nav");
    const prev = nav.createDiv("clickable-icon"); setIcon(prev, "chevron-left");
    nav.createDiv({ cls: "ot-pane-nav-label", text: first.format("MMMM YYYY") });
    const next = nav.createDiv("clickable-icon"); setIcon(next, "chevron-right");
    const go = (n) => { this.taskCursor = first.clone().add(n, "month"); this.render(); };
    prev.onclick = () => go(-1); next.onclick = () => go(1);
    if (!sel.isSame(moment(), "day")) {
      const t = nav.createDiv({ cls: "ot-pane-today-btn", text: "Today" });
      t.onclick = () => { this.taskCursor = null; this.render(); };
    }
    const days = tv.byDay(tasks);
    const start = tv.weekStart(first);
    const weeks = Math.ceil((first.diff(start, "days") + first.daysInMonth()) / 7);
    const cal = body.createDiv("ot-mini-cal");
    for (let i = 0; i < 7; i++) cal.createDiv({ cls: "ot-mini-dow", text: start.clone().add(i, "day").format("dd").slice(0, 2) });
    const todayKey = moment().format("YYYY-MM-DD"), selKey = sel.format("YYYY-MM-DD");
    for (let i = 0; i < weeks * 7; i++) {
      const d = start.clone().add(i, "day"), key = d.format("YYYY-MM-DD");
      const c = cal.createDiv("ot-mini-day");
      if (!d.isSame(first, "month")) c.addClass("is-other");
      if (key === todayKey) c.addClass("is-today");
      if (key === selKey) c.addClass("is-selected");
      if (this.app.vault.getAbstractFileByPath(this.plugin.dailyPath(d))) c.addClass("has-note");
      c.createDiv({ cls: "ot-mini-num", text: String(d.date()) });
      const list = days.get(key) || [];
      const open = list.filter((t) => !t.done).length;
      const dots = c.createDiv("ot-mini-dots");
      for (let k = 0; k < Math.min(list.length, 3); k++) dots.createSpan({ cls: "ot-mini-dot" + (k >= open ? " is-done" : "") + (key < todayKey && k < open ? " is-late" : "") });
      if (list.length) c.setAttr("aria-label", `${list.length} task${list.length > 1 ? "s" : ""}`);
      // the first click redraws the calendar, so a second click on the same day within 450 ms counts as a double-click
      c.onclick = () => {
        const last = this._dayClick;
        this._dayClick = { key, t: Date.now() };
        if (last && last.key === key && Date.now() - last.t < 450) tv.addState().open = "p-sel";
        this.taskCursor = d.clone();
        this.render();
      };
    }
    const list = days.get(selKey) || [];
    this.dailyChip(body.createDiv("ot-pane-sel-note"), sel);
    tv.group(body, "p-sel", selKey === todayKey ? "Today" : sel.format("dddd, MMM D"), list, { hideDate: true, always: true, addDate: selKey });
  }
  taskViewMenu(evt, v) {
    const p = this.plugin, views = this.taskPanelViews();
    const m = new Menu();
    for (const [val, t, ic] of [["due", "By due date", "calendar"], ["scheduled", "By scheduled date", "calendar-clock"], ["any", "Due, else scheduled", "calendar-range"]])
      m.addItem((i) => i.setTitle(t).setIcon(ic).setChecked((v.dateField || "any") === val).onClick(async () => { v.dateField = val; await p.saveSettings(false); this.render(); }));
    m.addSeparator();
    m.addItem((i) => i.setTitle("Edit view…").setIcon("pencil").onClick(() =>
      new TaskViewModal(p, v, async (saved) => { Object.assign(v, saved); await p.saveSettings(false); this.render(); }).open()));
    m.addItem((i) => i.setTitle("Duplicate").setIcon("copy").onClick(async () => {
      const c = { ...v, id: "v" + Date.now().toString(36), name: v.name + " copy", filter: { ...(v.filter || {}) } };
      views.splice(views.indexOf(v) + 1, 0, c); p.settings.taskPanelView = c.id; await p.saveSettings(false); this.render();
    }));
    const idx = views.indexOf(v);
    if (idx > 0) m.addItem((i) => i.setTitle("Move left").setIcon("arrow-left").onClick(async () => { views.splice(idx, 1); views.splice(idx - 1, 0, v); await p.saveSettings(false); this.render(); }));
    if (idx < views.length - 1) m.addItem((i) => i.setTitle("Move right").setIcon("arrow-right").onClick(async () => { views.splice(idx, 1); views.splice(idx + 1, 0, v); await p.saveSettings(false); this.render(); }));
    if (views.length > 1) {
      m.addSeparator();
      m.addItem((i) => { i.setTitle("Delete view").setIcon("trash-2").onClick(async () => {
        views.splice(views.indexOf(v), 1); if (p.settings.taskPanelView === v.id) p.settings.taskPanelView = views[0].id;
        await p.saveSettings(false); this.render();
      }); i.setWarning?.(true); });
    }
    m.addSeparator();
    m.addItem((i) => i.setTitle("Reset to default views").setIcon("rotate-ccw").onClick(async () => {
      p.settings.taskPanelViews = null; p.settings.taskPanelView = "today"; await p.saveSettings(false); this.render();
    }));
    m.showAtMouseEvent(evt);
  }

  renderList(pane, withBack = false) {
    const p = this.plugin;
    const key = this.selected;
    if (!key) {
      const close = pane.createDiv("clickable-icon ot-list-close ot-list-close-floating");
      setIcon(close, "panel-right-close");
      close.setAttr("aria-label", "Hide note list");
      close.onclick = () => this.setListClosed(true);
      pane.createDiv({ cls: "ot-empty ot-list-empty", text: "Select an object type" });
      return;
    }
    if (key === "smart:tasks") return this.renderTaskPane(pane, withBack);
    if (key === "smart:calendar" && p.calendarMerged() && p.settings.taskPanelView !== "daily") return this.renderTaskPane(pane, withBack);
    const fk = p.parseFolderKey(key);
    const isType = !key.includes(":") || !!fk;
    const isCal = key === "smart:calendar";
    const isRecent = key === "smart:recent";
    const files = isRecent ? p.filesFor(key) : isCal
      ? p.filesFor(key).map((f) => [f, p.dailyDate(f).valueOf()]).sort((a, b) => b[1] - a[1]).map((x) => x[0])
      : this.sortedFiles(key);
    const label = p.labelFor(key);

    const header = pane.createDiv("ot-list-header");
    if (withBack) {
      const back = header.createDiv("clickable-icon ot-back");
      setIcon(back, "chevron-left");
      back.onclick = () => this.select(null);
    }
    const headerIconInfo = fk ? p.nearestIconForFolder(fk.path, fk.type) : null;
    const iconEl = fk
      ? p.paintResolvedIcon(header.createSpan("ot-list-icon"), headerIconInfo, "folder", p.colorFor(key))
      : paintIcon(header.createSpan("ot-list-icon"), p.iconFor(key), key.startsWith("smart:") ? "#8E8E93" : p.colorFor(key));
    if (fk) {
      const root = p.typeRoot(fk.type);
      const underRoot = root && fk.path.startsWith(root + "/");
      const rel = underRoot ? fk.path.slice(root.length + 1).split("/") : fk.path.split("/");
      const curName = rel[rel.length - 1] || label;
      const ancestors = [{ label: p.labelFor(fk.type), icon: isImageIcon(p.iconFor(fk.type)) ? "shapes" : p.iconFor(fk.type), key: fk.type }];
      for (let i = 0; i < rel.length - 1; i++) {
        const apath = underRoot ? `${root}/${rel.slice(0, i + 1).join("/")}` : rel.slice(0, i + 1).join("/");
        const akey = p.folderKey(fk.type, apath);
        const aic = p.settings.types[akey]?.icon;
        ancestors.push({ label: rel[i], icon: aic && !isImageIcon(aic) ? aic : "folder", key: akey });
      }
      const fullPath = [p.labelFor(fk.type), ...rel].join(" › ");
      const titleEl = header.createSpan({ cls: "ot-list-title ot-list-folder-title", text: curName });
      const showParents = (evt) => {
        evt.preventDefault();
        const m = new Menu();
        for (const a of ancestors) {
          m.addItem((i) => i.setTitle(a.label).setIcon(a.icon || "folder").onClick(() => this.select(a.key)));
        }
        const fnote = p.folderNoteOf(fk.path);
        if (fnote) {
          m.addSeparator();
          m.addItem((i) => i.setTitle("Open folder note").setIcon("file-text").onClick(() => this.app.workspace.getLeaf(false).openFile(fnote)));
        }
        m.showAtMouseEvent(evt);
      };
      for (const target of [iconEl, titleEl]) {
        target.setAttr("aria-label", `${fullPath} · Right-click for parent folders`);
        target.oncontextmenu = showParents;
      }
    } else header.createSpan({ cls: "ot-list-title", text: label });
    header.createSpan({ cls: "ot-list-count", text: String(files.length) });
    if (!withBack) {
      const close = header.createDiv("clickable-icon ot-list-close");
      setIcon(close, "panel-right-close");
      close.setAttr("aria-label", "Hide note list");
      close.onclick = () => this.setListClosed(true);
    }
    header.createDiv("ot-spacer");
    if (isCal && p.calendarMerged()) this.taskTabsBar(pane, null, null);

    const tools = createDiv("ot-list-tools");
    const hbtn = (icon, tip, fn) => {
      const b = tools.createDiv("clickable-icon ot-head-btn");
      setIcon(b, icon);
      b.setAttr("aria-label", tip);
      b.onclick = fn;
      return b;
    };
    const pr = isCal || isRecent ? { ...this.listPrefs(key), group: "none" } : this.listPrefs(key);
    if (!isCal && !isRecent) hbtn("arrow-up-down", "Sort", (evt) => {
      const m = new Menu();
      m.addItem((i) => i.setTitle("Sort by").setIsLabel?.(true) ?? i.setTitle("Sort by").setDisabled(true));
      for (const [v, t, ic] of [["manual", "Manual (drag)", "grip-vertical"], ["title", "Title", "type"], ["created", "Created time", "calendar-plus"], ["edited", "Last edited time", "pencil"]]) {
        m.addItem((i) => i.setTitle(t).setIcon(ic).setChecked(pr.sort === v).onClick(() => this.setListPref(key, { sort: v })));
      }
      m.addSeparator();
      m.addItem((i) => i.setTitle("Ascending").setIcon("arrow-up").setChecked(pr.dir === "asc").onClick(() => this.setListPref(key, { dir: "asc" })));
      m.addItem((i) => i.setTitle("Descending").setIcon("arrow-down").setChecked(pr.dir === "desc").onClick(() => this.setListPref(key, { dir: "desc" })));
      m.showAtMouseEvent(evt);
    });
    const gb = isCal || isRecent ? null : hbtn("layers", "Group by", (evt) => {
      const m = new Menu();
      m.addItem((i) => i.setTitle("Group by").setIsLabel?.(true) ?? i.setTitle("Group by").setDisabled(true));
      m.addItem((i) => i.setTitle("No group").setIcon("list").setChecked(pr.group === "none").onClick(() => this.setListPref(key, { group: "none" })));
      m.addItem((i) => i.setTitle("Date").setIcon("calendar").setChecked(pr.group === "date").onClick(() => this.setListPref(key, { group: "date" })));
      if (!key.startsWith("smart:")) m.addItem((i) => i.setTitle("Folder").setIcon("folder").setChecked(pr.group === "folder").onClick(() => this.setListPref(key, { group: "folder" })));
      const props = this.groupableProps(files);
      if (props.length) m.addSeparator();
      for (const k of props) {
        m.addItem((i) => i.setTitle(k).setIcon("tag").setChecked(pr.group === "prop:" + k).onClick(() => this.setListPref(key, { group: "prop:" + k })));
      }
      m.showAtMouseEvent(evt);
    });
    gb?.toggleClass("is-active", pr.group !== "none");
    if (isCal) hbtn("calendar-plus", "Open today's note", (evt) => p.openDaily(moment(), evt));
    hbtn("sliders-horizontal", "Show in list", (evt) => {
      const m = new Menu();
      const label = (t) => m.addItem((i) => i.setTitle(t).setIsLabel?.(true) ?? i.setTitle(t).setDisabled(true));
      if (p.settings.listMode === "grid") {
        label("Gallery preview");
        m.addItem((i) => i.setTitle("Image").setIcon("image").setChecked(pr.gridPreview !== "contents").onClick(() => this.setListPref(key, { gridPreview: "banner" })));
        m.addItem((i) => i.setTitle("Contents").setIcon("file-text").setChecked(pr.gridPreview === "contents").onClick(() => this.setListPref(key, { gridPreview: "contents" })));
      } else {
        label("Preview");
        // preview is on (two lines) or off
        m.addItem((i) => i.setTitle("Show").setChecked(pr.preview > 0).onClick(() => this.setListPref(key, { preview: 2 })));
        m.addItem((i) => i.setTitle("None").setChecked(!(pr.preview > 0)).onClick(() => this.setListPref(key, { preview: 0 })));
      }
      m.addSeparator();
      m.addItem((i) => i.setTitle("Tags").setIcon("hash").setChecked(!!pr.tags).onClick(() => this.setListPref(key, { tags: !pr.tags })));
      const cands = [...new Set([...(pr.props || []), ...this.displayProps(files)])];
      if (cands.length) { m.addSeparator(); label("Properties"); }
      for (const k of cands) {
        const on = (pr.props || []).includes(k);
        m.addItem((i) => i.setTitle(k).setIcon("list").setChecked(on).onClick(() =>
          this.setListPref(key, { props: on ? pr.props.filter((x) => x !== k) : [...(pr.props || []), k] })));
      }
      m.showAtMouseEvent(evt);
    });
    hbtn(p.settings.listMode === "grid" ? "list" : "layout-grid", "Toggle list / grid", async () => {
      p.settings.listMode = p.settings.listMode === "grid" ? "list" : "grid";
      await p.saveSettings(false); this.render();
    });
    if (isType) hbtn("square-pen", `New ${label}`, () => p.createObject(key));

    const srow = pane.createDiv("ot-list-search-row");
    const sw = srow.createDiv("ot-list-search");
    srow.appendChild(tools);
    setIcon(sw.createSpan("ot-search-icon"), "search");
    const search = sw.createEl("input", { type: "text", placeholder: `Search ${label.toLowerCase()}` });
    search.value = this.query;

    if (isCal) this.renderCalendar(pane, files);
    const listEl = pane.createDiv("ot-list");
    listEl.toggleClass("is-grid", p.settings.listMode === "grid");
    const dropDir = fk ? fk.path : (isType ? p.typeRoot(key) : null);
    if (dropDir) p.bindExternalDrop(listEl, () => dropDir);
    const draw = () => {
      listEl.empty();
      const q = this.query.toLowerCase();
      const visible = files.filter((f) => !q || f.basename.toLowerCase().includes(q));
      const metaTs = (f) => this.sortTime(f, pr.sort === "created" ? "created" : "edited");
      // render in chunks: big types used to build every row up front
      const limit = this.listLimit || 60;
      let shown = 0, hidden = 0;
      const put = (parent, f) => {
        if (shown >= limit) { hidden++; return; }
        shown++;
        if (isCal && p.settings.listMode !== "grid") return this.renderItem(parent, f, p.dailyDate(f).format("dddd, LL"), pr);
        return p.settings.listMode === "grid" ? this.renderCard(parent, f, key, pr) : this.renderItem(parent, f, metaTs(f), pr);
      };
      const finish = () => {
        if (!hidden) return;
        const more = listEl.createDiv("ot-show-more");
        more.setText(`Show ${Math.min(hidden, 100)} more · ${hidden} left`);
        more.onclick = () => { this.listLimit = limit + 100; draw(); };
        const io = new IntersectionObserver((es) => { if (es[0].isIntersecting) { io.disconnect(); more.click(); } }, { root: listEl, rootMargin: "300px" });
        io.observe(more);
      };
      if (isCal && !visible.length) {
        listEl.createDiv({ cls: "ot-cal-empty", text: q ? "No daily notes match." : "No daily notes yet. Click a day to create one." });
      } else if (pr.group === "none") {
        const wrap = listEl.createDiv("ot-group-items");
        visible.forEach((f) => put(wrap, f));
      } else if (pr.group === "folder") {
        // nested tree: folders inside folders
        const fk = p.parseFolderKey(key);
        const base = fk ? fk.path : p.typeRoot(this.prefKey(key));
        const mk = (name, path) => ({ name, path, files: [], kids: new Map(), total: 0 });
        const root = mk("", base);
        for (const f of visible) {
          const fp = f.parent?.path || "";
          const rel = base && fp.startsWith(base + "/") ? fp.slice(base.length + 1) : (fp === base ? "" : fp);
          let node = root;
          node.total++;
          if (rel) for (const seg of rel.split("/")) {
            if (!node.kids.has(seg)) node.kids.set(seg, mk(seg, node.path ? node.path + "/" + seg : seg));
            node = node.kids.get(seg);
            node.total++;
          }
          node.files.push(f);
        }
        this.collapsed ||= new Set();
        this.opened ||= new Set();
        const renderNode = (parent, node, depth) => {
          const kids = [...node.kids.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
          for (const kid of kids) {
            const id = "folder|" + kid.path;
            const closed = !this.opened.has(id);
            const h = parent.createDiv("ot-group ot-folder-group");
            h.dataset.depth = String(depth);
            h.toggleClass("is-collapsed", closed);
            const chev = h.createSpan("ot-group-chev");
            setIcon(chev, "chevron-down");
            chev.onclick = (e) => {
              e.stopPropagation();
              closed ? this.opened.add(id) : this.opened.delete(id);
              draw();
            };
            const fi = p.nearestIconForFolder(kid.path, fk ? fk.type : (!key.includes(":") ? key : null));
            const gic = h.createSpan("ot-group-icon");
            if (fi) p.paintResolvedIcon(gic, fi, closed ? "folder" : "folder-open", NO_COLOR);
            else setIcon(gic, closed ? "folder" : "folder-open");
            h.createSpan({ cls: "ot-group-label", text: kid.name });
            h.createSpan({ cls: "ot-group-count", text: String(kid.total) });
            h.onclick = (e) => {
              const fn = p.folderNoteOf(kid.path);
              if (closed) this.opened.add(id);
              else if (!fn) this.opened.delete(id);
              draw();
              if (fn) p.openFromPanel(fn, e);
            };
            const wrap = parent.createDiv("ot-group-items ot-folder-items");
            if (!closed) renderNode(wrap, kid, depth + 1);
          }
          node.files.forEach((f) => put(parent, f));
        };
        renderNode(listEl, root, 0);
      } else {
        const groups = new Map();
        for (const f of visible) {
          const g = this.groupOf(f, pr, key);
          if (!groups.has(g.label)) groups.set(g.label, { order: g.order, files: [] });
          const e = groups.get(g.label);
          e.files.push(f);
          if (typeof g.order === "number") e.order = Math.min(e.order, g.order);
        }
        const entries = [...groups.entries()].sort((a, b) => typeof a[1].order === "number"
          ? a[1].order - b[1].order
          : String(a[1].order).localeCompare(String(b[1].order), undefined, { numeric: true }));
        this.collapsed ||= new Set();
        this.opened ||= new Set();
        for (const [label, g] of entries) {
          const id = pr.group + "|" + label;
          const h = listEl.createDiv("ot-group" + (pr.group === "date" ? " is-date" : ""));
          setIcon(h.createSpan("ot-group-chev"), "chevron-down");
          if (pr.group !== "date") {
            const gi = h.createSpan("ot-group-icon");
            setIcon(gi, "tag");
          }
          const lab = h.createSpan("ot-group-label");
          if (pr.group === "folder" && label.includes("/")) {
            const parts = label.split("/");
            lab.createSpan({ cls: "ot-group-parent", text: parts.slice(0, -1).join(" › ") + " › " });
            lab.createSpan({ text: parts[parts.length - 1] });
          } else lab.setText(label);
          h.createSpan({ cls: "ot-group-count", text: String(g.files.length) });
          const wrap = listEl.createDiv("ot-group-items");
          const dateGroup = pr.group === "date";
          const closed = dateGroup ? this.collapsed.has(id) : !this.opened.has(id);
          h.toggleClass("is-collapsed", closed);
          if (!closed) g.files.forEach((f) => put(wrap, f));
          h.onclick = () => {
            if (dateGroup) closed ? this.collapsed.delete(id) : this.collapsed.add(id);
            else closed ? this.opened.add(id) : this.opened.delete(id);
            draw();
          };
        }
      }
      finish();
      listEl.toggleClass("is-flat", !listEl.querySelector(".ot-group-items"));
      this.markActive();
    };
    search.oninput = () => { this.query = search.value; this.listLimit = 0; draw(); };
    draw();
  }

  bindFile(el, file, treeCtx = null) {
    el.dataset.path = file.path;
    el.addClass("ot-selectable-file");
    if (this.multiSel?.has(file.path)) el.addClass("is-multi-selected");
    el.onclick = (evt) => {
      this.multiSel ||= new Set();
      if (evt.shiftKey && this.lastAnchorPath) {
        evt.preventDefault();
        evt.stopPropagation();
        const pane = el.closest(".ot-pane") || this.contentEl;
        const rows = [...pane.querySelectorAll(".ot-selectable-file")];
        const paths = rows.map((r) => r.dataset.path).filter(Boolean);
        const a = paths.indexOf(this.lastAnchorPath), b = paths.indexOf(file.path);
        if (a >= 0 && b >= 0) {
          const [lo, hi] = a < b ? [a, b] : [b, a];
          if (!evt.metaKey && !evt.ctrlKey) this.multiSel.clear();
          for (let i = lo; i <= hi; i++) this.multiSel.add(paths[i]);
        } else {
          this.multiSel.add(file.path);
        }
        this.syncMultiSelDom();
        return;
      }
      if (evt.metaKey || evt.ctrlKey) {
        evt.preventDefault();
        evt.stopPropagation();
        if (this.multiSel.has(file.path)) this.multiSel.delete(file.path);
        else this.multiSel.add(file.path);
        this.lastAnchorPath = file.path;
        this.syncMultiSelDom();
        return;
      }
      if (this.multiSel.size) this.clearMultiSel();
      this.lastAnchorPath = file.path;
      this.plugin.openFromPanel(file, evt);
    };
    el.onmouseover = (evt) => this.app.workspace.trigger("hover-link", {
      event: evt, source: VIEW_TYPE, hoverParent: this, targetEl: el, linktext: file.path,
    });
    el.oncontextmenu = (evt) => {
      if (this.multiSel?.size > 1 && this.multiSel.has(file.path)) return this.multiNoteMenu(evt, this.selectedFiles());
      if (this.multiSel?.size) this.clearMultiSel();
      this.noteMenu(evt, file);
    };
    el.draggable = !Platform.isMobile;
    el.ondragstart = (evt) => {
      if (treeCtx) this._treeDrag = { containerKey: treeCtx.containerKey, path: file.path, kind: "file" };
      else if (el.classList.contains("ot-item")) this._listDrag = { key: this.selected, path: file.path };
      el.addClass("is-dragging");
      const paths = this.multiSel?.size > 1 && this.multiSel.has(file.path) ? [...this.multiSel] : [file.path];
      try { evt.dataTransfer.setData("text/ot-files", JSON.stringify(paths)); } catch (e) {}
      const dm = this.app.dragManager;
      if (dm) dm.onDragStart(evt, paths.length > 1 && dm.dragFiles ? dm.dragFiles(evt, this.selectedFiles()) : dm.dragFile(evt, file));
    };
    el.ondragend = () => {
      this._treeDrag = null;
      this._listDrag = null;
      el.removeClass("is-dragging");
    };
    if (treeCtx) {
      el.ondragover = (e) => {
        const td = this._treeDrag;
        if (!td || td.containerKey !== treeCtx.containerKey || td.path === file.path) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        const after = e.offsetY > el.offsetHeight / 2;
        el.toggleClass("ot-drop-before", !after);
        el.toggleClass("ot-drop-after", after);
      };
      el.ondragleave = () => el.removeClass("ot-drop-before", "ot-drop-after");
      el.ondrop = async (e) => {
        const td = this._treeDrag;
        const after = el.hasClass("ot-drop-after");
        this._treeDrag = null;
        el.removeClass("ot-drop-before", "ot-drop-after");
        if (!td || td.containerKey !== treeCtx.containerKey || td.path === file.path) return;
        e.preventDefault();
        await treeCtx.reorderSibling(td.path, file.path, after);
      };
    } else if (el.classList.contains("ot-item")) {
      el.ondragover = (e) => {
        const ld = this._listDrag;
        if (!ld || ld.key !== this.selected || ld.path === file.path) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        const after = e.offsetY > el.offsetHeight / 2;
        el.toggleClass("ot-drop-before", !after);
        el.toggleClass("ot-drop-after", after);
      };
      el.ondragleave = () => el.removeClass("ot-drop-before", "ot-drop-after");
      el.ondrop = async (e) => {
        const ld = this._listDrag;
        const after = el.hasClass("ot-drop-after");
        this._listDrag = null;
        el.removeClass("ot-drop-before", "ot-drop-after");
        if (!ld || ld.key !== this.selected || ld.path === file.path) return;
        e.preventDefault();
        const curPaths = this.sortedFiles(this.selected).map((f) => f.path);
        const next = curPaths.filter((x) => x !== ld.path);
        const ti = next.indexOf(file.path);
        if (ti < 0) return;
        next.splice(ti + (after ? 1 : 0), 0, ld.path);
        this.plugin.settings.listOrder ||= {};
        this.plugin.settings.listOrder[this.selected] = next;
        await this.setListPref(this.selected, { sort: "manual" });
      };
    }
  }

  /** frontmatter properties these files use (candidates for "Show in list") */
  displayProps(files) {
    const cnt = new Map();
    const skip = new Set([this.plugin.prop, "position", "tags", "aliases", "cssclasses", ...THUMB_KEYS]);
    for (const f of files.slice(0, 400)) {
      for (const k of Object.keys(this.app.metadataCache.getFileCache(f)?.frontmatter || {})) if (!skip.has(k)) cnt.set(k, (cnt.get(k) || 0) + 1);
    }
    return [...cnt.entries()].filter(([, c]) => c >= Math.max(1, files.length * 0.1)).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k]) => k);
  }

  /** plain-text start of a note for the list preview (cached per mtime) */
  async previewText(file) {
    this._previews ||= new Map();
    const hit = this._previews.get(file.path);
    if (hit && hit.mtime === file.stat.mtime) return hit.text;
    if (file.extension !== "md") return "";
    let body = await this.app.vault.cachedRead(file);
    const fmEnd = this.app.metadataCache.getFileCache(file)?.frontmatterPosition?.end?.offset;
    if (fmEnd) body = body.slice(fmEnd);
    const text = body.slice(0, 2000)
      .replace(/```[\s\S]*?(```|$)/g, " ")
      .replace(/%%[\s\S]*?(%%|$)/g, " ")
      .replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+\[.\]\s+|[-*+]\s+|\d+\.\s+)/gm, "")
      .replace(/[*_~=`]+/g, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ").trim().slice(0, 280);
    this._previews.set(file.path, { mtime: file.stat.mtime, text });
    return text;
  }

  renderItem(listEl, file, ts, disp = {}) {
    const item = listEl.createDiv("ot-item");
    const text = item.createDiv("ot-item-text");
    text.createDiv({ cls: "ot-item-title", text: file.basename });
    if (disp.preview > 0 && file.extension === "md") {
      const pv = text.createDiv("ot-item-preview");
      pv.style.setProperty("--ot-lines", "2");
      // read the note only when its row is (about to be) on screen
      this._pvIO ||= new IntersectionObserver((entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          this._pvIO?.unobserve(e.target);
          const f = e.target._otFile;
          if (f) this.previewText(f).then((t) => { if (t) e.target.setText(t); else e.target.remove(); });
        }
      }, { rootMargin: "250px" });
      pv._otFile = file;
      this._pvIO.observe(pv);
    }
    const meta = text.createDiv("ot-item-meta");
    meta.createSpan({ text: typeof ts === "string" ? ts : relTime(ts) });
    const cache = this.app.metadataCache.getFileCache(file);
    for (const k of disp.props || []) {
      let v = cache?.frontmatter?.[k];
      if (v == null || v === "" || typeof v === "object" && !Array.isArray(v)) continue;
      v = (Array.isArray(v) ? v : [v]).filter((x) => x != null && typeof x !== "object").map(cleanLink).join(", ");
      if (!v) continue;
      const c = meta.createSpan({ cls: "ot-item-prop", text: typeof v === "string" && v.length > 40 ? v.slice(0, 40) + "…" : String(v) });
      c.setAttr("aria-label", k);
    }
    if (disp.tags) for (const t of [...new Set(getAllTags(cache || {}) || [])].slice(0, 5)) {
      const tcol = this.plugin.propChipColor("tags", t);
      const s = meta.createSpan({ cls: "ot-item-tag" + (tcol ? " has-color" : ""), text: t });
      if (tcol) s.style.setProperty("--ot-chip-color", tcol);
    }
    // file type at the bottom right, small like the date
    if (file.extension !== "md") meta.createSpan({ cls: "ot-ext-badge", text: file.extension.toUpperCase() });
    const thumb = this.plugin.thumbnailFor(file);
    if (thumb) item.createEl("img", { cls: "ot-thumb", attr: { src: thumb, loading: "lazy" } });
    this.bindFile(item, file);
  }

  renderCard(listEl, file, key, disp = {}) {
    const p = this.plugin;
    const card = listEl.createDiv("ot-item ot-grid-card");
    const useContents = disp?.gridPreview === "contents" && file.extension === "md";
    if (useContents) {
      card.addClass("is-contents");
      const ex = card.createDiv("ot-card-excerpt");
      p.observeExcerpt(ex, file, (el2) => el2.createDiv({ cls: "ot-card-excerpt-empty", text: "Empty note" }));
    } else {
      const cover = card.createDiv("ot-card-cover");
      const src = p.thumbnailFor(file);
      if (src) cover.createEl("img", { attr: { src: p.themedSrc(src), "data-ot-src": src, loading: "lazy", decoding: "async" } });
      else {
        const li = p.linkIconFor(file.path, "");
        p.paintResolvedIcon(cover.createDiv("ot-card-placeholder"), li, p.iconFor(p.typeOfFile(file) || key), p.colorFor(p.typeOfFile(file) || key));
      }
    }
    card.createDiv({ cls: "ot-card-title", text: file.basename });
    if (file.extension !== "md") card.createDiv("ot-card-ext").createSpan({ cls: "ot-ext-badge", text: file.extension.toUpperCase() });
    this.bindFile(card, file);
  }

  renderCalendar(pane, files) {
    const p = this.plugin;
    const byDay = new Map(files.map((f) => [p.dailyDate(f).format("YYYY-MM-DD"), f]));
    const month = (this.calMonth ||= moment().startOf("month"));
    const cal = pane.createDiv("ot-cal");
    const head = cal.createDiv("ot-cal-head");
    const title = head.createDiv("ot-cal-title");
    title.createSpan({ cls: "ot-cal-month", text: month.format("MMMM") });
    title.createSpan({ cls: "ot-cal-year", text: month.format("YYYY") });
    const nav = head.createDiv("ot-cal-nav");
    const go = (m) => { this.calMonth = m.clone().startOf("month"); this.render(); };
    const btn = (icon, tip, fn) => { const b = nav.createDiv("ot-cal-btn"); setIcon(b, icon); b.setAttr("aria-label", tip); b.onclick = fn; };
    btn("chevron-left", "Previous month", () => go(month.clone().subtract(1, "month")));
    const today = nav.createDiv({ cls: "ot-cal-today", text: "Today" });
    today.onclick = () => go(moment());
    btn("chevron-right", "Next month", () => go(month.clone().add(1, "month")));

    const grid = cal.createDiv("ot-cal-grid");
    const first = moment.localeData().firstDayOfWeek();
    for (let i = 0; i < 7; i++) grid.createDiv({ cls: "ot-cal-dow", text: moment().day((first + i) % 7).format("dd") });
    const offset = (month.day() - first + 7) % 7;
    const weeks = Math.ceil((offset + month.daysInMonth()) / 7);
    const d = month.clone().subtract(offset, "day");
    const todayKey = moment().format("YYYY-MM-DD");
    for (let i = 0; i < weeks * 7; i++, d.add(1, "day")) {
      const day = d.clone();
      const k = day.format("YYYY-MM-DD");
      const f = byDay.get(k);
      const cell = grid.createDiv("ot-cal-day");
      cell.createSpan({ cls: "ot-cal-num", text: String(day.date()) });
      cell.createSpan("ot-cal-dot");
      cell.toggleClass("is-outside", day.month() !== month.month());
      cell.toggleClass("is-today", k === todayKey);
      cell.toggleClass("has-note", !!f);
      if (f) cell.dataset.path = f.path;
      cell.setAttr("aria-label", day.format("LL") + (f ? "" : " · New daily note"));
      cell.onclick = (evt) => p.openDaily(day, evt);
    }
  }

  /** what the main area shows, as a sidebar key: Home, the tasks view, or a type page (null for anything else) */
  mainContextKey() {
    const p = this.plugin;
    const leaf = this.app.workspace.getMostRecentLeaf?.(this.app.workspace.rootSplit) || this.app.workspace.activeLeaf;
    const type = leaf?.view?.getViewType?.();
    if (type === HOME_VIEW) return "smart:home";
    if (type === TASKS_VIEW) return p.calendarMerged() ? "smart:calendar" : "smart:tasks";
    if (type === TAG_VIEW && leaf?.view?.tag) return "tag:" + leaf.view.tag;
    if (type === COLLECTION_VIEW && leaf?.view?.key) return leaf.view.key;
    const file = leaf?.view?.file;
    if (!file) return null;
    if (p.homeFile()?.path === file.path) return "smart:home";
    const tk = p.typePageKey(file) || Object.keys(p.settings.types).find((k) => !k.includes(":") && p.typeNotePath(k) === file.path);
    if (tk) return tk;
    const fnFolder = p.folderOfFolderNote(file);
    return fnFolder ? p.folderSelectKey(fnFolder.path) : null;
  }

  markActive() {
    if (this._markRaf) return;
    this._markRaf = requestAnimationFrame(() => {
      this._markRaf = 0;
      if (!this.contentEl.isConnected) return;
      this._applyMarkActive();
    });
  }
  _applyMarkActive() {
    // highlight what the main area shows (Home, the tasks view, a type page); otherwise the list's selection
    // the sidebar's own selection only counts while its list panel is open;
    // with the panel closed, the highlight follows the main area (nothing for an ordinary note)
    const listOpen = !this.plugin.settings.listClosed;
    const ctx = this.mainContextKey();
    const want = listOpen ? (this._preferSelected ? this.selected : ctx || this.selected) : ctx;
    this.contentEl.querySelectorAll(".ot-nav-pane .ot-nav-row[data-nav-key], .ot-pane > .ot-scroll .ot-nav-row[data-nav-key]").forEach((el) =>
      el.toggleClass("is-selected", el.dataset.navKey === want));
    // the note shown in the main area (getActiveFile() keeps the last note even while Home is open);
    // nothing when the main area is Home, the tasks view or a type page
    const mainLeaf = this.app.workspace.getMostRecentLeaf?.(this.app.workspace.rootSplit) || this.app.workspace.activeLeaf;
    const active = ctx ? null : mainLeaf?.view?.file?.path || null;
    this.contentEl.querySelectorAll(".ot-cal-day").forEach((el) => el.toggleClass("is-active", !!el.dataset.path && el.dataset.path === active));
    this.contentEl.querySelectorAll(".ot-item").forEach((el) => el.toggleClass("is-active", el.dataset.path === active));
    this.contentEl.querySelectorAll(".ot-file-row").forEach((el) => el.toggleClass("is-active-note", el.dataset.path === active));
    // any other row still marked from an earlier draw (pinned notes, favorites…)
    this.contentEl.querySelectorAll(".is-active-note").forEach((el) => { if (el.dataset.path !== active) el.removeClass("is-active-note"); });
    if (active) this.contentEl.querySelectorAll(".ot-nav-row[data-path]").forEach((el) => el.toggleClass("is-active-note", el.dataset.path === active));
  }
}

/* ───────────────────────────── Modals ───────────────────────────── */

class BannerPickerModal extends SuggestModal {
  constructor(plugin, file) {
    super(plugin.app);
    this.plugin = plugin; this.file = file;
    const rawFolder = String(plugin.settings.bannerFolder || "").trim();
    const normFolder = rawFolder && rawFolder !== "/" ? normalizePath(rawFolder) : "";
    this.bannerFolder = normFolder;
    this.showAll = !normFolder;
    this.setPlaceholder(normFolder ? `Search banners in ${normFolder}, or paste an image URL` : "Search vault images, or paste an image URL");
    this.modalEl.addClass("ot-banner-modal");
    const all = plugin.app.vault.getFiles().filter((f) => IMG_EXT.includes(f.extension.toLowerCase()) && !plugin.lightTwinOf(f))
      .sort((a, b) => b.stat.mtime - a.stat.mtime);
    this.images = all;
    if (normFolder) {
      const pref = normFolder + "/";
      this.folderImages = all.filter((f) => f.path.startsWith(pref));
      this.otherImages = all.filter((f) => !f.path.startsWith(pref));
    } else {
      this.folderImages = [];
      this.otherImages = all;
    }
  }
  onOpen() {
    super.onOpen();
    if (this.bannerFolder && this.resultContainerEl) {
      const bar = createDiv("ot-banner-scope");
      const folderName = this.bannerFolder.split("/").pop() || this.bannerFolder;
      const bFolder = bar.createEl("button", {
        cls: "ot-banner-scope-btn",
        attr: { type: "button", "aria-label": this.bannerFolder },
      });
      setIcon(bFolder.createSpan("ot-banner-scope-ic"), "folder");
      bFolder.createSpan({ text: `${folderName} (${this.folderImages.length})` });
      const bAll = bar.createEl("button", {
        cls: "ot-banner-scope-btn",
        attr: { type: "button" },
      });
      setIcon(bAll.createSpan("ot-banner-scope-ic"), "images");
      bAll.createSpan({ text: `All images (${this.images.length})` });
      this._syncScopeBar = () => {
        bFolder.toggleClass("is-active", !this.showAll);
        bAll.toggleClass("is-active", this.showAll);
        this.setPlaceholder(this.showAll
          ? "Search all vault images, or paste an image URL"
          : `Search banners in ${this.bannerFolder}, or paste an image URL`);
      };
      bFolder.onclick = (e) => { e.preventDefault(); this.setShowAll(false); };
      bAll.onclick = (e) => { e.preventDefault(); this.setShowAll(true); };
      this._syncScopeBar();
      this.resultContainerEl.before(bar);
    }
  }
  setShowAll(next) {
    if (this.showAll === !!next) return;
    this.showAll = !!next;
    this._syncScopeBar?.();
    if (typeof this.updateSuggestions === "function") this.updateSuggestions();
    else this.inputEl?.dispatchEvent(new Event("input"));
    this.inputEl?.focus();
  }
  selectSuggestion(item, evt) {
    if (item?.toggleAll) {
      this.setShowAll(!this.showAll);
      return;
    }
    super.selectSuggestion(item, evt);
  }
  getSuggestions(q) {
    q = q.trim();
    if (/^https?:\/\//.test(q)) return [{ url: q }];
    const ql = q.toLowerCase();
    const match = (f) => !ql || f.path.toLowerCase().includes(ql);
    let out;
    if (this.bannerFolder) {
      const inFolder = this.folderImages.filter(match);
      if (this.showAll) {
        const rest = this.otherImages.filter(match);
        out = [...inFolder, ...rest].slice(0, 80).map((f) => ({ file: f }));
      } else {
        out = inFolder.slice(0, 60).map((f) => ({ file: f }));
        const restCount = ql ? this.otherImages.filter(match).length : this.otherImages.length;
        if (restCount > 0) {
          out.push({ toggleAll: true, toAll: true, count: restCount });
        }
      }
    } else {
      out = this.images.filter(match).slice(0, 60).map((f) => ({ file: f }));
    }
    // borrow a banner from a folder above or from an object type
    if (this.file && !this.plugin.typePageKey?.(this.file)) {
      const srcs = this.plugin.bannerSources(this.file)
        .filter((x) => !ql || "default banner same as".includes(ql) || x.label.toLowerCase().includes(ql));
      out.unshift(...srcs.map((x) => ({ borrow: x })));
    }
    return out;
  }
  renderSuggestion(item, el) {
    el.addClass("ot-banner-option");
    if (item.toggleAll) {
      el.addClass("ot-banner-toggle-all");
      const sw = el.createDiv("ot-banner-option-img ot-banner-option-more");
      setIcon(sw, "images");
      const t = el.createDiv("ot-banner-option-text");
      t.createDiv({ text: "Show all vault images" });
      t.createDiv({ cls: "ot-banner-option-path", text: `+${item.count} more outside ${this.bannerFolder}` });
      return;
    }
    if (item.borrow) {
      const x = item.borrow;
      if (x.src) el.createEl("img", { cls: "ot-banner-option-img", attr: { src: x.src } });
      else {
        const sw = el.createDiv("ot-banner-option-img ot-banner-option-gen");
        sw.style.setProperty("--ot-color", x.banner.color);
        setIcon(sw, isImageIcon(x.banner.icon) ? "shapes" : x.banner.icon);
      }
      const t = el.createDiv("ot-banner-option-text");
      const cur = this.plugin.defaultBannerSource(this.file);
      t.createDiv({ text: `Same as ${x.label}` + (cur && cur.id === x.id ? "  ✓" : "") });
      t.createDiv({ cls: "ot-banner-option-path", text: x.kind });
      return;
    }
    const src = item.url || this.app.vault.getResourcePath(item.file);
    el.createEl("img", { cls: "ot-banner-option-img", attr: { src, loading: "lazy" } });
    const t = el.createDiv("ot-banner-option-text");
    t.createDiv({ text: item.url ? "Use image URL" : item.file.basename });
    t.createDiv({ cls: "ot-banner-option-path", text: item.url || item.file.parent?.path || "/" });
  }
  async onChooseSuggestion(item) {
    if (item?.toggleAll) return;
    if (item.borrow) {
      if (this.plugin.bannerKey(this.file)) await this.plugin.setBanner(this.file, null);
      await this.plugin.setDefaultBanner(this.file, item.borrow.id);
      return;
    }
    this.plugin.setBanner(this.file, item.url || `[[${item.file.path}]]`);
  }
}

/** the banner picker, reused to pick a Tasks background */
class TaskBgModal extends BannerPickerModal {
  constructor(plugin, onPick) { super(plugin, null); this.onPick = onPick; this.setPlaceholder("Pick a background image, or paste an image URL"); }
  onChooseSuggestion(item) { if (item?.toggleAll) return; this.onPick(item.url || item.file.path); }
}

/** folder picker for moving multiple selected files at once */
class FolderPickerModal extends SuggestModal {
  constructor(plugin, onPick) {
    super(plugin.app);
    this.plugin = plugin;
    this.onPick = onPick;
    this.setPlaceholder("Move selected files to folder…");
    this.folders = plugin.app.vault.getAllLoadedFiles()
      .filter((f) => f instanceof TFolder)
      .map((f) => f.path)
      .sort((a, b) => a.localeCompare(b));
  }
  getSuggestions(q) {
    const ql = q.trim().toLowerCase();
    return this.folders.filter((p) => !ql || p.toLowerCase().includes(ql)).slice(0, 80);
  }
  renderSuggestion(path, el) {
    el.createDiv({ text: path === "/" ? "/ (Vault root)" : path });
  }
  onChooseSuggestion(path) { this.onPick(path); }
}

class TextPromptModal extends Modal {
  constructor(plugin, title, value, onOk) { super(plugin.app); Object.assign(this, { title, value, onOk }); }
  onOpen() {
    this.modalEl.addClass("ot-modal");
    this.titleEl.setText(this.title);
    const inp = this.contentEl.createEl("input", { cls: "ot-modal-input", type: "text" });
    inp.value = this.value || "";
    const ok = () => { const v = inp.value.trim(); this.close(); if (v) this.onOk(v); };
    inp.onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); ok(); } };
    const b = this.contentEl.createDiv("ot-config-buttons");
    b.createDiv("ot-spacer");
    b.createEl("button", { text: "Cancel" }).onclick = () => this.close();
    b.createEl("button", { cls: "mod-cta", text: "Save" }).onclick = ok;
    window.setTimeout(() => { inp.focus(); inp.select(); }, 0);
  }
  onClose() { this.contentEl.empty(); }
}

class ConfirmModal extends Modal {
  constructor(plugin, title, text, cta, onOk) { super(plugin.app); Object.assign(this, { title, text, cta, onOk }); }
  onOpen() {
    this.modalEl.addClass("ot-modal");
    this.titleEl.setText(this.title);
    this.contentEl.createEl("p", { text: this.text });
    const b = this.contentEl.createDiv("ot-config-buttons");
    b.createDiv("ot-spacer");
    b.createEl("button", { text: "Cancel" }).onclick = () => this.close();
    const ok = b.createEl("button", { cls: "mod-warning", text: this.cta });
    ok.onclick = () => { this.close(); this.onOk(); };
    window.setTimeout(() => ok.focus(), 0);
  }
  onClose() { this.contentEl.empty(); }
}

/* ───────────── What's new + guide (opens once after an update) ───────────── */
const WHATS_NEW = {
  version: "1.7.0",
  items: [
    ["table", "Wider tables, bases and images", "Press the note style button under a title and open Advanced: tables, bases and images can each be Wide, Max or 100% of the pane while the text keeps its width. It uses the same classes as many themes (table-wide, bases-max, img-100…)."],
    ["file-code", "Code files in the sidebar", "Notebooks, JSON, Python, YAML, HTML and other code files now show in the folder tree, the list and folder contents. With Obsidian's “Detect all file extensions” on, every other file with an extension shows too."],
    ["mouse-pointer-click", "Folders open when you click them", "A folder without a folder note opens and closes when you click its name. Only object types keep the coloured tile behind their icon."],
    ["wrench", "Fixed", "The note style, type and tag colour popups no longer close right after you open them."],
  ],
};
const GUIDE = [
  ["folder-tree", "Folders are types", "Register a folder as an object type with “New → New type” or by right-clicking a folder. Every note inside it, subfolders included, belongs to that type — no tags or frontmatter needed. Nested folders can be types too."],
  ["panel-left", "The sidebar", "Shortcuts (Home, Inbox, Calendar) at the top, then small foldable Favorites and Recents sections, your types with their folder trees, and Files. Click a type or folder to list its notes in the second column; right-click anything for more options; drag types to reorder them."],
  ["layout-dashboard", "Type pages and folder boards", "Clicking a type opens its page: a Bases view of all its notes. Folder notes show a board of the notes in that folder. With Extended Base installed you also get Board, List and Feed views."],
  ["file-text", "Notes", "Object notes get a banner and an icon above the title and chips below it (type, folder, properties, icon and banner buttons). Properties are hidden until you click the properties chip. Related notes, grouped by type, appear at the bottom."],
  ["calendar", "Calendar and tasks", "Calendar in the sidebar holds your daily notes and your tasks. Switch views with the tabs, right-click a tab to edit it, double-click a day to add a task, right-click a task for more. ⤢ opens the big Month / Week / Day / List view."],
  ["search", "Home and search", "Home shows a greeting, your types and recent notes — or a note you choose. ⌘T (a new tab) opens a search panel with recent pages and a preview."],
  ["toggle-right", "Too much? Turn things off", "Typefold does a lot, and you don't need all of it. In Settings → Typefold you can switch off almost any part: the shortcuts, Favorites, Recents, the sidebar footer, banners, chips under the title, related notes, Home sections, ribbon buttons, the status bar, automatic folder notes… “One folder open at a time” keeps a long tree tidy. This guide stays under Settings → General."],
];
class WhatsNewModal extends Modal {
  constructor(plugin, mode = "new") { super(plugin.app); this.plugin = plugin; this.mode = mode; }
  onOpen() {
    const p = this.plugin;
    this.modalEl.addClass("ot-modal", "ot-whatsnew");
    this.titleEl.empty();
    const t = this.titleEl.createDiv("ot-whatsnew-title");
    paintIcon(t.createSpan(), "shapes", "#007AFF");
    t.createSpan({ text: `Typefold ${p.manifest.version}` });
    const calm = this.contentEl.createDiv("ot-whatsnew-calm");
    setIcon(calm.createSpan("ot-whatsnew-calm-icon"), "toggle-right");
    calm.createSpan({ text: "Feels like too much? Almost everything can be turned off — sidebar sections, banners, chips, Home sections, ribbon and status bar — in Settings → Typefold." });
    const tabs = this.contentEl.createDiv("ot-tasks-seg ot-whatsnew-tabs");
    const body = this.contentEl.createDiv("ot-whatsnew-body");
    const draw = () => {
      tabs.empty(); body.empty();
      for (const [m, label] of [["start", "Start here"], ["new", "What's new"], ["guide", "How it works"]]) {
        const b = tabs.createDiv({ cls: "ot-tasks-seg-btn" + (this.mode === m ? " is-active" : ""), text: label });
        b.onclick = () => { this.mode = m; draw(); };
      }
      if (this.mode === "start") { this.drawStart(body); body.scrollTop = 0; return; }
      const list = this.mode === "new" ? WHATS_NEW.items : GUIDE;
      for (const [icon, title, text] of list) {
        const row = body.createDiv("ot-whatsnew-item");
        paintIcon(row.createSpan(), icon, "#8E8E93");
        const tx = row.createDiv();
        tx.createDiv({ cls: "ot-whatsnew-item-title", text: title });
        tx.createDiv({ cls: "ot-whatsnew-item-text", text });
      }
      body.scrollTop = 0;
    };
    draw();
    // Obsidian moves focus once the modal is shown, which can scroll the list: start at the top
    for (const ms of [0, 60, 250]) window.setTimeout(() => { body.scrollTop = 0; }, ms);
    const foot = this.contentEl.createDiv("ot-config-buttons ot-whatsnew-foot");
    const lab = foot.createEl("label", { cls: "ot-check" });
    const cb = lab.createEl("input", { type: "checkbox" });
    cb.checked = !!p.settings.showWhatsNew;
    cb.onchange = async () => { p.settings.showWhatsNew = cb.checked; await p.saveData(p.settings); };
    lab.createSpan({ text: "Show after updates" });
    foot.createDiv("ot-spacer");
    const settings = foot.createEl("button", { text: "Open settings" });
    settings.onclick = () => { this.close(); try { this.app.setting.open(); this.app.setting.openTabById(p.manifest.id); } catch (e) {} };
    foot.createEl("button", { cls: "mod-cta", text: "Got it" }).onclick = () => this.close();
  }
  /* “Don't know where to start?” — make several types at once and pick what to show */
  drawStart(body) {
    const p = this.plugin, s = p.settings;
    const hero = body.createDiv("ot-start-hero");
    hero.createDiv({ cls: "ot-start-title", text: "Don't know where to start?" });
    hero.createDiv({ cls: "ot-start-sub", text: "Pick the folders you want as object types and choose what Typefold shows. Everything can be changed later in Settings → Typefold." });

    // 1. folders → types
    body.createDiv({ cls: "ot-start-step", text: "1 · Turn folders into object types" });
    const root = normalizePath(s.basesFolder || "Typefold");
    const taken = new Set(Object.entries(s.types).filter(([k, c]) => !k.includes(":") && c.registered).flatMap(([k]) => p.typeFolders(k)));
    const count = (fo) => { let n = 0; const walk = (f) => f.children.forEach((c) => c.extension === "md" ? n++ : c.children && walk(c)); walk(fo); return n; };
    const folders = this.app.vault.getRoot().children
      .filter((f) => f instanceof TFolder && !f.name.startsWith(".") && !f.name.startsWith("_") && f.path !== root)
      .map((f) => ({ f, n: count(f) })).filter(({ f, n }) => n > 0 || taken.has(f.path)).sort((a, b) => b.n - a.n);
    const pick = (this._pick ||= new Map());
    const list = body.createDiv("ot-start-folders");
    if (!folders.length) list.createDiv({ cls: "ot-start-none", text: "No folders yet. Create a folder for each kind of note (People, Books, Projects…), then come back here — or use “New → New type” in the sidebar." });
    folders.forEach(({ f, n }, i) => {
      const done = taken.has(f.path);
      const guess = ICON_GUESS.find(([re]) => re.test(f.name.toLowerCase()))?.[1] || SUGGESTED_ICONS[i % 20];
      const color = COLORS[i % (COLORS.length - 1)].hex;
      const row = list.createEl("label", { cls: "ot-start-folder" + (done ? " is-done" : "") });
      const cb = row.createEl("input", { type: "checkbox" });
      cb.checked = done || !!pick.get(f.path);
      cb.disabled = done;
      cb.onchange = () => { cb.checked ? pick.set(f.path, { icon: guess, color }) : pick.delete(f.path); updateBtn(); };
      paintIcon(row.createSpan(), guess, color);
      row.createSpan({ cls: "ot-start-folder-name", text: f.name });
      row.createSpan({ cls: "ot-start-folder-n", text: done ? "already a type" : `${n} notes` });
    });

    // 2. what to show
    body.createDiv({ cls: "ot-start-step", text: "2 · Choose what you want to see" });
    const opts = (this._opts ||= {
      openHomeOnStartup: s.openHomeOnStartup, showFavorites: s.showFavorites, showRecents: s.showRecents, showFiles: s.showFiles,
      showBanner: s.showBanner, showNoteChips: s.showNoteChips, showRelated: s.showRelated, newTabSearch: s.newTabSearch,
      useFolderNotes: s.useFolderNotes !== false, oneFolderOpen: !!s.oneFolderOpen, replaceExplorer: !!s.replaceExplorer, showRibbon: s.showRibbon,
    });
    const grid = body.createDiv("ot-start-opts");
    for (const [k, title, desc] of [
      ["replaceExplorer", "Use as file explorer", "Typefold's sidebar instead of the core one"],
      ["openHomeOnStartup", "Home on startup", "Open the Home dashboard when Obsidian starts"],
      ["showFavorites", "Favorites", "Your bookmarks in the sidebar"],
      ["showRecents", "Recents", "Files you opened lately"],
      ["showFiles", "Files section", "Images, PDFs, videos, audio and tags"],
      ["oneFolderOpen", "One folder open at a time", "Opening a folder closes the others"],
      ["showBanner", "Banners", "Cover images above the title"],
      ["showNoteChips", "Chips under the title", "Type, folder and property chips"],
      ["showRelated", "Related notes", "Backlinks grouped by type at the bottom"],
      ["useFolderNotes", "Folder notes", "Folders open their folder note (Folder notes plugin)"],
      ["newTabSearch", "Search in new tabs", "A new tab opens a quick search panel"],
      ["showRibbon", "Ribbon buttons", "Home and Typefold in the left ribbon"],
    ]) {
      const cell = grid.createEl("label", { cls: "ot-start-opt" });
      const tx = cell.createDiv("ot-start-opt-text");
      tx.createDiv({ cls: "ot-start-opt-title", text: title });
      tx.createDiv({ cls: "ot-start-opt-desc", text: desc });
      const sw = cell.createDiv("checkbox-container" + (opts[k] ? " is-enabled" : ""));
      sw.createEl("input", { type: "checkbox", attr: { tabindex: "0" } });
      cell.onclick = (e) => { e.preventDefault(); opts[k] = !opts[k]; sw.toggleClass("is-enabled", opts[k]); };
    }

    // apply
    const bar = body.createDiv("ot-start-apply");
    const btn = bar.createEl("button", { cls: "mod-cta" });
    const updateBtn = () => btn.setText(pick.size ? `Create ${pick.size} type${pick.size > 1 ? "s" : ""} and apply` : "Apply settings");
    updateBtn();
    btn.onclick = async () => {
      btn.disabled = true; btn.setText("Setting up…");
      try {
        const explorerWas = !!s.replaceExplorer;
        Object.assign(s, opts);
        await p.saveSettings(false);
        if (s.replaceExplorer && !explorerWas) p.activateView();
        let made = 0;
        for (const [path, v] of pick) {
          const label = path.split("/").pop();
          await p.registerType({ label, icon: v.icon, color: v.color, folder: path, assign: false, folderNote: "none", typePage: s.openBaseOnClick !== false });
          made++;
        }
        pick.clear();
        await p.saveSettings();
        await p.activateView();
        new Notice(made ? `Typefold is set up — ${made} object type${made > 1 ? "s" : ""} created.` : "Settings applied.");
        this.close();
      } catch (e) {
        new Notice(`Setup didn't finish: ${e.message || e}`);
        btn.disabled = false; updateBtn();
      }
    };
  }

  onClose() { this.contentEl.empty(); }
}

/** edit one sidebar Tasks view: name, icon, layout and filters */
class TaskViewModal extends Modal {
  constructor(plugin, view, onSave) {
    super(plugin.app);
    this.plugin = plugin;
    this.v = { ...view, filter: Object.assign({ scope: "all", tags: [], status: "open", date: "any" }, view.filter || {}) };
    this.onSave = onSave;
  }
  onOpen() {
    const p = this.plugin, v = this.v, f = v.filter, el = this.contentEl;
    this.modalEl.addClass("ot-modal", "ot-taskview-modal");
    this.titleEl.setText("Edit view");
    new Setting(el).setName("Name").addText((t) => t.setValue(v.name).onChange((x) => { v.name = x.trim() || "View"; }));
    const iconSet = new Setting(el).setName("Icon");
    const grid = el.createDiv("ot-taskview-icons");
    const icons = [...new Set([v.icon, "sun", "calendar", "calendar-range", "calendar-days", "calendar-clock", "list-checks", "list-todo", "circle-check", "check-check", "flag", "star", "flame", "alarm-clock", "inbox", "briefcase", "graduation-cap", "book-open", "home", "heart", "target", "rocket", "zap", "coffee", ...SUGGESTED_ICONS])].filter(Boolean).slice(0, 48);
    const drawIcons = () => {
      grid.empty();
      for (const ic of icons) {
        const b = grid.createDiv("clickable-icon ot-taskview-icon" + (ic === v.icon ? " is-active" : ""));
        setIcon(b, ic);
        b.setAttr("aria-label", ic);
        b.onclick = () => { v.icon = ic; drawIcons(); };
      }
    };
    drawIcons();
    iconSet.settingEl.after(grid);
    new Setting(el).setName("Layout").setDesc("Today: today and overdue. Week: a section per day. Month: a calendar with dots, then the picked day. List: grouped by date.")
      .addDropdown((d) => d.addOptions({ today: "Today", week: "Week", month: "Month", list: "List" }).setValue(v.layout || "list").onChange((x) => { v.layout = x; }));
    new Setting(el).setName("Place tasks by").setDesc("Which date puts a task on a day. New tasks added here get that date too.")
      .addDropdown((d) => d.addOptions({ due: "Due date", scheduled: "Scheduled date", any: "Due date, else scheduled" }).setValue(v.dateField || "any").onChange((x) => { v.dateField = x; }));
    new Setting(el).setName("Filters").setHeading();
    const types = { all: "All object types" };
    for (const t of p.visibleTypes()) types[t.key] = t.label;
    new Setting(el).setName("Object type").addDropdown((d) => d.addOptions(types).setValue(types[f.scope] ? f.scope : "all").onChange((x) => { f.scope = x; }));
    new Setting(el).setName("Tags").setDesc("Show only tasks with any of these tags (comma-separated). Empty = all.")
      .addText((t) => t.setPlaceholder("School, work").setValue((f.tags || []).join(", ")).onChange((x) => { f.tags = x.split(",").map((s) => s.trim().replace(/^#/, "")).filter(Boolean); }));
    new Setting(el).setName("Status").addDropdown((d) => d.addOptions({ open: "Open", all: "Open and completed", done: "Completed" }).setValue(f.status || "open").onChange((x) => { f.status = x; }));
    new Setting(el).setName("Date").addDropdown((d) => d.addOptions({ any: "Any", dated: "Has a date", undated: "No date", overdue: "Overdue" }).setValue(f.date || "any").onChange((x) => { f.date = x; }));
    const buttons = el.createDiv("ot-config-buttons");
    buttons.createDiv("ot-spacer");
    buttons.createEl("button", { text: "Cancel" }).onclick = () => this.close();
    const save = buttons.createEl("button", { cls: "mod-cta", text: "Save" });
    save.onclick = async () => { await this.onSave(this.v); this.close(); };
  }
  onClose() { this.contentEl.empty(); }
}

class TypePickerModal extends Modal {
  constructor(plugin, onPick) { super(plugin.app); this.plugin = plugin; this.onPick = onPick; }
  onOpen() {
    const p = this.plugin;
    this.modalEl.addClass("ot-modal");
    this.titleEl.setText("New object");
    const input = this.contentEl.createEl("input", { cls: "ot-modal-input", type: "text", placeholder: "Search or create a type" });
    const list = this.contentEl.createDiv("ot-picker");
    const draw = () => {
      list.empty();
      const q = input.value.trim().toLowerCase();
      const types = p.visibleTypes().filter((t) => !q || t.label.toLowerCase().includes(q));
      for (const t of types) {
        const r = list.createDiv("ot-nav-row");
        paintIcon(r.createSpan(), p.iconFor(t.key), p.colorFor(t.key));
        r.createSpan({ cls: "ot-nav-label", text: t.label });
        r.onclick = () => { this.close(); this.onPick(t.key); };
      }
      if (q && !types.some((t) => t.key === q)) {
        const r = list.createDiv("ot-nav-row");
        paintIcon(r.createSpan(), "plus", "#8E8E93");
        r.createSpan({ cls: "ot-nav-label", text: `Create type "${input.value.trim()}"` });
        r.onclick = () => {
          const label = input.value.trim();
          p.conf(label.toLowerCase()).label = label;
          p.saveData(p.settings);
          this.close();
          new NewTypeModal(p, { label }, (key) => this.onPick(key)).open();
        };
      }
    };
    input.oninput = draw;
    input.onkeydown = (e) => { if (e.key === "Enter") list.querySelector(".ot-nav-row")?.click(); };
    draw();
    setTimeout(() => input.focus(), 0);
  }
  onClose() { this.contentEl.empty(); }
}

class QuickOpenModal extends Modal {
  constructor(plugin, leaf) {
    super(plugin.app);
    this.plugin = plugin; this.leaf = leaf;
    this.titleOnly = true; this.inType = null; this.sel = 0; this.items = []; this.showPreview = !Platform.isPhone;
  }

  candidates() {
    const p = this.plugin;
    const c = p._qoCand;
    if (c && Date.now() - c.at < 5000 && c.inType === this.inType) return c.files.slice();
    const bases = normalizePath(p.settings.basesFolder || "Typefold") + "/";
    let files = this.app.vault.getFiles().filter((f) => ["md", "canvas", "base"].includes(f.extension)
      && !f.path.startsWith(bases) && !p.isArchived(f.path));
    if (this.inType) files = files.filter((f) => p.typesOfFile(f).includes(this.inType));
    p._qoCand = { at: Date.now(), inType: this.inType, files };
    return files.slice();
  }

  search(q) {
    const files = this.candidates();
    if (!q) {
      return files.filter((f) => !this.plugin.isFolderNote(f)).sort((a, b) => b.stat.mtime - a.stat.mtime).slice(0, 30)
        .map((f) => ({ file: f, group: groupLabel(f.stat.mtime) }));
    }
    const fuzzy = prepareFuzzySearch(q);
    const out = [];
    for (const f of files) {
      let m = fuzzy(f.basename);
      if (!m && !this.titleOnly) {
        const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
        const extra = [f.path, ...(fm?.aliases ? [].concat(fm.aliases) : []), ...(fm?.tags ? [].concat(fm.tags) : [])].join(" ");
        m = fuzzy(extra);
        if (m) m = { ...m, score: m.score - 1 };
      }
      if (m) {
        const name = f.basename.toLowerCase(), ql = q.toLowerCase();
        const bonus = name === ql ? 100 : name.startsWith(ql) ? 60 : name.includes(ql) ? 40 : 0;
        out.push({ file: f, score: m.score + bonus });
      }
    }
    return out.sort((a, b) => b.score - a.score || b.file.stat.mtime - a.file.stat.mtime).slice(0, 60);
  }

  crumb(f) {
    const p = this.plugin;
    const tk = p.typeOfFile(f);
    const parts = (f.parent?.path || "").split("/").filter(Boolean);
    const lead = tk ? p.labelFor(tk) : parts[0];
    const last = parts[parts.length - 1];
    if (!lead) return "";
    if (!last || last === lead) return lead;
    return parts.length > 2 ? `${lead} / … / ${last}` : `${lead} / ${last}`;
  }

  iconInto(el, f) {
    const p = this.plugin;
    const iz = p.iconizeInfo(f.path);
    if (iz && p.drawIconize(el, iz)) return;
    const own = p.settings.noteIcons?.[f.path];
    if (own) return paintIcon(el, own.icon, own.color || NO_COLOR);
    const fn = p.folderOfFolderNote(f);
    if (fn) return setIcon(el, "folder");
    setIcon(el, f.extension === "base" ? "table" : f.extension === "canvas" ? "layout-dashboard" : "file-text");
  }

  onOpen() {
    const p = this.plugin;
    p._qoOpen = true;
    this.modalEl.addClass("ot-qo");
    this.containerEl.addClass("ot-qo-container");
    const el = this.contentEl;

    const top = el.createDiv("ot-qo-top");
    setIcon(top.createSpan("ot-qo-search-icon"), "search");
    this.input = top.createEl("input", { type: "text", placeholder: this.leaf ? "Open in new tab…" : "Search pages…" });
    const pv = top.createDiv("clickable-icon ot-qo-toggle");
    setIcon(pv, "panel-right");
    pv.setAttr("aria-label", "Toggle preview");
    pv.onclick = () => { this.showPreview = !this.showPreview; this.modalEl.toggleClass("no-preview", !this.showPreview); this.renderPreview(); };
    this.modalEl.toggleClass("no-preview", !this.showPreview);

    const filters = el.createDiv("ot-qo-filters");
    const titleOnly = filters.createDiv("ot-qo-filter is-on");
    setIcon(titleOnly.createSpan(), "type");
    titleOnly.createSpan({ text: "Title only" });
    titleOnly.onclick = () => { this.titleOnly = !this.titleOnly; titleOnly.toggleClass("is-on", this.titleOnly); this.refresh(); };
    const inF = filters.createDiv("ot-qo-filter");
    const inIcon = inF.createSpan(); setIcon(inIcon, "file");
    const inLabel = inF.createSpan({ text: "In" });
    setIcon(inF.createSpan("ot-qo-caret"), "chevron-down");
    inF.onclick = (e) => {
      const m = new Menu();
      m.addItem((i) => i.setTitle("Anywhere").setChecked(!this.inType).onClick(() => { this.inType = null; inLabel.setText("In"); inF.removeClass("is-on"); setIcon(inIcon, "file"); this.refresh(); }));
      for (const t of p.visibleTypes({ all: true })) {
        m.addItem((i) => i.setTitle(t.label).setChecked(this.inType === t.key).onClick(() => {
          this.inType = t.key; inLabel.setText(t.label); inF.addClass("is-on"); setIcon(inIcon, p.iconFor(t.key)); this.refresh();
        }));
      }
      m.showAtMouseEvent(e);
    };

    const body = el.createDiv("ot-qo-body");
    this.listEl = body.createDiv("ot-qo-list");
    this.previewEl = body.createDiv("ot-qo-preview");

    const foot = el.createDiv("ot-qo-foot");
    const hint = (k, t) => { const h = foot.createDiv("ot-qo-hint"); h.createSpan({ cls: "ot-qo-key", text: k }); h.createSpan({ text: t }); };
    hint("↵", this.leaf ? "Open here" : "Open");
    hint("⌘↵", "Open in new tab");
    hint("⌘L", "Copy link");
    hint("esc", "Close");

    this.input.oninput = () => { this.sel = 0; this.refresh(); };
    this.input.onkeydown = (e) => {
      if (e.key === "ArrowDown") { e.preventDefault(); this.move(1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); this.move(-1); }
      else if (e.key === "Enter") { e.preventDefault(); this.choose(this.sel, e.metaKey || e.ctrlKey); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "l") { e.preventDefault(); this.copyLink(); }
    };
    this.refresh();
    setTimeout(() => this.input.focus(), 0);
  }

  refresh() {
    const q = this.input.value.trim();
    const res = this.search(q);
    // with a query: results first (top hit selected), "New page" last; without: "New page" on top
    this.items = q && res.length ? [...res, { newPage: true }] : [{ newPage: true }, ...res];
    this.sel = Math.min(this.sel, this.items.length - 1);
    const list = this.listEl;
    list.empty();
    let lastGroup = null;
    this.items.forEach((it, i) => {
      if (it.group && it.group !== lastGroup) { list.createDiv({ cls: "ot-qo-group", text: it.group }); lastGroup = it.group; }
      const row = list.createDiv("ot-qo-row");
      row.dataset.i = String(i);
      const ic = row.createSpan("ot-qo-icon");
      if (it.newPage) {
        setIcon(ic, "file-plus");
        row.createSpan({ cls: "ot-qo-title", text: q ? `New page “${q}”` : "New page" });
        row.addClass("is-new");
      } else {
        this.iconInto(ic, it.file);
        row.createSpan({ cls: "ot-qo-title", text: it.file.extension === "md" ? it.file.basename : it.file.name });
        const c = this.crumb(it.file);
        if (c) row.createSpan({ cls: "ot-qo-crumb", text: `— ${c}` });
      }
      row.onmouseenter = () => { this.sel = i; this.markSel(); };
      row.onclick = (e) => this.choose(i, e.metaKey || e.ctrlKey);
    });
    if (!res.length && q) list.createDiv({ cls: "ot-qo-empty", text: "No matching pages" });
    this.markSel();
  }

  move(d) { this.sel = (this.sel + d + this.items.length) % this.items.length; this.markSel(true); }

  markSel(scroll) {
    this.listEl.querySelectorAll(".ot-qo-row").forEach((r) => r.toggleClass("is-selected", Number(r.dataset.i) === this.sel));
    if (scroll) this.listEl.querySelector(".ot-qo-row.is-selected")?.scrollIntoView({ block: "nearest" });
    cancelAnimationFrame(this._pvRaf);
    this._pvRaf = requestAnimationFrame(() => this.renderPreview());
  }

  async renderPreview() {
    const pe = this.previewEl;
    if (!this.showPreview) { pe.empty(); return; }
    const it = this.items[this.sel];
    const token = (this._pv = {});
    pe.empty();
    const card = pe.createDiv("ot-qo-card");
    const p = this.plugin;
    if (!it || it.newPage) {
      setIcon(card.createDiv("ot-qo-card-icon"), "file-plus");
      card.createDiv({ cls: "ot-qo-card-title", text: "Create a new page" });
      card.createDiv({ cls: "ot-qo-card-sub", text: this.inType ? `New ${p.labelFor(this.inType)}` : "Pick a type on the next step" });
      return;
    }
    const f = it.file;
    const thumb = p.thumbnailFor(f, true);
    if (thumb) card.createDiv("ot-qo-card-cover").createEl("img", { attr: { src: thumb } });
    this.iconInto(card.createDiv("ot-qo-card-icon"), f);
    const chips = card.createDiv("ot-qo-card-chips");
    for (const tk of p.typesOfFile(f)) {
      const ch = chips.createSpan("ot-home-mini-chip");
      ch.style.setProperty("--ot-color", p.colorFor(tk));
      setIcon(ch.createSpan(), p.iconFor(tk));
      ch.createSpan({ text: p.labelFor(tk) });
    }
    card.createDiv({ cls: "ot-qo-card-path", text: f.parent?.path === "/" ? "" : f.parent?.path });
    card.createDiv({ cls: "ot-qo-card-title", text: f.extension === "md" ? f.basename : f.name });
    const sn = card.createDiv({ cls: "ot-qo-card-snippet" });
    card.createDiv({ cls: "ot-qo-card-meta", text: `Edited ${moment(f.stat.mtime).fromNow()}` });
    if (f.extension !== "md") return;
    const txt = await this.app.vault.cachedRead(f);
    if (this._pv !== token) return;
    const body = txt.replace(/^---[\s\S]*?\n---\n?/, "").replace(/!?\[\[([^\]|]+)(\|[^\]]+)?\]\]/g, "$1")
      .replace(/[#>*_`~]/g, "").replace(/\n{2,}/g, "\n").trim();
    sn.setText(body.slice(0, 420) || "Empty page");
  }

  async choose(i, newTab) {
    const it = this.items[i];
    if (!it) return;
    this.close();
    if (it.newPage) {
      const q = this.input.value.trim();
      if (this.inType) { const f = await this.plugin.createObject(this.inType); if (q) await this.app.fileManager.renameFile(f, normalizePath(`${f.parent.path}/${q}.md`)); return; }
      new TypePickerModal(this.plugin, async (key) => {
        const f = await this.plugin.createObject(key);
        if (q) await this.app.fileManager.renameFile(f, normalizePath(`${f.parent.path}/${q}.md`));
      }).open();
      return;
    }
    const leaf = newTab ? this.app.workspace.getLeaf("tab") : (this.leaf && this.leaf.view?.getViewType?.() === "empty" ? this.leaf : this.app.workspace.getLeaf(false));
    await leaf.openFile(it.file);
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
  }

  onClose() { this.plugin._qoOpen = false; this.contentEl.empty(); }

  async copyLink() {
    const it = this.items[this.sel];
    if (!it?.file) return;
    const link = this.app.fileManager.generateMarkdownLink(it.file, "");
    try { await navigator.clipboard.writeText(link); new Notice(`Copied ${link}`); } catch (e) {}
  }

}

/** Typefold's sidebar menus keep only Typefold's icon settings: drop icon items other plugins (e.g. Iconize) added */
function stripForeignIconItems(menu, ours) {
  if (!Array.isArray(menu.items)) return;
  menu.items = menu.items.filter((it) => {
    if (ours.has(it)) return true;
    const title = (it.titleEl?.textContent || it.dom?.textContent || "").trim();
    if (!/\bicons?\b|\bemoji\b/i.test(title)) return true;
    it.dom?.remove();
    return false;
  });
}

/* ── palette presets modal: enable theme presets & create/edit custom palettes ── */
const STARTER_CUSTOM_COLORS = [
  ["Blue", "#3B82F6"], ["Green", "#10B981"], ["Amber", "#F59E0B"], ["Rose", "#F43F5E"], ["Purple", "#8B5CF6"],
  ["Teal", "#14B8A6"], ["Orange", "#F97316"], ["Indigo", "#6366F1"], ["Pink", "#EC4899"], ["Slate", "#64748B"],
];

class PalettePresetsModal extends Modal {
  /** opts: { initialTab?: "theme"|"custom", editId?: string|null, startNew?: boolean, onSelect?: (id)=>void, onChange?: ()=>void } */
  constructor(plugin, opts = {}) {
    super(plugin.app);
    this.plugin = plugin;
    this.opts = opts;
    this.tab = opts.initialTab || "theme";
    this.query = "";
    this.editId = opts.editId || null;
    this.showEditor = !!(opts.startNew || opts.editId);
    this.draft = null;
    this._selected = false;
  }
  ensureArrays() {
    const s = this.plugin.settings;
    if (!Array.isArray(s.enabledPalettePresets)) s.enabledPalettePresets = [];
    if (!Array.isArray(s.customPalettes)) s.customPalettes = [];
    return s;
  }
  initDraft(editId = null) {
    const s = this.ensureArrays();
    this.editId = editId;
    if (editId) {
      const found = s.customPalettes.find((c) => c?.id === editId);
      if (found) {
        this.draft = {
          name: found.name || "",
          colors: (found.colors || []).map((c) => Array.isArray(c) ? [c[0] || "", normalizePaletteHex(c[1]) || "#3B82F6"] : [c?.name || "", normalizePaletteHex(c?.hex) || "#3B82F6"]),
        };
        if (!this.draft.colors.length) this.draft.colors.push(["Color 1", "#3B82F6"]);
        return;
      }
    }
    this.editId = null;
    this.draft = {
      name: "",
      colors: STARTER_CUSTOM_COLORS.slice(0, 5).map(([n, h]) => [n, h]),
      isStarter: true,
    };
  }
  async persist(notifyChange = true) {
    await this.plugin.saveData(this.plugin.settings);
    if (notifyChange) this.opts.onChange?.();
  }
  async pickAndClose(id) {
    this._selected = true;
    this.plugin.settings.palette = id;
    await this.persist(true);
    const cb = this.opts.onSelect;
    this.close();
    if (cb) await cb(id);
  }
  onOpen() {
    this.modalEl.addClass("ot-modal", "ot-pal-modal");
    this.titleEl.setText("Color palette presets");
    if (this.showEditor && !this.draft) this.initDraft(this.editId);
    this.render();
  }
  onClose() {
    this.contentEl.empty();
    if (!this._selected) this.opts.onCancel?.();
  }
  render() {
    const el = this.contentEl;
    el.empty();
    const s = this.ensureArrays();
    const hasSelect = typeof this.opts.onSelect === "function";

    // Segmented tabs: Theme presets | Custom palettes
    const seg = el.createDiv("ot-tasks-seg ot-pal-tabs");
    const themeCount = Object.keys(THEME_PALETTE_PRESETS).length;
    const customCount = s.customPalettes.length;
    const tabDefs = [
      ["theme", `Theme presets (${themeCount})`],
      ["custom", customCount ? `Custom (${customCount})` : "Custom"],
    ];
    for (const [id, label] of tabDefs) {
      const b = seg.createEl("button", { cls: this.tab === id ? "is-active" : "", text: label });
      b.onclick = () => {
        this.tab = id;
        if (id === "custom" && !s.customPalettes.length && !this.showEditor) {
          this.showEditor = true;
          this.initDraft(null);
        }
        this.render();
      };
    }

    if (this.tab === "theme") {
      this.renderThemeTab(el, s, hasSelect);
    } else {
      this.renderCustomTab(el, s, hasSelect);
    }

    const foot = el.createDiv("ot-config-buttons ot-pal-foot");
    const summary = foot.createSpan({ cls: "ot-pal-foot-info" });
    summary.setText(`${s.enabledPalettePresets.length} theme · ${s.customPalettes.length} custom added`);
    foot.createDiv("ot-spacer");
    const done = foot.createEl("button", { text: "Close" });
    done.onclick = () => this.close();
  }
  renderThemeTab(el, s, hasSelect) {
    const searchRow = el.createDiv("ot-pal-search-row");
    const search = searchRow.createEl("input", { cls: "ot-modal-input ot-pal-search", type: "text", attr: { placeholder: "Search themes (Catppuccin, Flexoki, Material, Nord…)" } });
    search.value = this.query;
    const list = el.createDiv("ot-pal-list");

    const drawList = () => {
      list.empty();
      const q = this.query.trim().toLowerCase();
      const enabledSet = new Set(s.enabledPalettePresets);
      const entries = Object.entries(THEME_PALETTE_PRESETS)
        .filter(([id, pl]) => !q || pl.name.toLowerCase().includes(q) || id.includes(q))
        .sort((a, b) => {
          const ae = enabledSet.has(a[0]) ? 0 : 1;
          const be = enabledSet.has(b[0]) ? 0 : 1;
          return ae - be;
        });

      if (!entries.length) {
        list.createDiv({ cls: "ot-pal-empty", text: "No matching theme presets." });
        return;
      }
      for (const [id, pl] of entries) {
        const isAdded = enabledSet.has(id);
        const row = list.createDiv("ot-pal-row" + (isAdded ? " is-added" : ""));
        const info = row.createDiv("ot-pal-row-info");
        const titleLine = info.createDiv("ot-pal-row-title");
        titleLine.createSpan({ cls: "ot-pal-name", text: pl.name });
        titleLine.createSpan({ cls: "ot-pal-meta", text: `${pl.colors.length} colors` });
        if (isAdded) titleLine.createSpan({ cls: "ot-pal-badge", text: "Added" });
        const dots = info.createDiv("ot-pal-dots");
        for (const [cname, hex] of pl.colors) {
          const dot = dots.createSpan("ot-pal-dot");
          dot.style.background = hex;
          dot.setAttr("aria-label", `${cname} · ${hex}`);
        }
        const acts = row.createDiv("ot-pal-row-acts");
        if (hasSelect) {
          if (isAdded) {
            const useBtn = acts.createEl("button", { cls: "mod-cta ot-pal-btn", text: "Use" });
            useBtn.onclick = () => this.pickAndClose(id);
            const rmBtn = acts.createEl("button", { cls: "ot-pal-icon-btn", attr: { "aria-label": "Remove from presets" } });
            setIcon(rmBtn, "trash-2");
            rmBtn.onclick = async () => {
              s.enabledPalettePresets = s.enabledPalettePresets.filter((x) => x !== id);
              if (s.palette === id) s.palette = "apple";
              await this.persist();
              drawList();
              this.contentEl.querySelector(".ot-pal-foot-info")?.setText(`${s.enabledPalettePresets.length} theme · ${s.customPalettes.length} custom added`);
            };
          } else {
            const addBtn = acts.createEl("button", { cls: "ot-pal-btn", text: "Add" });
            addBtn.onclick = async () => {
              if (!s.enabledPalettePresets.includes(id)) s.enabledPalettePresets.push(id);
              await this.persist();
              drawList();
              this.contentEl.querySelector(".ot-pal-foot-info")?.setText(`${s.enabledPalettePresets.length} theme · ${s.customPalettes.length} custom added`);
            };
            const useBtn = acts.createEl("button", { cls: "mod-cta ot-pal-btn", text: "Add & use" });
            useBtn.onclick = async () => {
              if (!s.enabledPalettePresets.includes(id)) s.enabledPalettePresets.push(id);
              await this.pickAndClose(id);
            };
          }
        } else {
          const btn = acts.createEl("button", { cls: isAdded ? "ot-pal-btn is-added" : "mod-cta ot-pal-btn", text: isAdded ? "Remove" : "Add" });
          btn.onclick = async () => {
            if (isAdded) {
              s.enabledPalettePresets = s.enabledPalettePresets.filter((x) => x !== id);
              if (s.palette === id) s.palette = "apple";
            } else if (!s.enabledPalettePresets.includes(id)) {
              s.enabledPalettePresets.push(id);
            }
            await this.persist();
            drawList();
            this.contentEl.querySelector(".ot-pal-foot-info")?.setText(`${s.enabledPalettePresets.length} theme · ${s.customPalettes.length} custom added`);
          };
        }
      }
    };
    search.oninput = () => { this.query = search.value; drawList(); };
    drawList();
  }
  renderCustomTab(el, s, hasSelect) {
    const topBar = el.createDiv("ot-pal-custom-head");
    topBar.createSpan({ cls: "ot-pal-custom-sub", text: s.customPalettes.length ? "Saved custom palettes" : "Create your own reusable color palette" });
    if (!this.showEditor) {
      const newBtn = topBar.createEl("button", { cls: "mod-cta ot-pal-btn", text: "+ New palette" });
      newBtn.onclick = () => { this.showEditor = true; this.initDraft(null); this.render(); };
    }

    if (s.customPalettes.length) {
      const list = el.createDiv("ot-pal-list ot-pal-custom-list");
      for (const cp of s.customPalettes) {
        const row = list.createDiv("ot-pal-row" + (this.editId === cp.id && this.showEditor ? " is-editing" : ""));
        const info = row.createDiv("ot-pal-row-info");
        const titleLine = info.createDiv("ot-pal-row-title");
        titleLine.createSpan({ cls: "ot-pal-name", text: cp.name });
        titleLine.createSpan({ cls: "ot-pal-meta", text: `${(cp.colors || []).length} colors` });
        const dots = info.createDiv("ot-pal-dots");
        for (const c of (cp.colors || [])) {
          const [cname, hex] = Array.isArray(c) ? c : [c?.name, c?.hex];
          const dot = dots.createSpan("ot-pal-dot");
          dot.style.background = hex;
          dot.setAttr("aria-label", `${cname || hex} · ${hex}`);
        }
        const acts = row.createDiv("ot-pal-row-acts");
        if (hasSelect) {
          const useBtn = acts.createEl("button", { cls: "mod-cta ot-pal-btn", text: "Use" });
          useBtn.onclick = () => this.pickAndClose(cp.id);
        }
        const edBtn = acts.createEl("button", { cls: "ot-pal-icon-btn", attr: { "aria-label": "Edit palette" } });
        setIcon(edBtn, "pencil");
        edBtn.onclick = () => { this.showEditor = true; this.initDraft(cp.id); this.render(); };
        const rmBtn = acts.createEl("button", { cls: "ot-pal-icon-btn is-danger", attr: { "aria-label": "Delete palette" } });
        setIcon(rmBtn, "trash-2");
        rmBtn.onclick = async () => {
          s.customPalettes = s.customPalettes.filter((x) => x.id !== cp.id);
          if (s.palette === cp.id) s.palette = "apple";
          if (this.editId === cp.id) { this.showEditor = false; this.editId = null; this.draft = null; }
          await this.persist();
          this.render();
        };
      }
    }

    if (this.showEditor) {
      if (!this.draft) this.initDraft(this.editId);
      const ed = el.createDiv("ot-pal-editor");
      ed.createDiv({ cls: "ot-pal-ed-title", text: this.editId ? "Edit custom palette" : "New custom palette" });

      const nameInp = ed.createEl("input", { cls: "ot-modal-input ot-pal-ed-name", type: "text", attr: { placeholder: "Palette name (e.g. Warm Studio, My Theme)" } });
      nameInp.value = this.draft.name;
      nameInp.oninput = () => { this.draft.name = nameInp.value; };

      // Quick hex paste import
      const impRow = ed.createDiv("ot-pal-import-row");
      const impInp = impRow.createEl("input", { cls: "ot-modal-input ot-pal-import-inp", type: "text", attr: { placeholder: "Quick paste hexes: #E63946, #457B9D, #1D3557…" } });
      const impBtn = impRow.createEl("button", { cls: "ot-pal-btn", text: "Import hex" });

      const swList = ed.createDiv("ot-pal-ed-swatches");
      const errEl = ed.createDiv("ot-pal-ed-err");
      errEl.toggle(false);

      const drawSwatches = () => {
        swList.empty();
        this.draft.colors.forEach((pair, idx) => {
          const row = swList.createDiv("ot-pal-ed-row");
          const colInp = row.createEl("input", { type: "color", cls: "ot-pal-ed-color" });
          colInp.value = normalizePaletteHex(pair[1]) || "#3B82F6";
          const lblInp = row.createEl("input", { type: "text", cls: "ot-modal-input ot-pal-ed-lbl", attr: { placeholder: `Color ${idx + 1}` } });
          lblInp.value = pair[0] || "";
          const hexInp = row.createEl("input", { type: "text", cls: "ot-modal-input ot-pal-ed-hex", attr: { placeholder: "#RRGGBB" } });
          hexInp.value = colInp.value;

          colInp.oninput = () => {
            const h = colInp.value.toUpperCase();
            pair[1] = h;
            hexInp.value = h;
            this.draft.isStarter = false;
          };
          lblInp.oninput = () => { pair[0] = lblInp.value; this.draft.isStarter = false; };
          hexInp.oninput = () => {
            const norm = normalizePaletteHex(hexInp.value);
            if (norm) { pair[1] = norm; colInp.value = norm; hexInp.removeClass("is-invalid"); }
            else hexInp.addClass("is-invalid");
            this.draft.isStarter = false;
          };
          const del = row.createEl("button", { cls: "ot-pal-icon-btn", attr: { "aria-label": "Remove color" } });
          setIcon(del, "x");
          del.onclick = () => {
            if (this.draft.colors.length <= 1) return;
            this.draft.colors.splice(idx, 1);
            this.draft.isStarter = false;
            drawSwatches();
          };
        });
      };
      drawSwatches();

      impBtn.onclick = () => {
        const matches = (impInp.value || "").match(/#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi) || [];
        const parsed = [...new Set(matches.map(normalizePaletteHex).filter(Boolean))];
        if (!parsed.length) {
          errEl.setText("No valid hex codes found (use #RRGGBB or #RGB).");
          errEl.toggle(true);
          return;
        }
        errEl.toggle(false);
        if (this.draft.isStarter) {
          this.draft.colors = parsed.map((h, i) => [`Color ${i + 1}`, h]);
          this.draft.isStarter = false;
        } else {
          const existing = new Set(this.draft.colors.map((c) => normalizePaletteHex(c[1])));
          for (const h of parsed) {
            if (!existing.has(h)) {
              this.draft.colors.push([`Color ${this.draft.colors.length + 1}`, h]);
              existing.add(h);
            }
          }
        }
        impInp.value = "";
        drawSwatches();
      };

      const edBar = ed.createDiv("ot-pal-ed-bar");
      const addColorBtn = edBar.createEl("button", { cls: "ot-pal-btn", text: "+ Add color" });
      addColorBtn.onclick = () => {
        const next = STARTER_CUSTOM_COLORS[this.draft.colors.length % STARTER_CUSTOM_COLORS.length];
        this.draft.colors.push([next[0], next[1]]);
        this.draft.isStarter = false;
        drawSwatches();
      };
      edBar.createDiv("ot-spacer");
      if (s.customPalettes.length) {
        const cancelBtn = edBar.createEl("button", { cls: "ot-pal-btn", text: "Cancel" });
        cancelBtn.onclick = () => { this.showEditor = false; this.editId = null; this.draft = null; this.render(); };
      }
      const saveBtn = edBar.createEl("button", { cls: "mod-cta ot-pal-btn", text: hasSelect ? "Save & use" : "Save palette" });
      saveBtn.onclick = async () => {
        const name = (this.draft.name || "").trim();
        const cleaned = this.draft.colors
          .map(([lbl, hex], i) => {
            const h = normalizePaletteHex(hex);
            return h ? [(lbl || "").trim() || h, h] : null;
          })
          .filter(Boolean);
        if (!name) {
          errEl.setText("Please enter a palette name.");
          errEl.toggle(true);
          nameInp.focus();
          return;
        }
        if (!cleaned.length) {
          errEl.setText("Add at least one valid color.");
          errEl.toggle(true);
          return;
        }
        errEl.toggle(false);
        let savedId = this.editId;
        if (savedId) {
          const idx = s.customPalettes.findIndex((c) => c.id === savedId);
          if (idx >= 0) s.customPalettes[idx] = { id: savedId, name, colors: cleaned };
          else { savedId = "custom_" + Date.now().toString(36); s.customPalettes.push({ id: savedId, name, colors: cleaned }); }
        } else {
          savedId = "custom_" + Date.now().toString(36);
          s.customPalettes.push({ id: savedId, name, colors: cleaned });
        }
        this.showEditor = false;
        this.editId = null;
        this.draft = null;
        if (hasSelect) {
          await this.pickAndClose(savedId);
        } else {
          await this.persist();
          this.render();
        }
      };
      if (!this.editId) window.setTimeout(() => nameInp.focus(), 10);
    }
  }
}

/* ── shared pickers: colour (palettes + custom) and icon (Lucide / icon packs / emoji) ── */
/** palette choice, its swatches, "no colour" and a custom colour; reads and writes d.color */
function drawColorPicker(plugin, parent, d, onChange) {
  const box = parent.createDiv("ot-colorpick");
  const head = box.createDiv("ot-colorpick-head");
  const sel = head.createEl("select", { cls: "dropdown ot-palette-select" });
  let curPal = fillPaletteSelect(plugin, sel, plugin.settings.palette);
  const customWrap = head.createEl("label", { cls: "ot-color-custom" });
  customWrap.createSpan({ text: "Custom" });
  const custom = customWrap.createEl("input", { type: "color" });
  custom.value = /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : "#888888";
  const sw = box.createDiv("ot-swatches");
  const mark = () => sw.querySelectorAll(".ot-swatch").forEach((x) => x.toggleClass("is-selected", x.dataset.hex === d.color));
  const pick = (hex) => { d.color = hex; if (/^#[0-9a-f]{6}$/i.test(hex)) custom.value = hex; draw(); onChange(); };
  const draw = () => {
    sw.empty();
    const none = sw.createDiv("ot-swatch ot-swatch-none");
    none.dataset.hex = NO_COLOR; none.setAttr("aria-label", "No color"); none.onclick = () => pick(NO_COLOR);
    const colors = paletteColors(curPal, plugin);
    for (const c of colors) {
      const x = sw.createDiv("ot-swatch");
      x.dataset.hex = c.hex; x.style.setProperty("--ot-color", c.hex); x.setAttr("aria-label", c.name);
      x.onclick = () => pick(c.hex);
    }
    // a colour from another palette or the custom picker still shows as chosen
    if (d.color && d.color !== NO_COLOR && !colors.some((c) => c.hex.toLowerCase() === String(d.color).toLowerCase())) {
      const x = sw.createDiv("ot-swatch ot-swatch-current");
      x.dataset.hex = d.color; x.style.setProperty("--ot-color", d.color); x.setAttr("aria-label", "Current color");
    }
    mark();
  };
  sel.onchange = async () => {
    if (sel.value === ADD_PRESET_VALUE) {
      sel.value = curPal;
      new PalettePresetsModal(plugin, {
        initialTab: "theme",
        onSelect: (newId) => { curPal = fillPaletteSelect(plugin, sel, newId); draw(); },
        onChange: () => { curPal = fillPaletteSelect(plugin, sel, plugin.settings.palette); draw(); },
      }).open();
      return;
    }
    curPal = sel.value;
    plugin.settings.palette = curPal;
    await plugin.saveData(plugin.settings);
    draw();
  };
  custom.oninput = () => pick(custom.value);
  draw();
}

/** icon search and grid with tabs for Lucide, Iconize's icon packs (when installed), emoji and images (URL or vault); reads and writes d.icon */
function drawIconPicker(plugin, parent, d, onChange) {
  const box = parent.createDiv("ot-iconpick");
  const packs = (ICONIZE_API()?.getAllIconPacks?.() || []).filter((pk) => pk.prefix !== "Li");
  const tabs = [["lucide", "Lucide"], ...(packs.length ? [["packs", "Icon packs"]] : []), ["emoji", "Emoji"], ["image", "Image"]];
  let pack = tabs.some((t) => t[0] === plugin.settings.iconPack) ? plugin.settings.iconPack : "lucide";
  if (isImageIcon(d.icon || "")) pack = "image";
  else if (/\p{Extended_Pictographic}/u.test(d.icon || "") && !/^[\w-]+$/.test(d.icon)) pack = "emoji";
  else if (/^[A-Z]/.test(d.icon || "") && packs.length && !d.icon.startsWith("Li")) pack = "packs";
  const seg = box.createDiv("ot-tasks-seg ot-iconpick-tabs");
  const urlRow = box.createDiv("ot-img-url-row");
  const urlInp = urlRow.createEl("input", { cls: "ot-modal-input", type: "text", attr: { placeholder: "Paste image URL (https://…)" } });
  const urlBtn = urlRow.createEl("button", { text: "Use URL" });
  const urlErr = box.createDiv("ot-img-url-err");
  urlErr.toggle(false);

  // interactive resize & reposition studio for image icons (drag to move, slider / wheel to zoom)
  const adjustBox = box.createDiv("ot-img-adjust");
  const stage = adjustBox.createDiv("ot-img-stage");
  stage.setAttr("aria-label", "Drag to reposition · scroll to resize");
  const adjCtrl = adjustBox.createDiv("ot-img-adj-ctrl");
  adjCtrl.createDiv({ cls: "ot-img-adj-hint", text: "Drag preview to reposition · slide to resize" });
  const sizeRow = adjCtrl.createDiv("ot-img-adj-row");
  sizeRow.createSpan({ text: "Size" });
  const sizeSlider = sizeRow.createEl("input", { type: "range", attr: { min: "50", max: "300", step: "5", value: "100" } });
  const sizePct = sizeRow.createSpan({ cls: "ot-img-adj-pct", text: "100%" });
  const adjReset = adjCtrl.createEl("button", { cls: "ot-img-adj-reset", text: "Reset" });

  const renderAdjust = () => {
    const parsed = pack === "image" ? parseImageIcon(d.icon) : null;
    const src = parsed ? resolveImageIconSrc(d.icon) : "";
    adjustBox.toggle(!!(parsed && src));
    if (!parsed || !src) return;
    stage.empty();
    const im = stage.createEl("img", { cls: "ot-img-icon", attr: { src, alt: "", referrerpolicy: "no-referrer" } });
    applyImgIconTransform(im, parsed);
    sizeSlider.value = String(Math.round(parsed.scale * 100));
    sizePct.setText(`${Math.round(parsed.scale * 100)}%`);
  };
  const updateTransform = (scale, x, y) => {
    const parsed = parseImageIcon(d.icon);
    if (!parsed) return;
    d.icon = formatImageIcon(parsed.raw, scale, x, y);
    const im = stage.querySelector("img");
    const next = parseImageIcon(d.icon);
    applyImgIconTransform(im, next);
    sizeSlider.value = String(Math.round(next.scale * 100));
    sizePct.setText(`${Math.round(next.scale * 100)}%`);
    onChange();
  };
  sizeSlider.oninput = () => {
    const parsed = parseImageIcon(d.icon);
    if (parsed) updateTransform(Number(sizeSlider.value) / 100, parsed.x, parsed.y);
  };
  adjReset.onclick = () => updateTransform(1, 0, 0);
  stage.onpointerdown = (e) => {
    const parsed = parseImageIcon(d.icon);
    if (!parsed) return;
    e.preventDefault();
    try { stage.setPointerCapture(e.pointerId); } catch (err) {}
    const sw = stage.clientWidth || 76, sh = stage.clientHeight || 76;
    const sx = e.clientX, sy = e.clientY, x0 = parsed.x, y0 = parsed.y, sc = parsed.scale;
    const move = (ev) => {
      const nx = x0 + ((ev.clientX - sx) / sw) * 100;
      const ny = y0 + ((ev.clientY - sy) / sh) * 100;
      updateTransform(sc, nx, ny);
    };
    const up = () => { stage.removeEventListener("pointermove", move); stage.removeEventListener("pointerup", up); stage.removeEventListener("pointercancel", up); };
    stage.addEventListener("pointermove", move);
    stage.addEventListener("pointerup", up);
    stage.addEventListener("pointercancel", up);
  };
  stage.addEventListener("wheel", (e) => {
    const parsed = parseImageIcon(d.icon);
    if (!parsed) return;
    e.preventDefault();
    updateTransform(parsed.scale + (e.deltaY < 0 ? 0.08 : -0.08), parsed.x, parsed.y);
  }, { passive: false });

  const checkImgUrl = (u) => {
    urlErr.toggle(false);
    const probe = new Image();
    probe.referrerPolicy = "no-referrer";
    probe.onerror = () => {
      if (parseImageIcon(d.icon)?.raw === u) {
        urlErr.setText("Image failed to load — use a direct image URL (“Copy image address”), not a webpage link.");
        urlErr.toggle(true);
      }
    };
    probe.src = u;
  };
  const applyUrl = () => {
    const u = normalizeImageUrl(urlInp.value);
    if (!u) return;
    if (!/^(https?:\/\/|data:image\/)/i.test(u)) { new Notice("Enter an http(s):// image URL."); return; }
    if (u !== urlInp.value.trim()) urlInp.value = u;
    d.icon = formatImageIcon(u, 1, 0, 0);
    renderAdjust();
    drawGrid();
    onChange();
    checkImgUrl(u);
  };
  urlBtn.onclick = applyUrl;
  urlInp.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); applyUrl(); } };
  urlInp.oninput = () => {
    const u = normalizeImageUrl(urlInp.value);
    urlErr.toggle(false);
    if (/^(https?:\/\/\S+|data:image\/\S+)/i.test(u)) {
      if (u !== urlInp.value.trim()) urlInp.value = u;
      d.icon = formatImageIcon(u, 1, 0, 0);
      grid.querySelectorAll(".ot-img-cell").forEach((x) => x.removeClass("is-selected"));
      renderAdjust();
      onChange();
      checkImgUrl(u);
    }
  };
  const initParsed = parseImageIcon(d.icon);
  if (initParsed && /^(https?:|data:image\/)/i.test(initParsed.raw)) urlInp.value = initParsed.raw;
  const search = box.createEl("input", { cls: "ot-modal-input", type: "text" });
  const grid = box.createDiv("ot-icon-grid");
  const vaultImgs = () => plugin.app.vault.getFiles()
    .filter((f) => IMG_EXT.includes(f.extension.toLowerCase()))
    .sort((a, b) => b.stat.mtime - a.stat.mtime);
  const drawTabs = () => {
    seg.empty();
    for (const [id, label] of tabs) {
      const b = seg.createDiv({ cls: "ot-tasks-seg-btn" + (pack === id ? " is-active" : ""), text: label });
      b.onclick = () => { pack = id; drawTabs(); drawGrid(); };
    }
    urlRow.toggle(pack === "image");
    if (pack !== "image") urlErr.toggle(false);
    renderAdjust();
    grid.toggleClass("is-img-grid", pack === "image");
    search.placeholder = pack === "image" ? "Search vault images…" : pack === "emoji" ? "Search emoji…" : pack === "packs" ? "Search icon packs…" : "Search Lucide icons…";
  };
  const drawGrid = () => {
    grid.empty();
    grid.style.setProperty("--ot-color", d.color);
    const q = search.value.trim().toLowerCase();
    if (pack === "image") {
      const imgs = vaultImgs().filter((f) => !q || f.path.toLowerCase().includes(q)).slice(0, 80);
      if (!imgs.length) { grid.createDiv({ cls: "ot-empty", text: "No vault images found" }); return; }
      const curRaw = parseImageIcon(d.icon)?.raw;
      for (const f of imgs) {
        const val = formatImageIcon(f.path, 1, 0, 0);
        const cell = grid.createDiv("ot-img-cell" + (curRaw === f.path ? " is-selected" : ""));
        cell.dataset.raw = f.path;
        cell.setAttr("aria-label", f.path);
        cell.createEl("img", { attr: { src: plugin.app.vault.getResourcePath(f), alt: f.basename, loading: "lazy" } });
        cell.onclick = () => {
          d.icon = val;
          urlInp.value = "";
          urlErr.toggle(false);
          grid.querySelectorAll(".ot-img-cell").forEach((x) => x.toggleClass("is-selected", x.dataset.raw === f.path));
          renderAdjust();
          onChange();
        };
      }
      return;
    }
    let ids;
    if (q) ids = searchIcons(q, 240, pack);
    else if (pack === "emoji") ids = EMOJI.map((e) => e[0]);
    else if (pack === "packs") ids = packs.flatMap((pk) => (pk.icons || []).slice(0, 40).map((ic) => (ic.prefix || pk.prefix) + ic.name)).slice(0, 160);
    else ids = SUGGESTED_ICONS;
    if (!ids.length) grid.createDiv({ cls: "ot-empty", text: "No icons found" });
    for (const id of ids) {
      const cell = grid.createDiv("ot-icon-cell" + (id === d.icon ? " is-selected" : ""));
      cell.dataset.icon = id;
      cell.setAttr("aria-label", id);
      setIcon(cell, id);
      if (!cell.firstChild) { cell.remove(); continue; }
      cell.onclick = () => { d.icon = id; grid.querySelectorAll(".ot-icon-cell").forEach((x) => x.toggleClass("is-selected", x.dataset.icon === id)); onChange(); };
    }
  };
  search.oninput = drawGrid;
  drawTabs();
  drawGrid();
  return { recolor: () => grid.style.setProperty("--ot-color", d.color) };
}

class IconColorModal extends Modal {
  /** opts: { title, icon, color, onSave(icon, color), onRemove? } */
  constructor(plugin, opts) { super(plugin.app); this.plugin = plugin; this.opts = opts; }
  onOpen() {
    const o = this.opts, d = { icon: o.icon || "box", color: o.color || NO_COLOR };
    this.modalEl.addClass("ot-modal", "ot-config-modal");
    this.titleEl.setText(o.title);
    const el = this.contentEl;
    const pIcon = el.createDiv("ot-config-preview").createSpan();
    const refresh = () => paintIcon(pIcon, d.icon, d.color);
    el.createDiv({ cls: "ot-config-label", text: "Color" });
    let icons;
    drawColorPicker(this.plugin, el, d, () => { icons?.recolor(); refresh(); });
    el.createDiv({ cls: "ot-config-label", text: "Icon" });
    icons = drawIconPicker(this.plugin, el, d, refresh);
    refresh();
    const b = el.createDiv("ot-config-buttons");
    if (o.onRemove) { const rm = b.createEl("button", { text: "Reset" }); rm.onclick = async () => { await o.onRemove(); this.close(); }; }
    b.createDiv("ot-spacer");
    const ok = b.createEl("button", { cls: "mod-cta", text: "Done" });
    ok.onclick = async () => { await o.onSave(d.icon, d.color); this.close(); };
  }
  onClose() { this.contentEl.empty(); }
}

class NoteIconModal extends Modal {
  constructor(plugin, file) { super(plugin.app); this.plugin = plugin; this.file = file; }
  onOpen() {
    const p = this.plugin, f = this.file;
    const cur = p.noteIcon(f);
    const pInfo = cur?.parent?.info;
    const d = {
      icon: (cur?.iconize && (TypefoldPlugin.iconizeToLucide(cur.iconize.name) || cur.iconize.name))
        || cur?.own?.icon
        || (pInfo?.iconize && (TypefoldPlugin.iconizeToLucide(pInfo.iconize.name) || pInfo.iconize.name))
        || pInfo?.icon
        || "file-text",
      color: cur?.iconize?.color || (cur?.own?.color && cur.own.color !== NO_COLOR ? cur.own.color : null) || p.settings.noteColors?.[f.path] || pInfo?.color || NO_COLOR,
    };
    this.modalEl.addClass("ot-modal", "ot-config-modal");
    this.titleEl.setText(`Icon for “${f.basename}”`);
    const el = this.contentEl;
    const preview = el.createDiv("ot-config-preview");
    const pIcon = preview.createSpan();
    preview.createSpan({ cls: "ot-config-preview-label", text: f.basename });

    const sources = p.iconSources(f);
    if (sources.length) {
      el.createDiv({ cls: "ot-config-label", text: "Use parent icon" });
      const list = el.createDiv("ot-parent-icons");
      const activeId = cur?.parent?.id || null;
      for (const src of sources) {
        const row = list.createDiv("ot-parent-icon-opt" + (activeId === src.id ? " is-active" : ""));
        p.paintResolvedIcon(row.createSpan("ot-parent-icon-thumb"), src.info, "folder", NO_COLOR);
        const txt = row.createDiv("ot-parent-icon-text");
        txt.createDiv({ cls: "ot-parent-icon-label", text: `Same as ${src.label}` });
        txt.createDiv({ cls: "ot-parent-icon-sub", text: src.kind });
        if (activeId === src.id) setIcon(row.createSpan("ot-parent-icon-check"), "check");
        row.onclick = async () => { await p.setParentIcon(f, src.id); this.close(); };
      }
    }

    const refresh = () => {
      if (cur?.parent && pInfo?.iconize && d.icon === (TypefoldPlugin.iconizeToLucide(pInfo.iconize.name) || pInfo.iconize.name) && d.color === (pInfo.color || NO_COLOR)) {
        p.paintResolvedIcon(pIcon, pInfo, "file-text", NO_COLOR);
      } else {
        paintIcon(pIcon, d.icon, d.color);
      }
    };
    el.createDiv({ cls: "ot-config-label", text: "Color" });
    let icons;
    drawColorPicker(p, el, d, () => { icons?.recolor(); refresh(); });
    el.createDiv({ cls: "ot-config-label", text: "Icon" });
    icons = drawIconPicker(p, el, d, refresh);
    refresh();
    const b = el.createDiv("ot-config-buttons");
    if (cur) {
      const rm = b.createEl("button", { text: "Remove icon" });
      rm.onclick = async () => { await p.setNoteIcon(f, null); this.close(); };
    }
    b.createDiv("ot-spacer");
    const ok = b.createEl("button", { cls: "mod-cta", text: "Done" });
    ok.onclick = async () => { await p.setNoteIcon(f, d.icon, d.color); this.close(); };
  }
  onClose() { this.contentEl.empty(); }
}

class DeleteTypeModal extends Modal {
  constructor(plugin, key) { super(plugin.app); this.plugin = plugin; this.key = key; }
  onOpen() {
    const p = this.plugin, key = this.key, label = p.labelFor(key);
    this.modalEl.addClass("ot-modal");
    this.titleEl.setText(`Delete type “${label}”?`);
    const el = this.contentEl;
    const n = p.index.get(key)?.files.length || 0;
    const withProp = p.app.vault.getMarkdownFiles().filter((f) =>
      typeValues(p.app.metadataCache.getFileCache(f)?.frontmatter?.[p.prop]).some((v) => v.toLowerCase() === key)).length;
    const page = p.app.vault.getAbstractFileByPath(p.typeNotePath(key)) || p.app.vault.getAbstractFileByPath(p.basePath(key, null));
    el.createEl("p", { text: `The “${label}” tag will disappear from ${n} notes. No notes or folders are deleted or moved.` });
    const opts = { removeProperty: withProp > 0, removePage: !!page };
    const check = (text, k, show) => {
      if (!show) { opts[k] = false; return; }
      const row = el.createEl("label", { cls: "ot-check" });
      const cb = row.createEl("input", { type: "checkbox" });
      cb.checked = opts[k];
      cb.onchange = () => { opts[k] = cb.checked; };
      row.createSpan({ text });
    };
    check(`Also remove “${p.prop}: ${label}” from ${withProp} notes`, "removeProperty", withProp > 0);
    check(`Move its page (${page?.basename}) to the trash`, "removePage", !!page);
    const buttons = el.createDiv("ot-config-buttons");
    buttons.createDiv("ot-spacer");
    buttons.createEl("button", { text: "Cancel" }).onclick = () => this.close();
    const del = buttons.createEl("button", { cls: "mod-warning", text: "Delete type" });
    del.onclick = async () => {
      del.disabled = true; del.setText("Deleting…");
      const { changed } = await p.deleteType(key, opts);
      new Notice(`Deleted type “${label}”${changed ? ` and removed it from ${changed} notes` : ""}.`);
      this.close();
    };
  }
  onClose() { this.contentEl.empty(); }
}

/** pick an installed font; each suggestion is shown in its own font */
class FontSuggest extends AbstractInputSuggest {
  constructor(app, inputEl, plugin, onPick) { super(app, inputEl); this.inputEl = inputEl; this.plugin = plugin; this.onPick = onPick; }
  async getSuggestions(q) {
    const fonts = await this.plugin.installedFonts();
    const ql = q.split(",")[0].trim().toLowerCase();
    return fonts.filter((f) => f.toLowerCase().includes(ql)).slice(0, 80);
  }
  renderSuggestion(f, el) { el.setText(f); el.style.fontFamily = TypefoldPlugin.fontStack(f); }
  selectSuggestion(f) { this.inputEl.value = f; this.close(); this.onPick?.(f); }
}

class NoteSuggest extends AbstractInputSuggest {
  constructor(app, inputEl) { super(app, inputEl); this.inputEl = inputEl; }
  getSuggestions(q) {
    const ql = q.toLowerCase();
    return this.app.vault.getFiles().filter((f) => ["md", "canvas", "base"].includes(f.extension) && f.path.toLowerCase().includes(ql))
      .sort((a, b) => a.path.length - b.path.length).slice(0, 50);
  }
  renderSuggestion(f, el) { el.setText(f.path); }
  selectSuggestion(f) { this.inputEl.value = f.path; this.inputEl.dispatchEvent(new Event("input")); this.close(); }
}

class FolderSuggest extends AbstractInputSuggest {
  constructor(app, inputEl) { super(app, inputEl); this.inputEl = inputEl; }
  getSuggestions(q) {
    const ql = q.toLowerCase();
    const all = this.app.vault.getAllLoadedFiles().filter((f) => f instanceof TFolder && f.path !== "/" && !f.path.startsWith("."));
    return all.filter((f) => f.path.toLowerCase().includes(ql)).slice(0, 50);
  }
  renderSuggestion(f, el) { el.setText(f.path); }
  selectSuggestion(f) { this.inputEl.value = f.path; this.inputEl.dispatchEvent(new Event("input")); this.close(); }
}

/* ───────── one dialog for making and editing a type (and a folder's icon): Basics · Properties · New notes · Pages ───────── */
class TypeModal extends Modal {
  /** opts: { mode: "create" | "edit" | "folder", key?, preset? } */
  constructor(plugin, opts, onDone) { super(plugin.app); this.plugin = plugin; this.opts = opts; this.onDone = onDone; this.curTab = opts.tab || "basics"; }
  onOpen() {
    const p = this.plugin, { mode } = this.opts;
    const key = this.opts.key;
    const c = key ? p.conf(key) : {};
    const preset = this.opts.preset || {};
    const fkey = key ? p.parseFolderKey(key) : null;
    const izNow = fkey && !c.icon ? p.iconizeInfo(fkey.path) : null;
    // everything the dialog edits lives in `d` until Save / Create
    const d = this.d = mode === "create" ? {
      label: preset.label || "", folders: [preset.folder || ""], icon: "box", color: COLORS[6].hex,
      folderProps: [], defaultProps: [], matchProperty: false, template: "", newIn: "here", onHome: true, propDisplay: {},
      pages: p.settings.openBaseOnClick !== false ? "root" : "none",
    } : {
      label: c.label || "", folders: mode === "edit" ? (p.typeFolders(key).length ? p.typeFolders(key) : [""]) : [],
      icon: (izNow && (TypefoldPlugin.iconizeToLucide(izNow.name) || izNow.name)) || p.iconFor(key),
      color: izNow?.color || p.colorFor(key),
      folderProps: (c.folderProps || []).map((x) => (typeof x === "string" ? { name: x } : x ? { ...x } : {})),
      defaultProps: Object.entries(c.defaultProps || {}).map(([k, v]) => ({ k, v: Array.isArray(v) ? v.join(", ") : String(v), t: p.inferPropType(k) })),
      matchProperty: !!c.matchProperty, template: c.template || "", newIn: c.newIn || "here", onHome: !c.hideOnHome,
      propDisplay: { ...(c.propDisplay || {}) },
      pages: c.noPage ? "none" : c.folderNotes === "all" ? "all" : "root",
    };
    if (mode === "create" && d.label) for (const [re, ic] of ICON_GUESS) if (re.test(d.label.toLowerCase())) { d.icon = ic; break; }
    this.startPages = d.pages;

    this.modalEl.addClass("ot-modal", "ot-config-modal", "ot-type-modal");
    this.titleEl.setText(mode === "create" ? "New object type" : mode === "folder" ? "Folder icon & color" : "Edit object type");
    const el = this.contentEl;

    // header: live preview + name
    const head = el.createDiv("ot-tm-head");
    this.pIcon = head.createSpan();
    if (mode === "folder") head.createSpan({ cls: "ot-config-preview-label", text: p.labelFor(key) });
    else {
      const nameIn = head.createEl("input", { cls: "ot-modal-input ot-type-name ot-tm-name", type: "text",
        placeholder: mode === "create" ? "Type name, e.g. People, Books, Projects" : p.index.get(key)?.label || key });
      nameIn.value = d.label;
      nameIn.oninput = () => { d.label = nameIn.value.trim(); this.refresh(); };
      this.nameIn = nameIn;
    }

    // tabs
    const TABS = mode === "folder" ? [] : [["basics", "Basics", "folder"], ["look", "Icon & color", "palette"], ["props", "Properties", "list"]];
    if (TABS.length) {
      const tabs = el.createDiv("ot-tm-tabs");
      this.curTabEls = {};
      for (const [id, label, icon] of TABS) {
        const b = tabs.createDiv("ot-tm-tab");
        setIcon(b.createSpan("ot-tm-tab-icon"), icon);
        b.createSpan({ text: label });
        b.onclick = () => { this.curTab = id; this.drawTab(); };
        this.curTabEls[id] = b;
      }
    }
    this.body = el.createDiv("ot-tm-body" + (mode === "folder" ? " is-folder" : ""));

    // footer
    const foot = el.createDiv("ot-config-buttons ot-tm-foot");
    if (mode !== "create") {
      const reset = foot.createEl("button", { text: "Reset icon" });
      reset.onclick = () => { delete c.icon; delete c.color; d.icon = p.iconFor(key); d.color = p.colorFor(key); this.drawTab(); };
    }
    foot.createDiv("ot-spacer");
    foot.createEl("button", { text: "Cancel" }).onclick = () => this.close();
    this.saveBtn = foot.createEl("button", { cls: "mod-cta", text: mode === "create" ? "Create type" : "Save" });
    this.saveBtn.onclick = () => this.save();

    this.drawTab();
    if (this.nameIn && mode === "create") setTimeout(() => this.nameIn.focus(), 0);
    if (this.opts.focus === "propDisplay") setTimeout(() => this.body.querySelector(".ot-tm-propdisplay")?.closest(".ot-tm-section")?.scrollIntoView({ block: "start" }), 50);
  }

  refresh() {
    const d = this.d;
    paintIcon(this.pIcon, d.icon, d.color);
    this.pIcon.addClass("ot-tm-icon");
    if (this.opts.mode === "create") this.saveBtn.disabled = !d.label || !d.folders.some((x) => x && x.trim());
    for (const [id, b] of Object.entries(this.curTabEls || {})) b.toggleClass("is-active", id === this.curTab);
  }

  drawTab() {
    const b = this.body;
    b.empty();
    if (this.opts.mode === "folder" || this.curTab === "look") this.drawLook(b);
    else if (this.curTab === "basics") this.drawBasics(b);
    else this.drawProps(b);
    this.refresh();
  }

  section(b, title, desc) {
    const s = b.createDiv("ot-tm-section");
    s.createDiv({ cls: "ot-config-label", text: title });
    if (desc) s.createDiv({ cls: "ot-tm-desc", text: desc });
    return s;
  }

  /* Basics: folder (right under the name), then icon & colour */
  drawBasics(b) {
    const p = this.plugin, d = this.d, mode = this.opts.mode;
    if (mode !== "folder") {
      const s = this.section(b, "Folders", "Everything inside belongs to this type, subfolders included. Add more than one folder if the notes live in several places. Nothing is written to the notes.");
      const list = s.createDiv("ot-tm-folders");
      const draw = () => {
        list.empty();
        d.folders.forEach((f, i) => {
          const row = list.createDiv("ot-tm-folder-row");
          const inp = row.createEl("input", { cls: "ot-modal-input", type: "text", placeholder: "Pick or type a folder (created if it doesn't exist)" });
          inp.value = f;
          new FolderSuggest(this.app, inp);
          const info = row.createDiv("ot-tm-folder-info");
          const upd = () => {
            d.folders[i] = inp.value.trim().replace(/\/$/, "");
            const path = d.folders[i];
            const exists = path && this.app.vault.getAbstractFileByPath(normalizePath(path));
            const n = exists ? this.app.vault.getMarkdownFiles().filter((x) => x.path.startsWith(normalizePath(path) + "/")).length : 0;
            info.setText(!path ? "" : exists ? `${n} notes` : "will be created");
            this.refresh();
          };
          inp.oninput = upd;
          upd();
          if (d.folders.length > 1) {
            const x = row.createDiv("clickable-icon");
            setIcon(x, "x");
            x.setAttr("aria-label", "Remove folder");
            x.onclick = () => { d.folders.splice(i, 1); draw(); };
          }
        });
        {
          const add = list.createDiv("ot-tm-add");
          setIcon(add.createSpan(), "plus");
          add.createSpan({ text: "Add another folder" });
          add.onclick = () => { d.folders.push(""); draw(); [...list.querySelectorAll("input")].pop()?.focus(); };
        }
      };
      draw();
      this.drawPages(b);
      this.drawWhere(b);
      const s3 = this.section(b, "Notes outside the folder");
      new Setting(s3).setName(`Also include notes whose “${p.prop}” is this type`)
        .setDesc("Lets a note elsewhere in the vault belong to this type through its frontmatter.")
        .addToggle((t) => t.setValue(d.matchProperty).onChange((v) => { d.matchProperty = v; }));
      const s4 = this.section(b, "Home");
      new Setting(s4).setName("Show on Home").setDesc("A card for this type on the Home dashboard.")
        .addToggle((t) => t.setValue(d.onHome).onChange((v) => { d.onHome = v; }));
    }
  }

  /* Icon & color (the only tab for a subfolder) */
  drawLook(b) {
    const d = this.d, p = this.plugin;
    let icons;
    drawColorPicker(p, this.section(b, "Color"), d, () => { icons?.recolor(); this.refresh(); });
    icons = drawIconPicker(p, this.section(b, "Icon"), d, () => this.refresh());
  }

  /* Properties: from folder levels, fixed ones for new notes, and matching by the type property */
  drawProps(b) {
    const p = this.plugin, d = this.d;
    const folders = d.folders.filter(Boolean).map((f) => normalizePath(f));
    const has = (k) => d.defaultProps.some((r) => r.k === k);
    const ownBox = { el: null };

    // 1 · properties the notes in these folders already share
    const s1 = this.section(b, "1 · Common properties in this folder",
      "Properties the notes here already use, most used first. Tick the ones every new note should start with.");
    const files = this.app.vault.getMarkdownFiles().filter((f) => folders.some((dir) => f.path.startsWith(dir + "/")) && !p.isFolderNote(f) && !p.isTemplate(f)).slice(0, 3000);
    const counts = new Map();
    const skip = new Set(["position", "cssclasses", p.prop]);
    const fromFolders = new Set(d.folderProps.map((x) => x?.name).filter(Boolean));
    for (const f of files) {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter || {};
      for (const [k, v] of Object.entries(fm)) {
        if (skip.has(k)) continue;
        const e = counts.get(k) || { n: 0, vals: new Map() };
        e.n++;
        if (v != null && typeof v !== "object" && String(v).trim() && String(v).length <= 40) e.vals.set(String(v), (e.vals.get(String(v)) || 0) + 1);
        counts.set(k, e);
      }
    }
    // most used first (ties by name)
    const common = [...counts.entries()].filter(([, e]) => e.n >= 2).sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])).slice(0, 20);
    if (!folders.length) s1.createDiv({ cls: "ot-tm-desc", text: "Pick a folder in Basics first." });
    else if (!common.length) s1.createDiv({ cls: "ot-tm-desc", text: files.length ? "These notes don't share any properties yet." : "No notes in this folder yet." });
    const list = s1.createDiv("ot-tm-common");
    for (const [k, e] of common) {
      const top = [...e.vals.entries()].sort((a, b) => b[1] - a[1])[0];
      const row = list.createEl("label", { cls: "ot-tm-common-row" });
      row.style.setProperty("--ot-share", `${Math.round((e.n / Math.max(1, files.length)) * 100)}%`);
      const cb = row.createEl("input", { type: "checkbox" });
      const auto = fromFolders.has(k);
      cb.checked = auto || has(k);
      cb.disabled = auto;
      row.createSpan({ cls: "ot-tm-common-name", text: k });
      if (auto) row.createSpan({ cls: "ot-tm-common-badge", text: "from folders" });
      row.createSpan({ cls: "ot-tm-common-n", text: `${e.n} of ${files.length} notes${top ? ` · e.g. ${top[0]}` : ""}` });
      if (auto) { row.addClass("is-auto"); continue; }
      cb.onchange = () => {
        if (cb.checked && !has(k)) d.defaultProps.push({ k, v: top && top[1] / e.n >= 0.6 ? top[0] : "", t: p.inferPropType(k) });
        if (!cb.checked) d.defaultProps = d.defaultProps.filter((r) => r.k !== k);
        drawOwn();
      };
    }

    // 2 · one property per folder level
    const root = folders[0] && this.app.vault.getAbstractFileByPath(folders[0]);
    const levels = [];
    if (root instanceof TFolder) {
      const walk = (fo, depth) => {
        if (depth > 4) return;
        for (const c of fo.children) if (c instanceof TFolder && !c.name.startsWith(".")) {
          (levels[depth - 1] ||= new Set()).add(c.name);
          walk(c, depth + 1);
        }
      };
      walk(root, 1);
    }
    const s2 = this.section(b, "2 · From the folder structure",
      "Name a property for each folder level below the type's folder. New notes get it filled in from the folder they're made in.");
    const lv = s2.createDiv("ot-tm-levels");
    const nLevels = Math.max(levels.length, d.folderProps.length, 1);
    for (let i = 0; i < Math.min(nLevels, 5); i++) {
      const row = lv.createDiv("ot-tm-level");
      row.createDiv({ cls: "ot-tm-level-n", text: `Level ${i + 1}` });
      const ex = [...(levels[i] || [])].slice(0, 3);
      row.createDiv({ cls: "ot-tm-level-ex", text: ex.length ? ex.join(", ") + (levels[i].size > 3 ? "…" : "") : "no folders yet" });
      const inp = row.createEl("input", { cls: "ot-modal-input", type: "text", placeholder: i === 0 ? "e.g. semester" : i === 1 ? "e.g. course" : "property name" });
      inp.value = d.folderProps[i]?.name || "";
      inp.oninput = () => { d.folderProps[i] = { ...(d.folderProps[i] || {}), name: inp.value.trim() }; };
    }

    // 3 · your own properties
    const s3 = this.section(b, "3 · Your own", "Added to every new note of this type. {{date}} becomes today's date. A property's type is shared by the whole vault, as in Obsidian.");
    ownBox.el = s3.createDiv("ot-tm-props");
    const drawOwn = () => {
      const rows = ownBox.el;
      rows.empty();
      const TYPES = [["text", "Text"], ["multitext", "List"], ["number", "Number"], ["checkbox", "Checkbox"], ["date", "Date"], ["datetime", "Date & time"]];
      d.defaultProps.forEach((r, i) => {
        r.t ||= p.inferPropType(r.k);
        const row = rows.createDiv("ot-tm-prop");
        const k = row.createEl("input", { cls: "ot-modal-input", type: "text", placeholder: "name" });
        k.value = r.k;
        k.oninput = () => { r.k = k.value.trim(); };
        // until you pick a type yourself, it follows what existing notes use for this name (text if none)
        k.onchange = () => { if (!r.manual) { const t = p.inferPropType(r.k); if (t !== r.t) { r.t = t; drawOwn(); } } };
        const sel = row.createEl("select", { cls: "dropdown ot-tm-prop-type" });
        for (const [val, label] of TYPES) sel.createEl("option", { value: val, text: label });
        if (![...sel.options].some((o) => o.value === r.t)) sel.createEl("option", { value: r.t, text: r.t });
        sel.value = r.t;
        sel.onchange = () => { r.t = sel.value; r.manual = true; if (r.t === "checkbox" && !["true", "false"].includes(r.v)) r.v = "false"; drawOwn(); };
        const vwrap = row.createDiv("ot-tm-prop-val");
        if (r.t === "checkbox") {
          const cb = vwrap.createEl("input", { type: "checkbox" });
          cb.checked = r.v === "true";
          cb.onchange = () => { r.v = cb.checked ? "true" : "false"; };
          vwrap.createSpan({ cls: "ot-tm-desc", text: "checked in new notes" });
        } else {
          const ph = { multitext: "item, item…", number: "0", date: "YYYY-MM-DD or {{date}}", datetime: "YYYY-MM-DDTHH:mm or {{date}}" }[r.t] || "value (optional)";
          const v = vwrap.createEl("input", { cls: "ot-modal-input", type: r.t === "number" ? "number" : "text", placeholder: ph });
          v.value = r.v;
          v.oninput = () => { r.v = v.value; };
        }
        const x = row.createDiv("clickable-icon");
        setIcon(x, "x");
        x.setAttr("aria-label", "Remove");
        x.onclick = () => {
          d.defaultProps.splice(i, 1);
          list.querySelectorAll(".ot-tm-common-row").forEach((cr) => { if (cr.querySelector(".ot-tm-common-name").textContent === r.k) cr.querySelector("input").checked = false; });
          drawOwn();
        };
      });
      const add = rows.createDiv("ot-tm-add");
      setIcon(add.createSpan(), "plus");
      add.createSpan({ text: "Add property" });
      add.onclick = () => { d.defaultProps.push({ k: "", v: "", t: "text" }); drawOwn(); [...rows.querySelectorAll(".ot-tm-prop")].pop()?.querySelector("input")?.focus(); };
    };
    drawOwn();

    // 4 · template
    const s4 = this.section(b, "4 · Template", "New notes start as a copy of this note — its text and its properties. Leave empty for a blank note.");
    const tin = s4.createEl("input", { cls: "ot-modal-input", type: "text", placeholder: "No template — pick a note" });
    tin.value = d.template;
    new NoteSuggest(this.app, tin);
    const info = s4.createDiv("ot-tm-desc");
    const upd = () => {
      d.template = tin.value.trim();
      const f = d.template && this.app.vault.getAbstractFileByPath(normalizePath(d.template));
      if (!d.template) info.setText("");
      else if (!f) info.setText("Note not found.");
      else {
        const fm = Object.keys(this.app.metadataCache.getFileCache(f)?.frontmatter || {}).filter((k) => k !== "position");
        info.setText(fm.length ? `Copies its text and these properties: ${fm.join(", ")}. {{title}}, {{date}} and {{time}} are filled in.` : "Copies its text. {{title}}, {{date}} and {{time}} are filled in.");
      }
    };
    tin.oninput = upd;
    upd();

    // 5 · which properties show in a box under the note's title
    const s5 = this.section(b, "5 · Shown under the title", "Pick properties to show in a box under the note's title, rendered as markdown. “Show when filled” hides it while it's empty.");
    const names = [...new Set([...Object.keys(d.propDisplay), ...common.map(([k]) => k), ...d.folderProps.map((x) => x?.name).filter(Boolean), ...d.defaultProps.map((r) => r.k).filter(Boolean)])];
    const pd = s5.createDiv("ot-tm-propdisplay");
    const drawPd = () => {
      pd.empty();
      if (!names.length) pd.createDiv({ cls: "ot-tm-desc", text: "No properties yet — add one below." });
      for (const name of names) {
        const row = pd.createDiv("ot-tm-pd-row");
        row.createSpan({ cls: "ot-tm-pd-name", text: name });
        const sel = row.createEl("select", { cls: "dropdown" });
        for (const [v, t] of [["hide", "Hide"], ["show", "Show"], ["filled", "Show when filled"]]) sel.createEl("option", { value: v, text: t });
        sel.value = d.propDisplay[name] || "hide";
        sel.onchange = () => { if (sel.value === "hide") delete d.propDisplay[name]; else d.propDisplay[name] = sel.value; };
      }
      const add = pd.createDiv("ot-tm-pd-add");
      const inp = add.createEl("input", { cls: "ot-modal-input", type: "text", placeholder: "Another property…" });
      inp.onkeydown = (e) => {
        const v = inp.value.trim();
        if (e.key !== "Enter" || !v || e.isComposing) return;
        e.preventDefault();
        if (!names.includes(v)) names.push(v);
        d.propDisplay[v] = d.propDisplay[v] || "show";
        drawPd();
      };
    };
    drawPd();
  }

  /* where new notes are saved */
  drawWhere(b) {
    const d = this.d;
    const s2 = this.section(b, "Where new notes go");
    const seg = s2.createDiv("ot-tasks-seg");
    const hint = s2.createDiv("ot-tm-desc");
    const drawSeg = () => {
      seg.empty();
      for (const [v, t] of [["here", "The folder you're in"], ["root", "Always the type's folder"]]) {
        const bt = seg.createDiv({ cls: "ot-tasks-seg-btn" + (d.newIn === v ? " is-active" : ""), text: t });
        bt.onclick = () => { d.newIn = v; drawSeg(); };
      }
      hint.setText(d.newIn === "here" ? "Making a note while a subfolder is selected puts it in that subfolder (and fills its folder properties)."
        : `Always in ${d.folders[0] || "the type's folder"}, whichever subfolder is selected.`);
    };
    drawSeg();
  }

  drawPages(b) {
    const p = this.plugin, d = this.d, mode = this.opts.mode;
    const s = this.section(b, "Pages", "A page is a note with a table (or board) of notes, opened when you click the type or folder.");
    const seg = s.createDiv("ot-tasks-seg");
    const hint = s.createDiv("ot-tm-desc");
    const subOk = p.fnSettings().enabled;
    const HINT = {
      none: "No pages. Clicking the type shows its notes in the sidebar list.",
      root: "One page for this type with all its notes.",
      all: subOk ? "The type's page, plus a board page (folder note) in every subfolder — new subfolders too."
        : "The type's page. Subfolder pages need the Folder notes plugin and “Use folder notes” on.",
    };
    const drawSeg = () => {
      seg.empty();
      for (const [v, t] of [["none", "Don't create"], ["root", "This folder"], ["all", "Folder + subfolders"]]) {
        const bt = seg.createDiv({ cls: "ot-tasks-seg-btn" + (d.pages === v ? " is-active" : ""), text: t });
        bt.onclick = () => { d.pages = v; drawSeg(); };
      }
      hint.setText(HINT[d.pages] + (mode === "edit" && d.pages !== this.startPages ? "  Pages that already exist are kept." : ""));
    };
    drawSeg();
    if (p.settings.openBaseOnClick === false) s.createDiv({ cls: "ot-tm-desc ot-settings-warn", text: "Type pages are turned off in Settings → Sidebar, so none are opened for any type." });
    if (mode === "edit") {
      const page = this.app.vault.getAbstractFileByPath(p.typeNotePath(this.opts.key));
      if (page) {
        const s2 = this.section(b, "Page banner");
        new Setting(s2).setName("Banner image").setDesc("The picture at the top of this type's page.")
          .addButton((bt) => bt.setButtonText("Choose…").onClick(() => new BannerPickerModal(p, page).open()));
      }
    }
  }

  async save() {
    const p = this.plugin, d = this.d, mode = this.opts.mode;
    const props = () => d.folderProps.map((x) => x && x.name ? (x.match ? { name: x.name, match: x.match } : x.name) : null);
    const trimProps = (arr) => { while (arr.length && !arr[arr.length - 1]) arr.pop(); return arr.map((x) => x || null); };
    const defaults = () => {
      const rows = d.defaultProps.filter((r) => r.k);
      for (const r of rows) if (r.manual) p.setPropType(r.k, r.t || "text"); // only types you picked yourself change the vault-wide type
      return Object.fromEntries(rows.map((r) => [r.k, p.coerceProp(r.t || "text", r.v)]));
    };
    this.saveBtn.disabled = true;
    try {
      if (mode === "create") {
        if (!d.label || !d.folders.some((x) => x.trim())) return;
        this.saveBtn.setText("Creating…");
        const folders = [...new Set(d.folders.map((x) => x.trim().replace(/\/$/, "")).filter(Boolean))];
        const { key, changed } = await p.registerType({ label: d.label, icon: d.icon, color: d.color, folder: folders[0], assign: false,
          typePage: d.pages !== "none", folderNote: d.pages === "all" ? "subs" : "none" });
        const c = p.conf(key);
        // the other folders: same type, same folder-note choice
        for (const f of folders.slice(1)) {
          await p.ensureFolder(normalizePath(f));
          if (d.pages === "all") await p.ensureFolderNotesUnder(f, d.label, true);
        }
        c.folders = folders.map((f) => normalizePath(f));
        c.folderProps = trimProps(props());
        c.defaultProps = defaults();
        if (d.matchProperty) c.matchProperty = true;
        if (d.template) c.template = d.template;
        if (d.newIn === "root") c.newIn = "root";
        if (!d.onHome) c.hideOnHome = true;
        if (Object.keys(d.propDisplay).length) c.propDisplay = { ...d.propDisplay };
        await p.saveSettings();
        new Notice(`Created type “${d.label}”${changed ? ` and set it on ${changed} notes` : ""}.`);
        this.close();
        this.onDone?.(key);
        p.activateView().then(() => p.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view?.select(key));
        return;
      }
      const key = this.opts.key;
      const fresh = await p.loadData();
      if (fresh) { p.settings = Object.assign({}, DEFAULT_SETTINGS, fresh); p.settings.types ||= {}; }
      const c = p.conf(key);
      c.icon = d.icon; c.color = d.color;
      if (p.iconizePlugin()) {
        const fk2 = p.parseFolderKey(key);
        if (isImageIcon(d.icon)) {
          if (fk2) await p.writeIconize(fk2.path, null);
          else for (const f of d.folders.filter(Boolean)) await p.writeIconize(f, null);
        } else {
          const isDefault = d.icon === "folder" && (!d.color || d.color === p.colorFor(fk2?.type || key));
          if (fk2) { await p.writeIconize(fk2.path, isDefault ? null : d.icon, d.color); delete c.icon; if (isDefault) delete c.color; }
          else for (const f of d.folders.filter(Boolean)) await p.writeIconize(f, d.icon, d.color);
        }
      }
      if (mode === "edit") {
        c.folders = d.folders.map((x) => x.trim().replace(/\/$/, "")).filter(Boolean);
        delete c.folder;
        if (d.label) c.label = d.label; else delete c.label;
        c.folderProps = trimProps(props());
        c.defaultProps = defaults();
        if (d.matchProperty) c.matchProperty = true; else delete c.matchProperty;
        if (d.template) c.template = d.template; else delete c.template;
        if (d.newIn === "root") c.newIn = "root"; else delete c.newIn;
        if (d.pages === "none") c.noPage = true; else delete c.noPage;
        if (d.onHome) delete c.hideOnHome; else c.hideOnHome = true;
        if (Object.keys(d.propDisplay).length) c.propDisplay = { ...d.propDisplay }; else delete c.propDisplay;
        c.folderNotes = d.pages === "all" ? "all" : "none";
      }
      await p.saveSettings();
      const fkSync = p.parseFolderKey(key);
      const syncTarget = fkSync ? p.folderNoteOf(fkSync.path) : this.app.vault.getAbstractFileByPath(p.typeNotePath(key));
      if (syncTarget) await p.syncNoteColorToPP(syncTarget, d.color && d.color !== NO_COLOR ? d.color : null);
      p._linkInfo = new Map();
      p._folderStyles = null;
      p._nearestFolderIcon = null;
      p.bumpDeco();
      p.decorateAll();
      p.app.workspace.updateOptions();
      if (mode === "edit" && d.pages === "all" && this.startPages !== "all") {
        for (const f of c.folders) await p.ensureFolderNotesUnder(f, p.labelFor(key), true);
      }
      this.close();
      this.onDone?.();
    } finally { if (this.saveBtn?.isConnected) { this.saveBtn.disabled = false; } }
  }
  onClose() { this.contentEl.empty(); }
}
class NewTypeModal extends TypeModal {
  constructor(plugin, preset = {}, onDone) { super(plugin, { mode: "create", preset }, onDone); }
}
class TypeConfigModal extends TypeModal {
  constructor(plugin, key, onDone, extra = {}) { super(plugin, { mode: key.includes(":") ? "folder" : "edit", key, ...extra }, onDone); }
}


/* ───────────────────────────── Settings ───────────────────────────── */

class TypefoldSettingTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; this.tab = "general"; }
  display(resetScroll = false) {
    const p = this.plugin, root = this.containerEl;
    const scroller = root.closest(".vertical-tab-content") || root;
    const prevScroll = resetScroll ? 0 : Math.max(root.scrollTop || 0, scroller.scrollTop || 0);
    const restoreScroll = () => {
      if (prevScroll <= 0) return;
      if (root.scrollHeight > root.clientHeight) root.scrollTop = prevScroll;
      if (scroller !== root && scroller.scrollHeight > scroller.clientHeight) scroller.scrollTop = prevScroll;
    };
    root.empty();
    root.addClass("ot-settings");
    const s = p.settings;

    // tabs
    const TABS = [["general", "General", "settings"], ["sidebar", "Sidebar", "panel-left"], ["notes", "Notes", "file-text"],
      ["home", "Home", "house"], ["tasks", "Tasks", "circle-check"], ["types", "Types", "shapes"], ["more", "More", "puzzle"]];
    const nav = root.createDiv("ot-settings-tabs");
    for (const [id, label, icon] of TABS) {
      const b = nav.createDiv({ cls: "ot-settings-tab" + (this.tab === id ? " is-active" : "") });
      setIcon(b.createSpan("ot-settings-tab-icon"), icon);
      b.createSpan({ text: label });
      b.onclick = () => { this.tab = id; this.display(true); };
    }
    const el = root.createDiv("ot-settings-body");
    const heading = (name, desc) => {
      const h = new Setting(el).setName(name).setHeading();
      if (desc) h.setDesc(desc);
      return h;
    };
    const toggle = (name, desc, k, rebuild = true) => new Setting(el).setName(name).setDesc(desc)
      .addToggle((t) => t.setValue(!!s[k]).onChange(async (v) => { s[k] = v; await p.saveSettings(rebuild); }));

    if (this.tab === "general") {
      const g = el.createDiv("ot-settings-guide");
      g.createDiv({ cls: "ot-settings-guide-text", text: "Don't know where to start? Make several object types at once and choose what Typefold shows." });
      const gb = g.createEl("button", { cls: "mod-cta", text: "Start here" });
      gb.onclick = () => new WhatsNewModal(p, "start").open();
      const gb2 = g.createEl("button", { text: "Guide & what's new" });
      gb2.onclick = () => new WhatsNewModal(p, "new").open();

      heading("Basics");
      new Setting(el).setName("Use as default file explorer")
        .setDesc("Hides the core File explorer tab, opens this panel on startup, and sends “Open file explorer” and “Reveal current file in navigation” here.")
        .addToggle((t) => t.setValue(!!s.replaceExplorer).onChange(async (v) => {
          s.replaceExplorer = v; await p.saveSettings(false);
          if (v) p.activateView();
        }));
      new Setting(el).setName("Type property").setDesc("Frontmatter property that can also put a note into a type (besides its folder).")
        .addText((t) => t.setValue(s.property).onChange(async (v) => { s.property = v.trim() || "type"; await p.saveSettings(); }));
      toggle("Search panel in new tabs", "A new empty tab opens a search panel to pick the page to open (⌘T).", "newTabSearch", false);

      heading("Interface");
      toggle("Ribbon buttons", "Home and Typefold buttons in the left ribbon.", "showRibbon", false);
      toggle("Capacities look", "Tinted active tab and accent links.", "themeTweaks", false);
      new Setting(el).setName("Icons").setDesc("Which icons the icon picker opens on. Icon packs come from the Iconize plugin (Font Awesome, Boxicons, …) when it's installed; you can switch in the picker any time.")
        .addDropdown((d) => d.addOptions({ lucide: "Lucide (built in)", packs: "Icon packs (Iconize)", emoji: "Emoji" }).setValue(s.iconPack || "lucide")
          .onChange(async (v) => { s.iconPack = v; await p.saveSettings(false); }));
      const palSet = new Setting(el).setName("Color palette").setDesc("The palette shown first when you pick a colour. A custom colour is always available too.");
      const palSelEl = palSet.controlEl.createEl("select", { cls: "dropdown" });
      let curPalSet = fillPaletteSelect(p, palSelEl, s.palette);
      palSelEl.onchange = async () => {
        if (palSelEl.value === ADD_PRESET_VALUE) {
          palSelEl.value = curPalSet;
          new PalettePresetsModal(p, {
            initialTab: "theme",
            onSelect: async (newId) => { s.palette = newId; await p.saveSettings(false); this.display(); },
            onChange: () => this.display(),
          }).open();
          return;
        }
        curPalSet = palSelEl.value;
        s.palette = curPalSet;
        await p.saveSettings(false);
      };

      const presetSet = new Setting(el).setName("Palette presets")
        .setDesc("Add theme palettes (Catppuccin, Flexoki, Material, Nord…) or create your own reusable palettes.")
        .addButton((b) => b.setButtonText("Add theme preset").onClick(() => {
          new PalettePresetsModal(p, { initialTab: "theme", onChange: () => this.display() }).open();
        }))
        .addButton((b) => b.setButtonText("New custom").setCta().onClick(() => {
          new PalettePresetsModal(p, { initialTab: "custom", startNew: true, onChange: () => this.display() }).open();
        }));
      presetSet.settingEl.addClass("ot-pal-setting-row");

      const addedThemes = (Array.isArray(s.enabledPalettePresets) ? s.enabledPalettePresets : []).filter((id) => THEME_PALETTE_PRESETS[id]);
      const savedCustom = Array.isArray(s.customPalettes) ? s.customPalettes.filter((c) => c?.id && c?.name) : [];
      const presetList = el.createDiv("ot-pal-settings-list");
      if (!addedThemes.length && !savedCustom.length) {
        presetList.createDiv({ cls: "ot-pal-settings-empty", text: "No extra presets added yet. Built-in palettes (Apple, Notion, Pastel, Matcha, Mono) are always available." });
      } else {
        for (const id of addedThemes) {
          const pl = THEME_PALETTE_PRESETS[id];
          const row = presetList.createDiv("ot-pal-settings-item");
          const info = row.createDiv("ot-pal-row-info");
          const titleLine = info.createDiv("ot-pal-row-title");
          titleLine.createSpan({ cls: "ot-pal-name", text: pl.name });
          titleLine.createSpan({ cls: "ot-pal-kind", text: "Theme" });
          const dots = info.createDiv("ot-pal-dots");
          for (const [cname, hex] of pl.colors) {
            const dot = dots.createSpan("ot-pal-dot");
            dot.style.background = hex;
            dot.setAttr("aria-label", `${cname} · ${hex}`);
          }
          const acts = row.createDiv("ot-pal-row-acts");
          const rm = acts.createEl("button", { cls: "ot-pal-icon-btn", attr: { "aria-label": "Remove preset" } });
          setIcon(rm, "x");
          rm.onclick = async () => {
            s.enabledPalettePresets = s.enabledPalettePresets.filter((x) => x !== id);
            if (s.palette === id) s.palette = "apple";
            await p.saveSettings(false);
            this.display();
          };
        }
        for (const cp of savedCustom) {
          const row = presetList.createDiv("ot-pal-settings-item");
          const info = row.createDiv("ot-pal-row-info");
          const titleLine = info.createDiv("ot-pal-row-title");
          titleLine.createSpan({ cls: "ot-pal-name", text: cp.name });
          titleLine.createSpan({ cls: "ot-pal-kind is-custom", text: "Custom" });
          const dots = info.createDiv("ot-pal-dots");
          for (const c of (cp.colors || [])) {
            const [cname, hex] = Array.isArray(c) ? c : [c?.name, c?.hex];
            const dot = dots.createSpan("ot-pal-dot");
            dot.style.background = hex;
            dot.setAttr("aria-label", `${cname || hex} · ${hex}`);
          }
          const acts = row.createDiv("ot-pal-row-acts");
          const ed = acts.createEl("button", { cls: "ot-pal-icon-btn", attr: { "aria-label": "Edit custom palette" } });
          setIcon(ed, "pencil");
          ed.onclick = () => {
            new PalettePresetsModal(p, { initialTab: "custom", editId: cp.id, onChange: () => this.display() }).open();
          };
          const rm = acts.createEl("button", { cls: "ot-pal-icon-btn is-danger", attr: { "aria-label": "Delete custom palette" } });
          setIcon(rm, "trash-2");
          rm.onclick = async () => {
            s.customPalettes = s.customPalettes.filter((x) => x.id !== cp.id);
            if (s.palette === cp.id) s.palette = "apple";
            await p.saveSettings(false);
            this.display();
          };
        }
      }
      toggle("Show what's new after updates", "Open the guide with the changes the first time Obsidian starts after an update.", "showWhatsNew", false);
    }

    if (this.tab === "sidebar") {
      heading("Shortcuts", "The rows at the top of the sidebar.");
      const shown = () => s.smartItems || SMART.map((x) => x.key);
      for (const sm of SMART) {
        const desc = { "smart:home": "Opens Home.", "smart:inbox": "Notes and documents (PDF, Word, canvas…) outside every object type.",
          "smart:calendar": p.calendarMerged() ? "Daily notes and your tasks, in tabs." : "Daily notes, newest first.",
          "smart:tasks": p.calendarMerged() ? "Shown inside Calendar while the two are combined (see below)." : "Your tasks by day, week, month or list." }[sm.key] || "";
        new Setting(el).setName(sm.label).setDesc(desc).addToggle((t) => t.setValue(s.showSmart && shown().includes(sm.key)).onChange(async (v) => {
          const set = new Set(shown());
          v ? set.add(sm.key) : set.delete(sm.key);
          s.smartItems = SMART.map((x) => x.key).filter((k) => set.has(k));
          if (v) s.showSmart = true;
          await p.saveSettings();
        }));
      }
      new Setting(el).setName("Calendar and Tasks as separate rows")
        .setDesc("Off: one Calendar row with a Daily notes tab next to your task views, and daily notes linked on each day. On: Calendar (daily notes) and Tasks are two rows.")
        .addToggle((t) => t.setValue(!!s.splitCalendarTasks).onChange(async (v) => { s.splitCalendarTasks = v; await p.saveSettings(); this.display(); }));
      toggle("Favorites", "Your bookmarked files and folders (core Bookmarks plugin), as a small foldable section.", "showFavorites");
      toggle("Recents", "Files you opened lately, as a small foldable section.", "showRecents");
      new Setting(el).setName("Recents to show").addSlider((sl) => sl.setLimits(3, 20, 1).setValue(s.recentsCount || 7).setDynamicTooltip()
        .onChange(async (v) => { s.recentsCount = v; await p.saveSettings(); }));

      heading("Sections");
      toggle("Files section", "Images, PDFs, videos, audio and tags.", "showFiles");
      toggle("Counts", "Note counts next to each type.", "showCounts");
      toggle("New & Search buttons", "The buttons at the top of the sidebar.", "showNavTop", false);
      new Setting(el).setName("New button location")
        .setDesc("Where the sidebar New button creates a new note. Vault root puts it directly in Inbox.")
        .addDropdown((d) => d.addOptions({
          current: "Current folder (default)",
          root: "Vault root (Inbox)",
          custom: "Specific folder",
        }).setValue(s.newNoteLocation || "current").onChange(async (v) => {
          s.newNoteLocation = v;
          await p.saveSettings(false);
          this.display();
        }));
      if (s.newNoteLocation === "custom") {
        const dlId = "ot-new-note-folders";
        const dl = el.createEl("datalist", { attr: { id: dlId } });
        for (const af of this.app.vault.getAllLoadedFiles()) {
          if (af instanceof TFolder && af.path && af.path !== "/") dl.createEl("option", { value: af.path });
        }
        new Setting(el).setName("New note folder")
          .setDesc("Folder path for new notes created from the sidebar New button (created automatically if it doesn't exist).")
          .addText((t) => {
            t.setPlaceholder("e.g. 00_Inbox").setValue(s.newNoteFolder || "")
              .onChange(async (v) => { s.newNoteFolder = v.trim(); await p.saveSettings(false); });
            t.inputEl.setAttr("list", dlId);
          });
      }
      toggle("Footer", "Vault name, settings, light/dark and command palette at the bottom.", "showNavFooter", false);

      heading("Object types list");
      new Setting(el).setName("Minimum notes per type").setDesc("Hide types with fewer notes than this.")
        .addSlider((sl) => sl.setLimits(1, 10, 1).setValue(s.minCount).setDynamicTooltip()
          .onChange(async (v) => { s.minCount = v; await p.saveSettings(); }));
      new Setting(el).setName("Sort types by")
        .addDropdown((d) => d.addOptions({ manual: "Manual (drag in sidebar)", name: "Name", count: "Note count" }).setValue(s.sortTypes)
          .onChange(async (v) => { s.sortTypes = v; await p.saveSettings(); }));
      new Setting(el).setName("Iconize icons")
        .setDesc("Use & sync: show Iconize's folder/file icons here and write icon changes made here back to Iconize. Ignore: use only this plugin's icons.")
        .addDropdown((d) => d.addOptions({ sync: "Use & sync", ignore: "Ignore" }).setValue(s.iconize || "sync")
          .onChange(async (v) => { s.iconize = v; await p.saveSettings(); }));

      heading("Behaviour");
      toggle("Follow the open note", "When you open a note from anywhere (breadcrumbs, links, search), select its folder here.", "autoReveal", false);
      toggle("Type pages", "Give each type a page — a note with a table of all its notes — and open it when you click the type. Off: Typefold never creates type pages; clicking a type shows its notes in the sidebar list. Each type can also opt out on its own.", "openBaseOnClick", false);
      toggle("One folder open at a time", "Opening a type or folder closes the others, except the folders it sits in. Keeps a long tree short.", "oneFolderOpen", false);
    }

    if (this.tab === "notes") {
      heading("Where to show", "Choose which notes, view modes, and exports show Typefold's banner and under-title section (properties, icon/banner buttons, links).");
      new Setting(el).setName("Show on all notes")
        .setDesc("Also show banners, page icons, and the under-title bar on regular notes outside any object type.")
        .addToggle((t) => t.setValue(!!s.decorateAllNotes).onChange(async (v) => {
          s.decorateAllNotes = v;
          await p.saveSettings(false);
          p.bumpDeco(); p.decorateAll();
        }));
      const modeOpts = { all: "Banner & title section", banner: "Banner only", header: "Title section only", off: "Off" };
      const addModeDrop = (name, desc, key, defVal) => {
        new Setting(el).setName(name).setDesc(desc)
          .addDropdown((d) => d.addOptions(modeOpts).setValue(s[key] || defVal)
            .onChange(async (v) => { s[key] = v; await p.saveSettings(false); p.bumpDeco(); p.decorateAll(); }));
      };
      addModeDrop("Live Preview", "Keep the banner and/or under-title section visible while editing in Live Preview.", "noteDisplayLive", "all");
      addModeDrop("Reading view", "What to show when viewing a note in Reading view.", "noteDisplayReading", "all");
      addModeDrop("Source mode", "What to show in raw Markdown Source mode.", "noteDisplaySource", "off");
      new Setting(el).setName("PDF export")
        .setDesc("Include Typefold's banner, icon, and under-title section (types, properties, tags) when exporting or printing to PDF.")
        .addDropdown((d) => d.addOptions({ all: "Banner & title section", banner: "Banner & icon only", off: "Off" })
          .setValue(s.pdfExportHeader || "all")
          .onChange(async (v) => { s.pdfExportHeader = v; await p.saveSettings(false); }));

      heading("Above the title");
      toggle("Banner", "Show the cover / banner / image property above the title, and generated banners on type pages and folder notes.", "showBanner");
      new Setting(el).setName("Banner width").setDesc("The default for every page. Inside the text: a rounded banner as wide as the text. Full width: a cover across the whole page, with the icon sitting on its edge. Right-click a page's banner to choose for that page alone.")
        .addDropdown((d) => d.addOptions({ inset: "Inside the text", full: "Full width" }).setValue(s.bannerWidth || "inset")
          .onChange(async (v) => { s.bannerWidth = v; await p.saveSettings(false); p.decorateAll(); }));
      {
        const bfRow = new Setting(el)
          .setName("Default banner folder")
          .setDesc("Folder shown first when choosing a banner (including subfolders). Leave empty to show all vault images.");
        let bfInp;
        bfRow.addText((t) => {
          bfInp = t;
          t.setPlaceholder("All vault images").setValue(s.bannerFolder || "").onChange(async (v) => {
            const clean = v.trim();
            s.bannerFolder = clean && clean !== "/" ? normalizePath(clean) : "";
            await p.saveSettings(false);
          });
          new FolderSuggest(this.app, t.inputEl);
        });
        bfRow.addButton((b) => b.setButtonText("Browse").onClick(() => {
          new FolderPickerModal(p, async (picked) => {
            const clean = picked && picked !== "/" ? normalizePath(picked) : "";
            s.bannerFolder = clean;
            bfInp?.setValue(clean);
            await p.saveSettings(false);
          }).open();
        }));
        if (s.bannerFolder) {
          bfRow.addExtraButton((b) => b.setIcon("x").setTooltip("Clear banner folder").onClick(async () => {
            s.bannerFolder = "";
            await p.saveSettings(false);
            this.display();
          }));
        }
      }
      new Setting(el).setName("Note icon in page")
        .setDesc("Where to show a note's icon inside the note itself (sidebar, tabs, and link icons are unaffected). Applies to both Typefold and Iconize icons.")
        .addDropdown((d) => d.addOptions({
          above: "Above title",
          inline: "Next to title",
          none: "Hidden (don't show inside note)",
        }).setValue(p.pageIconPos()).onChange(async (v) => {
          s.pageIconPosition = v;
          s.showPageIcons = v !== "none";
          await p.saveSettings(false);
          p.applyBodyClasses();
          p.bumpDeco();
          p.decorateAll();
        }));
      toggle("Breadcrumb", "The folders a note sits in. Click a folder to show it in the sidebar; ⌘-click opens its folder note.", "showBreadcrumb");
      new Setting(el).setName("Breadcrumb place").setDesc("Header bar: in place of Obsidian's path at the top of the note, shown when you point at the bar. Above the title: inside the note.")
        .addDropdown((d) => d.addOptions({ header: "Header bar", title: "Above the title" }).setValue(s.breadcrumbPlace || "header")
          .onChange(async (v) => { s.breadcrumbPlace = v; await p.saveSettings(false); p.decorateAll(); }));
      new Setting(el).setName("Aliases in tabs").setDesc("Show a note's first alias, faintly, after its name in the tab — handy for notes named v1, v2… “Notes I pick”: turn it on per note from the note's ⋯ menu (which can also hide it for one note when this is “All notes”).")
        .addDropdown((d) => d.addOptions({ all: "All notes", picked: "Notes I pick", off: "Off" }).setValue(p.tabAliasMode())
          .onChange(async (v) => { s.tabAliasMode = v; await p.saveSettings(false); p.updateTabAliases(); }));
      toggle("Chips under the title", "Type, folder and property chips, plus the icon and banner buttons.", "showNoteChips", false);
      toggle("Tags under the title", "Off by default. A note's tags as pills under the chips; click one to search it.", "showNoteTags");
      toggle("Hide Iconize title icons on type pages", "Iconize rules can put a big icon above a type page's title (e.g. a “Note” rule matching “Daily Notes”). The type's icon is already in its chip.", "hideIconizeOnTypePages", false);

      heading("In the note");
      new Setting(el).setName("Properties view").setDesc("Typefold: the “N properties” chip under the title opens an editable box with every property (Obsidian's own properties stay hidden in object notes). Obsidian: the chip shows Obsidian's built-in properties instead.")
        .addDropdown((d) => d.addOptions({ typefold: "Typefold", obsidian: "Obsidian built-in" }).setValue(s.propertiesView || "typefold")
          .onChange(async (v) => { s.propertiesView = v; await p.saveSettings(false); p.decorateAll(); }));
      new Setting(el).setName("Hide properties by default").setDesc("Use the properties chip or the status bar to show them.")
        .addToggle((t) => t.setValue(s.hideProperties).onChange(async (v) => {
          s.hideProperties = v; p.propsVisible = !v; await p.saveSettings(false);
        }));
      toggle("Type icons before links", "Prefix internal links with the linked note's type icon.", "linkIcons");
      toggle("Related", "At the bottom of a note: notes that link to it and notes it links to, grouped by type, as cards.", "showRelated");
      toggle("View tabs for Bases", "Show a base's views as tabs next to the result count, for .base files and bases embedded in notes.", "viewTabs");

      heading("Note style (cssclasses)");
      new Setting(el).setName("Note style picker")
        .setDesc("Show a Width & Font picker in the note bar and ⋯ menu, and hide cssclasses from the properties box.")
        .addToggle((t) => t.setValue(s.enableNoteStyle !== false).onChange(async (v) => {
          s.enableNoteStyle = v;
          await p.saveSettings(false);
          p.bumpDeco(); p.decorateAll();
          this.display();
        }));
      if (s.enableNoteStyle !== false) {
        const bindStyleOptDrag = (listEl, cur, commit, refresh) => {
          let dragIdx = -1;
          const clearMarks = () => listEl.querySelectorAll(".ot-style-opt-row").forEach((r) => r.removeClass("ot-drop-before", "ot-drop-after"));
          return (row, idx) => {
            const grip = row.createSpan("ot-style-opt-grip");
            setIcon(grip, "grip-vertical");
            grip.setAttr("aria-label", "Drag to reorder");
            let fromGrip = false;
            grip.onmousedown = () => { fromGrip = true; row.draggable = true; };
            const resetDrag = () => { fromGrip = false; row.draggable = false; };
            grip.onmouseup = resetDrag;
            row.ondragstart = (e) => {
              if (!fromGrip && e.target.closest("input, textarea, button")) { e.preventDefault(); return; }
              dragIdx = idx;
              e.dataTransfer.effectAllowed = "move";
              try { e.dataTransfer.setData("text/ot-style-opt", String(idx)); } catch (err) {}
              row.addClass("is-dragging");
            };
            row.ondragend = () => {
              dragIdx = -1;
              resetDrag();
              row.removeClass("is-dragging");
              clearMarks();
            };
            row.ondragover = (e) => {
              if (dragIdx < 0 || dragIdx === idx) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              clearMarks();
              const rect = row.getBoundingClientRect();
              const after = e.clientY > rect.top + rect.height / 2;
              row.addClass(after ? "ot-drop-after" : "ot-drop-before");
            };
            row.ondragleave = (e) => {
              if (!row.contains(e.relatedTarget)) row.removeClass("ot-drop-before", "ot-drop-after");
            };
            row.ondrop = async (e) => {
              const after = row.hasClass("ot-drop-after");
              const from = dragIdx;
              dragIdx = -1;
              clearMarks();
              if (from < 0 || from === idx) return;
              e.preventDefault();
              const [moved] = cur.splice(from, 1);
              let to = idx > from ? idx - 1 : idx;
              if (after) to++;
              cur.splice(to, 0, moved);
              await commit();
              refresh();
            };
          };
        };
        // note widths: a name and a CSS length (px, em, rem, %…); Typefold injects the CSS automatically
        {
          const defaults = DEFAULT_SETTINGS.noteWidthOptions;
          const cur = p.noteWidthOpts().map((o) => ({ label: o.label || "", cls: o.cls || "", width: o.width || "" }));
          const commit = async () => {
            s.noteWidthOptions = cur.filter((o) => o.label.trim()).map((o) => ({
              label: o.label.trim(),
              cls: o.cls && !o.cls.startsWith("tf-width-") ? o.cls : "",
              width: o.width.trim(),
            }));
            await p.saveSettings(false);
            p.applyNoteWidths();
            p.bumpDeco(); p.decorateAll();
          };
          new Setting(el).setName("Note width options").setDesc("The widths you can pick for a note (px, em, rem, %, ch — no CSS snippet needed). Leave empty for your default width.")
            .addButton((b) => b.setButtonText("Reset").onClick(async () => {
              s.noteWidthOptions = defaults.map((o) => ({ ...o }));
              await p.saveSettings(false);
              p.applyNoteWidths();
              p.bumpDeco(); p.decorateAll();
              this.display();
            }))
            .addButton((b) => b.setButtonText("Add").setCta().onClick(async () => {
              cur.push({ label: "Custom", cls: "", width: "900px" });
              s.noteWidthOptions = cur;
              await p.saveSettings(false);
              p.applyNoteWidths();
              this.display();
            }));
          const list = el.createDiv("ot-style-opt-list");
          const attachDrag = bindStyleOptDrag(list, cur, commit, () => this.display());
          cur.forEach((opt, idx) => {
            const row = list.createDiv("ot-style-opt-row");
            attachDrag(row, idx);
            const lInp = row.createEl("input", { type: "text", value: opt.label, attr: { placeholder: "Label (e.g. Wide)" } });
            const wInp = row.createEl("input", { type: "text", value: opt.width, attr: { placeholder: "Default (e.g. 700px, 50em, 100%)", spellcheck: "false" } });
            lInp.onchange = () => { opt.label = lInp.value.trim(); commit(); };
            wInp.onchange = () => {
              const norm = TypefoldPlugin.normalizeCssWidth(wInp.value);
              opt.width = norm || wInp.value.trim();
              if (norm) wInp.value = norm;
              if (!opt.width) opt.cls = "";
              commit();
            };
            const rm = row.createDiv("clickable-icon");
            setIcon(rm, "x");
            rm.setAttr("aria-label", "Remove option");
            rm.onclick = async () => {
              cur.splice(idx, 1);
              s.noteWidthOptions = cur.length ? cur : defaults.map((o) => ({ ...o }));
              await p.saveSettings(false);
              p.applyNoteWidths();
              p.bumpDeco(); p.decorateAll();
              this.display();
            };
          });
        }
        // fonts: a name and a font you pick; plus expandable per-element fonts (Quote, Headings, Title, etc.)
        {
          const defaults = DEFAULT_SETTINGS.noteFontOptions;
          const cur = (Array.isArray(s.noteFontOptions) && s.noteFontOptions.length ? s.noteFontOptions : defaults).map((o) => ({
            label: o.label || "",
            cls: o.cls || "",
            font: o.font || "",
            elements: o.elements && typeof o.elements === "object" ? { ...o.elements } : {},
          }));
          s.elementFonts = s.elementFonts && typeof s.elementFonts === "object" ? { ...s.elementFonts } : {};
          this._openFontEls ||= new Set();
          const cleanElements = (m) => {
            const out = {};
            for (const [k, v] of Object.entries(m || {})) {
              const t = String(v || "").trim();
              if (t) out[k] = t;
            }
            return out;
          };
          const countElements = (m) => Object.values(m || {}).filter((v) => String(v || "").trim()).length;
          const commit = async () => {
            s.noteFontOptions = cur.filter((o) => o.label.trim()).map((o) => {
              const els = cleanElements(o.elements);
              const next = { label: o.label, cls: o.cls, font: o.font };
              if (Object.keys(els).length) next.elements = els;
              return next;
            });
            s.elementFonts = cleanElements(s.elementFonts);
            await p.saveSettings(false);
            p.bumpDeco(); p.decorateAll();
          };
          const renderElementEditor = (parent, elMap, onCommit) => {
            const box = parent.createDiv("ot-font-el-panel");
            const namedOpts = cur.filter((x) => x.label.trim() && x.font.trim());
            for (const t of TypefoldPlugin.elementFontTargets()) {
              const erow = box.createDiv("ot-font-el-row");
              const lbl = erow.createDiv("ot-font-el-label");
              lbl.createSpan({ text: t.label });
              lbl.createSpan({ cls: "ot-font-el-desc", text: t.desc });
              const rawVal = String(elMap[t.key] || "").trim();
              const isPresetRef = rawVal.startsWith("@") && namedOpts.some((x) => "@" + x.label.trim() === rawVal);
              const isCustom = !!rawVal && !isPresetRef;
              const sel = erow.createEl("select", { cls: "dropdown ot-font-el-select" });
              sel.createEl("option", { value: "", text: "Default (inherit)" });
              for (const no of namedOpts) {
                sel.createEl("option", { value: "@" + no.label.trim(), text: `${no.label.trim()} (${no.font.trim()})` });
              }
              sel.createEl("option", { value: "__custom__", text: "Custom font…" });
              sel.value = isPresetRef ? rawVal : (isCustom ? "__custom__" : "");
              const cInp = erow.createEl("input", {
                type: "text",
                value: isCustom ? rawVal : "",
                cls: "ot-font-input ot-font-el-custom",
                attr: { placeholder: "Font family (e.g. Georgia)", spellcheck: "false" },
              });
              cInp.toggle(isCustom);
              const paintPreview = () => {
                const eff = p.resolveElementFont(elMap[t.key] || "");
                const stack = eff ? TypefoldPlugin.fontStack(eff) : "";
                lbl.style.fontFamily = stack;
                cInp.style.fontFamily = stack;
              };
              paintPreview();
              sel.onchange = () => {
                if (sel.value === "__custom__") {
                  cInp.toggle(true);
                  cInp.focus();
                } else {
                  cInp.toggle(false);
                  cInp.value = "";
                  if (sel.value) elMap[t.key] = sel.value;
                  else delete elMap[t.key];
                  paintPreview();
                  onCommit();
                }
              };
              const setCustom = (v) => {
                const tv = String(v || "").trim();
                if (tv) elMap[t.key] = tv;
                else delete elMap[t.key];
                paintPreview();
                onCommit();
              };
              cInp.onchange = () => setCustom(cInp.value);
              new FontSuggest(this.app, cInp, p, setCustom);
            }
          };

          new Setting(el).setName("Font options").setDesc("Pick note fonts and optionally set different fonts per element (Quote, Headings, Title, etc.) inside Default or any font option.")
            .addButton((b) => b.setButtonText("Reset").onClick(async () => {
              s.noteFontOptions = defaults.map((o) => ({ ...o }));
              s.elementFonts = {};
              await p.saveSettings(false);
              p.bumpDeco(); p.decorateAll();
              this.display();
            }))
            .addButton((b) => b.setButtonText("Add").setCta().onClick(async () => {
              cur.push({ label: "New font", cls: "", font: "", elements: {} });
              s.noteFontOptions = cur;
              await p.saveSettings(false);
              this.display();
            }));

          const bindElementsToggle = (wrap, btn, key, elMap) => {
            let panelHost = null;
            const syncBtn = () => {
              const n = countElements(elMap);
              const isOpen = this._openFontEls.has(key);
              btn.setText(n ? `Elements (${n})` : "Elements");
              btn.toggleClass("has-els", n > 0);
              btn.toggleClass("is-open", isOpen);
            };
            const mountPanel = () => {
              if (panelHost) { panelHost.remove(); panelHost = null; }
              if (!this._openFontEls.has(key)) return;
              panelHost = wrap.createDiv("ot-font-el-host");
              renderElementEditor(panelHost, elMap, () => { syncBtn(); commit(); });
            };
            btn.onclick = (e) => {
              e.preventDefault();
              if (this._openFontEls.has(key)) this._openFontEls.delete(key);
              else this._openFontEls.add(key);
              syncBtn();
              mountPanel();
            };
            syncBtn();
            mountPanel();
          };

          const fontCard = el.createDiv("ot-settings-card ot-font-card");

          // Default (All notes) element fonts row
          const defWrap = fontCard.createDiv("ot-font-opt-wrap ot-font-default-wrap");
          const defRow = defWrap.createDiv("ot-style-opt-row ot-font-default-row");
          const defInfo = defRow.createDiv("ot-font-default-info");
          defInfo.createSpan({ cls: "ot-font-default-name", text: "Default" });
          defInfo.createSpan({ cls: "ot-font-default-sub", text: "All notes (theme body font)" });
          const defToggle = defRow.createEl("button", {
            cls: "ot-font-el-btn",
            attr: { type: "button", "aria-label": "Set per-element fonts for all notes" },
          });
          bindElementsToggle(defWrap, defToggle, "__default__", s.elementFonts);

          const list = fontCard.createDiv("ot-style-opt-list ot-font-opt-list");
          const attachDrag = bindStyleOptDrag(list, cur, commit, () => this.display());
          cur.forEach((opt, idx) => {
            const wrap = list.createDiv("ot-font-opt-wrap");
            const row = wrap.createDiv("ot-style-opt-row");
            attachDrag(row, idx);
            const lInp = row.createEl("input", { type: "text", value: opt.label, cls: "ot-font-name-input", attr: { placeholder: "Name (e.g. Serif)" } });
            const fInp = row.createEl("input", { type: "text", value: opt.font, cls: "ot-font-input", attr: { placeholder: "Default font", spellcheck: "false" } });
            const paint = () => { fInp.style.fontFamily = opt.font ? TypefoldPlugin.fontStack(opt.font) : ""; lInp.style.fontFamily = fInp.style.fontFamily; };
            paint();
            lInp.onchange = () => { opt.label = lInp.value.trim(); commit(); };
            const setFont = (v) => { opt.font = v.trim(); paint(); commit(); };
            fInp.onchange = () => setFont(fInp.value);
            new FontSuggest(this.app, fInp, p, setFont);
            const elKey = "opt:" + idx;
            const elBtn = row.createEl("button", {
              cls: "ot-font-el-btn",
              attr: { type: "button", "aria-label": "Set per-element fonts inside this preset" },
            });
            const rm = row.createDiv("clickable-icon ot-opt-rm");
            setIcon(rm, "x");
            rm.setAttr("aria-label", "Remove option");
            rm.onclick = async () => {
              cur.splice(idx, 1);
              s.noteFontOptions = cur.length ? cur : defaults.map((o) => ({ ...o }));
              await p.saveSettings(false);
              p.bumpDeco(); p.decorateAll();
              this.display();
            };
            bindElementsToggle(wrap, elBtn, elKey, opt.elements);
          });
        }
      }

      heading("Folder notes");
      new Setting(el).setName("Use folder notes")
        .setDesc(p.pluginOn("folder-notes")
          ? "Clicking a folder opens its folder note, and folder notes get a header and a board. Off: Typefold ignores folder notes completely."
          : "Needs the Folder notes plugin (see More → Companion plugins). Off: Typefold ignores folder notes completely.")
        .addToggle((t) => t.setValue(s.useFolderNotes !== false).onChange(async (v) => { s.useFolderNotes = v; await p.saveSettings(); this.display(); }));
      if (s.useFolderNotes !== false)
        toggle("Create folder notes for new folders", "When you add a folder inside a type set to “Folder + subfolders”, give it a folder note with a board. Types set to “Don't create” or “This folder” never get new ones. Off: never.", "autoFolderNotes", false);
      heading("Files Typefold creates");
      new Setting(el).setName("Folder for type pages").setDesc("Where type pages and the shared Folder.base are created.")
        .addText((t) => t.setValue(s.basesFolder).setPlaceholder("Typefold")
          .onChange(async (v) => { s.basesFolder = v.trim() || "Typefold"; await p.saveSettings(false); }));
      new Setting(el).setName("Default folder for new objects")
        .addText((t) => t.setValue(s.defaultFolder).setPlaceholder("vault root")
          .onChange(async (v) => { s.defaultFolder = v.trim(); await p.saveSettings(false); }));
    }

    if (this.tab === "home") {
      heading("Home page");
      let noteRow;
      new Setting(el).setName("Home opens").setDesc("Typefold's dashboard, or any note you choose (put ```typefold-home``` in a note to embed the dashboard there).")
        .addDropdown((d) => d.addOptions({ typefold: "Typefold Home", note: "A note I choose" }).setValue(s.homeMode || "typefold")
          .onChange(async (v) => { s.homeMode = v; noteRow.settingEl.toggle(v === "note"); await p.saveSettings(false); }));
      noteRow = new Setting(el).setName("Home note").setDesc("The note opened by Home, the Home ribbon button and on startup.")
        .addText((t) => {
          t.setValue(s.homeNote || "").setPlaceholder("Home.md").onChange(async (v) => { s.homeNote = v.trim(); await p.saveSettings(false); });
          new NoteSuggest(this.app, t.inputEl);
        });
      noteRow.settingEl.toggle((s.homeMode || "typefold") === "note");
      new Setting(el).setName("Banner").setDesc(s.homeBanner ? `Now: ${s.homeBanner}. Right-click the banner on Home to fill, fit or reposition it.` : "An image across the top of Home — from your vault or a link.")
        .addButton((b) => b.setButtonText(s.homeBanner ? "Change" : "Choose").onClick(() => new TaskBgModal(p, async (v) => { await p.setHomeLook({ homeBanner: v }); this.display(); }).open()))
        .addExtraButton((b) => { b.setIcon("x").setTooltip("Remove banner").onClick(async () => { await p.setHomeLook({ homeBanner: "" }); this.display(); }); b.extraSettingsEl.toggle(!!s.homeBanner); });
      new Setting(el).setName("Dim banner in dark mode").setDesc("Slightly dims the Home banner in dark mode when it doesn't have a dark/ twin image.")
        .addToggle((tg) => tg.setValue(s.homeBannerDim !== false).onChange(async (v) => { s.homeBannerDim = v; await p.saveSettings(false); }));
      new Setting(el).setName("Font").setDesc("The font for Home. Leave empty for your default font.")
        .addText((t) => {
          t.setValue(s.homeFont || "").setPlaceholder("Default font");
          if (s.homeFont) t.inputEl.style.fontFamily = TypefoldPlugin.fontStack(s.homeFont);
          const setF = (v) => { t.inputEl.style.fontFamily = v ? TypefoldPlugin.fontStack(v) : ""; p.setHomeLook({ homeFont: v.trim() }); };
          t.inputEl.onchange = () => setF(t.getValue());
          new FontSuggest(this.app, t.inputEl, p, setF);
        });
      toggle("Open Home on startup", "Show Home every time Obsidian starts.", "openHomeOnStartup", false);
      toggle("Close Home when you leave it", "Switching to another tab closes the Home tab. Open it again from the sidebar or the ribbon.", "closeHomeOnLeave", false);

      heading("Dashboard sections");
      toggle("Greeting", "The greeting and date at the top.", "homeGreeting", false);
      toggle("Object types", "A card for each type with its latest notes.", "homeTypes", false);
      toggle("Pinned", "Notes you pinned.", "homePinned", false);
      toggle("Recently edited", "Your latest notes.", "homeRecent", false);
      heading("Object types on Home", "Pick which types get a card on Home. Hidden types stay in the sidebar.");
      for (const t of p.visibleTypes()) {
        const row = new Setting(el).setName(t.label);
        row.nameEl.prepend(paintIcon(createSpan("ot-setting-icon"), p.iconFor(t.key), p.colorFor(t.key)));
        row.addToggle((tg) => tg.setValue(!s.types[t.key]?.hideOnHome).onChange(async (v) => {
          if (v) delete p.conf(t.key).hideOnHome; else p.conf(t.key).hideOnHome = true;
          await p.saveSettings(false); p.refreshViews();
        }));
      }
      heading("Greeting");
      new Setting(el).setName("Your name").setDesc("Used in the greeting.")
        .addText((t) => t.setValue(s.userName || "").onChange(async (v) => { s.userName = v.trim(); await p.saveSettings(false); }));

      heading("Weather");
      toggle("Weather on Home", "Uses open-meteo.com with the location below (no account needed). This is Typefold's only network request.", "showWeather", false);
      new Setting(el).setName("Location").setDesc("Place name, latitude, longitude")
        .addText((t) => t.setValue(s.weatherPlace || "").setPlaceholder("Seoul").onChange(async (v) => { s.weatherPlace = v.trim(); await p.saveSettings(false); }))
        .addText((t) => t.setValue(String(s.weatherLat ?? "")).onChange(async (v) => { s.weatherLat = parseFloat(v) || 0; p._wx = null; await p.saveSettings(false); }))
        .addText((t) => t.setValue(String(s.weatherLon ?? "")).onChange(async (v) => { s.weatherLon = parseFloat(v) || 0; p._wx = null; await p.saveSettings(false); }));
    }

    if (this.tab === "tasks") {
      heading("Source");
      const tnOk = !!p.taskNotes(), tpOk = !!p.tasksPlugin();
      new Setting(el).setName("Task source")
        .setDesc("Where Calendar and Tasks read tasks from. TaskNotes: one note per task. Tasks plugin: checkbox tasks the Tasks plugin tracks (its global filter, done dates and recurrence). Checkboxes: every `- [ ]` in your notes.")
        .addDropdown((d) => d.addOptions({
          tasknotes: "TaskNotes" + (tnOk ? "" : " (not installed)"),
          tasks: "Tasks plugin" + (tpOk ? "" : " (not installed)"),
          checkbox: "Checkboxes (- [ ])",
        }).setValue(s.taskSource || "checkbox").onChange(async (v) => { s.taskSource = v; await p.saveSettings(false); p.refreshTasks(); this.display(); }));
      const srcNote = s.taskSource === "tasknotes" && !tnOk ? "TaskNotes isn't installed or enabled, so no tasks will show. Install it from Community plugins, or pick another source."
        : s.taskSource === "tasks" && !tpOk ? "The Tasks plugin isn't installed or enabled. Until it is, Typefold reads checkboxes itself (📅 due and ⏳ scheduled dates included)."
        : "";
      if (srcNote) el.createEl("p", { cls: "setting-item-description ot-settings-warn", text: srcNote });
      heading("Showing tasks");
      toggle("Show completed tasks in the full view", "The full Tasks view lists completed tasks under “Completed”.", "taskShowDone", false);
      new Setting(el).setName("Sidebar views").setDesc(`${(s.taskPanelViews || DEFAULT_TASK_VIEWS).length} views. Right-click a view tab in the sidebar to rename it, change its icon, layout or filters.`)
        .addButton((b) => b.setButtonText("Reset to default views").onClick(async () => {
          s.taskPanelViews = null; s.taskPanelView = "today"; await p.saveSettings(); this.display();
        }));
      new Setting(el).setName("Open Tasks").setDesc("The full view with Month, Week, Day and List.")
        .addButton((b) => b.setButtonText("Open").onClick(() => p.openTasks()));
    }

    if (this.tab === "types") {
      heading("Object types", "Every folder you registered as a type. The switch shows or hides it in the sidebar.");
      const all = [...p.index.entries()].sort((a, b) => a[1].label.localeCompare(b[1].label));
      if (!all.length) el.createEl("p", { cls: "setting-item-description", text: "No types yet. Use “New” in the sidebar or the command “Create new object type…”." });
      for (const [key, entry] of all) {
        const c = s.types[key] || {};
        const row = new Setting(el).setName(`${p.labelFor(key)}`).setDesc(`${entry.files.length} notes · ${p.typeFolders(key).join(", ") || "no folder"}`);
        row.nameEl.prepend(paintIcon(createSpan("ot-setting-icon"), p.iconFor(key), p.colorFor(key)));
        row.addExtraButton((b) => b.setIcon("palette").setTooltip("Icon & color").onClick(() =>
          new TypeConfigModal(p, key, () => this.display()).open()));
        row.addExtraButton((b) => b.setIcon("trash-2").setTooltip("Delete type…").onClick(() => {
          const m = new DeleteTypeModal(p, key);
          const close = m.onClose.bind(m);
          m.onClose = () => { close(); this.display(); };
          m.open();
        }));
        row.addToggle((t) => t.setTooltip("Show in sidebar").setValue(!c.hidden).onChange(async (v) => {
          p.conf(key).hidden = !v; await p.saveSettings();
        }));
      }
    }

    if (this.tab === "more") {
      heading("Companion plugins", "Typefold works on its own. These add to it — install any you like.");
      for (const comp of COMPANIONS) {
        const installed = !!this.app.plugins?.manifests?.[comp.id];
        const enabled = p.pluginOn(comp.id); // installed and switched on (not just listed in community-plugins.json)
        const row = new Setting(el).setName(comp.name + (comp.mine ? " ✦" : "")).setDesc(comp.why);
        if (enabled) row.addButton((b) => b.setButtonText("Enabled").setDisabled(true));
        else if (installed) row.addButton((b) => b.setButtonText("Enable").setCta().onClick(async () => { await this.app.plugins.enablePluginAndSave(comp.id); this.display(); }));
        else row.addButton((b) => b.setButtonText("Install").onClick(() => window.open(`obsidian://show-plugin?id=${comp.id}`)));
      }
      heading("About");
      new Setting(el).setName(`Typefold ${p.manifest.version}`).setDesc("The guide and the list of changes in this version.")
        .addButton((b) => b.setButtonText("What's new").onClick(() => new WhatsNewModal(p, "new").open()))
        .addButton((b) => b.setButtonText("Guide").onClick(() => new WhatsNewModal(p, "guide").open()));
      heading("Developer");
      toggle("Reload when plugin files change", "For editing this plugin: reload it automatically when main.js or styles.css change.", "devAutoReload", false);
    }
    restoreScroll();
    requestAnimationFrame(restoreScroll);
  }
}

/* track this plugin's open dialogs so they can be closed properly on unload */
for (const C of [QuickOpenModal, IconColorModal, NoteIconModal, TypeConfigModal, NewTypeModal, DeleteTypeModal, TypePickerModal, BannerPickerModal, TaskViewModal, ConfirmModal, WhatsNewModal, TextPromptModal]) {
  const open = C.prototype.open, close = C.prototype.close;
  C.prototype.open = function (...a) { OPEN_MODALS.add(this); return open.apply(this, a); };
  C.prototype.close = function (...a) { OPEN_MODALS.delete(this); return close.apply(this, a); };
}

module.exports = TypefoldPlugin;

/* nosourcemap */
/* nosourcemap */