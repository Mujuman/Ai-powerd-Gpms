import test from 'node:test'
import assert from 'node:assert/strict'
import {
  checkDocumentAgainstTemplate,
  compareDocumentTexts,
} from '../src/modules/projects/document-inspector.js'
import {
  classifySimilarity,
  evaluateSubmissionApproval,
} from '../src/modules/projects/projects.service.js'
import {
  confirmProfileSchema,
  uploadTemplateBodySchema,
} from '../src/modules/projects/templates.schemas.js'
import {
  feedbackItemAddressSchema,
  feedbackItemCreateSchema,
  feedbackItemResolveSchema,
} from '../src/modules/projects/collaboration.schemas.js'
import {
  approveResultsSchema,
  overrideResultSchema,
  respondAdvisorAssignmentSchema,
} from '../src/modules/projects/projects.schemas.js'
import { config } from '../src/config/env.js'
import {
  generateProjectTitles,
  getSummaryJobStatus,
  requestDocumentSummary,
  requestGrammarCheck,
  searchSimilarity,
} from '../src/modules/projects/ai-client.js'

test('document template check reports passed, warnings, and failed with missing sections', () => {
  const template = {
    id: 'tpl-1',
    title: 'Proposal Format',
    requiredSections: ['Abstract', 'Introduction', 'Methodology'],
    minWordCount: 5,
    maxWordCount: 100,
    allowedExtensions: ['pdf', 'docx'],
    requireHeadings: true,
  }

  const passed = checkDocumentAgainstTemplate(
    {
      text: 'Abstract\nWe build a system.\nIntroduction\nContext here.\nMethodology\nSteps.',
      lines: ['Abstract', 'We build a system.', 'Introduction', 'Context here.', 'Methodology', 'Steps.'],
      headings: ['Abstract', 'Introduction', 'Methodology'],
      wordCount: 11,
    },
    { mimeType: 'application/pdf', filename: 'proposal.pdf' },
    template,
  )
  assert.equal(passed.status, 'passed')
  assert.deepEqual(passed.report.missingSections, [])

  const failed = checkDocumentAgainstTemplate(
    {
      text: 'Abstract\nOnly two words',
      lines: ['Abstract', 'Only two words'],
      headings: ['Abstract'],
      wordCount: 3,
    },
    { mimeType: 'application/pdf', filename: 'proposal.pdf' },
    template,
  )
  assert.equal(failed.status, 'failed')
  assert.deepEqual(failed.report.missingSections, ['Introduction', 'Methodology'])
  assert.ok(failed.report.issues.some((i) => i.includes('minimum requirement')))
})

test('document version comparison computes line diff and word delta', () => {
  const diff = compareDocumentTexts(
    { lines: ['Title', 'Old objective line', 'Shared conclusion'], wordCount: 7 },
    { lines: ['Title', 'New objective line', 'Extra architecture line', 'Shared conclusion'], wordCount: 10 },
  )
  assert.equal(diff.wordCountDelta, 3)
  assert.equal(diff.unchangedLineCount, 2)
  assert.deepEqual(diff.removedLines, ['Old objective line'])
  assert.deepEqual(diff.addedLines, ['New objective line', 'Extra architecture line'])
})

test('similarity classification distinguishes low, potential, and high bands using custom thresholds', () => {
  const thresholds = { potentialThreshold: 0.3, highThreshold: 0.55 }
  assert.equal(classifySimilarity(0.15, thresholds), 'low')
  assert.equal(classifySimilarity(0.3, thresholds), 'potential')
  assert.equal(classifySimilarity(0.54, thresholds), 'potential')
  assert.equal(classifySimilarity(0.55, thresholds), 'high')

  const evalResult = evaluateSubmissionApproval([{ score: 0.42 }], thresholds)
  assert.equal(evalResult.similarityClass, 'potential')
  assert.equal(evalResult.automaticallyApproved, true)
  assert.equal(evalResult.automaticallyRejected, false)
})

