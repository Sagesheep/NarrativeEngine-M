/**
 * Books — the level above chapters. A book is a run of sealed chapters with its
 * own summary, written from the chapter summaries (never raw scenes), so closing
 * one is a small AI call. Books are contiguous from the first scene: the next
 * book always starts at the first sealed chapter after the last book.
 *
 * Pure except for the summarizer/proposer LLM calls; persistence lives in
 * bookService.ts so storage can import this file without a cycle.
 */
import type { ArchiveBook, ArchiveChapter, LLMProvider } from '../../types';
import { llmCall } from '../../utils/llmCall';
import {
    extractJsonRobust,
    ANCHOR_BEFORE_INPUT,
    INPUT_DELIMITER,
    JSON_ONLY_FOOTER,
    TTRPG_PERSONA_ARCHIVIST,
    joinPromptSections,
} from '../infrastructure';

/** Chapters per book: an auto-bound book holds this many, and no book holds more. */
export const BOOK_AUTO_CLOSE_CHAPTERS = 20;

/**
 * The newest this-many sealed chapters always stay loose, so the GM keeps their
 * own summaries. Without it the chapter that triggered a book went straight into
 * it and the GM saw only the book's summary of the arc that just happened.
 */
export const KEEP_LOOSE_CHAPTERS = 10;

const sceneNum = (id: string) => parseInt(id, 10);
const byStart = (a: ArchiveChapter, b: ArchiveChapter) => sceneNum(a.sceneRange[0]) - sceneNum(b.sceneRange[0]);

export function nextBookId(books: ArchiveBook[]): string {
    let max = 0;
    for (const b of books) {
        const m = /^BK(\d+)/.exec(b.bookId);
        if (m) max = Math.max(max, parseInt(m[1], 10));
    }
    return `BK${String(max + 1).padStart(2, '0')}`;
}

/** The book a chapter belongs to: the one whose range holds its first scene. */
export function bookOf(chapter: ArchiveChapter, books: ArchiveBook[]): ArchiveBook | undefined {
    const start = sceneNum(chapter.sceneRange[0]);
    return books.find(b => start >= sceneNum(b.sceneRange[0]) && start <= sceneNum(b.sceneRange[1]));
}

export function chaptersInBook(book: ArchiveBook, chapters: ArchiveChapter[]): ArchiveChapter[] {
    return chapters.filter(c => bookOf(c, [book]) !== undefined).sort(byStart);
}

/** Sealed chapters after the last book, oldest first — the next book's candidates. */
export function unbookedSealed(chapters: ArchiveChapter[], books: ArchiveBook[]): ArchiveChapter[] {
    const lastEnd = books.reduce((m, b) => Math.max(m, sceneNum(b.sceneRange[1])), 0);
    return chapters.filter(c => c.sealedAt && sceneNum(c.sceneRange[0]) > lastEnd).sort(byStart);
}

/** Unbooked sealed chapters old enough to bind: all but the newest KEEP_LOOSE_CHAPTERS. */
export function bindableChapters(chapters: ArchiveChapter[], books: ArchiveBook[]): ArchiveChapter[] {
    const loose = unbookedSealed(chapters, books);
    return loose.slice(0, Math.max(0, loose.length - KEEP_LOOSE_CHAPTERS));
}

/** The chapters an auto-close binds now: the oldest full book's worth, or null if not due. */
export function chaptersDueForBook(chapters: ArchiveChapter[], books: ArchiveBook[]): ArchiveChapter[] | null {
    const bindable = bindableChapters(chapters, books);
    return bindable.length >= BOOK_AUTO_CLOSE_CHAPTERS ? bindable.slice(0, BOOK_AUTO_CLOSE_CHAPTERS) : null;
}

/**
 * Drop books that no longer match the chapters: a book with no chapters left (a
 * rollback or restore removed them), or one holding the chapter that is taking
 * new scenes (a rollback reopened it, so the book would keep growing). Later
 * books go with it, so books stay contiguous. An old chapter reopened by a single
 * scene delete does not dissolve its book.
 */
export function reconcileBooks(books: ArchiveBook[], chapters: ArchiveChapter[]): ArchiveBook[] {
    const ordered = [...books].sort((a, b) => sceneNum(a.sceneRange[0]) - sceneNum(b.sceneRange[0]));
    const growing = chapters.filter(c => !c.sealedAt).sort(byStart).pop();
    const kept: ArchiveBook[] = [];
    for (const book of ordered) {
        if (chaptersInBook(book, chapters).length === 0) break;
        if (growing && bookOf(growing, [book])) break;
        kept.push(book);
    }
    return kept;
}

