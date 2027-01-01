import { config } from '../../config/env.js'
import { HttpError } from '../../utils/http-error.js'

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in',
  'is', 'it', 'of', 'on', 'or', 'that', 'the', 'this', 'to', 'with',
])

function requireAiServiceToken() {
  if (!config.aiServiceToken
    || config.aiServiceToken === 'replace-with-a-separate-random-internal-token') {
    throw new HttpError(
      503,
      'Set AI_SERVICE_TOKEN in backend/.env and the AI service process to the same private value',
    )
  }
}

function aiServiceBaseUrl() {
  return config.aiServiceUrl.replace(/\/+$/, '')
}

async function callAiService(path, { method = 'POST', body, timeoutMs = 60000, timeoutMessage, unavailableMessage }) {
  requireAiServiceToken()
  let response
  try {
    response = await fetch(`${aiServiceBaseUrl()}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        'X-AI-Service-Token': config.aiServiceToken,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      throw new HttpError(503, timeoutMessage)
    }
    throw new HttpError(503, unavailableMessage)
  }

  const result = await response.json().catch(() => null)
  if (!response.ok) {
    if (response.status === 404 && (!result?.detail || result.detail === 'Not Found')) {
      throw new HttpError(
        502,
        `AI service endpoint ${path} was not found on ${aiServiceBaseUrl()}. Restart the AI service so the latest routes are loaded.`,
      )
    }
    const message = typeof result?.detail === 'string'
      ? result.detail
      : 'AI service rejected the request'
    throw new HttpError(response.status === 503 ? 503 : response.status === 404 ? 404 : 502, message)
  }
  return result
}

export function localTfidfSimilarity(items, pairs) {
  const documents = items.map(({ text }) => {
    const terms = String(text).toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
    const tokens = []
    for (let index = 0; index < terms.length; index += 1) {
      const current = terms[index]
      if (!STOP_WORDS.has(current)) tokens.push(current)
      const next = terms[index + 1]
      if (next && !STOP_WORDS.has(current) && !STOP_WORDS.has(next)) {
        tokens.push(`${current}_${next}`)
      }
    }
    const counts = new Map()
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1)
    return counts
  })

  const documentFrequency = new Map()
  for (const document of documents) {
    for (const token of document.keys()) {
      documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1)
    }
  }
  const vectors = documents.map((document) => {
    const vector = new Map()
    for (const [token, count] of document) {
      const inverseFrequency = Math.log((documents.length + 1) / (documentFrequency.get(token) + 1)) + 1
      vector.set(token, (1 + Math.log(count)) * inverseFrequency)
    }
    const norm = Math.sqrt([...vector.values()].reduce((sum, weight) => sum + weight ** 2, 0))
    if (norm) for (const [token, weight] of vector) vector.set(token, weight / norm)
    return vector
  })
  const index = new Map(items.map((item, position) => [item.id, position]))
  const scores = pairs.map(({ leftId, rightId }) => {
    const left = vectors[index.get(leftId)]
    const right = vectors[index.get(rightId)]
    let score = 0
    for (const [token, weight] of left) score += weight * (right.get(token) ?? 0)
    return { leftId, rightId, score }
  })
  return { modelName: 'local-tfidf-cosine-v1 (lexical baseline)', scores }
}

export async function analyzeSimilarity(items, pairs) {
  if (!config.aiServiceToken
    || config.aiServiceToken === 'replace-with-a-separate-random-internal-token') {
    return localTfidfSimilarity(items, pairs)
  }

  let response
  try {
    response = await fetch(`${aiServiceBaseUrl()}/api/v1/similarity`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-AI-Service-Token': config.aiServiceToken,
      },
      body: JSON.stringify({ items, pairs }),
      signal: AbortSignal.timeout(60000),
    })
  } catch (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      throw new HttpError(503, 'AI similarity analysis timed out; try again with fewer active projects')
    }
    throw new HttpError(503, 'AI similarity service is unavailable')
  }

  const result = await response.json().catch(() => null)
  if (!response.ok) {
    const message = typeof result?.detail === 'string'
      ? result.detail
      : 'AI similarity service rejected the analysis request'
    throw new HttpError(response.status === 503 ? 503 : 502, message)
  }
  if (typeof result?.modelName !== 'string' || !Array.isArray(result.scores)) {
    throw new HttpError(502, 'AI similarity service returned an invalid response')
  }
  const expectedPairs = new Set(pairs.map(({ leftId, rightId }) => `${leftId}|${rightId}`))
  const receivedPairs = new Set()
  for (const score of result.scores) {
    if (typeof score?.leftId !== 'string' || typeof score?.rightId !== 'string'
      || !Number.isFinite(score.score) || score.score < -1 || score.score > 1) {
      throw new HttpError(502, 'AI similarity service returned an invalid score')
    }
    const key = `${score.leftId}|${score.rightId}`
    if (!expectedPairs.has(key) || receivedPairs.has(key)) {
      throw new HttpError(502, 'AI similarity service returned unexpected comparison results')
    }
    receivedPairs.add(key)
  }
  if (receivedPairs.size !== expectedPairs.size) {
    throw new HttpError(502, 'AI similarity service omitted one or more requested comparisons')
  }
  return result
}

export async function generateProjectTitles(preferences) {
  requireAiServiceToken()

  let response
  try {
    response = await fetch(`${aiServiceBaseUrl()}/api/v1/title-recommendations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-AI-Service-Token': config.aiServiceToken,
      },
      body: JSON.stringify(preferences),
      signal: AbortSignal.timeout(180000),
    })
  } catch (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      throw new HttpError(503, 'Local title generation timed out while loading or running the Ollama Llama 3.2 model')
    }
    throw new HttpError(
      503,
      `Local title generation service is unavailable at ${config.aiServiceUrl}; start it and try again`,
    )
  }

  const result = await response.json().catch(() => null)
  if (!response.ok) {
    const message = typeof result?.detail === 'string'
      ? result.detail
      : 'Local title generation service rejected the request'
    throw new HttpError(response.status === 503 ? 503 : 502, message)
  }
  if (typeof result?.modelName !== 'string'
    || !Array.isArray(result.suggestions)
    || result.suggestions.length !== 5
    || result.suggestions.some((title) => (
      typeof title !== 'string' || title.trim().length < 8 || title.trim().length > 240
    ))) {
    throw new HttpError(502, 'Local title generation service returned invalid suggestions')
  }
  return {
    modelName: result.modelName,
    suggestions: result.suggestions.map((title) => title.trim()),
  }
}

