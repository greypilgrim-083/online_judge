import { useEffect, useMemo, useState } from "react";
import { ExternalLink, RefreshCw, X } from "lucide-react";
import { timeAgo, VERDICT_META } from "../api";

export default function SubmissionsPage({ onOpenProblem, onInspectSubmission }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [verdictFilter, setVerdictFilter] = useState("");
  const [selected, setSelected] = useState(null);

  const load = async () => {
    setLoading(true);
    try {
      const r = await fetch("/submissions/feed?limit=50");
      if (r.ok) setRows(await r.json());
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const filtered = useMemo(
    () => rows.filter((r) => !verdictFilter || r.verdict === verdictFilter),
    [rows, verdictFilter]
  );

  const inspect = async (id) => {
    const r = await fetch(`/submissions/${id}`);
    if (r.ok) setSelected(await r.json());
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 max-w-6xl w-full mx-auto space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white tracking-tight">Submission Status</h1>
          <p className="text-sm text-zinc-400">Live DMOJ-style feed across all problems. Click a row to inspect code & testcases.</p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex p-1 rounded-xl bg-[#0f0f0f] border border-white/[0.08]">
            {["", "AC", "WA", "TLE", "RE", "CE"].map((v) => (
              <button
                key={v || "ALL"}
                onClick={() => setVerdictFilter(v)}
                className={`px-2.5 py-1 text-xs rounded-lg font-mono font-medium transition ${
                  verdictFilter === v ? "bg-blue-600 text-white" : "text-zinc-400 hover:text-white"
                }`}
              >
                {v || "All"}
              </button>
            ))}
          </div>
          <button
            onClick={load}
            className="px-3 py-2 text-xs rounded-xl bg-[#0f0f0f] hover:bg-white/[0.06] border border-white/[0.08] text-zinc-200 flex items-center gap-1.5 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>
      </div>

      <div className="bg-[#0f0f0f] border border-white/[0.07] rounded-2xl overflow-hidden shadow-xl">
        <table className="w-full text-left text-sm">
          <thead className="bg-[#161616] text-[11px] uppercase tracking-wider text-zinc-400 border-b border-white/[0.06]">
            <tr>
              <th className="py-3.5 px-4">Verdict</th>
              <th className="py-3.5 px-4">Problem</th>
              <th className="py-3.5 px-4">User</th>
              <th className="py-3.5 px-4 text-right">Cases</th>
              <th className="py-3.5 px-4 text-right">Runtime</th>
              <th className="py-3.5 px-4">Language</th>
              <th className="py-3.5 px-4 text-right">When</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.05]">
            {filtered.map((s) => {
              const meta = VERDICT_META[s.verdict || s.status] || VERDICT_META.QUEUED;
              return (
                <tr key={s.id} onClick={() => inspect(s.id)} className="hover:bg-white/[0.03] cursor-pointer transition">
                  <td className="py-3 px-4">
                    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full border text-xs font-mono font-semibold ${meta.cls}`}>
                      {meta.short}
                    </span>
                  </td>
                  <td className="py-3 px-4">
                    <button
                      onClick={(e) => { e.stopPropagation(); onOpenProblem(s.problem_slug); }}
                      className="text-blue-400 hover:text-blue-300 hover:underline font-medium"
                    >
                      {s.problem_title}
                    </button>
                  </td>
                  <td className="py-3 px-4 text-zinc-300 font-medium">@{s.username}</td>
                  <td className="py-3 px-4 text-right font-mono text-xs text-zinc-300">
                    {s.passed_tests}/{s.total_tests}
                  </td>
                  <td className="py-3 px-4 text-right font-mono text-xs text-zinc-400">
                    {s.runtime_ms != null ? `${s.runtime_ms} ms` : "—"}
                  </td>
                  <td className="py-3 px-4 text-xs text-zinc-400 font-mono">{s.language}</td>
                  <td className="py-3 px-4 text-right text-xs text-zinc-500">{timeAgo(s.created_at)}</td>
                </tr>
              );
            })}
            {!loading && !filtered.length && (
              <tr><td colSpan={7} className="py-12 text-center text-zinc-500">No submissions found.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {selected && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setSelected(null)}>
          <div className="animate-slide-in w-full max-w-2xl bg-[#0f0f0f] border border-white/[0.1] rounded-2xl p-5 space-y-4 max-h-[85vh] overflow-y-auto shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="font-bold text-white text-lg">{selected.problem_title}</h2>
                <div className="text-xs text-zinc-400 mt-0.5 font-mono">
                  @{selected.username} • {selected.language} • {selected.passed_tests}/{selected.total_tests} passed • {selected.runtime_ms ?? "-"} ms
                </div>
              </div>
              <div className="flex items-center gap-2">
                {onInspectSubmission && (
                  <button onClick={() => { onInspectSubmission(selected); setSelected(null); }}
                    className="px-3 py-1.5 text-xs rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-medium flex items-center gap-1.5">
                    <ExternalLink className="w-3.5 h-3.5" /> Open in Editor
                  </button>
                )}
                <button onClick={() => setSelected(null)} className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06]">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {selected.case_results?.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {selected.case_results.map((c) => {
                  const cm = VERDICT_META[c.verdict] || VERDICT_META.OK;
                  return (
                    <span key={c.case} className={`px-2.5 py-1 rounded-lg border text-xs font-mono ${cm.cls}`}>
                      #{c.case} {cm.short} ({c.runtime_ms}ms)
                    </span>
                  );
                })}
              </div>
            )}

            {selected.error_detail && (
              <pre className="p-3 rounded-xl bg-rose-950/30 border border-rose-500/30 text-rose-200 font-mono text-xs whitespace-pre-wrap">{selected.error_detail}</pre>
            )}

            {selected.source_code && (
              <pre className="p-3.5 rounded-xl bg-[#000000] border border-white/[0.07] text-zinc-200 font-mono text-xs overflow-x-auto leading-relaxed">{selected.source_code}</pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