export type BookSummary = Pick<ArchiveBook, 'title' | 'summary' | 'keywords' | 'npcs' | 'majorEvents' | 'unresolvedThreads'>;

/** Build a book record over `chapters` (oldest first, all sealed). */
export function makeBook(books: ArchiveBook[], chapters: ArchiveChapter[], summary: BookSummary | null, era?: string): ArchiveBook {
    const sorted = [...chapters].sort(byStart);
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const fallback: BookSummary = {
        title: `${first.title} – ${last.title}`,
        summary: sorted.map(c => `${c.chapterId} ${c.title}.`).join(' '),
        keywords: [], npcs: uniq(sorted.flatMap(c => c.npcs)).slice(0, 20), majorEvents: [], unresolvedThreads: last.unresolvedThreads ?? [],
    };
    return {
        bookId: nextBookId(books),
        sceneRange: [first.sceneRange[0], last.sceneRange[1]],
        ...(era?.trim() ? { era: era.trim() } : {}),
        ...(summary ?? fallback),
        createdAt: Date.now(),
        ...(summary ? {} : { summaryPending: true }),
    };
}

function uniq(xs: string[]): string[] {
    return Array.from(new Set(xs.map(x => x.trim()).filter(Boolean)));
}

function chapterBlock(c: ArchiveChapter): string {
    const events = (c.majorEvents ?? []).slice(0, 8).join('; ');
    const threads = (c.unresolvedThreads ?? []).join('; ');
    return [
        `${c.chapterId} [scenes ${c.sceneRange[0]}-${c.sceneRange[1]}] "${c.title}"`,
        c.summary.trim(),
        events ? `Events: ${events}` : '',
        threads ? `Open threads: ${threads}` : '',
        c.resolvedThreads?.length ? `Settled threads: ${c.resolvedThreads.join('; ')}` : '',
    ].filter(Boolean).join('\n');
}

/** Write a book summary from its chapters' summaries. Null on any failure. */
export async function summarizeBook(provider: LLMProvider, chapters: ArchiveChapter[], era?: string): Promise<BookSummary | null> {
    const sorted = [...chapters].sort(byStart);
    const prompt = joinPromptSections(
        `${TTRPG_PERSONA_ARCHIVIST} Several chapters of a long campaign are being bound into one BOOK. Write the book's summary from the chapter summaries below.`,

        `OUTPUT FORMAT — a single JSON object:
{
  "title": "2-5 word evocative book title",
  "summary": "150-250 words: the arc of this book as a story — where it started, the turning points, how it ended, and how the main relationships changed",
  "keywords": ["distinctive places, factions, artifacts, concepts"],
  "npcs": ["every named character who mattered in this book"],
  "majorEvents": ["8-12 plot-critical beats, oldest first"],
  "unresolvedThreads": ["hooks still open at the END of the book — leave out ones a later chapter settled"]
}`,

        'Write for a GM who will read only this summary to recall the book. Concrete names and outcomes over mood.',

        JSON_ONLY_FOOTER,
        ANCHOR_BEFORE_INPUT,
        INPUT_DELIMITER,

        era?.trim() ? `ERA: ${era.trim()}` : '',
        `CHAPTERS (oldest first):\n\n${sorted.map(chapterBlock).join('\n\n')}`,
    );

    try {
        const raw = await llmCall(provider, prompt, { temperature: 0.3, maxTokens: 3000, thinkingEffort: 'off', timeoutMs: 5 * 60 * 1000, trackingLabel: 'book-summary' });
        const { value } = extractJsonRobust<Partial<Record<keyof BookSummary, unknown>>>(raw, {});
        const str = (v: unknown) => typeof v === 'string' ? v.trim() : '';
        const list = (v: unknown) => Array.isArray(v) ? uniq(v.filter((x): x is string => typeof x === 'string')) : [];
        const summary = str(value.summary);
        if (!summary) return null;
        return {
            title: str(value.title) || `${sorted[0].title} – ${sorted[sorted.length - 1].title}`,
            summary,
            keywords: list(value.keywords),
            npcs: list(value.npcs),
            majorEvents: list(value.majorEvents),
            unresolvedThreads: list(value.unresolvedThreads),
        };
    } catch (e) {
        console.warn('[Books] Summary failed:', e);
        return null;
    }
}

/**
 * "Build Books": where should existing chapters be split into books? Returns the
 * chapter ids that END a book, in order; every group is at most
 * BOOK_AUTO_CLOSE_CHAPTERS long. Falls back to fixed groups of that size.
 */
