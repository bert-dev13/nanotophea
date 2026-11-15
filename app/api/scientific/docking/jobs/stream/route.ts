import { getSessionUserFromRequest } from "@/lib/auth/session"
import { listDockingJobs, resumeDockingQueue } from "@/services/docking/jobs"

// Ensure recovery runs as soon as any client opens the job stream.

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

/** Server-Sent Events for docking job status — keeps the UI live without full library reloads. */
export async function GET(request: Request) {
  const user = await getSessionUserFromRequest(request)
  if (!user) return new Response("Sign in to use docking.", { status: 401 })
  const studyId = new URL(request.url).searchParams.get("studyId")?.trim()
  if (!studyId) return new Response("Study is required.", { status: 400 })

  const encoder = new TextEncoder()
  let closed = false
  let timer: ReturnType<typeof setInterval> | null = null
  let ping: ReturnType<typeof setInterval> | null = null
  let lastPayload = ""

  // Kick recovery immediately when the docking UI (re)connects after refresh/restart.
  void resumeDockingQueue(studyId).catch(() => {
    /* list path below also recovers */
  })

  const shutdown = () => {
    if (closed) return
    closed = true
    if (timer) {
      clearInterval(timer)
      timer = null
    }
    if (ping) {
      clearInterval(ping)
      ping = null
    }
  }

  request.signal.addEventListener("abort", shutdown, { once: true })

  const stream = new ReadableStream({
    start(controller) {
      const safeEnqueue = (chunk: Uint8Array) => {
        if (closed) return false
        try {
          controller.enqueue(chunk)
          return true
        } catch {
          shutdown()
          try {
            controller.close()
          } catch {
            /* already closed */
          }
          return false
        }
      }

      const send = async () => {
        if (closed) return
        try {
          await resumeDockingQueue(studyId)
          if (closed) return
          const jobs = await listDockingJobs(studyId)
          if (closed) return
          const payload = JSON.stringify({
            at: new Date().toISOString(),
            jobs: jobs.map((job) => ({
              compoundId: job.compoundId,
              proteinId: job.proteinId,
              status: job.status,
              stage: job.stage,
              error: job.error,
              runId: job.runId,
            })),
          })
          if (payload === lastPayload) return
          lastPayload = payload
          safeEnqueue(encoder.encode(`event: jobs\ndata: ${payload}\n\n`))
        } catch (error) {
          if (closed) return
          const message = error instanceof Error ? error.message : "job stream error"
          safeEnqueue(encoder.encode(`event: error\ndata: ${JSON.stringify({ message })}\n\n`))
        }
      }

      void send()
      timer = setInterval(() => {
        void send()
      }, 2000)
      ping = setInterval(() => {
        safeEnqueue(encoder.encode(`: ping\n\n`))
      }, 15000)
    },
    cancel() {
      shutdown()
    },
  })

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  })
}
