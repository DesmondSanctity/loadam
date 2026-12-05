/** Formatting helpers. Deterministic: no locale or timezone from the host. */

const INT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Escape `</script` so an inline JSON payload can't break out of its tag. */
export function escScript(s: string): string {
  return s.replace(/<\/script/gi, "<\\/script");
}

export function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "x"
  );
}

export function isNum(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

export function fmtInt(n: number | undefined): string {
  return isNum(n) ? INT.format(n) : "—";
}

/** Milliseconds with as many decimals as the size of the number needs. */
export function fmtMs(n: number | undefined): string {
  if (!isNum(n)) return "—";
  if (n >= 10_000) return `${(n / 1000).toFixed(1)} s`;
  if (n >= 1000) return `${(n / 1000).toFixed(2)} s`;
  if (n >= 10 || n === 0) return `${Math.round(n)} ms`;
  if (n >= 1) return `${n.toFixed(1)} ms`;
  return `${n.toFixed(2)} ms`;
}

export function fmtPerSec(n: number | undefined): string {
  if (!isNum(n)) return "—";
  return n >= 100 ? `${INT.format(n)}/s` : `${n.toFixed(1)}/s`;
}

/** A 0–1 rate as a percentage with two decimals (error rates). */
export function fmtPct(rate: number | undefined): string {
  return isNum(rate) ? `${(rate * 100).toFixed(2)}%` : "—";
}

/** A 0–1 pass rate: one decimal only when it adds information. */
export function fmtPassRate(rate: number | null | undefined): string {
  if (!isNum(rate)) return "";
  const pct = rate * 100;
  if (Number.isInteger(pct)) return `${pct}%`;
  if (pct > 99.9 && pct < 100) return ">99.9%";
  return `${pct.toFixed(1)}%`;
}

export function fmtDuration(ms: number | undefined): string {
  if (!isNum(ms)) return "—";
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
  const m = Math.floor(s / 60);
  const rest = Math.round(s - m * 60);
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2026-12-05T14:18:36Z` → `5 Dec 2026, 14:18 UTC`. Falls back to the raw string. */
export function fmtWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hh}:${mm} UTC`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${fmtInt(n)} ${n === 1 ? one : many}`;
}
