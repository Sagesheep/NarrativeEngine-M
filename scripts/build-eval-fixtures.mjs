// Eval fixture builder (Plan 3). Embeds every fixture campaign's scenes/lore and
// queries with the REAL model for a given preset, caching vectors to
// `vectors.<preset>.json` next to each `campaign.json`. The eval suite then runs
// entirely offline against the cache(s), deterministic and fast.
//
//   npm run eval:build             # 'standard' preset — 384-dim MiniLM (bundled, offline)
//   npm run eval:build:high        # 'high' preset     — 768-dim bge-base (downloads from HF once)
//   node scripts/build-eval-fixtures.mjs <preset>   # any preset below
//
// Presets mirror the app's per-model setup (src/services/embedding/embedder.ts):
// repo, pooling, dtype q8, query/document prefixes, and the worker's chunking
// (1500-char single pass, else 1000-char windows with a 700 stride, averaged and
// re-normalized; the document prefix goes on every window). `standard`/`high`
// are the setup before the model upgrade: mean pooling, no prefixes.
//
// pooling 'sentence_embedding' = the model's own pooled output. EmbeddingGemma
// adds dense layers after its mean pooling, which the feature-extraction
// pipeline (last_hidden_state) skips.
//
// EVAL_MODEL_PATH=<dir> loads non-bundled models from a local folder laid out
// like the HF repos (<dir>/<org>/<name>/...) instead of downloading them.
import { pipeline, env, AutoTokenizer, AutoModel } from '@huggingface/transformers';
import fs from 'node:fs';
import path from 'node:path';

const SEARCH_PREFIX = 'Represent this sentence for searching relevant passages: ';
const PRESETS = {
    standard: { model: 'Xenova/all-MiniLM-L6-v2', bundled: true, pooling: 'mean', queryPrefix: '', docPrefix: '' },
    high: { model: 'Xenova/bge-base-en-v1.5', pooling: 'mean', queryPrefix: '', docPrefix: '' },
    highPrefix: { model: 'Xenova/bge-base-en-v1.5', pooling: 'mean', queryPrefix: SEARCH_PREFIX, docPrefix: '' },
    bgeBaseCls: { model: 'Xenova/bge-base-en-v1.5', pooling: 'cls', queryPrefix: SEARCH_PREFIX, docPrefix: '' },
    bgeSmall: { model: 'Xenova/bge-small-en-v1.5', pooling: 'cls', queryPrefix: SEARCH_PREFIX, docPrefix: '' },
    arcticXs: { model: 'Snowflake/snowflake-arctic-embed-xs', pooling: 'cls', queryPrefix: SEARCH_PREFIX, docPrefix: '' },
    arcticM: { model: 'Snowflake/snowflake-arctic-embed-m-v1.5', pooling: 'cls', queryPrefix: SEARCH_PREFIX, docPrefix: '' },
    gemma: { model: 'onnx-community/embeddinggemma-300m-ONNX', pooling: 'sentence_embedding', queryPrefix: 'task: search result | query: ', docPrefix: 'title: none | text: ' },
    mxbaiXs: { model: 'mixedbread-ai/mxbai-embed-xsmall-v1', pooling: 'mean', queryPrefix: '', docPrefix: '' },
    graniteSmall: { model: 'onnx-community/granite-embedding-small-english-r2-ONNX', pooling: 'cls', queryPrefix: '', docPrefix: '' },
    granite: { model: 'onnx-community/granite-embedding-english-r2-ONNX', pooling: 'cls', queryPrefix: '', docPrefix: '' },
    gteModern: { model: 'Alibaba-NLP/gte-modernbert-base', pooling: 'cls', queryPrefix: '', docPrefix: '' },
    nomic: { model: 'nomic-ai/nomic-embed-text-v1.5', pooling: 'mean', queryPrefix: 'search_query: ', docPrefix: 'search_document: ' },
    modernEmbed: { model: 'nomic-ai/modernbert-embed-base', pooling: 'mean', queryPrefix: 'search_query: ', docPrefix: 'search_document: ' },
};
// Long-context models (4k–8k tokens) also run whole-scene: one pass per
// document, no windows. `<preset>Whole`.
const WHOLE_SCENE_LIMIT = 32_000;
for (const key of ['mxbaiXs', 'graniteSmall', 'granite', 'gteModern', 'nomic', 'modernEmbed']) {
    PRESETS[`${key}Whole`] = { ...PRESETS[key], singlePassLimit: WHOLE_SCENE_LIMIT };
}

