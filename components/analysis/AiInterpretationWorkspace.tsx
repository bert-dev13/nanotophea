"use client"

import { useEffect, useRef, useState } from "react"
import { useResearchAssistant } from "@/components/ai/research-assistant"
import { useAuth } from "@/components/providers/AuthProvider"
import { useStudy } from "@/components/providers/StudyProvider"
import type { StructuredInterpretation } from "@/lib/ai/interpretation-schema"

const LOADING = [
  "Analyzing study evidence...",
  "Reading computational predictions",
  "Reviewing molecular docking results",
  "Analyzing laboratory evidence",
  "Comparing evidence",
  "Generating interpretation",
]

export function useIntegratedInterpretation(
  options: {
    /** Wait until Stage 06 evidence finished loading before calling the AI API. */
    enabled: boolean
    evidenceKey: string
    /** Previously saved AI interpretation from MySQL — show immediately when present. */
    initial?: StructuredInterpretation | null
    interpretationId?: string | null
  },
  onReady: (value: {
    id: string
    overall: string
    relationship: string
    limitations: string
    conclusion: string
  }) => void,
) {
  const { enabled, evidenceKey, initial = null, interpretationId = null } = options
  const { user } = useAuth()
  const { activeStudy } = useStudy()
  const assistant = useResearchAssistant()
  const requestRef = useRef(assistant.requestInterpretation)
  const readyRef = useRef(onReady)
  requestRef.current = assistant.requestInterpretation
  readyRef.current = onReady
  const [phase, setPhase] = useState(0)
  const [status, setStatus] = useState<"loading" | "ready" | "failed">(initial ? "ready" : "loading")
  const [interpretation, setInterpretation] = useState<StructuredInterpretation | null>(initial)
  const [attempt, setAttempt] = useState(0)
  const busyRef = useRef(false)
  const lastKeyRef = useRef<string | null>(null)
  const forceRef = useRef(false)

  useEffect(() => {
    if (initial && status !== "loading") {
      setInterpretation(initial)
      setStatus("ready")
    }
    // Hydrate once when a stored interpretation arrives after progressive load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial])

  useEffect(() => {
    if (status !== "loading") return
    const timer = window.setInterval(() => setPhase((current) => (current + 1) % LOADING.length), 1700)
    return () => window.clearInterval(timer)
  }, [status])

  useEffect(() => {
    if (!enabled || !activeStudy?.id || !user) return

    const force = forceRef.current
    forceRef.current = false

    // Reuse the stored interpretation when evidence has not changed and the user did not regenerate.
    if (!force && initial && lastKeyRef.current === evidenceKey) {
      setInterpretation(initial)
      setStatus("ready")
      return
    }
    if (!force && initial && lastKeyRef.current == null) {
      lastKeyRef.current = evidenceKey
      setInterpretation(initial)
      setStatus("ready")
      if (interpretationId) {
        readyRef.current({
          id: interpretationId,
          overall: initial.overallInterpretation,
          relationship: initial.computationalVsExperimental,
          limitations: initial.limitations,
          conclusion: initial.conclusion,
        })
      }
      return
    }

    let cancel = false
    busyRef.current = true
    setStatus("loading")
    setPhase(0)
    void (async () => {
      try {
        const result = await requestRef.current({ force })
        if (cancel) return
        lastKeyRef.current = evidenceKey
        setInterpretation(result.interpretation)
        setStatus("ready")
        readyRef.current({
          id: result.interpretationId,
          overall: result.interpretation.overallInterpretation,
          relationship: result.interpretation.computationalVsExperimental,
          limitations: result.interpretation.limitations,
          conclusion: result.interpretation.conclusion,
        })
      } catch {
        if (!cancel) setStatus("failed")
      } finally {
        if (!cancel) busyRef.current = false
      }
    })()
    return () => {
      cancel = true
    }
  }, [enabled, activeStudy?.id, user, evidenceKey, attempt, initial, interpretationId])

  return {
    status,
    phaseLabel: LOADING[phase],
    interpretation,
    regenerate: () => {
      if (busyRef.current) return
      busyRef.current = true
      forceRef.current = true
      setAttempt((current) => current + 1)
    },
  }
}