test('new schemas enforce template, feedback, advisor response, and locked result override rules', () => {
  assert.equal(uploadTemplateBodySchema.safeParse({
    documentCategory: 'progress',
    title: 'Progress form',
  }).success, false)

  assert.equal(uploadTemplateBodySchema.safeParse({
    documentCategory: 'proposal',
    title: 'Standard Proposal Template',
  }).success, true)

  assert.equal(uploadTemplateBodySchema.safeParse({
    documentCategory: 'documentation',
    title: 'System Documentation Template',
  }).success, true)

  assert.equal(confirmProfileSchema.safeParse({
    confirmedProfile: {
      sourceFormat: 'docx',
      headings: [{ text: '1. Introduction', level: 1, numbering: '1' }],
      requiredElements: [{ key: 'abstract', label: 'Abstract', required: true }],
      limits: { statedMinWords: 500, statedMaxWords: 5000 },
      formattingRules: [{ key: 'body_font', expected: 'Times New Roman', enabled: true, confidence: 'high' }],
    },
  }).success, true)

  assert.equal(feedbackItemCreateSchema.safeParse({
    title: 'Clarify dataset',
    details: 'Describe the source and size of the evaluation dataset.',
  }).success, true)
  assert.equal(feedbackItemAddressSchema.safeParse({
    studentResponse: 'Added Table 2 describing 1,200 labeled images.',
  }).success, true)
  assert.equal(feedbackItemResolveSchema.safeParse({ decision: 'accepted' }).success, true)

  assert.equal(respondAdvisorAssignmentSchema.safeParse({ decision: 'accepted' }).success, true)
  assert.equal(respondAdvisorAssignmentSchema.safeParse({ decision: 'rejected', note: '' }).success, false)
  assert.equal(respondAdvisorAssignmentSchema.safeParse({
    decision: 'rejected',
    note: 'At full supervision load this semester',
  }).success, true)

  assert.equal(approveResultsSchema.safeParse({ approveAllReady: true }).success, true)
  assert.equal(approveResultsSchema.safeParse({}).success, false)
  assert.equal(overrideResultSchema.safeParse({
    advisorMark: 90,
    reason: 'tiny',
  }).success, false)
  assert.equal(overrideResultSchema.safeParse({
    advisorMark: 90,
    reason: 'Grade appeal approved by department committee',
  }).success, true)
})

test('ai-client supports Ollama title generation, similarity search, and async summarization polling', async () => {
  const originalFetch = globalThis.fetch
  const originalToken = config.aiServiceToken
  config.aiServiceToken = 'test-internal-token'

  try {
    globalThis.fetch = async (url) => {
      if (url.endsWith('/api/v1/title-recommendations')) {
        return new Response(JSON.stringify({
          modelName: 'llama3.2',
          suggestions: [
            'Campus Smart Attendance Tracker',
            'Automated Classroom Attendance System',
            'Facial Recognition Attendance Portal',
            'Real-Time Student Presence Monitor',
            'Digital Lecture Attendance Assistant',
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.endsWith('/api/v1/similarity/search')) {
        return new Response(JSON.stringify({
          modelName: 'sentence-transformers/all-MiniLM-L6-v2',
          matches: [{ id: 'p1', score: 0.78 }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.endsWith('/api/v1/summarize')) {
        return new Response(JSON.stringify({ taskId: 'task-123', status: 'Pending' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.endsWith('/api/v1/summarize/task-123')) {
        return new Response(JSON.stringify({
          taskId: 'task-123',
          status: 'Completed',
          result: { summary: 'Concise abstract.', modelName: 'llama3.2' },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.endsWith('/api/v1/grammar-check')) {
        return new Response(JSON.stringify({
          engine: 'heuristic-grammar-baseline',
          issueCount: 0,
          issues: [],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const titles = await generateProjectTitles({ projectIdea: 'Attendance' })
    assert.equal(titles.modelName, 'llama3.2')
    assert.equal(titles.suggestions.length, 5)

    const searchRes = await searchSimilarity({
      query: 'water monitoring',
      items: [{ id: 'p1', text: 'campus water sensor' }],
    })
    assert.equal(searchRes.matches[0].id, 'p1')

    const job = await requestDocumentSummary({ filename: 'report.txt', contentBase64: 'SGVsbG8=' })
    assert.equal(job.taskId, 'task-123')

    const status = await getSummaryJobStatus('task-123')
    assert.equal(status.status, 'Completed')

    const grammar = await requestGrammarCheck({ filename: 'report.txt', contentBase64: 'SGVsbG8=' })
    assert.equal(grammar.issueCount, 0)
  } finally {
    globalThis.fetch = originalFetch
    config.aiServiceToken = originalToken
  }
})
