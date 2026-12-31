import { inflateRawSync, inflateSync } from 'node:zlib'

function decodeXmlEntities(value) {
  return String(value)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
}

function readZipEntry(buffer, entryName) {
  const eocdSig = Buffer.from([0x50, 0x4b, 0x05, 0x06])
  let eocdOffset = -1
  const minOffset = Math.max(0, buffer.length - 65558)
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.subarray(i, i + 4).equals(eocdSig)) {
      eocdOffset = i
      break
    }
  }

  if (eocdOffset !== -1) {
    const cdSize = buffer.readUInt32LE(eocdOffset + 12)
    const cdOffset = buffer.readUInt32LE(eocdOffset + 16)
    let cursor = cdOffset
    const cdEnd = cdOffset + cdSize
    while (cursor + 46 <= cdEnd && cursor + 46 <= buffer.length) {
      if (buffer.readUInt32LE(cursor) !== 0x02014b50) break
      const method = buffer.readUInt16LE(cursor + 10)
      const compressedSize = buffer.readUInt32LE(cursor + 20)
      const nameLen = buffer.readUInt16LE(cursor + 28)
      const extraLen = buffer.readUInt16LE(cursor + 30)
      const commentLen = buffer.readUInt16LE(cursor + 32)
      const localHeaderOffset = buffer.readUInt32LE(cursor + 42)
      const name = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8')
      cursor += 46 + nameLen + extraLen + commentLen

      if (name === entryName) {
        if (localHeaderOffset + 30 > buffer.length) return null
        const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26)
        const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28)
        const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
        const slice = buffer.subarray(dataStart, dataStart + compressedSize)
        if (method === 0) return slice
        if (method === 8) return inflateRawSync(slice)
        return null
      }
    }
  }
  return null
}

function extractDocxContent(buffer) {
  const xmlBuf = readZipEntry(buffer, 'word/document.xml')
  if (!xmlBuf) {
    return { text: '', lines: [], headings: [], wordCount: 0 }
  }
  const xml = xmlBuf.toString('utf8')
  const paragraphs = xml.match(/<w:p[\s>][\s\S]*?<\/w:p>/g) ?? []
  const lines = []
  const headings = []

  for (const para of paragraphs) {
    const styleMatch = para.match(/<w:pStyle\s+w:val="([^"]+)"/)
    const texts = [...para.matchAll(/<w:t(?:\s+[^>]*)?>([\s\S]*?)<\/w:t>/g)]
      .map((match) => decodeXmlEntities(match[1]))
    const line = texts.join('').replace(/\s+/g, ' ').trim()
    if (!line) continue
    lines.push(line)
    if (styleMatch && /^(Heading|Title|Subtitle)/i.test(styleMatch[1])) {
      headings.push(line)
    }
  }

  const text = lines.join('\n')
  const words = text.match(/\S+/g) ?? []
  return { text, lines, headings, wordCount: words.length }
}

