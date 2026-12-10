"use client";

import * as React from "react";
import { useLocale, useTranslations } from "next-intl";
import { ArrowDownRight, BookOpen, CheckCircle2, ChevronDown, CircleAlert, ClipboardCheck } from "lucide-react";

import { cn } from "@/lib/utils";
import { countInspectionFindings, getInspectionFindings, type InspectionRun } from "./inspection-data";

export function InspectionReport({ run }: { run: InspectionRun }) {
  const t = useTranslations("PcdInspection");
  const locale = useLocale();
  const findings = getInspectionFindings();
  const counts = countInspectionFindings(findings);
  const [expanded, setExpanded] = React.useState<string | null>(null);
  const scopeLabel = t("scenarioIssues");

  return (
    <div className="mx-auto w-full max-w-[1200px] space-y-5 p-5 lg:p-7">
      <div className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 px-6 py-5 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="grid size-11 place-items-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-950 dark:text-blue-300"><ClipboardCheck className="size-6" /></div>
            <div>
              <p className="text-[10px] font-semibold tracking-[0.22em] text-slate-400">PCD / INSPECTION RECORD</p>
              <h2 className="mt-1 text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">{t("reportTitle")}</h2>
            </div>
          </div>
          <span className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-[11px] font-medium text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">{t("complete")}</span>
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 px-6 py-5 text-xs xl:grid-cols-4">
          {[[t("reportDocument"), run.name], [t("reportScenario"), scopeLabel], [t("reportNumber"), run.id], [t("reportTime"), new Date(run.startedAt).toLocaleString(locale, { hour12: false })]].map(([label, value]) => (
            <div key={label} className="min-w-0"><dt className="mb-1.5 text-slate-400">{label}</dt><dd className="break-words font-medium leading-relaxed text-slate-700 dark:text-slate-200">{value}</dd></div>
          ))}
        </dl>
        <p className="border-t border-slate-100 px-6 py-3 text-[11px] leading-relaxed text-slate-400 dark:border-slate-800">{t("associationNote")}</p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
        <div className="flex items-center gap-2 text-sm font-medium text-slate-700 dark:text-slate-200">
          {counts.issues ? <CircleAlert className="size-4 text-amber-600" /> : <CheckCircle2 className="size-4 text-emerald-600" />}
          {t(counts.issues ? "reportIssues" : "reportConclusion")}
        </div>
        <div className="flex items-center gap-2 text-[11px]">
          <span className={cn("rounded-md px-2.5 py-1", counts.issues ? "bg-rose-50 text-rose-700 dark:bg-rose-950 dark:text-rose-200" : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-200")}>{counts.issues ? t("issueCount", { count: counts.issues }) : t("noIssues")}</span>
          <span className="rounded-md bg-amber-50 px-2.5 py-1 text-amber-700 dark:bg-amber-950 dark:text-amber-200">{t("reviewCount", { count: counts.reviews })}</span>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
        <table className="w-full table-fixed text-left text-xs leading-relaxed">
          <colgroup><col className="w-[27%]" /><col className="w-[36%]" /><col className="w-[37%]" /></colgroup>
          <thead className="sticky top-0 z-10 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-slate-800 dark:text-slate-300"><tr>{(["originalColumn", "issueColumn", "evidenceColumn"] as const).map((key) => <th key={key} className="border-b border-slate-200 px-4 py-3.5 dark:border-slate-700 lg:px-5">{t(key)}</th>)}</tr></thead>
          <tbody>
            {findings.map((finding, index) => (
              <tr key={finding.id} className="animate-in fade-in slide-in-from-bottom-1 align-top duration-300 motion-reduce:animate-none" style={{ animationDelay: `${index * 90}ms`, animationFillMode: "both" }}>
                <td className="border-b border-r border-slate-100 px-4 py-5 dark:border-slate-800 lg:px-5">
                  <div className="mb-2.5 flex flex-wrap items-center gap-2 text-[10px] text-slate-400"><span className="font-mono">{String(index + 1).padStart(2, "0")}</span><span>{finding.location}</span></div>
                  <p className="whitespace-pre-wrap break-words font-medium leading-7 text-slate-800 dark:text-slate-100">{finding.original}</p>
                </td>
                <td className="border-b border-r border-slate-100 px-4 py-5 dark:border-slate-800 lg:px-5">
                  <span className={cn("mb-2.5 inline-flex rounded border px-1.5 py-0.5 text-[10px] font-medium", finding.level === "issue" ? "border-rose-100 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-200" : "border-amber-100 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200")}>{t(finding.level === "issue" ? "tagIssue" : "tagReview")}</span>
                  <h3 className="mb-2 font-semibold text-slate-800 dark:text-slate-100">{finding.title}</h3>
                  <p className="text-slate-500 dark:text-slate-400">{finding.detail}</p>
                  <div className="mt-3 flex gap-1.5 text-[11px] text-slate-600 dark:text-slate-300"><ArrowDownRight className="mt-0.5 size-3 shrink-0" /><p><span className="font-medium">{t("suggestion")} · </span>{finding.suggestion}</p></div>
                </td>
                <td className="border-b border-slate-100 px-4 py-5 dark:border-slate-800 lg:px-5">
                  <div className="mb-2 flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200"><BookOpen className="size-3.5 shrink-0 text-blue-500" />{finding.sourceTitle}</div>
                  <p className="text-[11px] text-slate-500">{finding.sourceLocation}</p>
                  <span className="mt-2 inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">{finding.sourceType}</span>
                  <button type="button" aria-expanded={expanded === finding.id} aria-controls={`evidence-${finding.id}`} onClick={() => setExpanded(expanded === finding.id ? null : finding.id)} className="mt-3 flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:text-blue-800 focus-visible:outline-blue-500 dark:text-blue-400">
                    {t(expanded === finding.id ? "hideEvidence" : "viewEvidence")}<ChevronDown className={cn("size-3 transition-transform", expanded === finding.id && "rotate-180")} />
                  </button>
                  {expanded === finding.id && <div id={`evidence-${finding.id}`} className="mt-3 space-y-2 border-l-2 border-blue-200 pl-3 text-[11px]"><p className="text-slate-700 dark:text-slate-200">{finding.sourceExcerpt}</p><p className="text-slate-400">{finding.sourceNote}</p></div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex items-center justify-between px-5 py-3 text-[10px] text-slate-400"><span>{t("resultDraft")}</span><span className="font-mono">PCD · QA / 01</span></div>
      </div>
    </div>
  );
}