export async function searchSimilarity({ query, items, topK = 10, minScore = -1 }) {
  return callAiService('/api/v1/similarity/search', {
    body: { query, items, topK, minScore },
    timeoutMs: 60000,
    timeoutMessage: 'AI similarity search timed out',
    unavailableMessage: 'AI similarity search service is unavailable',
  })
}

export async function matchStaffWithAi({ projects, staff, topK }) {
  return callAiService('/api/v1/match-staff', {
    body: { projects, staff, ...(topK ? { topK } : {}) },
    timeoutMs: 60000,
    timeoutMessage: 'AI staff matching timed out',
    unavailableMessage: 'AI staff matching service is unavailable',
  })
}

export async function requestDocumentSummary({ filename, contentBase64, text, documentTitle }) {
  return callAiService('/api/v1/summarize', {
    body: {
      ...(filename ? { filename } : {}),
      ...(contentBase64 ? { contentBase64 } : {}),
      ...(text ? { text } : {}),
      ...(documentTitle ? { documentTitle } : {}),
    },
    timeoutMs: 30000,
    timeoutMessage: 'Could not enqueue document summarization in time',
    unavailableMessage: 'AI summarization service is unavailable; ensure the AI service and Ollama are running',
  })
}

export async function getSummaryJobStatus(taskId) {
  return callAiService(`/api/v1/summarize/${encodeURIComponent(taskId)}`, {
    method: 'GET',
    timeoutMs: 15000,
    timeoutMessage: 'Checking summarization status timed out',
    unavailableMessage: 'AI summarization service is unavailable',
  })
}

export async function requestGrammarCheck({ filename, contentBase64, text, language = 'en-US' }) {
  return callAiService('/api/v1/grammar-check', {
    body: {
      ...(filename ? { filename } : {}),
      ...(contentBase64 ? { contentBase64 } : {}),
      ...(text ? { text } : {}),
      language,
    },
    timeoutMs: 60000,
    timeoutMessage: 'Grammar check timed out',
    unavailableMessage: 'AI grammar-check service is unavailable',
  })
}

export async function extractTemplateProfile({ filename, contentBase64, documentCategory }) {
  return callAiService('/api/v1/templates/extract-profile', {
    body: {
      filename,
      contentBase64,
      documentCategory,
    },
    timeoutMs: 90000,
    timeoutMessage: 'Template profile extraction timed out',
    unavailableMessage: 'AI template extraction service is unavailable',
  })
}

export async function startTemplateCheckJob({
  filename,
  contentBase64,
  confirmedProfile,
  headingThreshold,
  includeAiExplanations = true,
}) {
  return callAiService('/api/v1/jobs/template-check', {
    body: {
      filename,
      contentBase64,
      confirmedProfile,
      ...(headingThreshold !== undefined ? { headingThreshold } : {}),
      includeAiExplanations,
    },
    timeoutMs: 30000,
    timeoutMessage: 'Could not enqueue template check in time',
    unavailableMessage: 'AI template-check service is unavailable',
  })
}

export async function startGrammarCheckJob({ filename, contentBase64, language = 'en-US' }) {
  return callAiService('/api/v1/jobs/grammar-check', {
    body: {
      filename,
      contentBase64,
      language,
    },
    timeoutMs: 30000,
    timeoutMessage: 'Could not enqueue grammar check in time',
    unavailableMessage: 'AI grammar-check service is unavailable',
  })
}

export async function startSummarizeJob({ filename, contentBase64, documentTitle }) {
  return callAiService('/api/v1/jobs/summarize', {
    body: {
      filename,
      contentBase64,
      ...(documentTitle ? { documentTitle } : {}),
    },
    timeoutMs: 30000,
    timeoutMessage: 'Could not enqueue document summarization in time',
    unavailableMessage: 'AI summarization service is unavailable; ensure the AI service and Ollama are running',
  })
}

export async function startVersionCompareJob({ left, right }) {
  return callAiService('/api/v1/jobs/version-compare', {
    body: { left, right },
    timeoutMs: 30000,
    timeoutMessage: 'Could not enqueue version comparison in time',
    unavailableMessage: 'AI version-comparison service is unavailable',
  })
}

export async function getAiJobStatus(taskId) {
  return callAiService(`/api/v1/jobs/${encodeURIComponent(taskId)}`, {
    method: 'GET',
    timeoutMs: 15000,
    timeoutMessage: 'Checking AI job status timed out',
    unavailableMessage: 'AI job service is unavailable',
  })
}
