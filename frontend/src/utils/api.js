import serverFr from "../i18n/server_fr.json";

const API_BASE = "/api";

export function generateDeviceKey() {
  const chars = "23456789ABCDEFGHJKLMNPQRSTWXYZ";
  let result = "";
  for (let i = 0; i < 7; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

export function getWorkstationFingerprint() {
  let fp =
    localStorage.getItem("alnour_device_key") ||
    localStorage.getItem("alnour_workstation_fp");
  // Enforce 5 to 8 uppercase characters and numbers
  if (!fp || !/^[A-Z0-9]{5,8}$/.test(fp)) {
    fp = generateDeviceKey();
    localStorage.setItem("alnour_device_key", fp);
  }
  return fp;
}

export function setWorkstationFingerprint(key) {
  if (key && /^[A-Z0-9]{5,8}$/.test(key)) {
    localStorage.setItem("alnour_device_key", key);
  }
}

export function getWorkstationName() {
  return localStorage.getItem("alnour_workstation_name") || "";
}

export function setWorkstationName(name) {
  if (name) {
    localStorage.setItem("alnour_workstation_name", String(name).trim());
  }
}

export async function syncDeviceIdentity() {
  try {
    const currentKey = getWorkstationFingerprint();
    const res = await apiRequest(`/auth/device-identity?key=${currentKey}`, {
      method: "GET",
    });
    if (res && res.success && res.deviceKey) {
      setWorkstationFingerprint(res.deviceKey);
      if (res.workstationName) {
        setWorkstationName(res.workstationName);
      }
      return res;
    }
  } catch (err) {
    console.warn("[DEVICE-SYNC] Could not sync device identity:", err.message);
  }
  return { deviceKey: getWorkstationFingerprint(), exists: false };
}

// Server messages are written "Arabic / English" (e.g. "الفوج غير موجود / Class not found"),
// or as an object { ar, fr, en }. Show the interface language: Arabic part, English part, or
// for French the translation of the English part from i18n/server_fr.json (keys may hold
// {0}, {1}... for variable parts). A message with no French entry falls back to English.
const ARABIC_RE = /[؀-ۿ]/;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const FR_PATTERNS = Object.entries(serverFr)
  .filter(([en]) => /\{\d+\}/.test(en))
  .map(([en, fr]) => ({
    re: new RegExp("^" + en.split(/\{\d+\}/).map(escapeRe).join("([\\s\\S]*?)") + "$"),
    order: [...en.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1])),
    fr,
  }));

function toFrench(en) {
  if (serverFr[en]) return serverFr[en];
  for (const p of FR_PATTERNS) {
    const m = p.re.exec(en);
    if (!m) continue;
    const vals = [];
    p.order.forEach((n, k) => { vals[n] = m[k + 1]; });
    return p.fr.replace(/\{(\d+)\}/g, (_, n) => vals[Number(n)] ?? "");
  }
  return en;
}

export function localizeServerMessage(message) {
  const lang = localStorage.getItem("alnour_lang") || "ar";
  if (message && typeof message === "object") {
    return message[lang] || message.en || message.ar || "";
  }
  if (typeof message !== "string") return message;
  const i = message.lastIndexOf(" / ");
  if (i === -1) return lang === "fr" && !ARABIC_RE.test(message) ? toFrench(message) : message;
  const arabicPart = message.slice(0, i).trim();
  const latinPart = message.slice(i + 3).trim();
  if (!ARABIC_RE.test(arabicPart) || ARABIC_RE.test(latinPart) || !latinPart) return message;
  if (lang === "ar") return arabicPart;
  return lang === "fr" ? toFrench(latinPart) : latinPart;
}

export async function apiRequest(endpoint, options = {}) {
  const token = localStorage.getItem("alnour_token");
  const isFormData =
    typeof FormData !== "undefined" && options.body instanceof FormData;

  const params =
    options.params && typeof options.params === "object" ? options.params : {};
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === "") return;
    if (Array.isArray(value)) {
      value.forEach((item) => query.append(key, String(item)));
      return;
    }
    query.append(key, String(value));
  });

  const queryString = query.toString();
  const finalEndpoint = queryString
    ? `${endpoint}${endpoint.includes("?") ? "&" : "?"}${queryString}`
    : endpoint;

  const headers = {
    "x-device-fingerprint": getWorkstationFingerprint(),
    "x-workstation-name": getWorkstationName(),
    // interface language, for texts the server writes itself (Excel exports)
    "x-lang": localStorage.getItem("alnour_lang") || "ar",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {}),
  };

  if (!isFormData && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }

  const config = {
    cache: "no-store",
    ...options,
    headers,
  };

  if (options.body && typeof options.body === "object" && !isFormData) {
    config.body = JSON.stringify(options.body);
  }

  let response;
  try {
    response = await fetch(`${API_BASE}${finalEndpoint}`, config);
  } catch {
    // network down / server stopped: the browser's own text ("Failed to fetch") is not translated
    throw new Error(localizeServerMessage("تعذر الاتصال بالخادم / Cannot reach the server"));
  }

  if (response.status === 401) {
    localStorage.removeItem("alnour_token");
    localStorage.removeItem("alnour_user");
    if (!window.location.pathname.includes("/login")) {
      window.location.href = "/login";
    }
  }

  // Handle file downloads
  const contentType = response.headers.get("content-type");
  if (
    contentType &&
    (contentType.includes("spreadsheetml") ||
      contentType.includes("octet-stream"))
  ) {
    return response.blob();
  }

  const data = await response.json().catch(() => ({}));
  if (data && data.message && (typeof data.message === "string" || typeof data.message === "object")) data.message = localizeServerMessage(data.message);
  if (response.status === 403 && (data.code === "FORBIDDEN" || data.code === "PASSWORD_CHANGE_REQUIRED")) {
    // Permissions may have just changed: let AuthContext refresh them.
    window.dispatchEvent(new Event("alnour:access-denied"));
  }
  if (!response.ok) {
    throw new Error(
      data.message || localizeServerMessage(`تعذر تنفيذ الطلب (${response.status}) / Request failed (${response.status})`),
    );
  }

  return data;
}

export default {
  get: (url, options) => apiRequest(url, { method: "GET", ...options }),
  post: (url, body, options) =>
    apiRequest(url, { method: "POST", body, ...options }),
  put: (url, body, options) =>
    apiRequest(url, { method: "PUT", body, ...options }),
  delete: (url, options) => apiRequest(url, { method: "DELETE", ...options }),
  upload: (url, formData, options) =>
    apiRequest(url, { method: "POST", body: formData, ...options }),
};
