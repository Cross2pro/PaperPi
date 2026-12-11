export interface SearchPaperResult {
  externalId: string;
  source: "arxiv" | "semantic-scholar" | "crossref";
  title: string;
  authors: string[];
  year: string;
  venue: string;
  abstract: string;
  citationCount?: number;
  arxivId?: string;
  doi?: string;
  pdfUrl?: string;
  bibtexKey: string;
  bibtex: string;
}

export function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function cleanArxivId(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\/arxiv\.org\/(?:abs|pdf)\//i, "")
    .replace(/^arXiv:/i, "")
    .replace(/\.pdf$/i, "")
    .trim();
}

export function makeBibKey(authors: string[], year: string, title: string): string {
  const firstAuthor = (authors[0] || "author").trim().split(/\s+/).pop() || "paper";
  const cleanAuthor = firstAuthor.toLowerCase().replace(/[^a-z]/g, "") || "paper";
  const stop = new Set([
    "a",
    "an",
    "the",
    "of",
    "for",
    "on",
    "in",
    "with",
    "and",
    "to",
    "via",
    "from",
  ]);
  const words = title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !stop.has(w));
  const keyword = words[0] || "paper";
  return `${cleanAuthor}${year || "2026"}${keyword}`;
}

export function formatBibtexEntry(opts: {
  bibtexKey: string;
  title: string;
  authors: string[];
  year: string;
  venue?: string;
  arxivId?: string;
  doi?: string;
}): string {
  const isArxivOnly = Boolean(opts.arxivId && (!opts.venue || /arxiv/i.test(opts.venue)));
  const type = isArxivOnly ? "article" : "inproceedings";
  const lines = [
    `@${type}{${opts.bibtexKey},`,
    `  title     = {${opts.title}},`,
    `  author    = {${opts.authors.join(" and ") || "Unknown"}},`,
  ];
  if (opts.venue && !isArxivOnly) {
    lines.push(`  booktitle = {${opts.venue}},`);
  } else if (opts.arxivId) {
    lines.push(`  journal   = {arXiv preprint arXiv:${opts.arxivId}},`);
  }
  lines.push(`  year      = {${opts.year || String(new Date().getFullYear())}}${opts.arxivId || opts.doi ? "," : ""}`);
  if (opts.arxivId) {
    lines.push(`  eprint    = {${opts.arxivId}},`);
    lines.push(`  archivePrefix = {arXiv}${opts.doi ? "," : ""}`);
  }
  if (opts.doi) {
    lines.push(`  doi       = {${opts.doi}}`);
  }
  lines.push("}");
  return lines.join("\n");
}

function parseArxivAtomEntries(xml: string): SearchPaperResult[] {
  const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)];
  const results: SearchPaperResult[] = [];

  for (const m of entries) {
    const entry = m[1];
    const idRaw = entry.match(/<id>([\s\S]*?)<\/id>/)?.[1] || "";
    const arxivId = cleanArxivId(idRaw.replace(/^https?:\/\/arxiv\.org\/abs\//i, ""));
    const title = decodeXmlEntities(entry.match(/<title>([\s\S]*?)<\/title>/)?.[1] || "");
    if (!title) continue;
    const publishedMatch = entry.match(/<published>(\d{4})-/);
    const year = publishedMatch?.[1] || String(new Date().getFullYear());
    const abstract = decodeXmlEntities(
      entry.match(/<summary>([\s\S]*?)<\/summary>/)?.[1] || "",
    );
    const authors = [...entry.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/g)]
      .map((a) => decodeXmlEntities(a[1]))
      .filter(Boolean);
    const bibtexKey = makeBibKey(authors, year, title);
    const pdfUrl = arxivId
      ? `https://arxiv.org/pdf/${encodeURIComponent(arxivId)}.pdf`
      : undefined;

    results.push({
      externalId: `arxiv:${arxivId}`,
      source: "arxiv",
      title,
      authors,
      year,
      venue: `arXiv:${arxivId}`,
      abstract,
      arxivId,
      pdfUrl,
      bibtexKey,
      bibtex: formatBibtexEntry({
        bibtexKey,
        title,
        authors,
        year,
        arxivId,
      }),
    });
  }

  return results;
}

export async function fetchArxivById(rawId: string): Promise<SearchPaperResult> {
  const arxivId = cleanArxivId(rawId);
  const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`arXiv API returned HTTP ${res.status}`);
  }
  const xml = await res.text();
  const parsed = parseArxivAtomEntries(xml);
  if (parsed.length === 0) {
    throw new Error(`arXiv paper "${arxivId}" not found.`);
  }
  return parsed[0];
}

export async function searchArxiv(
  query: string,
  limit = 8,
): Promise<SearchPaperResult[]> {
  const url = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(
    query,
  )}&start=0&max_results=${Math.min(Math.max(1, limit), 20)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`arXiv search failed (${res.status})`);
  return parseArxivAtomEntries(await res.text());
}

