import { useState } from "react";
import Editor from "@monaco-editor/react";
import ReactMarkdown from "react-markdown";
import {
  AlertTriangle, Check, CheckCircle2, Clock, Code2, Copy, Cpu,
  FileText, History, Loader2, Play, Plus, RotateCcw, Send, Terminal, X, XCircle,
} from "lucide-react";
import { DIFF_CLS, MONACO_LANG, TEMPLATES, timeAgo, VERDICT_META } from "../api";

export default function SolvePage({
  problem, submissions, token, lang, setLang, code, setCode,
  customCases, setCustomCases, busy, waitMsg, stage, liveCases, runResult, subResult,
  onRun, onSubmit, onOpenSubmission, bottomTab, setBottomTab,
}) {
  const [leftTab, setLeftTab] = useState("desc");
  const [activeCaseIdx, setActiveCaseIdx] = useState(0);
  const [resCaseIdx, setResCaseIdx] = useState(0);
  const [copiedIdx, setCopiedIdx] = useState(null);

  const copySample = (text, idx) => {
    navigator.clipboard?.writeText(text);
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx(null), 1500);
  };

  const subMeta = subResult ? VERDICT_META[subResult.verdict || subResult.status] || VERDICT_META.QUEUED : null;
  const runMeta = runResult ? VERDICT_META[runResult.verdict] || VERDICT_META.OK : null;

  return (
    <div className="flex-1 grid grid-cols-1 lg:grid-cols-2 gap-2 p-2 min-h-0 bg-[#000000]">
      {/* Left Card: Description & Submissions */}
      <div className="flex flex-col min-h-0 bg-[#0e0e0e] border border-white/[0.07] rounded-2xl overflow-hidden shadow-xl">
        <div className="flex items-center px-3 pt-2 gap-1 border-b border-white/[0.06] bg-[#141414] text-xs font-medium shrink-0">
          <button
            onClick={() => setLeftTab("desc")}
            className={`px-3 py-2 rounded-t-lg flex items-center gap-1.5 border-b-2 transition ${
              leftTab === "desc" ? "border-blue-500 text-white bg-[#0e0e0e]" : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <FileText className="w-3.5 h-3.5 text-blue-400" /> Description
          </button>
          <button
            onClick={() => setLeftTab("subs")}
            className={`px-3 py-2 rounded-t-lg flex items-center gap-1.5 border-b-2 transition ${
              leftTab === "subs" ? "border-blue-500 text-white bg-[#0e0e0e]" : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <History className="w-3.5 h-3.5 text-purple-400" /> Submissions
            <span className="px-1.5 py-0.2 rounded-full bg-white/[0.07] text-[10px] font-mono">{submissions.length}</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {leftTab === "desc" ? (
            <div>
              <div className="flex items-center gap-3 mb-3">
                <h1 className="text-xl font-bold text-white tracking-tight">{problem.title}</h1>
                <span className={`text-[11px] px-2.5 py-0.5 rounded-full border font-medium ${DIFF_CLS[problem.difficulty]}`}>
                  {problem.difficulty}
                </span>
              </div>

              <div className="flex flex-wrap gap-2 text-[11px] text-zinc-400 mb-5 font-mono">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#171717] border border-white/[0.06]">
                  <Clock className="w-3 h-3 text-blue-400" /> {(problem.time_limit_ms / 1000).toFixed(2)} s
                </span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#171717] border border-white/[0.06]">
                  <Cpu className="w-3 h-3 text-emerald-400" /> {problem.memory_limit_mb} MB
                </span>
              </div>

              <div className="text-sm text-zinc-200 leading-relaxed mb-6 space-y-3">
                <ReactMarkdown
                  components={{
                    h2: (p) => <h2 className="text-base font-semibold text-white mt-4 mb-1.5" {...p} />,
                    h3: (p) => <h3 className="text-sm font-semibold text-zinc-100 mt-3 mb-1" {...p} />,
                    ul: (p) => <ul className="list-disc pl-5 space-y-1 text-zinc-300" {...p} />,
                    ol: (p) => <ol className="list-decimal pl-5 space-y-1 text-zinc-300" {...p} />,
                    code: ({ inline, ...p }) =>
                      inline ? (
                        <code className="px-1.5 py-0.5 rounded bg-white/[0.08] font-mono text-xs text-blue-300" {...p} />
                      ) : (
                        <pre className="p-3 rounded-xl bg-[#000000] border border-white/[0.07] font-mono text-xs overflow-x-auto" {...p} />
                      ),
                    strong: (p) => <strong className="font-semibold text-white" {...p} />,
                  }}
                >
                  {problem.statement_md}
                </ReactMarkdown>
              </div>

              <div className="space-y-4">
                {(problem.sample_cases || []).map((sc, i) => (
                  <div key={i} className="bg-[#141414] border border-white/[0.07] rounded-xl p-4 text-xs">
                    <div className="flex items-center justify-between mb-2.5">
                      <span className="font-semibold text-zinc-200">Example {i + 1}</span>
                      <button
                        onClick={() => copySample(sc.input, i)}
                        className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-white transition"
                      >
                        {copiedIdx === i ? <><Check className="w-3 h-3 text-emerald-400" /> Copied</> : <><Copy className="w-3 h-3" /> Copy Input</>}
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-3 font-mono">
                      <div>
                        <div className="text-zinc-500 mb-1 text-[11px]">Input</div>
                        <pre className="bg-[#000000] p-2.5 rounded-lg border border-white/[0.06] overflow-x-auto text-zinc-200">{sc.input}</pre>
                      </div>
                      <div>
                        <div className="text-zinc-500 mb-1 text-[11px]">Output</div>
                        <pre className="bg-[#000000] p-2.5 rounded-lg border border-white/[0.06] overflow-x-auto text-zinc-200">{sc.output}</pre>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {!token && <div className="text-sm text-zinc-400 py-8 text-center">Sign in to view your submission history.</div>}
              {token && !submissions.length && <div className="text-sm text-zinc-500 py-8 text-center">No submissions for this problem yet.</div>}
              {submissions.map((s) => {
                const m = VERDICT_META[s.verdict || s.status] || VERDICT_META.QUEUED;
                return (
                  <button
                    key={s.id}
                    onClick={() => onOpenSubmission(s.id)}
                    className="w-full text-left p-3.5 rounded-xl bg-[#141414] hover:bg-[#1c1c1c] border border-white/[0.06] flex items-center justify-between text-xs transition"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className={`px-2.5 py-0.5 rounded-full border font-mono font-semibold ${m.cls}`}>{m.short}</span>
                      <span className="text-zinc-300 font-mono">{s.passed_tests}/{s.total_tests} passed</span>
                    </div>
                    <div className="text-zinc-400 flex gap-3 font-mono">
                      <span>{s.language}</span>
                      <span>{s.runtime_ms ?? "-"} ms</span>
                      <span className="text-zinc-500">{timeAgo(s.created_at)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Right Column: Editor + Console */}
      <div className="flex flex-col gap-2 min-h-0">
        {/* Editor Card */}
        <div className="flex-1 min-h-0 flex flex-col bg-[#0e0e0e] border border-white/[0.07] rounded-2xl overflow-hidden shadow-xl">
          <div className="h-11 px-3.5 bg-[#141414] border-b border-white/[0.06] flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2">
              <Code2 className="w-4 h-4 text-emerald-400" />
              <select
                value={lang}
                onChange={(e) => setLang(e.target.value)}
                className="bg-[#080808] border border-white/[0.1] rounded-lg px-2.5 py-1 text-xs font-medium text-zinc-200 focus:outline-none"
              >
                <option value="python3">Python 3</option>
                <option value="cpp20">C++ 20</option>
                <option value="nodejs">Node.js</option>
              </select>
              <button
                onClick={() => setCode(TEMPLATES[lang])}
                title="Reset template"
                className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06] transition"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                disabled={busy}
                onClick={() => { setResCaseIdx(0); onRun(); }}
                className="px-3.5 py-1.5 text-xs font-medium rounded-xl bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.08] text-zinc-100 flex items-center gap-1.5 transition disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 text-zinc-300" />}
                Run
              </button>
              <button
                disabled={busy}
                onClick={onSubmit}
                className="px-4 py-1.5 text-xs font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white shadow-lg shadow-emerald-900/30 flex items-center gap-1.5 transition disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                {busy ? "Please wait" : "Submit"}
              </button>
            </div>
          </div>

          {waitMsg && (
            <div className="px-4 py-2 bg-amber-950/60 border-b border-amber-500/30 text-amber-200 text-xs flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span>{waitMsg}</span>
            </div>
          )}

          <div className="flex-1 min-h-0 bg-[#080808] overflow-hidden">
            <Editor
              height="100%"
              language={MONACO_LANG[lang]}
              theme="oj-black"
              beforeMount={(monaco) => {
                monaco.editor.defineTheme("oj-black", {
                  base: "vs-dark",
                  inherit: true,
                  rules: [],
                  colors: { "editor.background": "#080808", "editorGutter.background": "#080808" },
                });
              }}
              value={code}
              onChange={(v) => setCode(v ?? "")}
              options={{
                minimap: { enabled: false },
                fontSize: 13,
                fontFamily: "JetBrains Mono, ui-monospace, monospace",
                tabSize: 4,
                automaticLayout: true,
                scrollBeyondLastLine: false,
                padding: { top: 12, bottom: 12 },
              }}
            />
          </div>

          <div className="h-6 px-3.5 bg-[#121212] border-t border-white/[0.05] flex items-center justify-between text-[11px] text-zinc-500 font-mono shrink-0">
            <span>Monaco Editor • {MONACO_LANG[lang]}</span>
            <span>{lang}</span>
          </div>
        </div>

        {/* Bottom Console Card */}
        <div className="h-64 flex flex-col bg-[#0e0e0e] border border-white/[0.07] rounded-2xl overflow-hidden shadow-xl shrink-0">
          <div className="flex items-center justify-between px-3 pt-2 border-b border-white/[0.06] bg-[#141414] text-xs font-medium shrink-0">
            <div className="flex gap-1">
              <button
                onClick={() => setBottomTab("cases")}
                className={`px-3 py-2 rounded-t-lg flex items-center gap-1.5 border-b-2 transition ${
                  bottomTab === "cases" ? "border-blue-500 text-white bg-[#0e0e0e]" : "border-transparent text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> Testcase
              </button>
              <button
                onClick={() => setBottomTab("result")}
                className={`px-3 py-2 rounded-t-lg flex items-center gap-1.5 border-b-2 transition ${
                  bottomTab === "result" ? "border-blue-500 text-white bg-[#0e0e0e]" : "border-transparent text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Terminal className="w-3.5 h-3.5 text-blue-400" /> Test Result
              </button>
            </div>
            {stage && (
              <span className="inline-flex items-center gap-1.5 text-xs text-blue-400 pb-2 font-mono">
                <Loader2 className="w-3 h-3 animate-spin" /> {stage}
              </span>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-3.5">
            {bottomTab === "cases" ? (
              <div>
                <div className="flex items-center gap-1.5 mb-2.5 flex-wrap">
                  {customCases.map((_, i) => (
                    <div
                      key={i}
                      className={`flex items-center rounded-lg text-xs border transition ${
                        activeCaseIdx === i ? "bg-white/[0.09] border-white/[0.15] text-white" : "bg-[#161616] border-white/[0.06] text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      <button onClick={() => setActiveCaseIdx(i)} className="px-2.5 py-1 font-medium">Case {i + 1}</button>
                      {customCases.length > 1 && (
                        <button
                          onClick={() => {
                            const next = customCases.filter((_, idx) => idx !== i);
                            setCustomCases(next);
                            setActiveCaseIdx(Math.max(0, Math.min(activeCaseIdx, next.length - 1)));
                          }}
                          className="pr-2 text-zinc-500 hover:text-rose-400"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  ))}
                  <button
                    onClick={() => { setCustomCases([...customCases, ""]); setActiveCaseIdx(customCases.length); }}
                    className="p-1.5 rounded-lg bg-[#161616] hover:bg-white/[0.08] border border-white/[0.06] text-zinc-400 hover:text-white transition"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="text-[11px] text-zinc-500 mb-1 font-mono">stdin =</div>
                <textarea
                  value={customCases[activeCaseIdx] ?? ""}
                  onChange={(e) => {
                    const copy = [...customCases];
                    copy[activeCaseIdx] = e.target.value;
                    setCustomCases(copy);
                  }}
                  rows={4}
                  className="w-full p-2.5 rounded-xl bg-[#000000] border border-white/[0.07] font-mono text-xs text-zinc-200 focus:outline-none focus:border-blue-500/70"
                />
              </div>
            ) : (
              <div>
                {!runResult && !subResult && !busy && (
                  <div className="h-32 flex flex-col items-center justify-center text-zinc-500 text-xs gap-1.5">
                    <Terminal className="w-5 h-5 opacity-40" />
                    <span>Run or Submit your code to see live test results.</span>
                  </div>
                )}

                {busy && liveCases?.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mb-3">
                    {liveCases.map((c) => {
                      const cm = VERDICT_META[c.verdict] || VERDICT_META.OK;
                      return (
                        <span key={c.case} className={`px-2 py-0.5 rounded-md border text-xs font-mono ${cm.cls}`}>
                          Case #{c.case}: {cm.short} ({c.runtime_ms}ms)
                        </span>
                      );
                    })}
                  </div>
                )}

                {runResult && runMeta && (
                  <div>
                    <div className="flex items-center gap-3 mb-3">
                      <span className={`text-base font-bold flex items-center gap-1.5 ${runResult.verdict === "AC" || runResult.verdict === "OK" ? "text-emerald-400" : "text-rose-400"}`}>
                        {runResult.verdict === "AC" || runResult.verdict === "OK" ? <CheckCircle2 className="w-4 h-4" /> : <XCircle className="w-4 h-4" />}
                        {runMeta.label}
                      </span>
                      {runResult.results?.[resCaseIdx]?.runtime_ms != null && (
                        <span className="text-xs text-zinc-400 font-mono px-2 py-0.5 rounded-md bg-white/[0.04]">
                          Runtime: {runResult.results[resCaseIdx].runtime_ms} ms
                        </span>
                      )}
                    </div>

                    {runResult.verdict === "CE" && runResult.stderr && (
                      <pre className="p-3 rounded-xl bg-rose-950/30 border border-rose-500/30 text-rose-300 font-mono text-xs whitespace-pre-wrap">{runResult.stderr}</pre>
                    )}

                    {runResult.results?.length > 0 && (
                      <div>
                        <div className="flex gap-1.5 mb-3 flex-wrap">
                          {runResult.results.map((r, i) => (
                            <button
                              key={i}
                              onClick={() => setResCaseIdx(i)}
                              className={`px-2.5 py-1 rounded-lg text-xs border flex items-center gap-1.5 transition ${
                                resCaseIdx === i ? "bg-white/[0.1] border-white/[0.18] text-white" : "bg-[#161616] border-white/[0.06] text-zinc-400 hover:text-white"
                              }`}
                            >
                              <span className={`w-1.5 h-1.5 rounded-full ${r.verdict === "AC" || r.verdict === "OK" ? "bg-emerald-400" : "bg-rose-400"}`} />
                              Case {r.case}
                            </button>
                          ))}
                        </div>
                        {(() => {
                          const c = runResult.results[resCaseIdx];
                          if (!c) return null;
                          const isOk = c.verdict === "AC" || c.verdict === "OK";
                          return (
                            <div className="space-y-2.5 text-xs font-mono">
                              {c.input !== undefined && (
                                <div>
                                  <div className="text-zinc-500 mb-1 text-[11px]">Input</div>
                                  <pre className="p-2.5 rounded-xl bg-[#000000] border border-white/[0.06] whitespace-pre-wrap text-zinc-200">{c.input}</pre>
                                </div>
                              )}
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                <div>
                                  <div className="text-zinc-500 mb-1 text-[11px]">Your Output</div>
                                  <pre className={`p-2.5 rounded-xl bg-[#000000] border whitespace-pre-wrap ${isOk ? "border-emerald-500/30 text-emerald-200" : "border-rose-500/30 text-rose-200"}`}>
                                    {c.stdout || "(empty)"}
                                  </pre>
                                </div>
                                {c.expected !== undefined && (
                                  <div>
                                    <div className="text-zinc-500 mb-1 text-[11px]">Expected Output</div>
                                    <pre className="p-2.5 rounded-xl bg-[#000000] border border-white/[0.06] whitespace-pre-wrap text-zinc-200">{c.expected}</pre>
                                  </div>
                                )}
                              </div>
                              {c.stderr && (
                                <div>
                                  <div className="text-rose-400 mb-1 text-[11px]">Stderr</div>
                                  <pre className="p-2.5 rounded-xl bg-rose-950/30 border border-rose-500/30 text-rose-300 whitespace-pre-wrap">{c.stderr}</pre>
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    )}
                  </div>
                )}

                {subResult && subMeta && (
                  <div className="space-y-3">
                    <div className="flex items-center gap-3 flex-wrap">
                      <span className={`text-base font-bold flex items-center gap-1.5 ${subResult.verdict === "AC" ? "text-emerald-400" : "text-rose-400"}`}>
                        {subResult.verdict === "AC" ? <CheckCircle2 className="w-4 h-4" /> : <XCircle className="w-4 h-4" />}
                        {subMeta.label}
                      </span>
                      {subResult.total_tests != null && (
                        <span className="text-xs text-zinc-300 font-mono px-2 py-0.5 rounded-md bg-white/[0.05]">
                          {subResult.passed_tests} / {subResult.total_tests} testcases passed
                        </span>
                      )}
                      {subResult.runtime_ms != null && (
                        <span className="text-xs text-zinc-400 font-mono">{subResult.runtime_ms} ms</span>
                      )}
                    </div>

                    {subResult.case_results?.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {subResult.case_results.map((c) => {
                          const cm = VERDICT_META[c.verdict] || VERDICT_META.OK;
                          return (
                            <span key={c.case} className={`px-2.5 py-1 rounded-lg border text-xs font-mono ${cm.cls}`}>
                              Case #{c.case}: {cm.short} ({c.runtime_ms}ms)
                            </span>
                          );
                        })}
                      </div>
                    )}

                    {subResult.error_detail && (
                      <pre className="p-3 rounded-xl bg-rose-950/30 border border-rose-500/30 text-rose-200 font-mono text-xs whitespace-pre-wrap">{subResult.error_detail}</pre>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
