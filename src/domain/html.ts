const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

const ALLOWED_SCHEMES = new Set(["http", "https"]);

/** Returns the URL when it is an absolute http(s) URL, a fragment, or a root-relative path; otherwise undefined. */
export function sanitizeUrl(raw: string): string | undefined {
  const url = raw.trim();
  if (url.length === 0 || /[\u0000- \u007f-\u009f\\]/.test(url)) {
    return undefined;
  }
  if (url.startsWith("#")) {
    return url;
  }
  if (url.startsWith("/")) {
    return url.startsWith("//") ? undefined : url;
  }
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase();
  return scheme !== undefined && ALLOWED_SCHEMES.has(scheme) ? url : undefined;
}

/** JSON safe to place inside a <script> element: every "<" is emitted as `\u003c` so "</script>" cannot close it. */
export function serializeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}
