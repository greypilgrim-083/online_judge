import { useMemo } from "react";
import { ArrowLeft, Award, Calendar, Flame } from "lucide-react";
import { timeAgo, VERDICT_META } from "../api";

export default function ProfilePage({ profile, username, onBack, onOpenProblem }) {
  const totalSubs = useMemo(() => (profile?.heatmap || []).reduce((a, b) => a + b.submission_count, 0), [profile]);
  const totalAC = useMemo(() => (profile?.heatmap || []).reduce((a, b) => a + b.accepted_count, 0), [profile]);

  const mapByDate = useMemo(() => {
    const m = {};
    (profile?.heatmap || []).forEach((h) => { m[h.activity_date] = h; });
    return m;
  }, [profile]);

  const weeks = useMemo(() => {
    const cols = [];
    const now = new Date();
    const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const start = new Date(todayUtc);
    start.setUTCDate(todayUtc.getUTCDate() - 181);
    start.setUTCDate(start.getUTCDate() - start.getUTCDay());

    let cur = new Date(start);
    while (cur <= todayUtc) {
      const week = [];
      for (let d = 0; d < 7; d++) {
        const iso = cur.toISOString().slice(0, 10);
        week.push(
          cur <= todayUtc
            ? { iso, month: cur.toLocaleString("en", { month: "short", timeZone: "UTC" }), day: cur.getUTCDate(), data: mapByDate[iso] }
            : null
        );
        cur.setUTCDate(cur.getUTCDate() + 1);
      }
      cols.push(week);
    }
    return cols;
  }, [mapByDate]);

  if (!profile) return <div className="p-8 text-zinc-400">Loading profile...</div>;

  const ds = profile.difficulty_stats || {};
  const totalProblems = Object.values(ds).reduce((a, b) => a + (b?.total || 0), 0);
  const solvedPct = totalProblems ? Math.round((profile.solved_count / totalProblems) * 100) : 0;
  const r = 36;
  const circ = 2 * Math.PI * r;

  const diffRows = [
    { key: "EASY", label: "Easy", color: "bg-emerald-500", text: "text-emerald-400" },
    { key: "MEDIUM", label: "Medium", color: "bg-amber-500", text: "text-amber-400" },
    { key: "HARD", label: "Hard", color: "bg-rose-500", text: "text-rose-400" },
  ];

  return (
    <div className="flex-1 overflow-y-auto p-6 max-w-5xl w-full mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-4">
          <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-blue-600 via-indigo-500 to-emerald-500 flex items-center justify-center text-2xl font-bold text-white uppercase shadow-lg shadow-blue-900/30">
            {profile.user.username[0]}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold text-white tracking-tight">@{profile.user.username}</h1>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/[0.06] border border-white/[0.08] text-zinc-300 font-mono">
                {profile.user.role}
              </span>
            </div>
            <div className="text-xs text-zinc-400 mt-1 flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5" /> Joined {new Date(profile.user.created_at).toLocaleDateString()}
            </div>
          </div>
        </div>
        <button
          onClick={onBack}
          className="px-3.5 py-2 text-xs rounded-xl bg-[#0f0f0f] hover:bg-white/[0.06] border border-white/[0.08] text-zinc-200 flex items-center gap-1.5 transition"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Problems
        </button>
      </div>

      {/* Ring + Difficulty Bars */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-[#0f0f0f] border border-white/[0.07] rounded-2xl p-5 flex items-center gap-5 shadow-xl">
          <div className="relative w-24 h-24 shrink-0 flex items-center justify-center">
            <svg className="w-24 h-24 -rotate-90" viewBox="0 0 88 88">
              <circle cx="44" cy="44" r={r} fill="none" stroke="#222222" strokeWidth="7" />
              <circle
                cx="44" cy="44" r={r} fill="none" stroke="#10b981" strokeWidth="7" strokeLinecap="round"
                strokeDasharray={circ} strokeDashoffset={circ * (1 - solvedPct / 100)}
              />
            </svg>
            <div className="absolute text-center">
              <div className="text-xl font-bold text-white leading-none">{profile.solved_count}</div>
              <div className="text-[10px] text-zinc-400 mt-0.5">/ {totalProblems}</div>
            </div>
          </div>
          <div className="space-y-1.5 text-xs">
            <div className="flex items-center gap-1.5 text-zinc-300 font-medium">
              <Award className="w-3.5 h-3.5 text-emerald-400" /> Solved Problems
            </div>
            <div className="text-zinc-400">Submissions: <b className="text-white font-mono">{totalSubs}</b></div>
            <div className="text-zinc-400">Acceptance: <b className="text-blue-400 font-mono">{totalSubs ? Math.round((totalAC / totalSubs) * 100) : 0}%</b></div>
          </div>
        </div>

        <div className="md:col-span-2 bg-[#0f0f0f] border border-white/[0.07] rounded-2xl p-5 space-y-3.5 shadow-xl">
          <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Difficulty Breakdown</div>
          {diffRows.map(({ key, label, color, text }) => {
            const s = ds[key]?.solved || 0;
            const t = ds[key]?.total || 0;
            const pct = t ? Math.round((s / t) * 100) : 0;
            return (
              <div key={key} className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className={`font-medium ${text}`}>{label}</span>
                  <span className="font-mono text-zinc-300">{s} <span className="text-zinc-500">/ {t}</span></span>
                </div>
                <div className="h-2 rounded-full bg-zinc-800/80 overflow-hidden">
                  <div className={`h-full rounded-full ${color} transition-all duration-500`} style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Heatmap */}
      <div className="bg-[#0f0f0f] border border-white/[0.07] rounded-2xl p-5 shadow-xl">
        <div className="flex justify-between items-center mb-4">
          <div className="text-sm font-semibold text-white flex items-center gap-2">
            <Flame className="w-4 h-4 text-emerald-400" /> Activity (Last 26 Weeks)
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
            <span>Less</span>
            <span className="w-3 h-3 rounded-sm bg-[#1c1c1c]" />
            <span className="w-3 h-3 rounded-sm bg-emerald-800" />
            <span className="w-3 h-3 rounded-sm bg-emerald-600" />
            <span className="w-3 h-3 rounded-sm bg-emerald-400" />
            <span>More</span>
          </div>
        </div>
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          <div className="flex flex-col gap-1.5 pr-1 text-[10px] text-zinc-500 font-mono select-none">
            <div className="h-4" />
            {["", "Mon", "", "Wed", "", "Fri", ""].map((d, i) => (
              <div key={i} className="h-3.5 leading-[14px]">{d}</div>
            ))}
          </div>
          {weeks.map((week, wi) => {
            const firstOfMonth = week.find((d) => d && d.day === 1);
            const label = firstOfMonth ? firstOfMonth.month : wi === 0 ? week.find(Boolean)?.month : "";
            return (
              <div key={wi} className="w-3.5 shrink-0 flex flex-col gap-1.5">
                <div className="relative w-3.5 h-4 text-[10px] text-zinc-500 font-mono leading-none">
                  {label && <span className="absolute left-0 top-0 whitespace-nowrap">{label}</span>}
                </div>
                {week.map((day, di) => {
                  if (!day) return <div key={di} className="w-3.5 h-3.5" />;
                  const ac = day.data?.accepted_count || 0;
                  const subs = day.data?.submission_count || 0;
                  const cls = ac >= 3 ? "bg-emerald-400" : ac >= 1 ? "bg-emerald-600" : subs > 0 ? "bg-amber-700" : "bg-[#1c1c1c]";
                  return (
                    <div
                      key={day.iso}
                      title={`${day.iso}: ${subs} submissions (${ac} AC)`}
                      className={`w-3.5 h-3.5 rounded-[3px] ${cls} hover:ring-1 hover:ring-white/50 transition`}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      {/* Recent Submissions */}
      <div className="bg-[#0f0f0f] border border-white/[0.07] rounded-2xl overflow-hidden shadow-xl">
        <div className="px-5 py-3.5 border-b border-white/[0.06] text-sm font-semibold text-white">Recent Submissions</div>
        <div className="divide-y divide-white/[0.05]">
          {(profile.recent_submissions || []).map((s) => {
            const m = VERDICT_META[s.verdict] || VERDICT_META.QUEUED;
            return (
              <div key={s.id} onClick={() => onOpenProblem(s.problem_slug)} className="px-5 py-3 hover:bg-white/[0.03] cursor-pointer flex items-center justify-between text-xs transition">
                <div className="flex items-center gap-3">
                  <span className={`px-2.5 py-0.5 rounded-full border font-mono font-semibold ${m.cls}`}>{m.short}</span>
                  <span className="text-zinc-100 font-medium">{s.problem_title}</span>
                </div>
                <div className="text-zinc-400 flex gap-4 font-mono">
                  <span>{s.passed_tests}/{s.total_tests}</span>
                  <span>{s.runtime_ms ?? "-"} ms</span>
                  <span>{s.language}</span>
                  <span className="text-zinc-500">{timeAgo(s.created_at)}</span>
                </div>
              </div>
            );
          })}
          {!profile.recent_submissions?.length && <div className="p-6 text-xs text-zinc-500 text-center">No submissions yet.</div>}
        </div>
      </div>
    </div>
  );
}
