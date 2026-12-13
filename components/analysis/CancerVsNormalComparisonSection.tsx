"use client"

import { useMemo } from "react"
import { Microscope, Scale } from "lucide-react"
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { EvidenceBadge } from "@/components/ui/EvidenceBadge"
import {
  buildCancerVsNormalComparison,
  CELLULAR_ENDPOINTS,
  INSUFFICIENT_SELECTIVITY_MESSAGE,
  type CancerVsNormalComparison,
} from "@/lib/comparison/cancerVsNormal"
import type { CellLineRecord, LabDataset, PredictionRun } from "@/lib/domain/models"

export interface CancerVsNormalComparisonSectionProps {
  cellLines: CellLineRecord[]
  predictions: PredictionRun[]
  datasets: LabDataset[]
}

export function CancerVsNormalComparisonSection({
  cellLines,
  predictions,
  datasets,
}: CancerVsNormalComparisonSectionProps) {
  const comparison: CancerVsNormalComparison = useMemo(
    () => buildCancerVsNormalComparison({ cellLines, predictions, datasets }),
    [cellLines, predictions, datasets],
  )

  const calculatedSi = comparison.selectivityAssessments.filter((a) => a.status === "calculated")

  // Group concentration-dependent differences by endpoint for optional line chart visualization
  const primaryChartGroup = useMemo(() => {
    for (const ep of CELLULAR_ENDPOINTS) {
      const rows = comparison.concentrationDifferences
        .filter((r) => r.endpoint === ep.id)
        .sort((a, b) => a.concentration - b.concentration)
      if (rows.length >= 2) {
        return {
          endpointLabel: ep.label,
          parameter: rows[0]!.parameter,
          valueUnit: rows[0]!.valueUnit,
          concentrationUnit: rows[0]!.concentrationUnit,
          cancerName: rows[0]!.cancerCellLineName,
          normalName: rows[0]!.normalCellLineName,
          data: rows.map((r) => ({
            concentration: `${r.concentration} ${r.concentrationUnit}`,
            cancer: r.cancerValue,
            normal: r.normalValue,
          })),
        }
      }
    }
    return null
  }, [comparison.concentrationDifferences])

  const activeEndpoints = useMemo(() => {
    return CELLULAR_ENDPOINTS.filter((ep) => {
      const hasPred =
        comparison.predictionsByModel.cancer.some((p) => p.endpoint === ep.id) ||
        comparison.predictionsByModel.normal.some((p) => p.endpoint === ep.id)
      const hasExp =
        comparison.experimentalByModel.cancer.some((e) => e.endpoint === ep.id) ||
        comparison.experimentalByModel.normal.some((e) => e.endpoint === ep.id)
      return hasPred || hasExp
    })
  }, [comparison])

  return (
    <section
      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-5 space-y-5"
      aria-labelledby="cancer-vs-normal-heading"
    >
      <header className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
            <Scale size={13} aria-hidden />
            Comparative Cellular Assessment
          </p>
          <h2 id="cancer-vs-normal-heading" className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Cancer vs. Normal Cell Comparison
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-2xl">
            Compares selected hepatocellular carcinoma models against normal human liver cell models separately across computational simulations and experimental laboratory measurements.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {comparison.cancerCellLines.length > 0 ? (
            comparison.cancerCellLines.map((cl) => (
              <span
                key={cl.id}
                className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-800 dark:text-amber-300"
              >
                <Microscope size={11} aria-hidden />
                {cl.name} · Cancer
              </span>
            ))
          ) : (
            <span className="inline-flex items-center rounded-full border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] text-slate-500">
              No cancer model selected
            </span>
          )}
          {comparison.normalCellLines.length > 0 ? (
            comparison.normalCellLines.map((cl) => (
              <span
                key={cl.id}
                className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300"
              >
                <Microscope size={11} aria-hidden />
                {cl.name} · Normal
              </span>
            ))
          ) : (
            <span className="inline-flex items-center rounded-full border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] text-slate-500">
              No normal liver model selected
            </span>
          )}
        </div>
      </header>

      {/* Selectivity Index (SI) Summary */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
              Selectivity Index (SI)
            </h3>
            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
              SI = IC50 (normal) / IC50 (cancer)
            </span>
          </div>
          {calculatedSi.length > 0 ? <EvidenceBadge type="EXPERIMENTAL" /> : null}
        </div>

        {calculatedSi.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            {calculatedSi.map((item) => (
              <div
                key={`${item.endpoint}-${item.cancerCellLineName}-${item.normalCellLineName}`}
                className="rounded-lg border border-emerald-500/30 bg-white dark:bg-slate-900 p-3 space-y-1"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    {item.endpointLabel} · {item.normalCellLineName} vs. {item.cancerCellLineName}
                  </span>
                  <span className="text-base font-extrabold text-emerald-700 dark:text-emerald-400 font-mono">
                    SI = {item.selectivityIndex}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Normal ({item.normalCellLineName}): IC50 {item.normalIc50} {item.unit} · Cancer ({item.cancerCellLineName}): IC50 {item.cancerIc50} {item.unit}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-600 dark:text-slate-400">
            {INSUFFICIENT_SELECTIVITY_MESSAGE}{" "}
            <span className="text-slate-500">
              Selectivity index is calculated only when valid, compatible experimental IC50 values are recorded for both a cancer cell line and a normal liver cell line under the same assay.
            </span>
          </p>
        )}
      </div>

      {/* Model-by-Model Comparison Table */}
      {activeEndpoints.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <th className="py-2 pr-3 font-semibold">Endpoint</th>
                <th className="py-2 px-3 font-semibold">Cancer Model · Prediction</th>
                <th className="py-2 px-3 font-semibold">Normal Model · Prediction</th>
                <th className="py-2 px-3 font-semibold">Cancer Model · Experimental</th>
                <th className="py-2 pl-3 font-semibold">Normal Model · Experimental</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {activeEndpoints.map((ep) => {
                const cPreds = comparison.predictionsByModel.cancer.filter((p) => p.endpoint === ep.id)
                const nPreds = comparison.predictionsByModel.normal.filter((p) => p.endpoint === ep.id)
                const cExps = comparison.experimentalByModel.cancer.filter((e) => e.endpoint === ep.id)
                const nExps = comparison.experimentalByModel.normal.filter((e) => e.endpoint === ep.id)
                return (
                  <tr key={ep.id} className="align-top">
                    <td className="py-2.5 pr-3 font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                      {ep.label}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                      {cPreds.length > 0 ? (
                        <div className="space-y-1">
                          {cPreds.map((p) => (
                            <div key={p.runId}>
                              <span className="font-medium text-amber-700 dark:text-amber-300">{p.cellLineName}:</span>{" "}
                              {p.summaryText}{" "}
                              <span className="text-[10px] uppercase text-slate-400">({p.evidenceClass})</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <span className="text-slate-400">Not recorded</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                      {nPreds.length > 0 ? (
                        <div className="space-y-1">
                          {nPreds.map((p) => (
                            <div key={p.runId}>
                              <span className="font-medium text-emerald-700 dark:text-emerald-300">{p.cellLineName}:</span>{" "}
                              {p.summaryText}{" "}
                              <span className="text-[10px] uppercase text-slate-400">({p.evidenceClass})</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <span className="text-slate-400">Not recorded</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 dark:text-slate-200">
                      {cExps.length > 0 ? (
                        <div className="space-y-1">
                          {cExps.map((e) => (
                            <div key={e.datasetId}>
                              <span className="font-medium text-amber-700 dark:text-amber-300">{e.cellLineName}:</span>{" "}
                              {e.summaryText}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <span className="text-slate-400">Not recorded</span>
                      )}
                    </td>
                    <td className="py-2.5 pl-3 text-slate-700 dark:text-slate-200">
                      {nExps.length > 0 ? (
                        <div className="space-y-1">
                          {nExps.map((e) => (
                            <div key={e.datasetId}>
                              <span className="font-medium text-emerald-700 dark:text-emerald-300">{e.cellLineName}:</span>{" "}
                              {e.summaryText}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <span className="text-slate-400">Not recorded</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          No cell-line-specific predictions or experimental cellular measurements have been recorded yet.
        </p>
      )}

      {/* Concentration-Dependent Experimental Differences + Chart */}
      {comparison.concentrationDifferences.length > 0 ? (
        <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
              Experimental Concentration-Dependent Comparison
            </h3>
            <EvidenceBadge type="EXPERIMENTAL" />
          </div>

          {primaryChartGroup ? (
            <div className="h-[220px] w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 p-3">
              <p className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                {primaryChartGroup.endpointLabel} · {primaryChartGroup.parameter} ({primaryChartGroup.valueUnit || "value"})
              </p>
              <ResponsiveContainer width="100%" height={175}>
                <LineChart data={primaryChartGroup.data} margin={{ top: 6, right: 16, left: 0, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.25} />
                  <XAxis dataKey="concentration" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Line
                    type="monotone"
                    dataKey="cancer"
                    name={`${primaryChartGroup.cancerName} (Cancer)`}
                    stroke="#d97706"
                    strokeWidth={2}
                    dot={{ r: 3.5 }}
                  />
                  <Line
                    type="monotone"
                    dataKey="normal"
                    name={`${primaryChartGroup.normalName} (Normal)`}
                    stroke="#059669"
                    strokeWidth={2}
                    dot={{ r: 3.5 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : null}

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500">
                  <th className="py-1.5 pr-3">Endpoint</th>
                  <th className="py-1.5 px-3">Concentration</th>
                  <th className="py-1.5 px-3">Cancer Response</th>
                  <th className="py-1.5 px-3">Normal Response</th>
                  <th className="py-1.5 pl-3">Difference (Cancer − Normal)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {comparison.concentrationDifferences.map((row, idx) => (
                  <tr key={`${row.endpoint}-${row.concentration}-${idx}`}>
                    <td className="py-1.5 pr-3 font-medium text-slate-800 dark:text-slate-200">{row.endpointLabel}</td>
                    <td className="py-1.5 px-3 font-mono text-slate-600 dark:text-slate-300">
                      {row.concentration} {row.concentrationUnit}
                    </td>
                    <td className="py-1.5 px-3 text-amber-800 dark:text-amber-300 font-mono">
                      {row.cancerCellLineName}: {row.cancerValue}
                      {row.valueUnit ? ` ${row.valueUnit}` : ""}
                    </td>
                    <td className="py-1.5 px-3 text-emerald-800 dark:text-emerald-300 font-mono">
                      {row.normalCellLineName}: {row.normalValue}
                      {row.valueUnit ? ` ${row.valueUnit}` : ""}
                    </td>
                    <td className="py-1.5 pl-3 font-mono font-semibold text-slate-800 dark:text-slate-200">
                      {row.difference > 0 ? `+${row.difference}` : row.difference}
                      {row.valueUnit ? ` ${row.valueUnit}` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* Missing Data & Scientific Limitations */}
      {comparison.missingNotes.length > 0 ? (
        <div className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 px-3.5 py-2.5 text-[11.5px] text-slate-500 dark:text-slate-400 space-y-1">
          <p className="font-semibold text-slate-600 dark:text-slate-300">Comparison Limitations</p>
          <ul className="list-disc pl-4 space-y-0.5">
            {comparison.missingNotes.map((note, idx) => (
              <li key={idx}>{note}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}