function extractPdfContent(buffer) {
  const raw = buffer.toString('latin1')
  const textChunks = []

  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g
  let match
  while ((match = streamRegex.exec(raw)) !== null) {
    const streamBody = Buffer.from(match[1], 'latin1')
    let decoded = null
    try {
      decoded = inflateSync(streamBody).toString('latin1')
    } catch {
      decoded = streamBody.toString('latin1')
    }
    const tjMatches = decoded.match(/\((?:\\.|[^\\()])*\)\s*Tj|\[\s*(?:[^\]])*\s*\]\s*TJ/g)
    if (tjMatches) {
      for (const expr of tjMatches) {
        const inner = [...expr.matchAll(/\(((?:\\.|[^\\()])*)\)/g)]
          .map((m) => m[1]
            .replace(/\\n/g, '\n')
            .replace(/\\r/g, ' ')
            .replace(/\\t/g, ' ')
            .replace(/\\\(/g, '(')
            .replace(/\\\)/g, ')')
            .replace(/\\\\/g, '\\'))
        const joined = inner.join('').trim()
        if (joined) textChunks.push(joined)
      }
    }
  }

  if (!textChunks.length) {
    const fallbackMatches = raw.match(/\(([A-Za-z0-9 ,.;:!?'"\-_/]{4,})\)/g) ?? []
    for (const token of fallbackMatches) {
      textChunks.push(token.slice(1, -1))
    }
  }

  const lines = textChunks
    .join('\n')
    .split(/\r?\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  const text = lines.join('\n')
  const words = text.match(/\S+/g) ?? []
  const headings = lines.filter((line) => line.length >= 3 && line.length <= 80 && !line.endsWith('.'))
  return { text, lines, headings: headings.slice(0, 40), wordCount: words.length }
}

export function extractDocumentContent(buffer, mimeType, filename = '') {
  const lower = String(filename).toLowerCase()
  if (mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || lower.endsWith('.docx')) {
    return extractDocxContent(buffer)
  }
  if (mimeType === 'application/pdf' || lower.endsWith('.pdf')) {
    return extractPdfContent(buffer)
  }
  const text = buffer.toString('utf8').trim()
  const lines = text.split(/\r?\n+/).map((line) => line.trim()).filter(Boolean)
  const words = text.match(/\S+/g) ?? []
  return { text, lines, headings: [], wordCount: words.length }
}

export function checkDocumentAgainstTemplate(extracted, { mimeType, filename }, template) {
  if (!template) {
    return {
      status: 'not_checked',
      report: {
        checkedAt: new Date().toISOString(),
        templateId: null,
        templateTitle: null,
        wordCount: extracted.wordCount,
        missingSections: [],
        matchedSections: [],
        issues: [],
        warnings: ['No active template configured for this document category.'],
      },
    }
  }

  const issues = []
  const warnings = []
  const ext = filename.includes('.') ? filename.slice(filename.lastIndexOf('.') + 1).toLowerCase() : ''
  const allowedExtensions = Array.isArray(template.allowedExtensions) ? template.allowedExtensions : ['pdf', 'docx']
  if (ext && !allowedExtensions.map((e) => e.toLowerCase()).includes(ext)) {
    issues.push(`File extension ".${ext}" is not allowed (expected: ${allowedExtensions.join(', ')}).`)
  }

  if (template.minWordCount > 0 && extracted.wordCount < template.minWordCount) {
    issues.push(`Document word count (${extracted.wordCount}) is below the minimum requirement (${template.minWordCount}).`)
  }
  if (template.maxWordCount && extracted.wordCount > template.maxWordCount) {
    warnings.push(`Document word count (${extracted.wordCount}) exceeds the recommended maximum (${template.maxWordCount}).`)
  }

  const normalizedFullText = extracted.text.toLowerCase()
  const normalizedLines = extracted.lines.map((line) => line.toLowerCase())
  const requiredSections = Array.isArray(template.requiredSections) ? template.requiredSections : []
  const matchedSections = []
  const missingSections = []

  for (const section of requiredSections) {
    const clean = String(section).trim()
    if (!clean) continue
    const target = clean.toLowerCase()
    const foundAsHeading = normalizedLines.some((line) => (
      line === target
      || line.startsWith(`${target}:`)
      || line.endsWith(` ${target}`)
      || new RegExp(`^(?:\\d+\\.?\\s*)?${target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(line)
    ))
    const foundAnywhere = normalizedFullText.includes(target)
    if (foundAsHeading || (!template.requireHeadings && foundAnywhere)) {
      matchedSections.push(clean)
    } else if (foundAnywhere) {
      matchedSections.push(clean)
      warnings.push(`Section "${clean}" appears in text but not as a clear standalone heading.`)
    } else {
      missingSections.push(clean)
      issues.push(`Missing required section: "${clean}".`)
    }
  }

  if (extracted.wordCount === 0 && mimeType === 'application/pdf') {
    warnings.push('No selectable text could be extracted from this PDF (it may be scanned images).')
  }

  const status = issues.length > 0 ? 'failed' : warnings.length > 0 ? 'warnings' : 'passed'
  return {
    status,
    report: {
      checkedAt: new Date().toISOString(),
      templateId: template.id,
      templateTitle: template.title,
      wordCount: extracted.wordCount,
      minWordCount: template.minWordCount,
      maxWordCount: template.maxWordCount,
      matchedSections,
      missingSections,
      detectedHeadings: extracted.headings.slice(0, 25),
      issues,
      warnings,
    },
  }
}

export function compareDocumentTexts(leftContent, rightContent) {
  const leftSet = new Set(leftContent.lines)
  const rightSet = new Set(rightContent.lines)

  const removedLines = leftContent.lines.filter((line) => !rightSet.has(line)).slice(0, 80)
  const addedLines = rightContent.lines.filter((line) => !leftSet.has(line)).slice(0, 80)
  const unchangedCount = rightContent.lines.filter((line) => leftSet.has(line)).length

  return {
    leftWordCount: leftContent.wordCount,
    rightWordCount: rightContent.wordCount,
    wordCountDelta: rightContent.wordCount - leftContent.wordCount,
    leftLineCount: leftContent.lines.length,
    rightLineCount: rightContent.lines.length,
    unchangedLineCount: unchangedCount,
    addedLines,
    removedLines,
  }
}