export async function proposeBookBreaks(provider: LLMProvider | undefined, chapters: ArchiveChapter[]): Promise<string[]> {
    const sorted = [...chapters].filter(c => c.sealedAt).sort(byStart);
    if (sorted.length === 0) return [];
    let breaks: string[] = [];
    if (provider) {
        const prompt = joinPromptSections(
            `${TTRPG_PERSONA_ARCHIVIST} A long campaign's chapters are being grouped into BOOKS (like the volumes of a novel series). Choose where each book ends.`,
            `OUTPUT FORMAT — a single JSON object:
{"bookEnds":["CH07","CH15"]}`,
            `RULES:
- End a book at a real story break: an arc resolved, a time skip, a change of setting or era, a new status quo.
- A book is 4 to ${BOOK_AUTO_CLOSE_CHAPTERS} chapters. Never more than ${BOOK_AUTO_CLOSE_CHAPTERS}.
- The last chapter listed may stay outside a book if its arc is still running: only list a book end there if the arc clearly ended.`,
            JSON_ONLY_FOOTER,
            ANCHOR_BEFORE_INPUT,
            INPUT_DELIMITER,
            `CHAPTERS (oldest first):\n${sorted.map(c => `${c.chapterId} "${c.title}": ${c.summary.trim().slice(0, 400)}`).join('\n')}`,
        );
        try {
            const raw = await llmCall(provider, prompt, { temperature: 0.2, maxTokens: 800, thinkingEffort: 'off', timeoutMs: 5 * 60 * 1000, trackingLabel: 'book-breaks' });
            const { value } = extractJsonRobust<{ bookEnds?: unknown }>(raw, {});
            if (Array.isArray(value.bookEnds)) breaks = value.bookEnds.filter((x): x is string => typeof x === 'string').map(x => x.trim().toUpperCase());
        } catch (e) {
            console.warn('[Books] Break proposal failed, using fixed groups:', e);
        }
    }
    return enforceBreaks(sorted, breaks);
}

/** Keep valid, ordered breaks and split any group longer than the max. */
export function enforceBreaks(sorted: ArchiveChapter[], proposed: string[]): string[] {
    const wanted = new Set(proposed);
    const out: string[] = [];
    let run = 0;
    for (const c of sorted) {
        run++;
        if (wanted.has(c.chapterId) || run >= BOOK_AUTO_CLOSE_CHAPTERS) {
            out.push(c.chapterId);
            run = 0;
        }
    }
    return out;
}

/** Books recall puts first in the chapter step (chapters not yet in a book go first too). */
export const RECALL_BOOKS = 2;

/** Signals that point a turn at one or more books. Each is optional. */
export type BookSignals = {
    /** Books the player pinned in the Chapters tab — always shortlisted, first. */
    pinnedBookIds?: string[];
    /** Books the planner picked from the book list (same call that writes the search filters). */
    plannerBookIds?: string[];
    /** This turn's scene vector hits; each scene belongs to a book, so the hits roll up for free. */
    sceneHits?: { id: string; score: number }[] | string[];
};

/** RRF constant, as in the scene-level fusion (archiveMemory fuseRecall). */
const BOOK_RRF_K = 60;
/** A planner pick is a judgement over the whole book list, so it counts double. */
const PLANNER_WEIGHT = 2;
/** Scene hits counted per book: rewards a book that holds several strong hits without letting a long book win on volume. */
const HITS_PER_BOOK = 3;

/** The book holding scene `sceneId`, if any. */
export function bookOfScene(sceneId: string, books: ArchiveBook[]): ArchiveBook | undefined {
    const n = sceneNum(sceneId);
    if (!Number.isFinite(n)) return undefined;
    return books.find(b => n >= sceneNum(b.sceneRange[0]) && n <= sceneNum(b.sceneRange[1]));
}

/**
 * Ids of scene ranges (books or chapters) ranked by this turn's scene vector
 * hits: each range scores the sum of its best HITS_PER_BOOK hits. A plain id
 * list (no scores) counts by order. Ranges with no hit are left out.
 */