const preset = process.argv[2] ?? 'standard';
const cfg = PRESETS[preset];
if (!cfg) {
    console.error(`[eval:build] unknown preset "${preset}" — use one of: ${Object.keys(PRESETS).join(', ')}`);
    process.exit(1);
}

const SINGLE_PASS_LIMIT = 1500;
const WINDOW_SIZE = 1000;
const WINDOW_STRIDE = 700;

const localPath = cfg.bundled ? path.resolve('public/models') : process.env.EVAL_MODEL_PATH;
env.allowLocalModels = true;
if (localPath) env.localModelPath = localPath;
env.allowRemoteModels = !localPath;

// EVAL_FIXTURES_ROOT=<dir> builds caches for fixture campaigns kept outside the
// repo (e.g. a real campaign copied off a device).
const FIXTURES_ROOT = path.resolve(process.env.EVAL_FIXTURES_ROOT ?? 'src/services/__evals__/fixtures');
const round = (v) => Math.round(v * 1e6) / 1e6;

console.log(`[eval:build] preset=${preset} model=${cfg.model} pooling=${cfg.pooling} (${localPath ? 'local ' + localPath : 'remote download'})`);

let embedOnce;
if (cfg.pooling === 'sentence_embedding') {
    const tokenizer = await AutoTokenizer.from_pretrained(cfg.model);
    const model = await AutoModel.from_pretrained(cfg.model, { dtype: 'q8' });
    embedOnce = async (text) => {
        const out = await model(await tokenizer([text], { padding: true, truncation: true }));
        return Array.from(out.sentence_embedding.normalize(2, -1).data);
    };
} else {
    const pipe = await pipeline('feature-extraction', cfg.model, { dtype: 'q8' });
    embedOnce = async (text) => Array.from((await pipe(text, { pooling: cfg.pooling, normalize: true })).data);
}

async function embed(text, prefix) {
    if (text.length <= (cfg.singlePassLimit ?? SINGLE_PASS_LIMIT)) return (await embedOnce(prefix + text)).map(round);

    const windows = [];
    let i = 0;
    while (i < text.length) {
        windows.push(text.slice(i, i + WINDOW_SIZE));
        if (i + WINDOW_SIZE >= text.length) break;
        i += WINDOW_STRIDE;
    }
    const vecs = [];
    for (const w of windows) vecs.push(await embedOnce(prefix + w));
    const dim = vecs[0].length;
    const pooled = new Array(dim).fill(0);
    for (const v of vecs) for (let j = 0; j < dim; j++) pooled[j] += v[j];
    for (let j = 0; j < dim; j++) pooled[j] /= vecs.length;
    let norm = 0;
    for (let j = 0; j < dim; j++) norm += pooled[j] * pooled[j];
    norm = Math.sqrt(norm);
    if (norm > 0) for (let j = 0; j < dim; j++) pooled[j] /= norm;
    return pooled.map(round);
}

const dirs = fs.readdirSync(FIXTURES_ROOT).filter(d => fs.existsSync(path.join(FIXTURES_ROOT, d, 'campaign.json')));

for (const dir of dirs) {
    const campaign = JSON.parse(fs.readFileSync(path.join(FIXTURES_ROOT, dir, 'campaign.json'), 'utf8'));
    const docs = { scene: [], lore: [], npc: [], rule: [] };
    for (const s of campaign.scenes ?? []) docs.scene.push({ id: s.sceneId, vector: await embed(s.content, cfg.docPrefix) });
    for (const l of campaign.lore ?? []) docs.lore.push({ id: l.id, vector: await embed(l.content, cfg.docPrefix) });
    for (const n of campaign.npcs ?? []) docs.npc.push({ id: n.id, vector: await embed(n.profile ?? n.content ?? '', cfg.docPrefix) });

    // Key by the RAW query text (what retrieval passes), but embed with the
    // preset's query prefix.
    const queries = {};
    for (const q of campaign.queries ?? []) queries[q.query] = await embed(q.query, cfg.queryPrefix);

    const out = {
        preset,
        model: cfg.model,
        pooling: cfg.pooling,
        generatedAt: new Date().toISOString(),
        dims: docs.scene[0]?.vector.length ?? docs.lore[0]?.vector.length ?? 0,
        docs,
        queries,
    };
    fs.writeFileSync(path.join(FIXTURES_ROOT, dir, `vectors.${preset}.json`), JSON.stringify(out));
    console.log(`[eval:build] ${dir}: ${docs.scene.length} scenes, ${docs.lore.length} lore, ${Object.keys(queries).length} queries → vectors.${preset}.json (${out.dims}d)`);
}

console.log('[eval:build] done.');