export async function searchSemanticScholar(
  query: string,
  limit = 8,
): Promise<SearchPaperResult[]> {
  const fields =
    "title,authors,year,venue,citationCount,abstract,externalIds,openAccessPdf";
  const url = `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(
    query,
  )}&limit=${Math.min(Math.max(1, limit), 20)}&fields=${fields}`;
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Semantic Scholar search failed (${res.status})`);
  const json = (await res.json()) as {
    data?: Array<{
      paperId?: string;
      title?: string;
      year?: number;
      venue?: string;
      citationCount?: number;
      abstract?: string;
      authors?: Array<{ name?: string }>;
      externalIds?: { ArXiv?: string; DOI?: string };
      openAccessPdf?: { url?: string };
    }>;
  };

  return (json.data || [])
    .filter((p) => Boolean(p.title))
    .map((p) => {
      const title = p.title!.trim();
      const authors = (p.authors || [])
        .map((a) => a.name?.trim() || "")
        .filter(Boolean);
      const year = String(p.year || new Date().getFullYear());
      const arxivId = p.externalIds?.ArXiv;
      const doi = p.externalIds?.DOI;
      const venue =
        p.venue?.trim() || (arxivId ? `arXiv:${arxivId}` : "Preprint");
      const pdfUrl =
        p.openAccessPdf?.url ||
        (arxivId ? `https://arxiv.org/pdf/${encodeURIComponent(arxivId)}.pdf` : undefined);
      const bibtexKey = makeBibKey(authors, year, title);

      return {
        externalId: `s2:${p.paperId || bibtexKey}`,
        source: "semantic-scholar" as const,
        title,
        authors,
        year,
        venue,
        abstract: p.abstract?.trim() || "",
        citationCount: p.citationCount,
        arxivId,
        doi,
        pdfUrl,
        bibtexKey,
        bibtex: formatBibtexEntry({
          bibtexKey,
          title,
          authors,
          year,
          venue,
          arxivId,
          doi,
        }),
      };
    });
}

export async function searchCrossref(
  query: string,
  limit = 8,
): Promise<SearchPaperResult[]> {
  const url = `https://api.crossref.org/works?query=${encodeURIComponent(
    query,
  )}&rows=${Math.min(Math.max(1, limit), 20)}`;
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Crossref search failed (${res.status})`);
  const json = (await res.json()) as {
    message?: {
      items?: Array<{
        DOI?: string;
        title?: string[];
        author?: Array<{ given?: string; family?: string }>;
        "container-title"?: string[];
        published?: { "date-parts"?: number[][] };
        "is-referenced-by-count"?: number;
        abstract?: string;
      }>;
    };
  };

  return (json.message?.items || [])
    .filter((item) => Boolean(item.title?.[0]))
    .map((item) => {
      const title = item.title![0].trim();
      const authors = (item.author || [])
        .map((a) => [a.given, a.family].filter(Boolean).join(" ").trim())
        .filter(Boolean);
      const year = String(
        item.published?.["date-parts"]?.[0]?.[0] || new Date().getFullYear(),
      );
      const venue = item["container-title"]?.[0]?.trim() || "Journal / Conf";
      const doi = item.DOI;
      const bibtexKey = makeBibKey(authors, year, title);
      const cleanAbstract = (item.abstract || "")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();

      return {
        externalId: `doi:${doi || bibtexKey}`,
        source: "crossref" as const,
        title,
        authors,
        year,
        venue,
        abstract: cleanAbstract,
        citationCount: item["is-referenced-by-count"],
        doi,
        bibtexKey,
        bibtex: formatBibtexEntry({
          bibtexKey,
          title,
          authors,
          year,
          venue,
          doi,
        }),
      };
    });
}

export async function searchAcademicPapers(
  query: string,
  source: "auto" | "arxiv" | "semantic-scholar" | "crossref" = "auto",
  limit = 8,
): Promise<{
  results: SearchPaperResult[];
  errors: string[];
}> {
  if (source === "arxiv") {
    return { results: await searchArxiv(query, limit), errors: [] };
  }
  if (source === "semantic-scholar") {
    return { results: await searchSemanticScholar(query, limit), errors: [] };
  }
  if (source === "crossref") {
    return { results: await searchCrossref(query, limit), errors: [] };
  }

  // Auto mode: query Semantic Scholar + arXiv concurrently and deduplicate by normalized title
  const errors: string[] = [];
  const [s2Res, arxivRes] = await Promise.allSettled([
    searchSemanticScholar(query, limit),
    searchArxiv(query, limit),
  ]);

  const combined: SearchPaperResult[] = [];
  if (s2Res.status === "fulfilled") {
    combined.push(...s2Res.value);
  } else {
    errors.push(`Semantic Scholar: ${String(s2Res.reason)}`);
  }
  if (arxivRes.status === "fulfilled") {
    combined.push(...arxivRes.value);
  } else {
    errors.push(`arXiv: ${String(arxivRes.reason)}`);
  }

  const seenTitles = new Set<string>();
  const deduped: SearchPaperResult[] = [];
  for (const item of combined) {
    const key = item.title.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!key || seenTitles.has(key)) continue;
    seenTitles.add(key);
    deduped.push(item);
  }

  return { results: deduped.slice(0, limit * 2), errors };
}
