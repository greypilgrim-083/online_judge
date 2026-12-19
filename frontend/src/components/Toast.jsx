import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";

export default function Toast({ toast, onClose }) {
  if (!toast) return null;
  const cfg = {
    warn: { cls: "bg-amber-950/90 border-amber-500/40 text-amber-100", Icon: AlertTriangle, iconCls: "text-amber-400" },
    error: { cls: "bg-rose-950/90 border-rose-500/40 text-rose-100", Icon: XCircle, iconCls: "text-rose-400" },
    ok: { cls: "bg-emerald-950/90 border-emerald-500/40 text-emerald-100", Icon: CheckCircle2, iconCls: "text-emerald-400" },
    info: { cls: "bg-zinc-900/95 border-blue-500/40 text-zinc-100", Icon: Info, iconCls: "text-blue-400" },
  }[toast.type || "info"];

  const { Icon } = cfg;
  return (
    <div className={`animate-slide-in fixed top-16 right-5 z-50 max-w-sm px-4 py-3 rounded-xl border shadow-2xl shadow-black/50 flex items-center gap-3 text-sm backdrop-blur-md ${cfg.cls}`}>
      <Icon className={`w-4 h-4 shrink-0 ${cfg.iconCls}`} />
      <span className="flex-1 leading-snug">{toast.msg}</span>
      <button onClick={onClose} className="opacity-60 hover:opacity-100 transition p-0.5">
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
