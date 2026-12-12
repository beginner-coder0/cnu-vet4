(() => {
  "use strict";

  const NOTICE_CATEGORIES = ["전체", "필독", "국가고시", "임상실습", "학사/졸업", "행사/모임"];
  const EVENT_CATEGORIES = ["전체", "시험/과제", "행사/모임"];
  const GROUP_EVENT_CATEGORIES = ["전체", "임상실습", "진료지원", "현장실습"];
  const GROUP_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8];
  const WEEKDAYS_KO = ["일", "월", "화", "수", "목", "금", "토"];

  const MAX_IMAGES = 6;
  const MAX_FILES = 10;
  const MAX_FILE_BYTES = 20 * 1024 * 1024; // 20 MB
  const GH_STORAGE_KEY = "cnu_vet4_gh_admin_v1";
  const MY_GROUP_STORAGE_KEY = "cnu_vet4_my_group_v1";

  const ALLOWED_FILE_EXTS = new Set([
    "pdf",
    "hwp",
    "hwpx",
    "doc",
    "docx",
    "xls",
    "xlsx",
    "ppt",
    "pptx",
    "txt",
    "csv",
    "rtf",
    "md",
    "zip",
    "pages",
    "numbers",
    "key",
    "jpg",
    "jpeg",
    "png",
    "gif",
    "webp",
  ]);

  const MIME_TO_IMAGE_EXT = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/gif": "gif",
    "image/webp": "webp",
  };

  const state = {
    mode: "local", // "local" (Python server) | "github" (GitHub Pages static + GitHub API)
    ghConfig: null, // { owner, repo, branch, token }
    ghSiteDataSha: "",
    localPreviewUrls: new Map(),
    settings: {},
    notices: [],
    events: [],
    groupEvents: [],
    isAdmin: false,
    todayStr: "",
    noticeCategory: "전체",
    noticeQuery: "",
    eventCategory: "전체",
    calYear: 2026,
    calMonth: 11, // 0-indexed (11 = Dec)
    selectedDate: "",
    selectedGroup: 1,
    showCommonInGroup: false,
    groupEventCategory: "전체",
    groupCalYear: 2026,
    groupCalMonth: 11,
    groupSelectedDate: "",
    activeNotice: null,
    noticeDraftImages: [],
    noticeDraftFiles: [],
    eventDraftImages: [],
    eventDraftFiles: [],
    groupEventDraftImages: [],
    groupEventDraftFiles: [],
    lightboxImages: [],
    lightboxIndex: 0,
  };

  // ==================== HELPERS ====================

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function randomHex(bytes = 16) {
    const arr = new Uint8Array(bytes);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(arr);
    } else {
      for (let i = 0; i < bytes; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function nowKstDate() {
    const now = new Date();
    const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
    return new Date(utcMs + 9 * 3600000);
  }

  function nowKstIso() {
    const d = nowKstDate();
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function todayKstYmd() {
    return nowKstIso().slice(0, 10);
  }

  function parseYmd(ymd) {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
    const [y, m, d] = ymd.split("-").map(Number);
    return new Date(y, m - 1, d);
  }

  function formatYmd(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function formatKoreanDate(ymd) {
    const d = parseYmd(ymd);
    if (!d) return ymd || "";
    const w = WEEKDAYS_KO[d.getDay()];
    return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${w})`;
  }

  function formatDotDate(ymd) {
    const d = parseYmd(ymd);
    if (!d) return ymd || "";
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}.${m}.${day} (${WEEKDAYS_KO[d.getDay()]})`;
  }

  function formatDateRange(startYmd, endYmd) {
    if (!endYmd || startYmd === endYmd) {
      return formatDotDate(startYmd);
    }
    return `${formatDotDate(startYmd)} ~ ${formatDotDate(endYmd)}`;
  }

  function formatFileSize(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return "";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function getFileExt(name, fallbackExt = "") {
    if (fallbackExt) return String(fallbackExt).toLowerCase().replace(/[^a-z0-9]/g, "");
    const parts = String(name || "").split(".");
    if (parts.length > 1) return parts.pop().toLowerCase().replace(/[^a-z0-9]/g, "");
    return "file";
  }

  function normalizeUploadRelPath(url) {
    const raw = String(url || "").trim();
    if (!raw) return "";
    if (/^(https?:|data:|blob:)/i.test(raw)) return raw;
    return raw.replace(/^\.?\//, "");
  }

  function resolveAssetUrl(url) {
    const norm = normalizeUploadRelPath(url);
    if (!norm) return "";
    if (state.localPreviewUrls.has(norm)) {
      return state.localPreviewUrls.get(norm);
    }
    if (/^(https?:|data:|blob:)/i.test(norm)) {
      return norm;
    }
    return `./${norm}`;
  }

  function resolveDownloadUrl(fileObj) {
    const norm = normalizeUploadRelPath(fileObj?.url);
    if (!norm) return "#";
    if (state.localPreviewUrls.has(norm)) {
      return state.localPreviewUrls.get(norm);
    }
    if (/^(https?:|data:|blob:)/i.test(norm)) {
      return norm;
    }
    if (state.mode === "local") {
      const name = fileObj?.name ? `?download=${encodeURIComponent(fileObj.name)}` : "";
      return `./${norm}${name}`;
    }
    return `./${norm}`;
  }

  function diffDays(fromYmd, toYmd) {
    const a = parseYmd(fromYmd);
    const b = parseYmd(toYmd);
    if (!a || !b) return 0;
    const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
    const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
    return Math.round((utcB - utcA) / 86400000);
  }

  function computeDdayBadge(startYmd, endYmd) {
    const today = state.todayStr;
    if (today >= startYmd && today <= (endYmd || startYmd)) {
      if (startYmd === (endYmd || startYmd)) {
        return { text: "D-Day", cls: "today" };
      }
      return { text: "진행중", cls: "ongoing" };
    }
    const diff = diffDays(today, startYmd);
    if (diff > 0) return { text: `D-${diff}`, cls: "" };
    return { text: `D+${Math.abs(diff)}`, cls: "" };
  }

  function formatCreatedAt(ts) {
    if (!ts) return "";
    return ts.slice(0, 16).replace(/-/g, ".");
  }

  function showToast(message, type = "success") {
    const container = $("toastContainer");
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transform = "translateY(8px)";
      el.style.transition = "all 0.2s ease";
      setTimeout(() => el.remove(), 220);
    }, 3200);
  }

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    return uint8ArrayToBase64(bytes);
  }

  function base64ToUtf8(b64) {
    const clean = String(b64 || "").replace(/\s+/g, "");
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder("utf-8").decode(bytes);
  }

  function uint8ArrayToBase64(bytes) {
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const sub = bytes.subarray(i, i + chunkSize);
      binary += String.fromCharCode.apply(null, sub);
    }
    return btoa(binary);
  }

  function sortNotices(list) {
    return [...list].sort((a, b) => {
      const pinDiff = (b.is_pinned ? 1 : 0) - (a.is_pinned ? 1 : 0);
      if (pinDiff !== 0) return pinDiff;
      const dateCmp = String(b.created_at || "").localeCompare(String(a.created_at || ""));
      if (dateCmp !== 0) return dateCmp;
      return (Number(b.id) || 0) - (Number(a.id) || 0);
    });
  }

  function parseTimeMinutes(timeText) {
    const raw = String(timeText || "").trim();
    if (!raw) return 9999;

    // Take the start portion before range separators (~, -, –, —)
    const startPart = raw.split(/[~–—]|\s*-\s*/)[0].trim();

    // 1. Standard HH:MM (optionally prefixed/suffixed with 오전/오후/AM/PM)
    let m = /(?:(오전|오후|am|pm)\s*)?(\d{1,2})\s*:\s*(\d{2})(?:\s*(am|pm))?/i.exec(startPart);
    if (m) {
      const meridiem = (m[1] || m[4] || "").toLowerCase();
      let hour = Number(m[2]);
      const min = Number(m[3]);
      if (hour >= 0 && hour <= 24 && min >= 0 && min < 60) {
        if ((meridiem === "오후" || meridiem === "pm") && hour < 12) hour += 12;
        if ((meridiem === "오전" || meridiem === "am") && hour === 12) hour = 0;
        return hour * 60 + min;
      }
    }

    // 2. Korean format: 오전 9시 30분 / 오후 2시 / 14시 30분 / 9시
    m = /(?:(오전|오후)\s*)?(\d{1,2})\s*시(?:\s*(\d{1,2})\s*분?)?/i.exec(startPart);
    if (m) {
      const meridiem = m[1] || "";
      let hour = Number(m[2]);
      const min = m[3] ? Number(m[3]) : 0;
      if (hour >= 0 && hour <= 24 && min >= 0 && min < 60) {
        if (meridiem === "오후" && hour < 12) hour += 12;
        if (meridiem === "오전" && hour === 12) hour = 0;
        return hour * 60 + min;
      }
    }

    return 9999;
  }

  function sortEvents(list) {
    return [...list].sort((a, b) => {
      const sCmp = String(a.start_date || "").localeCompare(String(b.start_date || ""));
      if (sCmp !== 0) return sCmp;
      const tDiff = parseTimeMinutes(a.time_text) - parseTimeMinutes(b.time_text);
      if (tDiff !== 0) return tDiff;
      const eCmp = String(a.end_date || "").localeCompare(String(b.end_date || ""));
      if (eCmp !== 0) return eCmp;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });
  }

  function sortEventsByTimeOfDay(list) {
    return [...list].sort((a, b) => {
      const tDiff = parseTimeMinutes(a.time_text) - parseTimeMinutes(b.time_text);
      if (tDiff !== 0) return tDiff;
      const sCmp = String(a.start_date || "").localeCompare(String(b.start_date || ""));
      if (sCmp !== 0) return sCmp;
      const eCmp = String(a.end_date || "").localeCompare(String(b.end_date || ""));
      if (eCmp !== 0) return eCmp;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });
  }

  function nextId(list) {
    return list.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
  }

  function detectGithubRepoFromLocation() {
    const host = (window.location.hostname || "").toLowerCase();
    if (host.endsWith(".github.io")) {
      const owner = host.slice(0, -".github.io".length);
      const segments = (window.location.pathname || "").split("/").filter(Boolean);
      const repo = segments[0] || `${owner}.github.io`;
      return { owner, repo, branch: "main" };
    }
    return { owner: "", repo: "", branch: "main" };
  }

  function loadStoredGhConfig() {
    try {
      const raw = localStorage.getItem(GH_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.owner && parsed.repo && parsed.token) {
        return {
          owner: String(parsed.owner).trim(),
          repo: String(parsed.repo).trim(),
          branch: String(parsed.branch || "main").trim() || "main",
          token: String(parsed.token).trim(),
        };
      }
    } catch {
      // Ignore storage read errors
    }
    return null;
  }

  function saveStoredGhConfig(cfg) {
    try {
      if (cfg) {
        localStorage.setItem(GH_STORAGE_KEY, JSON.stringify(cfg));
      } else {
        localStorage.removeItem(GH_STORAGE_KEY);
      }
    } catch {
      // Ignore storage write errors
    }
  }

  function loadStoredMyGroup() {
    try {
      const raw = Number(localStorage.getItem(MY_GROUP_STORAGE_KEY));
      if (GROUP_NUMBERS.includes(raw)) return raw;
    } catch {
      // Ignore
    }
    return 1;
  }

  function saveStoredMyGroup(groupNum) {
    try {
      localStorage.setItem(MY_GROUP_STORAGE_KEY, String(groupNum));
    } catch {
      // Ignore
    }
  }

  function formatGroupsLabel(groups) {
    const nums = Array.isArray(groups)
      ? groups.map(Number).filter((n) => GROUP_NUMBERS.includes(n)).sort((a, b) => a - b)
      : [];
    if (nums.length === 0) return "";
    if (nums.length === GROUP_NUMBERS.length) return "전 조 (1~8조)";
    if (nums.length === 1) return `${nums[0]}조`;
    return `${nums.join("·")}조`;
  }

  // ==================== LOCAL API & GITHUB API ====================

  async function api(path, options = {}) {
    const res = await fetch(path, {
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || "요청 처리 중 오류가 발생했습니다.");
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function ghApi(endpoint, cfg, options = {}) {
    const res = await fetch(`https://api.github.com${endpoint}`, {
      cache: "no-store",
      ...options,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${cfg.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      let msg = data.message || "GitHub API 요청 중 오류가 발생했습니다.";
      if (res.status === 401) {
        msg = "GitHub 토큰이 올바르지 않거나 만료되었습니다.";
      } else if (res.status === 403) {
        msg = "GitHub 저장소 쓰기 권한이 없습니다. 토큰 권한(Contents: Read and write)을 확인해 주세요.";
      } else if (res.status === 404) {
        msg = "GitHub 저장소 또는 파일을 찾을 수 없습니다. 아이디와 저장소 이름을 확인해 주세요.";
      }
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function ghVerifyAdmin(cfg) {
    const repoInfo = await ghApi(
      `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`,
      cfg
    );
    if (repoInfo.permissions && repoInfo.permissions.push === false) {
      throw new Error("이 토큰에는 저장소 쓰기 권한이 없습니다. Contents: Read and write 권한을 켜주세요.");
    }
    if (!cfg.branch && repoInfo.default_branch) {
      cfg.branch = repoInfo.default_branch;
    }
    return repoInfo;
  }

  async function ghFetchSiteDataFromApi(cfg) {
    const branch = cfg.branch || "main";
    const data = await ghApi(
      `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/site-data.json?ref=${encodeURIComponent(branch)}&_t=${Date.now()}`,
      cfg
    );
    const decoded = base64ToUtf8(data.content || "");
    if (data.sha) {
      state.ghSiteDataSha = data.sha;
    }
    return {
      payload: JSON.parse(decoded),
      sha: data.sha || "",
    };
  }

  async function ghCommitSiteData(nextPayload, message) {
    const cfg = state.ghConfig;
    if (!cfg) {
      throw new Error("과대 관리자 로그인이 필요합니다.");
    }
    const branch = cfg.branch || "main";
    const endpoint = `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/site-data.json`;
    const encodedContent = utf8ToBase64(JSON.stringify(nextPayload, null, 2) + "\n");

    const fetchFreshSha = async () => {
      try {
        const existing = await ghApi(
          `${endpoint}?ref=${encodeURIComponent(branch)}&_t=${Date.now()}`,
          cfg
        );
        return existing.sha || "";
      } catch (err) {
        if (err.status === 404) return "";
        throw err;
      }
    };

    const putWithSha = async (sha) => {
      const body = {
        message,
        content: encodedContent,
        branch,
      };
      if (sha) body.sha = sha;
      const res = await ghApi(endpoint, cfg, {
        method: "PUT",
        body: JSON.stringify(body),
      });
      if (res && res.content && res.content.sha) {
        state.ghSiteDataSha = res.content.sha;
      }
      return res;
    };

    let sha = state.ghSiteDataSha || (await fetchFreshSha());
    try {
      await putWithSha(sha);
    } catch (err) {
      if (err.status === 409) {
        const match = /does not match ([0-9a-f]{40})/i.exec(err.message || "");
        const freshSha = (match && match[1]) || (await fetchFreshSha());
        if (freshSha && freshSha !== sha) {
          await putWithSha(freshSha);
          return;
        }
      }
      throw err;
    }
  }

  async function ghUploadFileContent(filename, base64Content, origName) {
    const cfg = state.ghConfig;
    if (!cfg) {
      throw new Error("과대 관리자 로그인이 필요합니다.");
    }
    const branch = cfg.branch || "main";
    const endpoint = `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/uploads/${encodeURIComponent(filename)}`;
    await ghApi(endpoint, cfg, {
      method: "PUT",
      body: JSON.stringify({
        message: `Upload attachment: ${origName || filename}`,
        content: base64Content,
        branch,
      }),
    });
    return `uploads/${filename}`;
  }

  function buildCurrentSiteDataPayload(overrides = {}) {
    return {
      updated_at: nowKstIso(),
      settings: overrides.settings !== undefined ? overrides.settings : state.settings,
      notices: sortNotices(overrides.notices !== undefined ? overrides.notices : state.notices),
      events: sortEvents(overrides.events !== undefined ? overrides.events : state.events),
      group_events: sortEvents(
        overrides.group_events !== undefined ? overrides.group_events : state.groupEvents
      ),
    };
  }

  // ==================== FILE & IMAGE UPLOADERS ====================

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("파일을 읽을 수 없습니다."));
      reader.readAsDataURL(file);
    });
  }

  function readFileAsArrayBuffer(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("파일을 읽을 수 없습니다."));
      reader.readAsArrayBuffer(file);
    });
  }

  async function compressImageFile(file) {
    if (file.type === "image/gif") {
      return readFileAsDataUrl(file);
    }
    const rawDataUrl = await readFileAsDataUrl(file);
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 1600;
        let { width, height } = img;
        if (
          width <= maxDim &&
          height <= maxDim &&
          file.size <= 1_200_000 &&
          /^image\/(jpeg|png|webp)$/.test(file.type)
        ) {
          resolve(rawDataUrl);
          return;
        }
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(rawDataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const outType = file.type === "image/png" && file.size < 1_500_000 ? "image/png" : "image/jpeg";
        try {
          resolve(canvas.toDataURL(outType, 0.86));
        } catch {
          resolve(rawDataUrl);
        }
      };
      img.onerror = () => resolve(rawDataUrl);
      img.src = rawDataUrl;
    });
  }

  async function uploadSingleImage(file) {
    const dataUrl = await compressImageFile(file);
    if (state.mode === "local") {
      const res = await api("/api/upload", {
        method: "POST",
        body: JSON.stringify({ dataUrl, name: file.name }),
      });
      return res.image;
    }

    const match = /^data:(image\/(?:jpeg|png|gif|webp));base64,(.+)$/s.exec(dataUrl);
    if (!match) {
      throw new Error("지원하지 않는 이미지 형식입니다. (JPG, PNG, GIF, WEBP 가능)");
    }
    const mime = match[1];
    const b64 = match[2];
    const ext = MIME_TO_IMAGE_EXT[mime] || "jpg";
    const filename = `${randomHex(16)}.${ext}`;
    const relPath = await ghUploadFileContent(filename, b64, file.name);
    state.localPreviewUrls.set(relPath, dataUrl);
    return { url: relPath, name: file.name || filename };
  }

  async function uploadSingleAttachment(file) {
    const ext = getFileExt(file.name);
    if (!ext || !ALLOWED_FILE_EXTS.has(ext)) {
      throw new Error(
        `${file.name}: 지원하지 않는 파일 형식입니다. (PDF, HWP, DOCX, XLSX, PPTX, ZIP, TXT, CSV, 이미지 가능)`
      );
    }
    if (file.size <= 0) {
      throw new Error(`${file.name}: 빈 파일은 업로드할 수 없습니다.`);
    }
    if (file.size > MAX_FILE_BYTES) {
      throw new Error(`${file.name}: 개당 최대 20MB 이하 파일만 첨부할 수 있습니다.`);
    }

    const buf = await readFileAsArrayBuffer(file);
    const b64 = uint8ArrayToBase64(new Uint8Array(buf));

    if (state.mode === "local") {
      const res = await api("/api/upload-file", {
        method: "POST",
        body: JSON.stringify({ dataBase64: b64, name: file.name }),
      });
      return res.file;
    }

    const filename = `${randomHex(16)}.${ext}`;
    const relPath = await ghUploadFileContent(filename, b64, file.name);
    const blobUrl = URL.createObjectURL(file);
    state.localPreviewUrls.set(relPath, blobUrl);
    return {
      url: relPath,
      name: file.name,
      size: file.size,
      ext,
    };
  }

  async function uploadSelectedImages(fileList, targetKey, previewId, statusId) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    const current = state[targetKey];
    const remaining = MAX_IMAGES - current.length;
    if (remaining <= 0) {
      showToast(`사진은 최대 ${MAX_IMAGES}장까지 첨부할 수 있습니다.`, "error");
      return;
    }

    const batch = files.slice(0, remaining);
    if (files.length > remaining) {
      showToast(`최대 ${MAX_IMAGES}장까지만 첨부되어 ${batch.length}장만 업로드합니다.`, "error");
    }

    const statusEl = $(statusId);
    statusEl.textContent = `사진 ${batch.length}장 업로드 중...`;

    let uploadedCount = 0;
    for (const file of batch) {
      if (!file.type.startsWith("image/")) {
        showToast(`${file.name}: 이미지 파일만 첨부할 수 있습니다.`, "error");
        continue;
      }
      try {
        const imgObj = await uploadSingleImage(file);
        if (imgObj && imgObj.url) {
          state[targetKey].push(imgObj);
          uploadedCount += 1;
          renderUploadPreview(targetKey, previewId, statusId);
        }
      } catch (err) {
        showToast(err.message || "이미지 업로드에 실패했습니다.", "error");
      }
    }

    renderUploadPreview(targetKey, previewId, statusId);
    if (uploadedCount > 0) {
      showToast(`사진 ${uploadedCount}장이 첨부되었습니다.`);
    }
  }

  async function uploadSelectedAttachments(fileList, targetKey, previewId, statusId) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    const current = state[targetKey];
    const remaining = MAX_FILES - current.length;
    if (remaining <= 0) {
      showToast(`파일은 최대 ${MAX_FILES}개까지 첨부할 수 있습니다.`, "error");
      return;
    }

    const batch = files.slice(0, remaining);
    if (files.length > remaining) {
      showToast(`최대 ${MAX_FILES}개까지만 첨부되어 ${batch.length}개만 업로드합니다.`, "error");
    }

    const statusEl = $(statusId);
    statusEl.textContent = `파일 ${batch.length}개 업로드 중...`;

    let uploadedCount = 0;
    for (const file of batch) {
      try {
        const fileObj = await uploadSingleAttachment(file);
        if (fileObj && fileObj.url) {
          state[targetKey].push(fileObj);
          uploadedCount += 1;
          renderFileUploadPreview(targetKey, previewId, statusId);
        }
      } catch (err) {
        showToast(err.message || "파일 업로드에 실패했습니다.", "error");
      }
    }

    renderFileUploadPreview(targetKey, previewId, statusId);
    if (uploadedCount > 0) {
      showToast(`파일 ${uploadedCount}개가 첨부되었습니다.`);
    }
  }

  function renderUploadPreview(targetKey, previewId, statusId) {
    const list = state[targetKey] || [];
    const container = $(previewId);
    const statusEl = $(statusId);
    statusEl.textContent =
      list.length > 0
        ? `첨부된 사진 ${list.length} / ${MAX_IMAGES}장`
        : "JPG, PNG, GIF, WEBP · 여러 장 선택 가능";

    container.innerHTML = list
      .map(
        (img, idx) => `
        <div class="upload-thumb">
          <img src="${escapeHtml(resolveAssetUrl(img.url))}" alt="${escapeHtml(img.name || "첨부 사진")}" loading="lazy" />
          <button type="button" class="upload-thumb-remove" data-remove-upload="${idx}" aria-label="사진 삭제">✕</button>
        </div>
      `
      )
      .join("");
  }

  function renderFileUploadPreview(targetKey, previewId, statusId) {
    const list = state[targetKey] || [];
    const container = $(previewId);
    const statusEl = $(statusId);
    statusEl.textContent =
      list.length > 0
        ? `첨부된 파일 ${list.length} / ${MAX_FILES}개`
        : "PDF, HWP, DOCX, XLSX, PPTX, ZIP 등 · 개당 최대 20MB";

    container.innerHTML = list
      .map((f, idx) => {
        const ext = getFileExt(f.name, f.ext);
        const sizeLabel = formatFileSize(f.size);
        return `
          <div class="upload-file-item">
            <div class="upload-file-item-meta">
              <span class="file-ext-badge ext-${escapeHtml(ext)}">${escapeHtml(ext)}</span>
              <span class="upload-file-item-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span>
              ${sizeLabel ? `<span class="upload-file-item-size">${escapeHtml(sizeLabel)}</span>` : ""}
            </div>
            <button type="button" class="btn btn-danger-outline btn-xs" data-remove-file="${idx}">삭제</button>
          </div>
        `;
      })
      .join("");
  }

  function openLightbox(images, startIndex = 0) {
    if (!Array.isArray(images) || images.length === 0) return;
    state.lightboxImages = images;
    state.lightboxIndex = Math.max(0, Math.min(startIndex, images.length - 1));
    renderLightbox();
    openModal("lightboxModal");
  }

  function renderLightbox() {
    const imgs = state.lightboxImages;
    const idx = state.lightboxIndex;
    const current = imgs[idx];
    if (!current) return;
    const src = resolveAssetUrl(current.url);
    $("lightboxImg").src = src;
    $("lightboxImg").alt = current.name || "첨부 사진";
    $("lightboxCounter").textContent = `${idx + 1} / ${imgs.length}`;
    $("lightboxCaption").textContent = current.name || "";
    $("lightboxOpenLink").href = src;
    $("btnLightboxPrev").classList.toggle("hidden", imgs.length <= 1);
    $("btnLightboxNext").classList.toggle("hidden", imgs.length <= 1);
  }

  function stepLightbox(delta) {
    const len = state.lightboxImages.length;
    if (len <= 1) return;
    state.lightboxIndex = (state.lightboxIndex + delta + len) % len;
    renderLightbox();
  }

  // ==================== MODAL CONTROLS ====================

  function openModal(id) {
    const modal = $(id);
    if (!modal) return;
    modal.classList.remove("hidden");
    document.body.style.overflow = "hidden";
  }

  function closeModal(id) {
    const modal = $(id);
    if (!modal) return;
    modal.classList.add("hidden");
    const anyOpen = document.querySelector(".modal-backdrop:not(.hidden)");
    if (!anyOpen) {
      document.body.style.overflow = "";
    }
  }

  function closeTopModal() {
    const openModals = Array.from(document.querySelectorAll(".modal-backdrop:not(.hidden)"));
    if (openModals.length > 0) {
      closeModal(openModals[openModals.length - 1].id);
    }
  }

  // ==================== RENDERING ====================

  function renderAll() {
    renderAdminVisibility();
    renderHeaderAndHero();
    renderPinnedStrip();
    renderNoticeFilters();
    renderNotices();
    renderEventFilters();
    renderCalendar();
    renderSelectedDayEvents();
    renderUpcomingEvents();
    renderGroupScheduleAll();
    renderQuickLinksAndInfo();
  }

  function renderAdminVisibility() {
    const isAdmin = state.isAdmin;
    $("adminToolbar").classList.toggle("hidden", !isAdmin);
    $("btnSectionNewNotice").classList.toggle("hidden", !isAdmin);
    $("btnSectionNewEvent").classList.toggle("hidden", !isAdmin);
    $("btnAddEventOnDay").classList.toggle("hidden", !isAdmin);
    $("btnSectionNewGroupEvent").classList.toggle("hidden", !isAdmin);
    $("btnAddGroupEventOnDay").classList.toggle("hidden", !isAdmin);
    $("btnEditDday").classList.toggle("hidden", !isAdmin);
    $("btnEditLinks").classList.toggle("hidden", !isAdmin);
    $("btnFooterAdmin").textContent = isAdmin ? "관리자 설정" : "관리자";

    const mobileBar = $("mobileAdminBar");
    if (mobileBar) {
      mobileBar.classList.toggle("hidden", !isAdmin);
      document.body.classList.toggle("admin-mobile-open", isAdmin);
    }
  }

  function renderHeaderAndHero() {
    const s = state.settings;
    const title = s.site_title || "충남대학교 수의과대학 본과 4학년";
    document.title = title;
    $("navTitle").textContent = title;
    $("navTerm").textContent = s.term_label || "";
    $("heroTermBadge").textContent = s.term_label || "2026학년도 2학기";
    $("heroSubtitle").textContent = s.site_subtitle || "";
    $("heroTitle").textContent = title;
    $("footerTitle").textContent = title;

    const pinnedCount = state.notices.filter((n) => n.is_pinned).length;
    const upcomingCount = state.events.filter(
      (ev) => (ev.end_date || ev.start_date) >= state.todayStr
    ).length;

    $("statNoticeCount").textContent = `${state.notices.length}건`;
    $("statPinnedCount").textContent = `${pinnedCount}건`;
    $("statUpcomingCount").textContent = `${upcomingCount}건`;

    $("ddayTitle").textContent = s.dday_title || "주요 일정 미설정";
    $("ddayNote").textContent = s.dday_note || "";
    if (s.dday_date && /^\d{4}-\d{2}-\d{2}$/.test(s.dday_date)) {
      const diff = diffDays(state.todayStr, s.dday_date);
      $("ddayCounter").textContent =
        diff === 0 ? "D-Day" : diff > 0 ? `D-${diff}` : `D+${Math.abs(diff)}`;
      $("ddayDateText").textContent = formatDotDate(s.dday_date);
    } else {
      $("ddayCounter").textContent = "D-?";
      $("ddayDateText").textContent = "날짜를 설정해 주세요";
    }
  }

  function renderPinnedStrip() {
    const pinned = state.notices.filter((n) => n.is_pinned).slice(0, 3);
    const wrap = $("pinnedStripWrap");
    const strip = $("pinnedStrip");
    if (pinned.length === 0) {
      wrap.classList.add("hidden");
      strip.innerHTML = "";
      return;
    }
    wrap.classList.remove("hidden");
    strip.innerHTML = pinned
      .map(
        (n) => `
        <button type="button" class="pinned-chip" data-open-notice="${n.id}">
          <span class="pinned-chip-tag">필독</span>
          <span class="pinned-chip-title">${escapeHtml(n.title)}</span>
        </button>
      `
      )
      .join("");
  }

  function renderNoticeFilters() {
    const tabs = $("noticeFilterTabs");
    tabs.innerHTML = NOTICE_CATEGORIES.map((cat) => {
      const count =
        cat === "전체"
          ? state.notices.length
          : state.notices.filter((n) => n.category === cat).length;
      const active = state.noticeCategory === cat ? "active" : "";
      return `
        <button type="button" class="filter-tab ${active}" data-notice-cat="${escapeHtml(cat)}">
          <span>${escapeHtml(cat)}</span>
          <span class="tab-count">${count}</span>
        </button>
      `;
    }).join("");
  }

  function getFilteredNotices() {
    const q = state.noticeQuery.trim().toLowerCase();
    return state.notices.filter((n) => {
      if (state.noticeCategory !== "전체" && n.category !== state.noticeCategory) {
        return false;
      }
      if (q) {
        const fileNames = (Array.isArray(n.files) ? n.files : []).map((f) => f.name || "").join(" ");
        const hay = `${n.title} ${n.content} ${n.author} ${fileNames}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderNotices() {
    const list = $("noticeList");
    const items = getFilteredNotices();
    if (items.length === 0) {
      list.innerHTML = `<div class="empty-state">조건에 맞는 공지사항이 없습니다.</div>`;
      return;
    }

    list.innerHTML = items
      .map((n) => {
        const adminBtns = state.isAdmin
          ? `
            <div class="card-admin-actions" data-stop-propagation="true">
              <button type="button" class="btn btn-outline btn-xs" data-toggle-pin="${n.id}">
                ${n.is_pinned ? "고정 해제" : "상단 고정"}
              </button>
              <button type="button" class="btn btn-outline btn-xs" data-edit-notice="${n.id}">수정</button>
              <button type="button" class="btn btn-danger-outline btn-xs" data-delete-notice="${n.id}">삭제</button>
            </div>
          `
          : "";

        const imgs = Array.isArray(n.images) ? n.images : [];
        const files = Array.isArray(n.files) ? n.files : [];
        const thumbStrip =
          imgs.length > 0
            ? `
              <div class="notice-card-thumbs">
                ${imgs
                  .slice(0, 3)
                  .map(
                    (img) =>
                      `<img class="notice-card-thumb" src="${escapeHtml(resolveAssetUrl(img.url))}" alt="${escapeHtml(img.name || "첨부 사진")}" loading="lazy" />`
                  )
                  .join("")}
                ${
                  imgs.length > 3
                    ? `<span class="notice-card-thumb-more">+${imgs.length - 3}</span>`
                    : ""
                }
              </div>
            `
            : "";

        const viewsHtml = state.mode === "local" ? `<span>조회 ${n.views || 0}</span>` : "";

        return `
          <article class="notice-card ${n.is_pinned ? "is-pinned" : ""}" data-open-notice="${n.id}">
            <div class="notice-card-top">
              <div class="notice-badges">
                ${n.is_pinned ? '<span class="pin-badge">고정</span>' : ""}
                <span class="cat-badge cat-${escapeHtml(n.category)}">${escapeHtml(n.category)}</span>
              </div>
              ${adminBtns}
            </div>
            <h3 class="notice-title">${escapeHtml(n.title)}</h3>
            <p class="notice-excerpt">${escapeHtml(n.content)}</p>
            ${thumbStrip}
            <div class="notice-footer">
              <div class="notice-meta">
                <span>${escapeHtml(n.author)}</span>
                <span>${escapeHtml(formatCreatedAt(n.created_at))}</span>
                ${viewsHtml}
              </div>
              <div class="notice-indicators">
                ${files.length > 0 ? `<span class="file-indicator">📎 파일 ${files.length}개</span>` : ""}
                ${imgs.length > 0 ? `<span class="photo-indicator">📷 사진 ${imgs.length}장</span>` : ""}
                ${
                  n.link_url
                    ? `<span class="link-indicator">🔗 ${escapeHtml(n.link_label || "첨부 링크")}</span>`
                    : ""
                }
              </div>
            </div>
          </article>
        `;
      })
      .join("");
  }

  function renderEventFilters() {
    const tabs = $("eventFilterTabs");
    tabs.innerHTML = EVENT_CATEGORIES.map((cat) => {
      const active = state.eventCategory === cat ? "active" : "";
      return `
        <button type="button" class="filter-tab ${active}" data-event-cat="${escapeHtml(cat)}">
          ${escapeHtml(cat)}
        </button>
      `;
    }).join("");
  }

  function getFilteredEvents() {
    if (state.eventCategory === "전체") return state.events;
    return state.events.filter((ev) => ev.category === state.eventCategory);
  }

  function getEventsOnDate(ymd, eventsList) {
    return sortEventsByTimeOfDay(
      eventsList.filter((ev) => ymd >= ev.start_date && ymd <= (ev.end_date || ev.start_date))
    );
  }

  function renderCalendar() {
    const year = state.calYear;
    const month = state.calMonth;
    $("calendarMonthLabel").textContent = `${year}년 ${month + 1}월`;

    const firstDay = new Date(year, month, 1);
    const startWeekday = firstDay.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const prevMonthDays = new Date(year, month, 0).getDate();

    const filteredEvents = getFilteredEvents();
    const cells = [];

    for (let i = startWeekday - 1; i >= 0; i--) {
      const d = new Date(year, month - 1, prevMonthDays - i);
      cells.push({ date: d, outside: true });
    }
    for (let day = 1; day <= daysInMonth; day++) {
      cells.push({ date: new Date(year, month, day), outside: false });
    }
    const remainder = cells.length % 7;
    if (remainder !== 0) {
      const needed = 7 - remainder;
      for (let day = 1; day <= needed; day++) {
        cells.push({ date: new Date(year, month + 1, day), outside: true });
      }
    }

    $("calendarGrid").innerHTML = cells
      .map(({ date, outside }) => {
        const ymd = formatYmd(date);
        const dow = date.getDay();
        const isToday = ymd === state.todayStr;
        const isSelected = ymd === state.selectedDate;
        const dayEvents = getEventsOnDate(ymd, filteredEvents);

        const visibleEvents = dayEvents.slice(0, 2);
        const moreCount = dayEvents.length - visibleEvents.length;

        const cls = [
          "cal-cell",
          outside ? "outside" : "",
          dow === 0 ? "sun" : "",
          dow === 6 ? "sat" : "",
          isToday ? "today" : "",
          isSelected ? "selected" : "",
        ]
          .filter(Boolean)
          .join(" ");

        const visibleDots = dayEvents.slice(0, 4);

        return `
          <button type="button" class="${cls}" data-select-date="${ymd}" aria-label="${escapeHtml(formatKoreanDate(ymd))} 일정 ${dayEvents.length}건">
            <span class="cal-day-num">${date.getDate()}</span>
            <div class="cal-events">
              ${visibleEvents
                .map(
                  (ev) =>
                    `<span class="cal-event-pill cat-${escapeHtml(ev.category)}" title="${escapeHtml(ev.title)}">${escapeHtml(ev.title)}</span>`
                )
                .join("")}
              ${moreCount > 0 ? `<span class="cal-more">+${moreCount}건</span>` : ""}
            </div>
            ${
              visibleDots.length > 0
                ? `<div class="cal-dots" aria-hidden="true">${visibleDots
                    .map((ev) => `<i class="dot cat-dot-${escapeHtml(ev.category)}"></i>`)
                    .join("")}</div>`
                : ""
            }
          </button>
        `;
      })
      .join("");
  }

  function renderEventItemHtml(ev) {
    const badge = computeDdayBadge(ev.start_date, ev.end_date);
    const adminBtns = state.isAdmin
      ? `
        <div class="event-item-actions">
          <button type="button" class="btn btn-outline btn-xs" data-edit-event="${ev.id}">수정</button>
          <button type="button" class="btn btn-danger-outline btn-xs" data-delete-event="${ev.id}">삭제</button>
        </div>
      `
      : "";

    const imgs = Array.isArray(ev.images) ? ev.images : [];
    const thumbsHtml =
      imgs.length > 0
        ? `
          <div class="event-thumbs">
            ${imgs
              .map(
                (img, idx) => `
                <button type="button" class="event-thumb-btn" data-open-event-img="${ev.id}" data-img-index="${idx}" title="사진 크게 보기">
                  <img src="${escapeHtml(resolveAssetUrl(img.url))}" alt="${escapeHtml(img.name || ev.title)}" loading="lazy" />
                </button>
              `
              )
              .join("")}
          </div>
        `
        : "";

    const files = Array.isArray(ev.files) ? ev.files : [];
    const filesHtml =
      files.length > 0
        ? `
          <div class="event-files">
            ${files
              .map(
                (f) => `
                <a
                  class="event-file-chip"
                  href="${escapeHtml(resolveDownloadUrl(f))}"
                  download="${escapeHtml(f.name || "attachment")}"
                  title="${escapeHtml(f.name || "파일 다운로드")}"
                >
                  <span>📎</span>
                  <span class="event-file-chip-name">${escapeHtml(f.name || "첨부 파일")}</span>
                </a>
              `
              )
              .join("")}
          </div>
        `
        : "";

    return `
      <div class="event-item">
        <div class="event-item-top">
          <span class="cat-badge cat-${escapeHtml(ev.category)}">${escapeHtml(ev.category)}</span>
          <span class="event-dday ${badge.cls}">${escapeHtml(badge.text)}</span>
        </div>
        <h4 class="event-item-title">${escapeHtml(ev.title)}</h4>
        <div class="event-item-meta">
          <span>📅 ${escapeHtml(formatDateRange(ev.start_date, ev.end_date))}</span>
          ${ev.time_text ? `<span>⏰ ${escapeHtml(ev.time_text)}</span>` : ""}
          ${ev.location ? `<span>📍 ${escapeHtml(ev.location)}</span>` : ""}
        </div>
        ${ev.description ? `<p class="event-item-desc">${escapeHtml(ev.description)}</p>` : ""}
        ${thumbsHtml}
        ${filesHtml}
        ${adminBtns}
      </div>
    `;
  }

  function renderSelectedDayEvents() {
    $("selectedDateHeading").textContent = formatKoreanDate(state.selectedDate);
    const dayEvents = getEventsOnDate(state.selectedDate, getFilteredEvents());
    const container = $("selectedDayEvents");
    if (dayEvents.length === 0) {
      container.innerHTML = `<div class="empty-state compact">선택한 날짜에 등록된 일정이 없습니다.</div>`;
      return;
    }
    container.innerHTML = dayEvents.map(renderEventItemHtml).join("");
  }

  function renderUpcomingEvents() {
    const filtered = getFilteredEvents();
    const upcoming = filtered.filter((ev) => (ev.end_date || ev.start_date) >= state.todayStr);
    $("upcomingCountLabel").textContent = `${upcoming.length}건`;
    const container = $("upcomingList");
    if (upcoming.length === 0) {
      container.innerHTML = `<div class="empty-state compact">예정된 학과 일정이 없습니다.</div>`;
      return;
    }
    container.innerHTML = upcoming.slice(0, 6).map(renderEventItemHtml).join("");
  }

  // ==================== GROUP SCHEDULE RENDERING (1~8조) ====================

  function renderGroupScheduleAll() {
    renderGroupSelectorTabs();
    renderGroupEventFilters();
    renderGroupCalendar();
    renderGroupSelectedDayEvents();
    renderGroupUpcomingEvents();
  }

  function renderGroupSelectorTabs() {
    const activeGroup = state.selectedGroup;
    $("activeGroupTitleBadge").textContent = `${activeGroup}조`;
    $("groupSelectedKicker").textContent = `${activeGroup}조 선택한 날짜 일정`;
    $("groupUpcomingHeading").textContent = `${activeGroup}조 다가오는 일정`;

    const container = $("groupSelectorTabs");
    container.innerHTML = GROUP_NUMBERS.map((num) => {
      const count = state.groupEvents.filter(
        (ev) =>
          Array.isArray(ev.groups) &&
          ev.groups.map(Number).includes(num) &&
          (ev.end_date || ev.start_date) >= state.todayStr
      ).length;
      const active = activeGroup === num ? "active" : "";
      return `
        <button
          type="button"
          class="group-tab ${active}"
          role="tab"
          aria-selected="${active ? "true" : "false"}"
          data-select-group="${num}"
        >
          <span>${num}조</span>
          ${count > 0 ? `<span class="group-tab-count">${count}</span>` : ""}
        </button>
      `;
    }).join("");
  }

  function renderGroupEventFilters() {
    const tabs = $("groupEventFilterTabs");
    tabs.innerHTML = GROUP_EVENT_CATEGORIES.map((cat) => {
      const active = state.groupEventCategory === cat ? "active" : "";
      return `
        <button type="button" class="filter-tab ${active}" data-group-event-cat="${escapeHtml(cat)}">
          ${escapeHtml(cat)}
        </button>
      `;
    }).join("");
  }

  function getFilteredGroupEventsOnly() {
    const g = state.selectedGroup;
    return state.groupEvents.filter((ev) => {
      const groups = Array.isArray(ev.groups) ? ev.groups.map(Number) : [];
      if (!groups.includes(g)) return false;
      if (state.groupEventCategory !== "전체" && ev.category !== state.groupEventCategory) {
        return false;
      }
      return true;
    });
  }

  function getCombinedGroupCalendarEvents() {
    const own = getFilteredGroupEventsOnly().map((ev) => ({ ...ev, _isCommon: false }));
    if (!state.showCommonInGroup) return own;
    const common = state.events.map((ev) => ({ ...ev, _isCommon: true }));
    return sortEvents([...own, ...common]);
  }

  function renderGroupCalendar() {
    const year = state.groupCalYear;
    const month = state.groupCalMonth;
    $("groupCalendarMonthLabel").textContent = `${year}년 ${month + 1}월`;

    const firstDay = new Date(year, month, 1);
    const startWeekday = firstDay.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const prevMonthDays = new Date(year, month, 0).getDate();

    const calendarEvents = getCombinedGroupCalendarEvents();
    const cells = [];

    for (let i = startWeekday - 1; i >= 0; i--) {
      const d = new Date(year, month - 1, prevMonthDays - i);
      cells.push({ date: d, outside: true });
    }
    for (let day = 1; day <= daysInMonth; day++) {
      cells.push({ date: new Date(year, month, day), outside: false });
    }
    const remainder = cells.length % 7;
    if (remainder !== 0) {
      const needed = 7 - remainder;
      for (let day = 1; day <= needed; day++) {
        cells.push({ date: new Date(year, month + 1, day), outside: true });
      }
    }

    $("groupCalendarGrid").innerHTML = cells
      .map(({ date, outside }) => {
        const ymd = formatYmd(date);
        const dow = date.getDay();
        const isToday = ymd === state.todayStr;
        const isSelected = ymd === state.groupSelectedDate;
        const dayEvents = getEventsOnDate(ymd, calendarEvents);

        const visibleEvents = dayEvents.slice(0, 2);
        const moreCount = dayEvents.length - visibleEvents.length;

        const cls = [
          "cal-cell",
          outside ? "outside" : "",
          dow === 0 ? "sun" : "",
          dow === 6 ? "sat" : "",
          isToday ? "today" : "",
          isSelected ? "selected" : "",
        ]
          .filter(Boolean)
          .join(" ");

        const visibleDots = dayEvents.slice(0, 4);

        return `
          <button type="button" class="${cls}" data-group-select-date="${ymd}" aria-label="${escapeHtml(formatKoreanDate(ymd))} ${state.selectedGroup}조 일정 ${dayEvents.length}건">
            <span class="cal-day-num">${date.getDate()}</span>
            <div class="cal-events">
              ${visibleEvents
                .map(
                  (ev) =>
                    `<span class="cal-event-pill cat-${escapeHtml(ev.category)} ${ev._isCommon ? "is-common-overlay" : ""}" title="${escapeHtml(ev._isCommon ? `[학과공통] ${ev.title}` : ev.title)}">${ev._isCommon ? "[공통] " : ""}${escapeHtml(ev.title)}</span>`
                )
                .join("")}
              ${moreCount > 0 ? `<span class="cal-more">+${moreCount}건</span>` : ""}
            </div>
            ${
              visibleDots.length > 0
                ? `<div class="cal-dots" aria-hidden="true">${visibleDots
                    .map((ev) => `<i class="dot cat-dot-${escapeHtml(ev.category)}"></i>`)
                    .join("")}</div>`
                : ""
            }
          </button>
        `;
      })
      .join("");
  }

  function renderGroupEventItemHtml(ev) {
    const badge = computeDdayBadge(ev.start_date, ev.end_date);
    const isCommon = !!ev._isCommon;
    const groupTagHtml = isCommon
      ? `<span class="group-tag-badge is-common">학과 공통</span>`
      : `<span class="group-tag-badge">${escapeHtml(formatGroupsLabel(ev.groups))}</span>`;

    const adminBtns =
      state.isAdmin && !isCommon
        ? `
          <div class="event-item-actions">
            <button type="button" class="btn btn-outline btn-xs" data-edit-group-event="${ev.id}">수정</button>
            <button type="button" class="btn btn-danger-outline btn-xs" data-delete-group-event="${ev.id}">삭제</button>
          </div>
        `
        : "";

    const imgs = Array.isArray(ev.images) ? ev.images : [];
    const thumbsHtml =
      imgs.length > 0
        ? `
          <div class="event-thumbs">
            ${imgs
              .map(
                (img, idx) => `
                <button type="button" class="event-thumb-btn" data-open-group-event-img="${ev.id}" data-is-common="${isCommon ? "1" : "0"}" data-img-index="${idx}" title="사진 크게 보기">
                  <img src="${escapeHtml(resolveAssetUrl(img.url))}" alt="${escapeHtml(img.name || ev.title)}" loading="lazy" />
                </button>
              `
              )
              .join("")}
          </div>
        `
        : "";

    const files = Array.isArray(ev.files) ? ev.files : [];
    const filesHtml =
      files.length > 0
        ? `
          <div class="event-files">
            ${files
              .map(
                (f) => `
                <a
                  class="event-file-chip"
                  href="${escapeHtml(resolveDownloadUrl(f))}"
                  download="${escapeHtml(f.name || "attachment")}"
                  title="${escapeHtml(f.name || "파일 다운로드")}"
                >
                  <span>📎</span>
                  <span class="event-file-chip-name">${escapeHtml(f.name || "첨부 파일")}</span>
                </a>
              `
              )
              .join("")}
          </div>
        `
        : "";

    return `
      <div class="event-item">
        <div class="event-item-top">
          <div class="event-badges-left">
            ${groupTagHtml}
            <span class="cat-badge cat-${escapeHtml(ev.category)}">${escapeHtml(ev.category)}</span>
          </div>
          <span class="event-dday ${badge.cls}">${escapeHtml(badge.text)}</span>
        </div>
        <h4 class="event-item-title">${escapeHtml(ev.title)}</h4>
        <div class="event-item-meta">
          <span>📅 ${escapeHtml(formatDateRange(ev.start_date, ev.end_date))}</span>
          ${ev.time_text ? `<span>⏰ ${escapeHtml(ev.time_text)}</span>` : ""}
          ${ev.location ? `<span>📍 ${escapeHtml(ev.location)}</span>` : ""}
        </div>
        ${ev.description ? `<p class="event-item-desc">${escapeHtml(ev.description)}</p>` : ""}
        ${thumbsHtml}
        ${filesHtml}
        ${adminBtns}
      </div>
    `;
  }

  function renderGroupSelectedDayEvents() {
    $("groupSelectedDateHeading").textContent = formatKoreanDate(state.groupSelectedDate);
    const dayEvents = getEventsOnDate(state.groupSelectedDate, getCombinedGroupCalendarEvents());
    const container = $("groupSelectedDayEvents");
    if (dayEvents.length === 0) {
      container.innerHTML = `<div class="empty-state compact">${state.selectedGroup}조에 등록된 일정이 없습니다.</div>`;
      return;
    }
    container.innerHTML = dayEvents.map(renderGroupEventItemHtml).join("");
  }

  function renderGroupUpcomingEvents() {
    const upcoming = getCombinedGroupCalendarEvents().filter(
      (ev) => (ev.end_date || ev.start_date) >= state.todayStr
    );
    $("groupUpcomingCountLabel").textContent = `${upcoming.length}건`;
    const container = $("groupUpcomingList");
    if (upcoming.length === 0) {
      container.innerHTML = `<div class="empty-state compact">${state.selectedGroup}조의 예정된 로테이션·실습 일정이 없습니다.</div>`;
      return;
    }
    container.innerHTML = upcoming.slice(0, 6).map(renderGroupEventItemHtml).join("");
  }

  function renderQuickLinksAndInfo() {
    const s = state.settings;
    const links = Array.isArray(s.quick_links) ? s.quick_links : [];
    const grid = $("quickLinksGrid");
    if (links.length === 0) {
      grid.innerHTML = `<div class="empty-state">등록된 바로가기 링크가 없습니다.</div>`;
    } else {
      grid.innerHTML = links
        .map(
          (item) => `
          <a class="quick-link-card" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">
            <div class="quick-link-top">
              <span class="quick-link-title">${escapeHtml(item.title)}</span>
              <span class="quick-link-arrow" aria-hidden="true">↗</span>
            </div>
            <p class="quick-link-desc">${escapeHtml(item.desc || item.url)}</p>
          </a>
        `
        )
        .join("");
    }

    $("infoRepName").textContent = s.rep_name || "본과 4학년 과대";
    $("infoRepContact").textContent = s.rep_contact || "-";
  }

  // ==================== NOTICE READER & EDITORS ====================

  async function openNoticeDetail(noticeId) {
    try {
      let notice = null;
      if (state.mode === "local") {
        const data = await api(`/api/notices/${noticeId}`);
        notice = data.notice;
        const idx = state.notices.findIndex((n) => n.id === notice.id);
        if (idx >= 0) {
          state.notices[idx] = notice;
          renderNotices();
        }
      } else {
        notice = state.notices.find((n) => Number(n.id) === Number(noticeId));
        if (!notice) {
          showToast("공지사항을 찾을 수 없습니다.", "error");
          return;
        }
      }

      state.activeNotice = notice;

      $("detailNoticeBadges").innerHTML = `
        ${notice.is_pinned ? '<span class="pin-badge">고정</span>' : ""}
        <span class="cat-badge cat-${escapeHtml(notice.category)}">${escapeHtml(notice.category)}</span>
      `;
      $("detailNoticeTitle").textContent = notice.title;
      $("detailNoticeMeta").innerHTML = `
        <span>작성자: ${escapeHtml(notice.author)}</span>
        <span>작성일: ${escapeHtml(formatCreatedAt(notice.created_at))}</span>
        ${
          notice.updated_at && notice.updated_at !== notice.created_at
            ? `<span>수정일: ${escapeHtml(formatCreatedAt(notice.updated_at))}</span>`
            : ""
        }
        ${state.mode === "local" ? `<span>조회수: ${notice.views || 0}</span>` : ""}
      `;
      $("detailNoticeContent").textContent = notice.content;

      const gallery = $("detailNoticeGallery");
      const imgs = Array.isArray(notice.images) ? notice.images : [];
      if (imgs.length > 0) {
        gallery.classList.remove("hidden");
        gallery.classList.toggle("single", imgs.length === 1);
        gallery.innerHTML = imgs
          .map(
            (img, idx) => `
            <button type="button" class="detail-gallery-item" data-detail-img-idx="${idx}" title="사진 크게 보기">
              <img src="${escapeHtml(resolveAssetUrl(img.url))}" alt="${escapeHtml(img.name || notice.title)}" loading="lazy" />
            </button>
          `
          )
          .join("");
      } else {
        gallery.classList.add("hidden");
        gallery.innerHTML = "";
      }

      const filesBox = $("detailNoticeFiles");
      const files = Array.isArray(notice.files) ? notice.files : [];
      if (files.length > 0) {
        filesBox.classList.remove("hidden");
        filesBox.innerHTML = `
          <div class="detail-files-header">
            <span>📎 첨부 파일 (${files.length}개)</span>
          </div>
          <div class="detail-files-list">
            ${files
              .map((f) => {
                const ext = getFileExt(f.name, f.ext);
                const sizeLabel = formatFileSize(f.size);
                return `
                  <div class="detail-file-row">
                    <div class="detail-file-info">
                      <span class="file-ext-badge ext-${escapeHtml(ext)}">${escapeHtml(ext)}</span>
                      <div class="detail-file-meta">
                        <span class="detail-file-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span>
                        ${sizeLabel ? `<span class="detail-file-size">${escapeHtml(sizeLabel)}</span>` : ""}
                      </div>
                    </div>
                    <a
                      href="${escapeHtml(resolveDownloadUrl(f))}"
                      download="${escapeHtml(f.name || "attachment")}"
                      class="btn btn-outline btn-sm"
                    >
                      다운로드 ↓
                    </a>
                  </div>
                `;
              })
              .join("")}
          </div>
        `;
      } else {
        filesBox.classList.add("hidden");
        filesBox.innerHTML = "";
      }

      const att = $("detailNoticeAttachment");
      if (notice.link_url) {
        att.classList.remove("hidden");
        att.innerHTML = `
          <div>
            <strong>첨부 링크</strong>
            <div class="detail-attachment-url">${escapeHtml(notice.link_url)}</div>
          </div>
          <a href="${escapeHtml(notice.link_url)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm">
            ${escapeHtml(notice.link_label || "링크 열기")} ↗
          </a>
        `;
      } else {
        att.classList.add("hidden");
        att.innerHTML = "";
      }

      $("detailAdminActions").classList.toggle("hidden", !state.isAdmin);
      $("btnDetailPin").textContent = notice.is_pinned ? "고정 해제" : "상단 고정";

      openModal("noticeDetailModal");
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function openNoticeEditor(notice = null) {
    $("noticeEditorError").classList.add("hidden");
    $("noticeImageInput").value = "";
    $("noticeFileInput").value = "";
    if (notice) {
      $("noticeEditorTitle").textContent = "공지사항 수정";
      $("btnSaveNotice").textContent = "수정 저장";
      $("editNoticeId").value = notice.id;
      $("noticeTitleInput").value = notice.title;
      $("noticeCategoryInput").value = notice.category;
      $("noticeAuthorInput").value = notice.author;
      $("noticePinnedInput").checked = !!notice.is_pinned;
      $("noticeContentInput").value = notice.content;
      $("noticeLinkUrlInput").value = notice.link_url || "";
      $("noticeLinkLabelInput").value = notice.link_label || "";
      state.noticeDraftImages = Array.isArray(notice.images) ? notice.images.map((i) => ({ ...i })) : [];
      state.noticeDraftFiles = Array.isArray(notice.files) ? notice.files.map((f) => ({ ...f })) : [];
    } else {
      $("noticeEditorTitle").textContent = "새 공지사항 작성";
      $("btnSaveNotice").textContent = "공지 등록";
      $("editNoticeId").value = "";
      $("noticeEditorForm").reset();
      $("noticeAuthorInput").value = state.settings.rep_name || "본과 4학년 과대";
      state.noticeDraftImages = [];
      state.noticeDraftFiles = [];
    }
    renderUploadPreview("noticeDraftImages", "noticeImagePreview", "noticeImageStatus");
    renderFileUploadPreview("noticeDraftFiles", "noticeFilePreview", "noticeFileStatus");
    openModal("noticeEditorModal");
    $("noticeTitleInput").focus();
  }

  function openEventEditor(ev = null, defaultDate = "") {
    $("eventEditorError").classList.add("hidden");
    $("eventImageInput").value = "";
    $("eventFileInput").value = "";
    if (ev) {
      $("eventEditorTitle").textContent = "학과 일정 수정";
      $("btnSaveEvent").textContent = "수정 저장";
      $("editEventId").value = ev.id;
      $("eventTitleInput").value = ev.title;
      $("eventCategoryInput").value = EVENT_CATEGORIES.includes(ev.category)
        ? ev.category
        : "시험/과제";
      $("eventStartDateInput").value = ev.start_date;
      $("eventEndDateInput").value = ev.end_date || ev.start_date;
      $("eventTimeInput").value = ev.time_text || "";
      $("eventLocationInput").value = ev.location || "";
      $("eventDescInput").value = ev.description || "";
      state.eventDraftImages = Array.isArray(ev.images) ? ev.images.map((i) => ({ ...i })) : [];
      state.eventDraftFiles = Array.isArray(ev.files) ? ev.files.map((f) => ({ ...f })) : [];
    } else {
      $("eventEditorTitle").textContent = "새 학과 일정 추가";
      $("btnSaveEvent").textContent = "일정 저장";
      $("editEventId").value = "";
      $("eventEditorForm").reset();
      const d = defaultDate || state.selectedDate || state.todayStr;
      $("eventStartDateInput").value = d;
      $("eventEndDateInput").value = d;
      state.eventDraftImages = [];
      state.eventDraftFiles = [];
    }
    renderUploadPreview("eventDraftImages", "eventImagePreview", "eventImageStatus");
    renderFileUploadPreview("eventDraftFiles", "eventFilePreview", "eventFileStatus");
    openModal("eventEditorModal");
    $("eventTitleInput").focus();
  }

  function setGroupPickerChecked(groupNums) {
    const set = new Set((groupNums || []).map(Number));
    document.querySelectorAll('#groupPickerGrid input[type="checkbox"]').forEach((chk) => {
      chk.checked = set.has(Number(chk.value));
    });
  }

  function getGroupPickerChecked() {
    return Array.from(document.querySelectorAll('#groupPickerGrid input[type="checkbox"]:checked'))
      .map((chk) => Number(chk.value))
      .filter((n) => GROUP_NUMBERS.includes(n))
      .sort((a, b) => a - b);
  }

  function openGroupEventEditor(ev = null, defaultDate = "") {
    $("groupEventEditorError").classList.add("hidden");
    $("groupEventImageInput").value = "";
    $("groupEventFileInput").value = "";
    if (ev) {
      $("groupEventEditorTitle").textContent = "조별 일정 수정";
      $("btnSaveGroupEvent").textContent = "수정 저장";
      $("editGroupEventId").value = ev.id;
      setGroupPickerChecked(ev.groups || [state.selectedGroup]);
      $("groupEventTitleInput").value = ev.title;
      $("groupEventCategoryInput").value = GROUP_EVENT_CATEGORIES.includes(ev.category)
        ? ev.category
        : "임상실습";
      $("groupEventStartDateInput").value = ev.start_date;
      $("groupEventEndDateInput").value = ev.end_date || ev.start_date;
      $("groupEventTimeInput").value = ev.time_text || "";
      $("groupEventLocationInput").value = ev.location || "";
      $("groupEventDescInput").value = ev.description || "";
      state.groupEventDraftImages = Array.isArray(ev.images) ? ev.images.map((i) => ({ ...i })) : [];
      state.groupEventDraftFiles = Array.isArray(ev.files) ? ev.files.map((f) => ({ ...f })) : [];
    } else {
      $("groupEventEditorTitle").textContent = "새 조별 일정 추가";
      $("btnSaveGroupEvent").textContent = "조별 일정 저장";
      $("editGroupEventId").value = "";
      $("groupEventEditorForm").reset();
      setGroupPickerChecked([state.selectedGroup]);
      const d = defaultDate || state.groupSelectedDate || state.todayStr;
      $("groupEventStartDateInput").value = d;
      $("groupEventEndDateInput").value = d;
      state.groupEventDraftImages = [];
      state.groupEventDraftFiles = [];
    }
    renderUploadPreview("groupEventDraftImages", "groupEventImagePreview", "groupEventImageStatus");
    renderFileUploadPreview("groupEventDraftFiles", "groupEventFilePreview", "groupEventFileStatus");
    openModal("groupEventEditorModal");
    $("groupEventTitleInput").focus();
  }

  function openSettingsModal(initialTab = "general") {
    const s = state.settings;
    $("setSiteTitle").value = s.site_title || "";
    $("setTermLabel").value = s.term_label || "";
    $("setSiteSubtitle").value = s.site_subtitle || "";
    $("setDdayTitle").value = s.dday_title || "";
    $("setDdayDate").value = s.dday_date || "";
    $("setDdayNote").value = s.dday_note || "";
    $("setRepName").value = s.rep_name || "";
    $("setRepContact").value = s.rep_contact || "";

    renderLinksEditorRows(s.quick_links || []);
    $("passwordChangeForm").reset();
    $("passwordChangeError").classList.add("hidden");

    const isGithub = state.mode === "github";
    $("localPasswordSection").classList.toggle("hidden", isGithub);
    $("githubConnectionSection").classList.toggle("hidden", !isGithub);
    if (isGithub && state.ghConfig) {
      $("githubConnSummary").textContent =
        `연결된 저장소: ${state.ghConfig.owner}/${state.ghConfig.repo} (브랜치: ${state.ghConfig.branch || "main"}) · 저장 시 GitHub Pages에 자동 반영됩니다(약 30초~1분 소요).`;
    }

    switchSettingsTab(initialTab);
    openModal("settingsModal");
  }

  function switchSettingsTab(tabName) {
    document.querySelectorAll(".settings-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.settingsTab === tabName);
    });
    document.querySelectorAll(".settings-pane").forEach((pane) => {
      pane.classList.toggle("active", pane.dataset.pane === tabName);
    });
  }

  function renderLinksEditorRows(links) {
    const container = $("linksEditorList");
    container.innerHTML = "";
    const list = links.length > 0 ? links : [{ title: "", desc: "", url: "" }];
    list.forEach((item) => addQuickLinkEditorRow(item));
  }

  function addQuickLinkEditorRow(item = { title: "", desc: "", url: "" }) {
    const row = document.createElement("div");
    row.className = "link-editor-row";
    row.innerHTML = `
      <input type="text" class="link-title-in" placeholder="링크 이름" value="${escapeHtml(item.title || "")}" />
      <input type="text" class="link-desc-in" placeholder="간단 설명" value="${escapeHtml(item.desc || "")}" />
      <input type="url" class="link-url-in" placeholder="https://..." value="${escapeHtml(item.url || "")}" />
      <button type="button" class="btn btn-danger-outline btn-xs btn-remove-link">삭제</button>
    `;
    row.querySelector(".btn-remove-link").addEventListener("click", () => row.remove());
    $("linksEditorList").appendChild(row);
  }

  // ==================== DATA LOADING & MUTATIONS ====================

  function applyLoadedState(data) {
    state.settings = data.settings || {};
    state.notices = sortNotices(Array.isArray(data.notices) ? data.notices : []);
    state.events = sortEvents(Array.isArray(data.events) ? data.events : []);
    state.groupEvents = sortEvents(Array.isArray(data.group_events) ? data.group_events : []);
    if (data.serverDate) {
      state.todayStr = data.serverDate;
    } else if (!state.todayStr) {
      state.todayStr = todayKstYmd();
    }
    if (!state.selectedDate) {
      state.selectedDate = state.todayStr;
      const d = parseYmd(state.todayStr) || new Date();
      state.calYear = d.getFullYear();
      state.calMonth = d.getMonth();
    }
    if (!state.groupSelectedDate) {
      state.groupSelectedDate = state.todayStr;
      const gd = parseYmd(state.todayStr) || new Date();
      state.groupCalYear = gd.getFullYear();
      state.groupCalMonth = gd.getMonth();
    }
    renderAll();
  }

  async function detectAndBootstrap() {
    const host = (window.location.hostname || "").toLowerCase();
    const isLikelyStatic = host.endsWith(".github.io") || window.location.protocol === "file:";

    if (!isLikelyStatic) {
      try {
        const res = await fetch("/api/bootstrap", { credentials: "same-origin" });
        const ct = res.headers.get("content-type") || "";
        if (res.ok && ct.includes("application/json")) {
          const data = await res.json();
          if (data && Array.isArray(data.notices)) {
            state.mode = "local";
            state.isAdmin = !!data.isAdmin;
            applyLoadedState(data);
            return;
          }
        }
      } catch {
        // Fall through to GitHub / static mode
      }
    }

    // GitHub Pages / static JSON mode
    state.mode = "github";
    const stored = loadStoredGhConfig();
    if (stored) {
      state.ghConfig = stored;
      state.isAdmin = true;
    }
    await refreshAll();
  }

  async function refreshAll() {
    if (state.mode === "local") {
      const data = await api("/api/bootstrap");
      state.isAdmin = !!data.isAdmin;
      applyLoadedState(data);
      return;
    }

    // In GitHub mode: admins read latest JSON straight from GitHub API so edits show immediately
    if (state.isAdmin && state.ghConfig) {
      try {
        const { payload } = await ghFetchSiteDataFromApi(state.ghConfig);
        applyLoadedState(payload);
        return;
      } catch {
        // Fallback to static site-data.json if API read fails
      }
    }

    const res = await fetch(`./site-data.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) {
      throw new Error("site-data.json 파일을 불러오지 못했습니다.");
    }
    const data = await res.json();
    applyLoadedState(data);
  }

  async function toggleNoticePin(noticeId) {
    try {
      if (state.mode === "local") {
        await api(`/api/notices/${noticeId}/pin`, { method: "PATCH" });
        await refreshAll();
      } else {
        const nextNotices = state.notices.map((n) =>
          Number(n.id) === Number(noticeId)
            ? { ...n, is_pinned: !n.is_pinned, updated_at: nowKstIso() }
            : n
        );
        const payload = buildCurrentSiteDataPayload({ notices: nextNotices });
        await ghCommitSiteData(payload, `Toggle pin on notice #${noticeId}`);
        applyLoadedState(payload);
      }

      if (state.activeNotice && Number(state.activeNotice.id) === Number(noticeId)) {
        const updated = state.notices.find((n) => Number(n.id) === Number(noticeId));
        if (updated) {
          state.activeNotice = updated;
          $("btnDetailPin").textContent = updated.is_pinned ? "고정 해제" : "상단 고정";
          $("detailNoticeBadges").innerHTML = `
            ${updated.is_pinned ? '<span class="pin-badge">고정</span>' : ""}
            <span class="cat-badge cat-${escapeHtml(updated.category)}">${escapeHtml(updated.category)}</span>
          `;
        }
      }
      showToast(
        state.mode === "github"
          ? "고정 상태가 GitHub에 저장되었습니다. (약 30초~1분 내 반영)"
          : "공지 고정 상태가 변경되었습니다."
      );
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function deleteNotice(noticeId) {
    if (!window.confirm("이 공지사항을 정말 삭제하시겠습니까?")) return;
    try {
      if (state.mode === "local") {
        await api(`/api/notices/${noticeId}`, { method: "DELETE" });
        closeModal("noticeDetailModal");
        await refreshAll();
        showToast("공지사항이 삭제되었습니다.");
      } else {
        const nextNotices = state.notices.filter((n) => Number(n.id) !== Number(noticeId));
        const payload = buildCurrentSiteDataPayload({ notices: nextNotices });
        await ghCommitSiteData(payload, `Delete notice #${noticeId}`);
        closeModal("noticeDetailModal");
        applyLoadedState(payload);
        showToast("공지사항이 삭제되어 GitHub에 반영되었습니다.");
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function deleteEvent(eventId) {
    if (!window.confirm("이 학과 일정을 정말 삭제하시겠습니까?")) return;
    try {
      if (state.mode === "local") {
        await api(`/api/events/${eventId}`, { method: "DELETE" });
        await refreshAll();
        showToast("학과 일정이 삭제되었습니다.");
      } else {
        const nextEvents = state.events.filter((ev) => Number(ev.id) !== Number(eventId));
        const payload = buildCurrentSiteDataPayload({ events: nextEvents });
        await ghCommitSiteData(payload, `Delete event #${eventId}`);
        applyLoadedState(payload);
        showToast("학과 일정이 삭제되어 GitHub에 반영되었습니다.");
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function deleteGroupEvent(groupEventId) {
    if (!window.confirm("이 조별 일정을 정말 삭제하시겠습니까?")) return;
    try {
      if (state.mode === "local") {
        await api(`/api/group-events/${groupEventId}`, { method: "DELETE" });
        await refreshAll();
        showToast("조별 일정이 삭제되었습니다.");
      } else {
        const nextGroupEvents = state.groupEvents.filter(
          (ev) => Number(ev.id) !== Number(groupEventId)
        );
        const payload = buildCurrentSiteDataPayload({ group_events: nextGroupEvents });
        await ghCommitSiteData(payload, `Delete group event #${groupEventId}`);
        applyLoadedState(payload);
        showToast("조별 일정이 삭제되어 GitHub에 반영되었습니다.");
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function downloadBackupJson() {
    if (state.mode === "local") {
      window.location.href = "/api/export";
      return;
    }
    const payload = buildCurrentSiteDataPayload();
    const blob = new Blob([JSON.stringify(payload, null, 2) + "\n"], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `cnu-vet4-backup-${todayKstYmd().replace(/-/g, "")}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("백업 JSON 파일을 내려받았습니다.");
  }

  // ==================== EVENT LISTENERS ====================

  function bindEvents() {
    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) closeModal(backdrop.id);
      });
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeTopModal();
      const lightboxOpen = !$("lightboxModal").classList.contains("hidden");
      if (lightboxOpen) {
        if (e.key === "ArrowLeft") stepLightbox(-1);
        if (e.key === "ArrowRight") stepLightbox(1);
      }
    });

    // Notice Image & File Uploaders
    $("btnNoticePickImages").addEventListener("click", () => $("noticeImageInput").click());
    $("noticeImageInput").addEventListener("change", async (e) => {
      await uploadSelectedImages(
        e.target.files,
        "noticeDraftImages",
        "noticeImagePreview",
        "noticeImageStatus"
      );
      e.target.value = "";
    });
    $("noticeImagePreview").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-remove-upload]");
      if (!btn) return;
      state.noticeDraftImages.splice(Number(btn.dataset.removeUpload), 1);
      renderUploadPreview("noticeDraftImages", "noticeImagePreview", "noticeImageStatus");
    });

    $("btnNoticePickFiles").addEventListener("click", () => $("noticeFileInput").click());
    $("noticeFileInput").addEventListener("change", async (e) => {
      await uploadSelectedAttachments(
        e.target.files,
        "noticeDraftFiles",
        "noticeFilePreview",
        "noticeFileStatus"
      );
      e.target.value = "";
    });
    $("noticeFilePreview").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-remove-file]");
      if (!btn) return;
      state.noticeDraftFiles.splice(Number(btn.dataset.removeFile), 1);
      renderFileUploadPreview("noticeDraftFiles", "noticeFilePreview", "noticeFileStatus");
    });

    // Event Image & File Uploaders
    $("btnEventPickImages").addEventListener("click", () => $("eventImageInput").click());
    $("eventImageInput").addEventListener("change", async (e) => {
      await uploadSelectedImages(
        e.target.files,
        "eventDraftImages",
        "eventImagePreview",
        "eventImageStatus"
      );
      e.target.value = "";
    });
    $("eventImagePreview").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-remove-upload]");
      if (!btn) return;
      state.eventDraftImages.splice(Number(btn.dataset.removeUpload), 1);
      renderUploadPreview("eventDraftImages", "eventImagePreview", "eventImageStatus");
    });

    $("btnEventPickFiles").addEventListener("click", () => $("eventFileInput").click());
    $("eventFileInput").addEventListener("change", async (e) => {
      await uploadSelectedAttachments(
        e.target.files,
        "eventDraftFiles",
        "eventFilePreview",
        "eventFileStatus"
      );
      e.target.value = "";
    });
    $("eventFilePreview").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-remove-file]");
      if (!btn) return;
      state.eventDraftFiles.splice(Number(btn.dataset.removeFile), 1);
      renderFileUploadPreview("eventDraftFiles", "eventFilePreview", "eventFileStatus");
    });

    // Group Event Image & File Uploaders
    $("btnGroupEventPickImages").addEventListener("click", () => $("groupEventImageInput").click());
    $("groupEventImageInput").addEventListener("change", async (e) => {
      await uploadSelectedImages(
        e.target.files,
        "groupEventDraftImages",
        "groupEventImagePreview",
        "groupEventImageStatus"
      );
      e.target.value = "";
    });
    $("groupEventImagePreview").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-remove-upload]");
      if (!btn) return;
      state.groupEventDraftImages.splice(Number(btn.dataset.removeUpload), 1);
      renderUploadPreview("groupEventDraftImages", "groupEventImagePreview", "groupEventImageStatus");
    });

    $("btnGroupEventPickFiles").addEventListener("click", () => $("groupEventFileInput").click());
    $("groupEventFileInput").addEventListener("change", async (e) => {
      await uploadSelectedAttachments(
        e.target.files,
        "groupEventDraftFiles",
        "groupEventFilePreview",
        "groupEventFileStatus"
      );
      e.target.value = "";
    });
    $("groupEventFilePreview").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-remove-file]");
      if (!btn) return;
      state.groupEventDraftFiles.splice(Number(btn.dataset.removeFile), 1);
      renderFileUploadPreview("groupEventDraftFiles", "groupEventFilePreview", "groupEventFileStatus");
    });

    // Gallery & Lightbox
    $("detailNoticeGallery").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-detail-img-idx]");
      if (!btn || !state.activeNotice) return;
      openLightbox(state.activeNotice.images || [], Number(btn.dataset.detailImgIdx));
    });
    $("btnLightboxPrev").addEventListener("click", () => stepLightbox(-1));
    $("btnLightboxNext").addEventListener("click", () => stepLightbox(1));

    // Admin Login / Logout / Settings Triggers
    const openLogin = () => {
      $("loginError").classList.add("hidden");
      $("loginForm").reset();
      const isGh = state.mode === "github";
      $("localLoginFields").classList.toggle("hidden", isGh);
      $("githubLoginFields").classList.toggle("hidden", !isGh);
      $("loginModalTitle").textContent = isGh ? "GitHub 관리자 연결" : "과대 관리자 로그인";
      $("btnLoginSubmit").textContent = isGh ? "연결하기" : "로그인";

      if (isGh) {
        const detected = detectGithubRepoFromLocation();
        const saved = state.ghConfig || loadStoredGhConfig() || {};
        $("ghOwnerInput").value = saved.owner || detected.owner || "";
        $("ghRepoInput").value = saved.repo || detected.repo || "";
        $("ghBranchInput").value = saved.branch || detected.branch || "main";
        $("ghTokenInput").value = "";
      }

      openModal("loginModal");
      if (isGh) {
        ($("ghOwnerInput").value && $("ghRepoInput").value ? $("ghTokenInput") : $("ghOwnerInput")).focus();
      } else {
        $("adminPasswordInput").focus();
      }
    };

    $("btnFooterAdmin").addEventListener("click", () => {
      if (state.isAdmin) openSettingsModal("general");
      else openLogin();
    });
    $("btnOpenSettings").addEventListener("click", () => openSettingsModal("general"));
    $("btnEditDday").addEventListener("click", () => openSettingsModal("general"));
    $("btnEditLinks").addEventListener("click", () => openSettingsModal("links"));

    const doLogout = async () => {
      try {
        if (state.mode === "local") {
          await api("/api/auth/logout", { method: "POST" });
        } else {
          state.ghConfig = null;
          state.ghSiteDataSha = "";
          saveStoredGhConfig(null);
        }
        state.isAdmin = false;
        closeModal("settingsModal");
        renderAll();
        showToast("관리자 모드에서 로그아웃했습니다.");
      } catch (err) {
        showToast(err.message, "error");
      }
    };
    $("btnLogout").addEventListener("click", doLogout);
    $("btnDisconnectGithub").addEventListener("click", doLogout);
    $("btnDownloadBackup").addEventListener("click", downloadBackupJson);

    // Mobile Admin Bar
    if ($("btnMobileNewNotice")) {
      $("btnMobileNewNotice").addEventListener("click", () => openNoticeEditor());
      $("btnMobileNewEvent").addEventListener("click", () => openEventEditor());
      $("btnMobileNewGroupEvent").addEventListener("click", () => openGroupEventEditor());
      $("btnMobileSettings").addEventListener("click", () => openSettingsModal("general"));
      $("btnMobileLogout").addEventListener("click", doLogout);
    }

    // Smooth section navigation
    const mobileNavLinks = Array.from(document.querySelectorAll(".mobile-nav-item[data-nav-target]"));
    let scrollSpyLockedUntil = 0;

    const setActiveMobileNav = (targetId) => {
      mobileNavLinks.forEach((el) => {
        el.classList.toggle("active", el.dataset.navTarget === targetId);
      });
    };

    const scrollToSection = (targetId) => {
      const target = $(targetId);
      if (!target) return;
      const navbar = document.querySelector(".navbar");
      const offset = (navbar ? navbar.offsetHeight : 60) + 4;
      const top = Math.max(0, target.getBoundingClientRect().top + window.scrollY - offset);
      scrollSpyLockedUntil = Date.now() + 700;
      setActiveMobileNav(targetId);
      window.scrollTo({ top, behavior: "smooth" });
    };

    mobileNavLinks.forEach((link) => {
      link.addEventListener("click", (e) => {
        e.preventDefault();
        scrollToSection(link.dataset.navTarget);
      });
    });

    document
      .querySelectorAll("#brandLink, .nav-link[href^='#'], .stat-pill[href^='#'], .footer-link[href^='#']")
      .forEach((link) => {
        link.addEventListener("click", (e) => {
          const id = (link.getAttribute("href") || "").slice(1);
          if (!id) return;
          e.preventDefault();
          if (id === "top") {
            window.scrollTo({ top: 0, behavior: "smooth" });
          } else {
            scrollToSection(id);
          }
        });
      });

    if ("IntersectionObserver" in window && mobileNavLinks.length > 0) {
      const sections = ["notices", "schedule", "group-schedule", "links"]
        .map((id) => $(id))
        .filter(Boolean);
      const observer = new IntersectionObserver(
        (entries) => {
          if (Date.now() < scrollSpyLockedUntil) return;
          const visible = entries
            .filter((entry) => entry.isIntersecting)
            .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
          if (visible.length > 0) {
            setActiveMobileNav(visible[0].target.id);
          }
        },
        { rootMargin: "-25% 0px -55% 0px", threshold: [0.1, 0.3, 0.6] }
      );
      sections.forEach((sec) => observer.observe(sec));
    }

    // Login Form Submit (Local vs GitHub)
    $("loginForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = $("loginError");
      errEl.classList.add("hidden");
      const submitBtn = $("btnLoginSubmit");
      submitBtn.disabled = true;

      try {
        if (state.mode === "local") {
          const pw = $("adminPasswordInput").value;
          if (!pw) {
            throw new Error("비밀번호를 입력해 주세요.");
          }
          await api("/api/auth/login", {
            method: "POST",
            body: JSON.stringify({ password: pw }),
          });
          closeModal("loginModal");
          await refreshAll();
          showToast("과대 관리자 모드가 활성화되었습니다.");
        } else {
          const cfg = {
            owner: $("ghOwnerInput").value.trim(),
            repo: $("ghRepoInput").value.trim(),
            branch: $("ghBranchInput").value.trim() || "main",
            token: $("ghTokenInput").value.trim(),
          };
          if (!cfg.owner || !cfg.repo || !cfg.token) {
            throw new Error("GitHub 아이디, 저장소 이름, 액세스 토큰을 모두 입력해 주세요.");
          }
          await ghVerifyAdmin(cfg);
          state.ghConfig = cfg;
          state.isAdmin = true;
          saveStoredGhConfig(cfg);
          closeModal("loginModal");
          await refreshAll();
          showToast("GitHub 관리자 모드가 연결되었습니다.");
        }
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      } finally {
        submitBtn.disabled = false;
      }
    });

    // Quick create buttons
    $("btnQuickNewNotice").addEventListener("click", () => openNoticeEditor());
    $("btnSectionNewNotice").addEventListener("click", () => openNoticeEditor());
    $("btnQuickNewEvent").addEventListener("click", () => openEventEditor());
    $("btnSectionNewEvent").addEventListener("click", () => openEventEditor());
    $("btnAddEventOnDay").addEventListener("click", () => openEventEditor(null, state.selectedDate));
    $("btnQuickNewGroupEvent").addEventListener("click", () => openGroupEventEditor());
    $("btnSectionNewGroupEvent").addEventListener("click", () => openGroupEventEditor());
    $("btnAddGroupEventOnDay").addEventListener("click", () =>
      openGroupEventEditor(null, state.groupSelectedDate)
    );
    $("btnGroupSelectAll").addEventListener("click", () => setGroupPickerChecked(GROUP_NUMBERS));
    $("btnGroupSelectNone").addEventListener("click", () => setGroupPickerChecked([]));

    // Notice search & filters
    $("noticeSearch").addEventListener("input", (e) => {
      state.noticeQuery = e.target.value;
      renderNotices();
    });

    $("noticeFilterTabs").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-notice-cat]");
      if (!btn) return;
      state.noticeCategory = btn.dataset.noticeCat;
      renderNoticeFilters();
      renderNotices();
    });

    $("pinnedStrip").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-open-notice]");
      if (btn) openNoticeDetail(Number(btn.dataset.openNotice));
    });

    $("noticeList").addEventListener("click", (e) => {
      const pinBtn = e.target.closest("[data-toggle-pin]");
      if (pinBtn) {
        e.stopPropagation();
        toggleNoticePin(Number(pinBtn.dataset.togglePin));
        return;
      }
      const editBtn = e.target.closest("[data-edit-notice]");
      if (editBtn) {
        e.stopPropagation();
        const target = state.notices.find((n) => Number(n.id) === Number(editBtn.dataset.editNotice));
        if (target) openNoticeEditor(target);
        return;
      }
      const delBtn = e.target.closest("[data-delete-notice]");
      if (delBtn) {
        e.stopPropagation();
        deleteNotice(Number(delBtn.dataset.deleteNotice));
        return;
      }
      const card = e.target.closest("[data-open-notice]");
      if (card) {
        openNoticeDetail(Number(card.dataset.openNotice));
      }
    });

    // Notice Detail Modal buttons
    $("btnCopyNotice").addEventListener("click", async () => {
      const n = state.activeNotice;
      if (!n) return;
      const files = Array.isArray(n.files) ? n.files : [];
      const fileLines =
        files.length > 0 ? `\n\n첨부파일:\n${files.map((f) => `- ${f.name}`).join("\n")}` : "";
      const text = `[${n.category}] ${n.title}\n\n${n.content}${fileLines}${
        n.link_url ? `\n\n링크: ${n.link_url}` : ""
      }`;
      try {
        await navigator.clipboard.writeText(text);
        showToast("단톡방 공유용으로 공지 내용이 복사되었습니다.");
      } catch {
        showToast("클립보드 복사에 실패했습니다.", "error");
      }
    });

    $("btnDetailPin").addEventListener("click", () => {
      if (state.activeNotice) toggleNoticePin(state.activeNotice.id);
    });
    $("btnDetailEdit").addEventListener("click", () => {
      if (!state.activeNotice) return;
      const target = state.activeNotice;
      closeModal("noticeDetailModal");
      openNoticeEditor(target);
    });
    $("btnDetailDelete").addEventListener("click", () => {
      if (state.activeNotice) deleteNotice(state.activeNotice.id);
    });

    // Notice Editor Submit
    $("noticeEditorForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = $("noticeEditorError");
      errEl.classList.add("hidden");
      const saveBtn = $("btnSaveNotice");
      saveBtn.disabled = true;

      const id = $("editNoticeId").value;
      const payload = {
        title: $("noticeTitleInput").value.trim(),
        category: $("noticeCategoryInput").value,
        author: $("noticeAuthorInput").value.trim() || state.settings.rep_name || "본과 4학년 과대",
        is_pinned: $("noticePinnedInput").checked,
        content: $("noticeContentInput").value.trim(),
        link_url: $("noticeLinkUrlInput").value.trim(),
        link_label: $("noticeLinkLabelInput").value.trim(),
        images: state.noticeDraftImages,
        files: state.noticeDraftFiles,
      };

      try {
        if (!payload.title) throw new Error("공지 제목을 입력해 주세요.");
        if (!payload.content) throw new Error("공지 내용을 입력해 주세요.");

        if (state.mode === "local") {
          if (id) {
            await api(`/api/notices/${id}`, {
              method: "PUT",
              body: JSON.stringify(payload),
            });
            showToast("공지사항이 수정되었습니다.");
          } else {
            await api("/api/notices", {
              method: "POST",
              body: JSON.stringify(payload),
            });
            showToast("새 공지사항이 등록되었습니다.");
          }
          closeModal("noticeEditorModal");
          await refreshAll();
        } else {
          const nowStr = nowKstIso();
          let nextNotices;
          if (id) {
            const nid = Number(id);
            nextNotices = state.notices.map((n) =>
              Number(n.id) === nid
                ? { ...n, ...payload, id: nid, updated_at: nowStr }
                : n
            );
          } else {
            const newNotice = {
              id: nextId(state.notices),
              ...payload,
              views: 0,
              created_at: nowStr,
              updated_at: nowStr,
            };
            nextNotices = [newNotice, ...state.notices];
          }
          const nextData = buildCurrentSiteDataPayload({ notices: nextNotices });
          await ghCommitSiteData(nextData, id ? `Update notice #${id}` : `Add notice: ${payload.title}`);
          closeModal("noticeEditorModal");
          applyLoadedState(nextData);
          showToast(
            id
              ? "공지사항이 GitHub에 저장되었습니다. (약 30초~1분 내 반영)"
              : "새 공지사항이 GitHub에 등록되었습니다. (약 30초~1분 내 반영)"
          );
        }
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      } finally {
        saveBtn.disabled = false;
      }
    });

    // Event Filters & Calendar Navigation
    $("eventFilterTabs").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-event-cat]");
      if (!btn) return;
      state.eventCategory = btn.dataset.eventCat;
      renderEventFilters();
      renderCalendar();
      renderSelectedDayEvents();
      renderUpcomingEvents();
    });

    $("btnPrevMonth").addEventListener("click", () => {
      state.calMonth -= 1;
      if (state.calMonth < 0) {
        state.calMonth = 11;
        state.calYear -= 1;
      }
      renderCalendar();
    });

    $("btnNextMonth").addEventListener("click", () => {
      state.calMonth += 1;
      if (state.calMonth > 11) {
        state.calMonth = 0;
        state.calYear += 1;
      }
      renderCalendar();
    });

    $("btnToday").addEventListener("click", () => {
      const d = parseYmd(state.todayStr) || new Date();
      state.calYear = d.getFullYear();
      state.calMonth = d.getMonth();
      state.selectedDate = state.todayStr;
      renderCalendar();
      renderSelectedDayEvents();
    });

    $("calendarGrid").addEventListener("click", (e) => {
      const cell = e.target.closest("[data-select-date]");
      if (!cell) return;
      state.selectedDate = cell.dataset.selectDate;
      const clickedDate = parseYmd(state.selectedDate);
      if (clickedDate) {
        state.calYear = clickedDate.getFullYear();
        state.calMonth = clickedDate.getMonth();
      }
      renderCalendar();
      renderSelectedDayEvents();
      if (window.innerWidth <= 720) {
        const card = $("selectedDayCard");
        if (card) {
          const rect = card.getBoundingClientRect();
          if (rect.top > window.innerHeight - 160) {
            card.scrollIntoView({ behavior: "smooth", block: "nearest" });
          }
        }
      }
    });

    $("eventStartDateInput").addEventListener("change", () => {
      const start = $("eventStartDateInput").value;
      const end = $("eventEndDateInput").value;
      if (!end || end < start) {
        $("eventEndDateInput").value = start;
      }
    });

    const handleEventAction = (e) => {
      const imgBtn = e.target.closest("[data-open-event-img]");
      if (imgBtn) {
        const target = state.events.find((ev) => Number(ev.id) === Number(imgBtn.dataset.openEventImg));
        if (target && Array.isArray(target.images)) {
          openLightbox(target.images, Number(imgBtn.dataset.imgIndex || 0));
        }
        return;
      }
      const editBtn = e.target.closest("[data-edit-event]");
      if (editBtn) {
        const target = state.events.find((ev) => Number(ev.id) === Number(editBtn.dataset.editEvent));
        if (target) openEventEditor(target);
        return;
      }
      const delBtn = e.target.closest("[data-delete-event]");
      if (delBtn) {
        deleteEvent(Number(delBtn.dataset.deleteEvent));
      }
    };
    $("selectedDayEvents").addEventListener("click", handleEventAction);
    $("upcomingList").addEventListener("click", handleEventAction);

    // Event Editor Submit
    $("eventEditorForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = $("eventEditorError");
      errEl.classList.add("hidden");
      const saveBtn = $("btnSaveEvent");
      saveBtn.disabled = true;

      const id = $("editEventId").value;
      const start = $("eventStartDateInput").value;
      const end = $("eventEndDateInput").value || start;
      const payload = {
        title: $("eventTitleInput").value.trim(),
        category: $("eventCategoryInput").value,
        start_date: start,
        end_date: end,
        time_text: $("eventTimeInput").value.trim(),
        location: $("eventLocationInput").value.trim(),
        description: $("eventDescInput").value.trim(),
        images: state.eventDraftImages,
        files: state.eventDraftFiles,
      };

      try {
        if (!payload.title) throw new Error("일정 제목을 입력해 주세요.");
        if (!start) throw new Error("시작일을 선택해 주세요.");
        if (end < start) throw new Error("종료일은 시작일보다 빠를 수 없습니다.");

        if (state.mode === "local") {
          if (id) {
            await api(`/api/events/${id}`, {
              method: "PUT",
              body: JSON.stringify(payload),
            });
            showToast("학과 일정이 수정되었습니다.");
          } else {
            await api("/api/events", {
              method: "POST",
              body: JSON.stringify(payload),
            });
            showToast("새 학과 일정이 추가되었습니다.");
          }
          state.selectedDate = start;
          const sd = parseYmd(start);
          if (sd) {
            state.calYear = sd.getFullYear();
            state.calMonth = sd.getMonth();
          }
          closeModal("eventEditorModal");
          await refreshAll();
        } else {
          const nowStr = nowKstIso();
          let nextEvents;
          if (id) {
            const eid = Number(id);
            nextEvents = state.events.map((ev) =>
              Number(ev.id) === eid
                ? { ...ev, ...payload, id: eid, updated_at: nowStr }
                : ev
            );
          } else {
            const newEv = {
              id: nextId(state.events),
              ...payload,
              created_at: nowStr,
              updated_at: nowStr,
            };
            nextEvents = [...state.events, newEv];
          }
          const nextData = buildCurrentSiteDataPayload({ events: nextEvents });
          await ghCommitSiteData(nextData, id ? `Update event #${id}` : `Add event: ${payload.title}`);
          state.selectedDate = start;
          const sd = parseYmd(start);
          if (sd) {
            state.calYear = sd.getFullYear();
            state.calMonth = sd.getMonth();
          }
          closeModal("eventEditorModal");
          applyLoadedState(nextData);
          showToast(
            id
              ? "학과 일정이 GitHub에 저장되었습니다. (약 30초~1분 내 반영)"
              : "새 학과 일정이 GitHub에 등록되었습니다. (약 30초~1분 내 반영)"
          );
        }
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      } finally {
        saveBtn.disabled = false;
      }
    });

    // ==================== GROUP SCHEDULE LISTENERS ====================

    $("groupSelectorTabs").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-select-group]");
      if (!btn) return;
      const g = Number(btn.dataset.selectGroup);
      if (!GROUP_NUMBERS.includes(g)) return;
      state.selectedGroup = g;
      saveStoredMyGroup(g);
      renderGroupScheduleAll();
    });

    $("chkShowCommonInGroup").addEventListener("change", (e) => {
      state.showCommonInGroup = !!e.target.checked;
      renderGroupCalendar();
      renderGroupSelectedDayEvents();
      renderGroupUpcomingEvents();
    });

    $("groupEventFilterTabs").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-group-event-cat]");
      if (!btn) return;
      state.groupEventCategory = btn.dataset.groupEventCat;
      renderGroupEventFilters();
      renderGroupCalendar();
      renderGroupSelectedDayEvents();
      renderGroupUpcomingEvents();
    });

    $("btnGroupPrevMonth").addEventListener("click", () => {
      state.groupCalMonth -= 1;
      if (state.groupCalMonth < 0) {
        state.groupCalMonth = 11;
        state.groupCalYear -= 1;
      }
      renderGroupCalendar();
    });

    $("btnGroupNextMonth").addEventListener("click", () => {
      state.groupCalMonth += 1;
      if (state.groupCalMonth > 11) {
        state.groupCalMonth = 0;
        state.groupCalYear += 1;
      }
      renderGroupCalendar();
    });

    $("btnGroupToday").addEventListener("click", () => {
      const d = parseYmd(state.todayStr) || new Date();
      state.groupCalYear = d.getFullYear();
      state.groupCalMonth = d.getMonth();
      state.groupSelectedDate = state.todayStr;
      renderGroupCalendar();
      renderGroupSelectedDayEvents();
    });

    $("groupCalendarGrid").addEventListener("click", (e) => {
      const cell = e.target.closest("[data-group-select-date]");
      if (!cell) return;
      state.groupSelectedDate = cell.dataset.groupSelectDate;
      const clickedDate = parseYmd(state.groupSelectedDate);
      if (clickedDate) {
        state.groupCalYear = clickedDate.getFullYear();
        state.groupCalMonth = clickedDate.getMonth();
      }
      renderGroupCalendar();
      renderGroupSelectedDayEvents();
      if (window.innerWidth <= 720) {
        const card = $("groupSelectedDayCard");
        if (card) {
          const rect = card.getBoundingClientRect();
          if (rect.top > window.innerHeight - 160) {
            card.scrollIntoView({ behavior: "smooth", block: "nearest" });
          }
        }
      }
    });

    $("groupEventStartDateInput").addEventListener("change", () => {
      const start = $("groupEventStartDateInput").value;
      const end = $("groupEventEndDateInput").value;
      if (!end || end < start) {
        $("groupEventEndDateInput").value = start;
      }
    });

    const handleGroupEventAction = (e) => {
      const imgBtn = e.target.closest("[data-open-group-event-img]");
      if (imgBtn) {
        const isCommon = imgBtn.dataset.isCommon === "1";
        const sourceList = isCommon ? state.events : state.groupEvents;
        const target = sourceList.find(
          (ev) => Number(ev.id) === Number(imgBtn.dataset.openGroupEventImg)
        );
        if (target && Array.isArray(target.images)) {
          openLightbox(target.images, Number(imgBtn.dataset.imgIndex || 0));
        }
        return;
      }
      const editBtn = e.target.closest("[data-edit-group-event]");
      if (editBtn) {
        const target = state.groupEvents.find(
          (ev) => Number(ev.id) === Number(editBtn.dataset.editGroupEvent)
        );
        if (target) openGroupEventEditor(target);
        return;
      }
      const delBtn = e.target.closest("[data-delete-group-event]");
      if (delBtn) {
        deleteGroupEvent(Number(delBtn.dataset.deleteGroupEvent));
      }
    };
    $("groupSelectedDayEvents").addEventListener("click", handleGroupEventAction);
    $("groupUpcomingList").addEventListener("click", handleGroupEventAction);

    // Group Event Editor Submit
    $("groupEventEditorForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = $("groupEventEditorError");
      errEl.classList.add("hidden");
      const saveBtn = $("btnSaveGroupEvent");
      saveBtn.disabled = true;

      const id = $("editGroupEventId").value;
      const groups = getGroupPickerChecked();
      const start = $("groupEventStartDateInput").value;
      const end = $("groupEventEndDateInput").value || start;
      const payload = {
        groups,
        title: $("groupEventTitleInput").value.trim(),
        category: $("groupEventCategoryInput").value,
        start_date: start,
        end_date: end,
        time_text: $("groupEventTimeInput").value.trim(),
        location: $("groupEventLocationInput").value.trim(),
        description: $("groupEventDescInput").value.trim(),
        images: state.groupEventDraftImages,
        files: state.groupEventDraftFiles,
      };

      try {
        if (groups.length === 0) throw new Error("적용할 조(1~8조)를 최소 1개 이상 선택해 주세요.");
        if (!payload.title) throw new Error("일정 제목을 입력해 주세요.");
        if (!start) throw new Error("시작일을 선택해 주세요.");
        if (end < start) throw new Error("종료일은 시작일보다 빠를 수 없습니다.");

        if (!groups.includes(state.selectedGroup)) {
          state.selectedGroup = groups[0];
          saveStoredMyGroup(state.selectedGroup);
        }

        if (state.mode === "local") {
          if (id) {
            await api(`/api/group-events/${id}`, {
              method: "PUT",
              body: JSON.stringify(payload),
            });
            showToast("조별 일정이 수정되었습니다.");
          } else {
            await api("/api/group-events", {
              method: "POST",
              body: JSON.stringify(payload),
            });
            showToast("새 조별 일정이 추가되었습니다.");
          }
          state.groupSelectedDate = start;
          const sd = parseYmd(start);
          if (sd) {
            state.groupCalYear = sd.getFullYear();
            state.groupCalMonth = sd.getMonth();
          }
          closeModal("groupEventEditorModal");
          await refreshAll();
        } else {
          const nowStr = nowKstIso();
          let nextGroupEvents;
          if (id) {
            const gid = Number(id);
            nextGroupEvents = state.groupEvents.map((ev) =>
              Number(ev.id) === gid
                ? { ...ev, ...payload, id: gid, updated_at: nowStr }
                : ev
            );
          } else {
            const newEv = {
              id: nextId(state.groupEvents),
              ...payload,
              created_at: nowStr,
              updated_at: nowStr,
            };
            nextGroupEvents = [...state.groupEvents, newEv];
          }
          const nextData = buildCurrentSiteDataPayload({ group_events: nextGroupEvents });
          await ghCommitSiteData(
            nextData,
            id ? `Update group event #${id}` : `Add group event (${formatGroupsLabel(groups)}): ${payload.title}`
          );
          state.groupSelectedDate = start;
          const sd = parseYmd(start);
          if (sd) {
            state.groupCalYear = sd.getFullYear();
            state.groupCalMonth = sd.getMonth();
          }
          closeModal("groupEventEditorModal");
          applyLoadedState(nextData);
          showToast(
            id
              ? "조별 일정이 GitHub에 저장되었습니다. (약 30초~1분 내 반영)"
              : "새 조별 일정이 GitHub에 등록되었습니다. (약 30초~1분 내 반영)"
          );
        }
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      } finally {
        saveBtn.disabled = false;
      }
    });

    // Settings Modal Tabs & Forms
    document.querySelectorAll(".settings-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchSettingsTab(btn.dataset.settingsTab));
    });

    $("btnAddQuickLinkRow").addEventListener("click", () => addQuickLinkEditorRow());

    $("settingsGeneralForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const submitBtn = e.currentTarget.querySelector('button[type="submit"]');
      if (submitBtn) submitBtn.disabled = true;
      const updatedFields = {
        site_title: $("setSiteTitle").value.trim(),
        term_label: $("setTermLabel").value.trim(),
        site_subtitle: $("setSiteSubtitle").value.trim(),
        dday_title: $("setDdayTitle").value.trim(),
        dday_date: $("setDdayDate").value.trim(),
        dday_note: $("setDdayNote").value.trim(),
        rep_name: $("setRepName").value.trim(),
        rep_contact: $("setRepContact").value.trim(),
      };
      try {
        if (state.mode === "local") {
          await api("/api/settings", {
            method: "PUT",
            body: JSON.stringify(updatedFields),
          });
          await refreshAll();
          showToast("기본 정보 및 D-Day 설정이 저장되었습니다.");
        } else {
          const nextSettings = { ...state.settings, ...updatedFields };
          const nextData = buildCurrentSiteDataPayload({ settings: nextSettings });
          await ghCommitSiteData(nextData, "Update site settings and D-Day");
          applyLoadedState(nextData);
          showToast("설정이 GitHub에 저장되었습니다. (약 30초~1분 내 반영)");
        }
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    $("settingsLinksForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const submitBtn = e.currentTarget.querySelector('button[type="submit"]');
      if (submitBtn) submitBtn.disabled = true;
      const rows = Array.from(document.querySelectorAll("#linksEditorList .link-editor-row"));
      const quick_links = rows
        .map((row) => ({
          title: row.querySelector(".link-title-in").value.trim(),
          desc: row.querySelector(".link-desc-in").value.trim(),
          url: row.querySelector(".link-url-in").value.trim(),
        }))
        .filter((item) => item.title && item.url);
      try {
        if (state.mode === "local") {
          await api("/api/settings", {
            method: "PUT",
            body: JSON.stringify({ quick_links }),
          });
          await refreshAll();
          showToast("바로가기 링크가 저장되었습니다.");
        } else {
          const nextSettings = { ...state.settings, quick_links };
          const nextData = buildCurrentSiteDataPayload({ settings: nextSettings });
          await ghCommitSiteData(nextData, "Update quick links");
          applyLoadedState(nextData);
          showToast("바로가기 링크가 GitHub에 저장되었습니다.");
        }
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    $("passwordChangeForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = $("passwordChangeError");
      errEl.classList.add("hidden");
      try {
        await api("/api/auth/password", {
          method: "PUT",
          body: JSON.stringify({
            currentPassword: $("currentPasswordInput").value,
            newPassword: $("newPasswordInput").value,
          }),
        });
        $("passwordChangeForm").reset();
        showToast("관리자 비밀번호가 변경되었습니다.");
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    });
  }

  // ==================== INIT ====================

  async function init() {
    state.selectedGroup = loadStoredMyGroup();
    bindEvents();
    try {
      await detectAndBootstrap();
    } catch (err) {
      $("noticeList").innerHTML = `<div class="empty-state">데이터를 불러오지 못했습니다: ${escapeHtml(err.message)}</div>`;
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
