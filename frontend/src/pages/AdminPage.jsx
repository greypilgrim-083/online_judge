import { useState } from "react";

export default function AdminPage({ token, onCreated, showToast }) {
  const [form, setForm] = useState({
    slug: "", title: "", statement_md: "", difficulty: "EASY",
    time_limit_ms: 2000, memory_limit_mb: 256, ref_python: "",
  });
  const [tcSlug, setTcSlug] = useState("");
  const [cases, setCases] = useState([{ input: "", output: "", is_sample: true }]);
  const [genCode, setGenCode] = useState("def generate(i):\n    a = random.randint(1, 1000)\n    b = random.randint(1, 1000)\n    return f\"{a} {b}\\n\"\n");
  const [genCount, setGenCount] = useState(10);
  const [genSample, setGenSample] = useState("1 2\n");

  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };

  const createProblem = async (e) => {
    e.preventDefault();
    const payload = {
      slug: form.slug, title: form.title, statement_md: form.statement_md,
      difficulty: form.difficulty, time_limit_ms: Number(form.time_limit_ms),
      memory_limit_mb: Number(form.memory_limit_mb),
      solutions: form.ref_python.trim() ? { python3: form.ref_python } : null,
    };
    const r = await fetch("/admin/problems", { method: "POST", headers, body: JSON.stringify(payload) });
    const data = await r.json();
    if (!r.ok) return showToast(data.detail || "Create failed", "error");
    setTcSlug(form.slug);
    showToast(`Created ${form.slug} (DRAFT)`, "ok");
    onCreated();
  };

  const uploadCases = async () => {
    const r = await fetch(`/admin/problems/${tcSlug}/testcases`, {
      method: "POST", headers, body: JSON.stringify({ cases }),
    });
    const data = await r.json();
    if (!r.ok) return showToast(data.detail || "Upload failed", "error");
    showToast(`Uploaded ${data.total_cases} cases (v${data.version})`, "ok");
  };

  const generateCases = async () => {
    const r = await fetch(`/admin/problems/${tcSlug}/generate-testcases`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        generator_code: genCode,
        count: Number(genCount),
        sample_inputs: genSample.trim() ? [genSample] : [],
      }),
    });
    const data = await r.json();
    if (!r.ok) return showToast(data.detail || "Generate failed", "error");
    showToast(`Generated ${data.total_cases} cases (v${data.version})`, "ok");
  };

  const publish = async () => {
    const r = await fetch(`/admin/problems/${tcSlug}`, {
      method: "PATCH", headers, body: JSON.stringify({ status: "PUBLISHED" }),
    });
    const data = await r.json();
    if (!r.ok) return showToast(data.detail || "Publish failed", "error");
    showToast(`Published ${tcSlug}!`, "ok");
    onCreated();
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 max-w-4xl w-full mx-auto space-y-6">
      <h1 className="text-2xl font-bold text-white">Admin — Author Problem</h1>

      <form onSubmit={createProblem} className="bg-[#111111] border border-neutral-800 rounded-xl p-5 space-y-3 text-sm">
        <div className="grid grid-cols-2 gap-3">
          <input required placeholder="slug (e.g. two-sum)" value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })}
            className="px-3 py-2 rounded-lg bg-[#080808] border border-neutral-700" />
          <input required placeholder="Title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })}
            className="px-3 py-2 rounded-lg bg-[#080808] border border-neutral-700" />
        </div>
        <div className="grid grid-cols-3 gap-3">
          <select value={form.difficulty} onChange={(e) => setForm({ ...form, difficulty: e.target.value })}
            className="px-3 py-2 rounded-lg bg-[#080808] border border-neutral-700">
            <option value="EASY">EASY</option><option value="MEDIUM">MEDIUM</option><option value="HARD">HARD</option>
          </select>
          <input type="number" placeholder="Time ms" value={form.time_limit_ms} onChange={(e) => setForm({ ...form, time_limit_ms: e.target.value })}
            className="px-3 py-2 rounded-lg bg-[#080808] border border-neutral-700" />
          <input type="number" placeholder="Memory MB" value={form.memory_limit_mb} onChange={(e) => setForm({ ...form, memory_limit_mb: e.target.value })}
            className="px-3 py-2 rounded-lg bg-[#080808] border border-neutral-700" />
        </div>
        <textarea required rows={3} placeholder="Problem statement (Markdown)..." value={form.statement_md}
          onChange={(e) => setForm({ ...form, statement_md: e.target.value })}
          className="w-full px-3 py-2 rounded-lg bg-[#080808] border border-neutral-700" />
        <textarea rows={3} placeholder="Author Python3 reference solution (optional, used by /run)..." value={form.ref_python}
          onChange={(e) => setForm({ ...form, ref_python: e.target.value })}
          className="w-full px-3 py-2 rounded-lg bg-[#080808] border border-neutral-700 font-mono text-xs" />
        <button type="submit" className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold">1. Create Draft</button>
      </form>

      <div className="bg-[#111111] border border-neutral-800 rounded-xl p-5 space-y-3 text-sm">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-white">2. Upload Testcases & Publish</h2>
          <input placeholder="problem slug" value={tcSlug} onChange={(e) => setTcSlug(e.target.value)}
            className="px-3 py-1 text-xs rounded-lg bg-[#080808] border border-neutral-700" />
        </div>
        {cases.map((c, i) => (
          <div key={i} className="grid grid-cols-2 gap-2 text-xs font-mono">
            <textarea rows={2} placeholder={`Case ${i + 1} input`} value={c.input} onChange={(e) => {
              const copy = [...cases]; copy[i].input = e.target.value; setCases(copy);
            }} className="p-2 rounded bg-[#080808] border border-neutral-700" />
            <div className="flex flex-col gap-1">
              <textarea rows={2} placeholder={`Case ${i + 1} output`} value={c.output} onChange={(e) => {
                const copy = [...cases]; copy[i].output = e.target.value; setCases(copy);
              }} className="p-2 rounded bg-[#080808] border border-neutral-700" />
              <label className="flex items-center gap-1.5 text-neutral-400">
                <input type="checkbox" checked={c.is_sample} onChange={(e) => {
                  const copy = [...cases]; copy[i].is_sample = e.target.checked; setCases(copy);
                }} /> Sample case
              </label>
            </div>
          </div>
        ))}
        <div className="flex gap-2">
          <button type="button" onClick={() => setCases([...cases, { input: "", output: "", is_sample: false }])}
            className="px-3 py-1.5 rounded-lg bg-neutral-800 text-xs">+ Add Case</button>
          <button type="button" onClick={uploadCases} className="px-4 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold">Upload Cases</button>
          <button type="button" onClick={publish} className="px-4 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold">3. Publish</button>
        </div>
      </div>
      <div className="bg-[#111111] border border-neutral-800 rounded-xl p-5 space-y-3 text-sm">
        <h2 className="font-semibold text-white">Auto-Generate Testcases (Generator + Reference Solution)</h2>
        <div className="grid grid-cols-2 gap-3 text-xs">
          <input placeholder="problem slug" value={tcSlug} onChange={(e) => setTcSlug(e.target.value)}
            className="px-3 py-2 rounded-lg bg-[#080808] border border-neutral-700" />
          <input type="number" min="1" max="100" placeholder="count" value={genCount} onChange={(e) => setGenCount(e.target.value)}
            className="px-3 py-2 rounded-lg bg-[#080808] border border-neutral-700" />
        </div>
        <textarea rows={2} placeholder="Sample input (optional)" value={genSample} onChange={(e) => setGenSample(e.target.value)}
          className="w-full p-2.5 rounded-lg bg-[#080808] border border-neutral-700 font-mono text-xs" />
        <textarea rows={5} value={genCode} onChange={(e) => setGenCode(e.target.value)}
          className="w-full p-2.5 rounded-lg bg-[#080808] border border-neutral-700 font-mono text-xs" />
        <button type="button" onClick={generateCases} className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold">
          Generate & Upload Cases
        </button>
      </div>
    </div>
  );
}
