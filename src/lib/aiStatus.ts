/*
  Is a model actually usable, not just configured?

  A key can be bound and still be useless — rejected, out of credit, or pointed
  at an endpoint that is down. `/api/ai/status` answers that, and `?probe=1`
  makes one tiny call to prove it. The probe result is cached for a session so a
  page visit costs at most one extra call, and the provider's own words are kept
  so the app can say "no credits remaining" instead of "something went wrong".
*/

export type ModelStatus = {
  configured: boolean
  /** True only when the model answered a real request. */
  ok: boolean
  model: string | null
  /** The provider's message when the probe failed. */
  error?: string
}

const CACHE_KEY = 'examsai:model-status'
const TTL_MS = 10 * 60 * 1000

function read(): (ModelStatus & { at: number }) | null {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const value = JSON.parse(raw) as ModelStatus & { at?: number }
    if (typeof value?.at !== 'number' || Date.now() - value.at > TTL_MS) return null
    return value as ModelStatus & { at: number }
  } catch {
    return null
  }
}

function write(status: ModelStatus) {
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify({ ...status, at: Date.now() }))
  } catch {
    /* private mode: the answer is still used for this page */
  }
}

const DOWN: ModelStatus = { configured: false, ok: false, model: null }

/** One probe per session, cached; never throws. */
export async function checkModel(): Promise<ModelStatus> {
  const cached = read()
  if (cached) return cached

  try {
    const res = await fetch('/api/ai/status?probe=1')
    if (!res.ok) return DOWN
    const data = (await res.json()) as { configured?: boolean; probe?: string; model?: string | null; error?: string }
    const status: ModelStatus = {
      configured: !!data.configured,
      ok: !!data.configured && data.probe === 'ok',
      model: data.model ?? null,
      error: data.error,
    }
    write(status)
    return status
  } catch {
    return DOWN
  }
}
