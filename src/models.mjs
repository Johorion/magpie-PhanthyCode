import { BASE, SDK } from "./context.mjs"
import { contextOf as lookupContext } from "./model-context.mjs"

export function defaultEntry(id, name, vision, opts = {}) {
  const { rate = 0, free = false, context } = opts
  return {
    id,
    name,
    api: { id, url: BASE, npm: SDK },
    status: "active",
    ...(typeof context === "number" ? { limit: { context } } : {}),
    modalities: { input: vision ? ["text", "image"] : ["text"], output: ["text"] },
    tool_call: true,
    capabilities: {
      temperature: true,
      reasoning: true,
      toolcall: true,
      attachment: !!vision,
      input: { text: true, image: !!vision, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    ...(free ? { free: true } : {}),
    ...(!free && Number(rate) > 0 ? { rate: Number(rate) } : {}),
  }
}

export const MULT_BASE = 3000

const NOT_CHAT = /embed|rerank|tts|whisper/i

const IMAGE_LIKE = /(^|[-_/])(image|imagen|imagine|dall-e|flux|seedream|cogview|sdxl|stable-diffusion|wanx|kolors|hidream|banana|sensenova-u1)/i

const LIST_IMAGE_MODELS = false

export function isUsable(m) {
  const id = String(m?.id ?? "")
  if (!id) return false
  if (NOT_CHAT.test(id)) return false
  if (!LIST_IMAGE_MODELS && IMAGE_LIKE.test(id)) return false
  const tags = Array.isArray(m?.tags) ? m.tags : []
  if (tags.some((t) => /vip|lock|pay|premium/i.test(String(t?.value ?? t)))) return false
  return true
}

export function priceOf(pointEntry) {
  const raw = pointEntry?.inputPoints
  const known = raw != null && String(raw).trim() !== "" && Number.isFinite(Number(raw))
  if (!known) return { known: false }
  const n = Number(raw)
  return n === 0 ? { known: true, free: true, rate: 0 } : { known: true, free: false, rate: n / MULT_BASE }
}

export function contextOf(modelId, opts = {}) {
  return lookupContext(modelId, opts)
}
