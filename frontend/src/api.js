export const MONACO_LANG = {
  python3: "python",
  cpp20: "cpp",
  nodejs: "javascript",
};

export const TEMPLATES = {
  python3: "import sys\n\ndef solve():\n    data = sys.stdin.read().split()\n    # Write your solution here\n\nif __name__ == \"__main__\":\n    solve()\n",
  cpp20: '#include <bits/stdc++.h>\nusing namespace std;\n\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    // Write your solution here\n    return 0;\n}\n',
  nodejs: "const fs = require('fs');\nconst tokens = fs.readFileSync(0, 'utf8').trim().split(/\\s+/);\n// Write your solution here\n",
};

export const DIFF_CLS = {
  EASY: "text-emerald-400 bg-emerald-400/10 border-emerald-400/20",
  MEDIUM: "text-amber-400 bg-amber-400/10 border-amber-400/20",
  HARD: "text-rose-400 bg-rose-400/10 border-rose-400/20",
};

export const VERDICT_META = {
  AC: { label: "Accepted", short: "AC", cls: "text-emerald-400 bg-emerald-500/15 border-emerald-500/30" },
  WA: { label: "Wrong Answer", short: "WA", cls: "text-rose-400 bg-rose-500/15 border-rose-500/30" },
  TLE: { label: "Time Limit Exceeded", short: "TLE", cls: "text-amber-400 bg-amber-500/15 border-amber-500/30" },
  MLE: { label: "Memory Limit Exceeded", short: "MLE", cls: "text-purple-400 bg-purple-500/15 border-purple-500/30" },
  RE: { label: "Runtime Error", short: "RE", cls: "text-orange-400 bg-orange-500/15 border-orange-500/30" },
  CE: { label: "Compilation Error", short: "CE", cls: "text-slate-300 bg-slate-500/20 border-slate-500/30" },
  IE: { label: "Internal Error", short: "IE", cls: "text-rose-300 bg-rose-500/15 border-rose-500/30" },
  OK: { label: "Executed", short: "OK", cls: "text-emerald-400 bg-emerald-500/15 border-emerald-500/30" },
  QUEUED: { label: "Queued", short: "QU", cls: "text-blue-400 bg-blue-500/15 border-blue-500/30" },
  RUNNING: { label: "Judging", short: "RUN", cls: "text-blue-400 bg-blue-500/15 border-blue-500/30" },
};

export function timeAgo(iso) {
  if (!iso) return "";
  const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

export function makeUuid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
}

export async function streamSSE(url, onEvent) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Stream error (${resp.status})`);
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const line of lines) {
      if (line.startsWith("data: ")) {
        const ev = JSON.parse(line.slice(6));
        onEvent(ev);
        if (ev.status === "COMPLETED") return ev;
      }
    }
  }
}