export function rankRangesByHits(ranges: { id: string; sceneRange: [string, string] }[], hits: BookSignals['sceneHits']): string[] {
    if (!hits || hits.length === 0 || ranges.length === 0) return [];
    const scored = typeof hits[0] === 'string'
        ? (hits as string[]).map((id, i) => ({ id, score: 1 / (i + 1) }))
        : [...(hits as { id: string; score: number }[])].sort((a, b) => b.score - a.score);
    const perRange = new Map<string, number[]>();
    for (const hit of scored) {
        const n = sceneNum(hit.id);
        const range = Number.isFinite(n) ? ranges.find(r => n >= sceneNum(r.sceneRange[0]) && n <= sceneNum(r.sceneRange[1])) : undefined;
        if (!range) continue;
        const list = perRange.get(range.id) ?? [];
        if (list.length < HITS_PER_BOOK) list.push(hit.score);
        perRange.set(range.id, list);
    }
    return [...perRange.entries()]
        .map(([id, scores]) => ({ id, score: scores.reduce((s, x) => s + x, 0) }))
        .sort((a, b) => b.score - a.score)
        .map(s => s.id);
}

/** Book ids ranked by this turn's scene vector hits (see rankRangesByHits). */
export function rankBooksByHits(books: ArchiveBook[], hits: BookSignals['sceneHits']): string[] {
    return rankRangesByHits(books.map(b => ({ id: b.bookId, sceneRange: b.sceneRange })), hits);
}

/**
 * True when the book pick is clear enough to skip the AI chapter check: a book
 * is pinned, or the planner's first pick is also the book with the strongest
 * vector hits — two independent signals agreeing.
 */
export function isBookPickConfident(books: ArchiveBook[], signals: BookSignals): boolean {
    const known = new Set(books.map(b => b.bookId));
    if ((signals.pinnedBookIds ?? []).some(id => known.has(id.toUpperCase()))) return true;
    const planned = signals.plannerBookIds?.[0]?.toUpperCase();
    return !!planned && known.has(planned) && rankBooksByHits(books, signals.sceneHits)[0] === planned;
}

/**
 * Book ids ranked by keyword/NPC overlap with the turn's activations, each term
 * weighted by how rare it is across books — by the P5 era a main character
 * appears in every book, so their name alone must not pick one.
 */
function rankBooksByKeywords(books: ArchiveBook[], activations: Record<string, number>): string[] {
    const terms = (b: ArchiveBook) => ({
        keywords: uniq(b.keywords.map(t => t.toLowerCase())),
        npcs: uniq(b.npcs.map(t => t.toLowerCase())),
    });
    const df = new Map<string, number>();
    for (const b of books) {
        const t = terms(b);
        for (const term of new Set([...t.keywords, ...t.npcs])) df.set(term, (df.get(term) ?? 0) + 1);
    }
    const idf = (term: string) => Math.log(1 + books.length / (df.get(term) ?? 1));
    return books.map(b => {
        const t = terms(b);
        let score = 0;
        for (const kw of t.keywords) if (activations[kw]) score += activations[kw] * idf(kw);
        for (const npc of t.npcs) if (activations[npc]) score += activations[npc] * 2 * idf(npc);
        return { id: b.bookId, score };
    }).filter(s => s.score > 0).sort((a, b) => b.score - a.score).map(s => s.id);
}

/**
 * Find-then-zoom, step 1: which books is this turn about? Fuses keyword/NPC
 * overlap, the scene vector hits rolled up per book, and the planner's picks
 * (reciprocal-rank fusion), then puts pinned books in front. No AI call of its
 * own: the recall funnel runs against a short deadline. Returns at most `max`
 * ids (more only when more books are pinned), best first; empty when no signal
 * points anywhere, so the caller ranks every chapter as before.
 */
export function rankBooks(books: ArchiveBook[], activations: Record<string, number>, signals: BookSignals = {}, max = RECALL_BOOKS): string[] {
    if (books.length === 0) return [];
    const known = new Set(books.map(b => b.bookId));
    const valid = (ids: string[] | undefined) => uniq((ids ?? []).map(id => id.toUpperCase())).filter(id => known.has(id));

    const fused = new Map<string, number>();
    const add = (ranking: string[], weight: number) => ranking.forEach((id, i) => {
        fused.set(id, (fused.get(id) ?? 0) + weight / (BOOK_RRF_K + i + 1));
    });
    add(rankBooksByKeywords(books, activations), 1);
    add(rankBooksByHits(books, signals.sceneHits), 1);
    add(valid(signals.plannerBookIds), PLANNER_WEIGHT);

    const pinned = valid(signals.pinnedBookIds);
    const ranked = [...fused.entries()]
        .filter(([id]) => !pinned.includes(id))
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([id]) => id);
    return [...pinned, ...ranked.slice(0, Math.max(0, max - pinned.length))];
}
