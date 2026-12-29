import { existsSync, readFileSync, statSync } from "fs";
import { resolve } from "path";
import { extractText, getDocumentProxy } from "unpdf";

export const DEFAULT_COMPANY_NAME = "Tech Company, Inc.";

export const COMPANY_PDF_PATH =
  process.env.COMPANY_INFO_PDF_PATH ||
  resolve(import.meta.dir, "data", "company_info.pdf");

export const NO_COMPANY_INFO_REPLY =
  "I have no details on that; this will be answered in further discussion with the HR team.";

const STOP_WORDS = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
  "have", "has", "had", "do", "does", "did", "can", "could", "would",
  "should", "will", "what", "which", "who", "whom", "whose", "where",
  "when", "why", "how", "about", "your", "yours", "guys", "company",
  "tell", "me", "us", "some", "any", "for", "with", "from", "into",
  "that", "this", "these", "those", "and", "or", "but", "not", "of",
  "in", "on", "at", "to", "by", "as", "it", "its", "we", "our", "you",
  "please", "give", "know", "info", "information", "details", "more",
  "share", "explain", "describe", "talk", "here", "there", "much",
]);

interface CachedPdfChunks {
  mtimeMs: number;
  chunks: string[];
}

let pdfCache: CachedPdfChunks | null = null;

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

function splitIntoChunks(doc: string, maxChunkSize = 550): string[] {
  const normalized = doc
    .replace(/\r\n/g, "\n")
    .replace(/TECH COMPANY, INC\.\s*\|\s*OFFICIAL COMPANY INFORMATION GUIDE/gi, "")
    .replace(/Confidential\s*-\s*Candidate Interview Reference/gi, "")
    .replace(/Page\s+\d+\s+of\s+\d+/gi, "")
    .replace(/\bInformation Boundaries\b[\s\S]*$/i, "")
    .trim();

  // Group into logical lines/headings so each section is retrieved cleanly.
  const lines = normalized
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = "";

  const looksLikeHeading = (line: string) =>
    line.length <= 50 &&
    !line.startsWith("-") &&
    !/^\d+\./.test(line) &&
    !/[.!?]$/.test(line);

  for (const line of lines) {
    if (
      current &&
      ((looksLikeHeading(line) && current.length >= 120) ||
        current.length + line.length + 1 > maxChunkSize)
    ) {
      chunks.push(current.trim());
      current = line;
    } else {
      current = current ? `${current}\n${line}` : line;
    }
  }

  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

async function loadCompanyPdfChunks(): Promise<string[]> {
  if (!existsSync(COMPANY_PDF_PATH)) {
    console.warn(`Company info PDF not found at ${COMPANY_PDF_PATH}`);
    return [];
  }

  const stat = statSync(COMPANY_PDF_PATH);
  if (pdfCache && pdfCache.mtimeMs === stat.mtimeMs) {
    return pdfCache.chunks;
  }

  const bytes = new Uint8Array(readFileSync(COMPANY_PDF_PATH));
  const pdf = await getDocumentProxy(bytes);
  const { text } = await extractText(pdf, { mergePages: false });
  const pages = Array.isArray(text) ? text : [String(text ?? "")];

  const chunks: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    const pageChunks = splitIntoChunks(pages[i] ?? "");
    for (const chunk of pageChunks) {
      chunks.push(`[Page ${i + 1}]\n${chunk}`);
    }
  }

  pdfCache = { mtimeMs: stat.mtimeMs, chunks };
  return chunks;
}

export interface CompanySearchResult {
  found: boolean;
  text: string;
}

export async function searchCompanyInfo(
  query: string,
  customCompanyInfo?: string,
  topK = 2,
): Promise<CompanySearchResult> {
  const chunks = customCompanyInfo?.trim()
    ? splitIntoChunks(customCompanyInfo)
    : await loadCompanyPdfChunks();

  if (chunks.length === 0) {
    return { found: false, text: NO_COMPANY_INFO_REPLY };
  }

  const queryTokens = Array.from(new Set(tokenize(query)));
  if (queryTokens.length === 0) {
    return { found: false, text: NO_COMPANY_INFO_REPLY };
  }

  const scored = chunks.map((chunk, index) => {
    const chunkLower = chunk.toLowerCase();
    const chunkTokens = new Set(tokenize(chunk));
    let score = 0;
    let matchedTokens = 0;

    for (const token of queryTokens) {
      if (chunkTokens.has(token)) {
        score += 3;
        matchedTokens++;
      } else if (token.length >= 4 && chunkLower.includes(token)) {
        score += 2;
        matchedTokens++;
      }
    }

    return { chunk, score, matchedTokens, index };
  });

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.matchedTokens - a.matchedTokens ||
      a.index - b.index,
  );

  // Require at least one strong keyword match (score >= 3) or two partial matches.
  const top = scored
    .filter((item) => item.score >= 3 || item.matchedTokens >= 2)
    .slice(0, topK);

  if (top.length === 0) {
    return { found: false, text: NO_COMPANY_INFO_REPLY };
  }

  return {
    found: true,
    text: top.map((item, idx) => `Excerpt ${idx + 1}:\n${item.chunk}`).join("\n\n"),
  };
}
