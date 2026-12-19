import { useMemo, useState } from "react";
import { CheckCircle2, Circle, CircleDot, ChevronRight, Search, Shuffle } from "lucide-react";
import { DIFF_CLS } from "../api";

export default function ProblemsPage({ problems, onSelect }) {
  const [diffFilter, setDiffFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");

  const stats = useMemo(() => {
    const solved = problems.filter((p) => p.user_status === "SOLVED").length;
    const byDiff = { EASY: 0, MEDIUM: 0, HARD: 0 };
    const solvedDiff = { EASY: 0, MEDIUM: 0, HARD: 0 };
    problems.forEach((p) => {
      if (byDiff[p.difficulty] !== undefined) byDiff[p.difficulty]++;
      if (p.user_status === "SOLVED" && solvedDiff[p.difficulty] !== undefined) solvedDiff[p.difficulty]++;
    });
    return { solved, total: problems.length, byDiff, solvedDiff };
  }, [problems]);

  const filtered = useMemo(
    () =>
      problems.filter((p) => {
        if (diffFilter && p.difficulty !== diffFilter) return false;
        if (statusFilter === "SOLVED" && p.user_status !== "SOLVED") return false;
        if (statusFilter === "ATTEMPTED" && p.user_status !== "ATTEMPTED") return false;
        if (statusFilter === "TODO" && p.user_status) return false;
        if (search && !p.title.toLowerCase().includes(search.toLowerCase()) && !p.slug.toLowerCase().includes(search.toLowerCase())) return false;
        return true;
      }),
    [problems, diffFilter, statusFilter, search]
  );

  const pickRandom = () => {
    const pool = filtered.length ? filtered : problems;
    if (pool.length) onSelect(pool[Math.floor(Math.random() * pool.length)].slug);
  };

  const pct = stats.total ? Math.round((stats.solved / stats.total) * 100) : 0;

  return (
    <div className="flex-1 overflow-y-auto p-6 max-w-6xl w-full mx-auto space-y-6">
      {/* Top Progress Strip */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-3.5">
        <div className="md:col-span-2 bg-gradient-to-br from-[#121212] to-[#0b0b0b] border border-white/[0.07] rounded-2xl p-4 flex items-center justify-between shadow-lg">
          <div>
            <div className="text-xs font-medium text-zinc-400">Overall Progress</div>
            <div className="text-2xl font-bold text-white mt-0.5">
              {stats.solved} <span className="text-sm font-normal text-zinc-500">/ {stats.total} solved</span>
            </div>
            <div className="w-48 h-1.5 bg-zinc-800 rounded-full mt-2.5 overflow-hidden">
              <div className="h-full bg-gradient-to-r from-emerald-500 to-cyan-400 rounded-full transition-all duration-500" style={{ width: `${pct}%` }} />
            </div>
          </div>
          <button
            onClick={pickRandom}
            disabled={!problems.length}
            className="px-3.5 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs font-medium text-zinc-200 flex items-center gap-2 transition disabled:opacity-40"
          >
            <Shuffle className="w-3.5 h-3.5 text-blue-400" /> Pick One
          </button>
        </div>

        <div className="md:col-span-2 bg-[#0f0f0f] border border-white/[0.07] rounded-2xl p-4 grid grid-cols-3 gap-3 items-center shadow-lg">
          {[
            { k: "EASY", label: "Easy", cls: "text-emerald-400", bar: "bg-emerald-500" },
            { k: "MEDIUM", label: "Medium", cls: "text-amber-400", bar: "bg-amber-500" },
            { k: "HARD", label: "Hard", cls: "text-rose-400", bar: "bg-rose-500" },
          ].map(({ k, label, cls, bar }) => {
            const s = stats.solvedDiff[k];
            const t = stats.byDiff[k];
            return (
              <div key={k} className="bg-[#080808] border border-white/[0.05] rounded-xl p-2.5">
                <div className="flex justify-between items-center text-xs">
                  <span className={`font-medium ${cls}`}>{label}</span>
                  <span className="font-mono text-zinc-400">{s}/{t}</span>
                </div>
                <div className="h-1 bg-zinc-800 rounded-full mt-2 overflow-hidden">
                  <div className={`h-full ${bar} rounded-full`} style={{ width: `${t ? (s / t) * 100 : 0}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-xs">
          <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -tranzinc-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search problems or tags..."
            className="w-full pl-9 pr-3 py-2 text-sm rounded-xl bg-[#0f0f0f] border border-white/[0.08] text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-blue-500/70 transition"
          />
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 text-xs rounded-xl bg-[#0f0f0f] border border-white/[0.08] text-zinc-300 focus:outline-none"
          >
            <option value="">All Status</option>
            <option value="SOLVED">Solved</option>
            <option value="ATTEMPTED">Attempted</option>
            <option value="TODO">Todo</option>
          </select>

          <div className="flex p-1 rounded-xl bg-[#0f0f0f] border border-white/[0.08]">
            {["", "EASY", "MEDIUM", "HARD"].map((d) => (
              <button
                key={d || "ALL"}
                onClick={() => setDiffFilter(d)}
                className={`px-3 py-1 text-xs rounded-lg font-medium transition ${
                  diffFilter === d ? "bg-blue-600 text-white shadow-sm" : "text-zinc-400 hover:text-white"
                }`}
              >
                {d ? d[0] + d.slice(1).toLowerCase() : "All"}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="bg-[#0f0f0f] border border-white/[0.07] rounded-2xl overflow-hidden shadow-xl">
        <table className="w-full text-left text-sm">
          <thead className="bg-[#161616] text-[11px] uppercase tracking-wider text-zinc-400 border-b border-white/[0.06]">
            <tr>
              <th className="py-3.5 px-4 w-14 text-center">Status</th>
              <th className="py-3.5 px-4">Problem</th>
              <th className="py-3.5 px-4 w-28 text-right">Acceptance</th>
              <th className="py-3.5 px-4 w-28">Difficulty</th>
              <th className="py-3.5 px-4 w-36 text-right">Limits</th>
              <th className="py-3.5 px-3 w-10" />
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.05]">
            {filtered.map((p) => {
              const rate = p.total_subs ? `${((p.ac_subs / p.total_subs) * 100).toFixed(1)}%` : "—";
              return (
                <tr key={p.id} onClick={() => onSelect(p.slug)} className="group hover:bg-white/[0.03] cursor-pointer transition">
                  <td className="py-3.5 px-4 text-center">
                    <div className="flex justify-center">
                      {p.user_status === "SOLVED" ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      ) : p.user_status === "ATTEMPTED" ? (
                        <CircleDot className="w-4 h-4 text-amber-400" />
                      ) : (
                        <Circle className="w-4 h-4 text-zinc-700" />
                      )}
                    </div>
                  </td>
                  <td className="py-3.5 px-4">
                    <div className="font-medium text-zinc-100 group-hover:text-blue-400 transition">{p.title}</div>
                    <div className="text-[11px] text-zinc-500 font-mono">{p.slug}</div>
                  </td>
                  <td className="py-3.5 px-4 text-right text-xs text-zinc-300 font-mono">{rate}</td>
                  <td className="py-3.5 px-4">
                    <span className={`text-[11px] px-2.5 py-0.5 rounded-full border font-medium ${DIFF_CLS[p.difficulty]}`}>
                      {p.difficulty}
                    </span>
                  </td>
                  <td className="py-3.5 px-4 text-right text-xs text-zinc-400 font-mono">
                    {(p.time_limit_ms / 1000).toFixed(1)}s / {p.memory_limit_mb}MB
                  </td>
                  <td className="py-3.5 px-3 text-zinc-600 group-hover:text-zinc-300 transition">
                    <ChevronRight className="w-4 h-4" />
                  </td>
                </tr>
              );
            })}
            {!filtered.length && (
              <tr>
                <td colSpan={6} className="py-12 text-center text-zinc-500 text-sm">
                  No problems match your filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
