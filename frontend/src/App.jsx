import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, Code2, LogOut, Shield, User, X, Zap } from "lucide-react";
import { makeUuid, streamSSE, TEMPLATES } from "./api";
import Toast from "./components/Toast";
import AdminPage from "./pages/AdminPage";
import ProblemsPage from "./pages/ProblemsPage";
import ProfilePage from "./pages/ProfilePage";
import SolvePage from "./pages/SolvePage";
import SubmissionsPage from "./pages/SubmissionsPage";

export default function App() {
  const [page, setPage] = useState("problems");
  const [token, setToken] = useState(() => localStorage.getItem("oj_token") || "");
  const [username, setUsername] = useState(() => localStorage.getItem("oj_user") || "");
  const [role, setRole] = useState(() => localStorage.getItem("oj_role") || "USER");
  const [authModal, setAuthModal] = useState(null);
  const [authForm, setAuthForm] = useState({ username: "", email: "", password: "" });
  const [authErr, setAuthErr] = useState("");
  const [toast, setToast] = useState(null);

  const [problems, setProblems] = useState([]);
  const [problem, setProblem] = useState(null);
  const [submissions, setSubmissions] = useState([]);

  const [lang, setLang] = useState("python3");
  const langRef = useRef(lang);
  langRef.current = lang;
  const [code, setCode] = useState(TEMPLATES.python3);

  const updateCode = useCallback((next) => {
    setCode(next);
    if (problem) localStorage.setItem(`oj_draft:${problem.slug}:${lang}`, next);
  }, [problem, lang]);

  const changeLang = useCallback((nextLang) => {
    setLang(nextLang);
    if (problem) {
      const saved = localStorage.getItem(`oj_draft:${problem.slug}:${nextLang}`);
      setCode(saved ?? TEMPLATES[nextLang]);
    } else {
      setCode(TEMPLATES[nextLang]);
    }
  }, [problem]);
  const [bottomTab, setBottomTab] = useState("cases");
  const [customCases, setCustomCases] = useState(["1 2\n"]);

  const [busy, setBusy] = useState(false);
  const [waitMsg, setWaitMsg] = useState("");
  const [stage, setStage] = useState("");
  const [liveCases, setLiveCases] = useState([]);
  const [runResult, setRunResult] = useState(null);
  const [subResult, setSubResult] = useState(null);
  const [profile, setProfile] = useState(null);

  const showToast = (msg, type = "info") => {
    setToast({ msg, type });
    setTimeout(() => setToast((t) => (t?.msg === msg ? null : t)), 4500);
  };

  const apiHeaders = useCallback(
    (extra = {}) => ({
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extra,
    }),
    [token]
  );

  const loadProblems = useCallback(async () => {
    const r = await fetch("/problems", { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (r.ok) setProblems(await r.json());
  }, [token]);

  const openProblem = useCallback(async (slug) => {
    const r = await fetch(`/problems/${slug}`);
    if (!r.ok) return showToast("Could not load problem", "error");
    const p = await r.json();
    setProblem(p);
    setPage("solve");
    const target = `#/problems/${slug}`;
    if (window.location.hash !== target) window.location.hash = target;
    const curLang = langRef.current;
    const saved = localStorage.getItem(`oj_draft:${slug}:${curLang}`);
    setCode(saved ?? TEMPLATES[curLang]);
    const samples = (p.sample_cases || []).map((s) => s.input);
    setCustomCases(samples.length ? samples : ["1 2\n"]);
    setRunResult(null);
    setSubResult(null);
    setLiveCases([]);
    setWaitMsg("");
  }, []);

  const loadHistory = useCallback(async () => {
    if (!token || !problem) return;
    const r = await fetch(`/submissions?problem_id=${problem.id}`, { headers: { Authorization: `Bearer ${token}` } });
    if (r.ok) setSubmissions(await r.json());
  }, [token, problem]);

  const openProfile = useCallback(async (targetUser) => {
    const who = typeof targetUser === "string" ? targetUser : username;
    if (!who) return setAuthModal("login");
    setPage("profile");
    const target = `#/profile/${who}`;
    if (window.location.hash !== target) window.location.hash = target;
    const r = await fetch(`/users/${who}`);
    if (r.ok) setProfile(await r.json());
  }, [username]);

  useEffect(() => { loadProblems(); }, [loadProblems]);
  useEffect(() => { loadHistory(); }, [loadHistory]);

  const syncHashRef = useRef(null);
  syncHashRef.current = () => {
    const h = window.location.hash.replace(/^#/, "");
    if (h.startsWith("/problems/")) openProblem(h.slice(10));
    else if (h === "/submissions") setPage("submissions");
    else if (h.startsWith("/profile/")) openProfile(h.slice(9));
    else if (h === "/admin" && role === "ADMIN") setPage("admin");
    else if (h === "/problems" || !h) setPage("problems");
  };

  useEffect(() => {
    syncHashRef.current();
    const onHash = () => syncHashRef.current();
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const handleAuth = async (e) => {
    e.preventDefault();
    setAuthErr("");
    const r = await fetch(`/auth/${authModal}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(authForm),
    });
    const data = await r.json();
    if (!r.ok) return setAuthErr(data.detail || "Authentication failed");
    localStorage.setItem("oj_token", data.access_token);
    localStorage.setItem("oj_user", data.username);
    localStorage.setItem("oj_role", data.role || "USER");
    setToken(data.access_token);
    setUsername(data.username);
    setRole(data.role || "USER");
    setAuthForm({ username: "", email: "", password: "" });
    setAuthModal(null);
    showToast(`Welcome back, @${data.username}!`, "ok");
    if (page === "profile") openProfile(data.username);
  };

  const logout = () => {
    localStorage.removeItem("oj_token");
    localStorage.removeItem("oj_user");
    localStorage.removeItem("oj_role");
    setToken("");
    setUsername("");
    setRole("USER");
    setProfile(null);
    setSubmissions([]);
    if (page === "profile" || page === "admin") {
      setPage("problems");
      window.location.hash = "#/problems";
    }
  };

  const doRun = async () => {
    if (!token) return setAuthModal("login");
    setBusy(true); setWaitMsg(""); setBottomTab("result"); setRunResult(null); setSubResult(null); setLiveCases([]); setStage("Starting...");
    try {
      const r = await fetch("/run", {
        method: "POST",
        headers: apiHeaders(),
        body: JSON.stringify({ problem_id: problem.id, language: lang, source_code: code, custom_cases: customCases }),
      });
      const data = await r.json();
      if (r.status === 429) {
        const msg = "Please wait — a test run is already in progress.";
        setWaitMsg(msg);
        return showToast(msg, "warn");
      }
      if (!r.ok) return showToast(data.detail || "Run failed", "error");
      const final = await streamSSE(`/run/${data.run_id}/stream`, (ev) => ev.stage && setStage(ev.stage));
      setRunResult(final);
    } catch (err) {
      showToast(err.message || "Connection error", "error");
    } finally {
      setBusy(false); setStage("");
    }
  };

  const doSubmit = async () => {
    if (!token) return setAuthModal("login");
    setBusy(true); setWaitMsg(""); setBottomTab("result"); setRunResult(null); setSubResult(null); setLiveCases([]); setStage("Queuing...");
    try {
      const r = await fetch("/submissions", {
        method: "POST",
        headers: apiHeaders({ "Idempotency-Key": makeUuid() }),
        body: JSON.stringify({ problem_id: problem.id, language: lang, source_code: code }),
      });
      const data = await r.json();
      if (r.status === 429) {
        const msg = "Please wait — your previous submission is still judging!";
        setWaitMsg(msg);
        return showToast(msg, "warn");
      }
      if (!r.ok) return showToast(data.detail || "Submission failed", "error");
      const final = await streamSSE(`/submissions/${data.submission_id}/stream`, (ev) => {
        if (ev.stage) setStage(ev.stage);
        if (ev.cases) setLiveCases(ev.cases);
      });
      setSubResult(final);
      if (final?.verdict === "AC") showToast(`Accepted! (${final.passed_tests}/${final.total_tests} passed)`, "ok");
      loadHistory();
      loadProblems();
    } catch (err) {
      showToast(err.message || "Connection error", "error");
    } finally {
      setBusy(false); setStage("");
    }
  };

  const openSubmission = async (id) => {
    const r = await fetch(`/submissions/${id}`);
    if (!r.ok) return;
    const s = await r.json();
    if (s.source_code) { setLang(s.language); setCode(s.source_code); }
    setSubResult(s); setRunResult(null); setBottomTab("result");
  };

  const inspectFromFeed = async (s) => {
    await openProblem(s.problem_slug);
    if (s.source_code) { setLang(s.language); setCode(s.source_code); }
    setSubResult(s); setRunResult(null); setBottomTab("result");
  };

  const go = (nextPage, hash) => {
    setPage(nextPage);
    window.location.hash = hash;
  };

  return (
    <div className="h-full flex flex-col">
      <Toast toast={toast} onClose={() => setToast(null)} />

      {/* Translucent Navbar */}
      <header className="h-13 px-5 py-2 bg-[#050505]/90 backdrop-blur-md border-b border-white/[0.07] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-6">
          <button onClick={() => go("problems", "#/problems")} className="flex items-center gap-2 font-bold text-white tracking-tight">
            <span className="w-7 h-7 rounded-lg bg-gradient-to-br from-blue-500 to-emerald-500 flex items-center justify-center shadow-md shadow-blue-900/40">
              <Zap className="w-4 h-4 text-white" />
            </span>
            <span>Online Judge</span>
          </button>

          <nav className="flex items-center gap-1 text-xs font-medium">
            <button onClick={() => go("problems", "#/problems")}
              className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition ${page === "problems" ? "bg-white/[0.09] text-white" : "text-zinc-400 hover:text-white"}`}>
              <Code2 className="w-3.5 h-3.5" /> Problems
            </button>
            <button onClick={() => go("submissions", "#/submissions")}
              className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition ${page === "submissions" ? "bg-white/[0.09] text-white" : "text-zinc-400 hover:text-white"}`}>
              <Activity className="w-3.5 h-3.5" /> Submissions
            </button>
            {problem && (
              <button onClick={() => go("solve", `#/problems/${problem.slug}`)}
                className={`px-3 py-1.5 rounded-lg max-w-[160px] truncate transition ${page === "solve" ? "bg-blue-600/20 text-blue-300 border border-blue-500/30" : "text-zinc-400 hover:text-white"}`}>
                {problem.title}
              </button>
            )}
            {token && (
              <button onClick={() => openProfile()}
                className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition ${page === "profile" ? "bg-white/[0.09] text-white" : "text-zinc-400 hover:text-white"}`}>
                <User className="w-3.5 h-3.5" /> Profile
              </button>
            )}
            {token && role === "ADMIN" && (
              <button onClick={() => go("admin", "#/admin")}
                className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition ${page === "admin" ? "bg-white/[0.09] text-white" : "text-zinc-400 hover:text-white"}`}>
                <Shield className="w-3.5 h-3.5 text-amber-400" /> Admin
              </button>
            )}
          </nav>
        </div>

        <div className="flex items-center gap-2">
          {token ? (
            <>
              <button onClick={() => openProfile()} className="px-3 py-1.5 text-xs rounded-xl bg-white/[0.05] hover:bg-white/[0.09] border border-white/[0.08] text-zinc-200 flex items-center gap-2 transition">
                <span className="w-4 h-4 rounded-full bg-gradient-to-br from-blue-500 to-emerald-500 text-[10px] font-bold flex items-center justify-center text-white uppercase">
                  {username[0]}
                </span>
                @{username}
              </button>
              <button onClick={logout} title="Logout" className="p-2 rounded-xl text-zinc-400 hover:text-white hover:bg-white/[0.05] transition">
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </>
          ) : (
            <>
              <button onClick={() => { setAuthErr(""); setAuthModal("login"); }}
                className="px-3.5 py-1.5 text-xs rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-zinc-200 transition">
                Sign In
              </button>
              <button onClick={() => { setAuthErr(""); setAuthModal("register"); }}
                className="px-3.5 py-1.5 text-xs rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-medium shadow-md shadow-blue-900/40 transition">
                Sign Up
              </button>
            </>
          )}
        </div>
      </header>

      {page === "problems" && <ProblemsPage problems={problems} onSelect={openProblem} />}
      {page === "submissions" && <SubmissionsPage onOpenProblem={openProblem} onInspectSubmission={inspectFromFeed} />}
      {page === "profile" && <ProfilePage profile={profile} username={username} onBack={() => go("problems", "#/problems")} onOpenProblem={openProblem} />}
      {page === "admin" && <AdminPage token={token} onCreated={loadProblems} showToast={showToast} />}
      {page === "solve" && problem && (
        <SolvePage
          problem={problem} submissions={submissions} token={token}
          lang={lang} setLang={changeLang} code={code} setCode={updateCode}
          customCases={customCases} setCustomCases={setCustomCases}
          busy={busy} waitMsg={waitMsg} stage={stage} liveCases={liveCases}
          runResult={runResult} subResult={subResult}
          onRun={doRun} onSubmit={doSubmit} onOpenSubmission={openSubmission}
          bottomTab={bottomTab} setBottomTab={setBottomTab}
        />
      )}

      {/* Auth Modal with Tab Switcher */}
      {authModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setAuthModal(null)}>
          <form onSubmit={handleAuth} onClick={(e) => e.stopPropagation()}
            className="animate-slide-in w-88 max-w-sm w-full bg-[#0f0f0f] border border-white/[0.1] rounded-2xl p-6 space-y-4 shadow-2xl">
            <div className="flex justify-between items-center">
              <div className="flex p-1 rounded-xl bg-[#000000] border border-white/[0.06] text-xs font-medium">
                <button type="button" onClick={() => { setAuthErr(""); setAuthModal("login"); }}
                  className={`px-3 py-1.5 rounded-lg transition ${authModal === "login" ? "bg-white/[0.1] text-white" : "text-zinc-400"}`}>
                  Sign In
                </button>
                <button type="button" onClick={() => { setAuthErr(""); setAuthModal("register"); }}
                  className={`px-3 py-1.5 rounded-lg transition ${authModal === "register" ? "bg-white/[0.1] text-white" : "text-zinc-400"}`}>
                  Register
                </button>
              </div>
              <button type="button" onClick={() => setAuthModal(null)} className="text-zinc-400 hover:text-white p-1">
                <X className="w-4 h-4" />
              </button>
            </div>

            {authErr && <div className="text-xs text-rose-300 bg-rose-950/40 p-2.5 rounded-xl border border-rose-500/30">{authErr}</div>}

            <input required placeholder="Username" value={authForm.username} onChange={(e) => setAuthForm({ ...authForm, username: e.target.value })}
              className="w-full px-3.5 py-2.5 text-sm rounded-xl bg-[#000000] border border-white/[0.08] text-zinc-100 focus:outline-none focus:border-blue-500/70" />
            {authModal === "register" && (
              <input required type="email" placeholder="Email" value={authForm.email} onChange={(e) => setAuthForm({ ...authForm, email: e.target.value })}
                className="w-full px-3.5 py-2.5 text-sm rounded-xl bg-[#000000] border border-white/[0.08] text-zinc-100 focus:outline-none focus:border-blue-500/70" />
            )}
            <input required type="password" placeholder="Password" value={authForm.password} onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
              className="w-full px-3.5 py-2.5 text-sm rounded-xl bg-[#000000] border border-white/[0.08] text-zinc-100 focus:outline-none focus:border-blue-500/70" />
            <button type="submit" className="w-full py-2.5 text-sm font-semibold rounded-xl bg-blue-600 hover:bg-blue-500 text-white shadow-lg shadow-blue-900/30 transition">
              {authModal === "login" ? "Sign In" : "Create Account"}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
