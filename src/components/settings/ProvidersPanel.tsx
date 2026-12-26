import { useEffect, useState } from 'react';
import { Plus, Trash2, ChevronDown, ChevronRight, Loader2, CheckCircle, XCircle } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { testConnection } from '../../services/chatEngine';
import type { LLMProvider, ApiFormat, ServiceTier } from '../../types';
import { detectFormatFromEndpoint, parseCustomBody } from '../../utils/llmApiHelper';
import { thinkingHostOf } from '../../utils/thinkingControl';
import { ensureModelCatalog, ensureOpenRouterServiceTiers, lookupServiceTiers, fetchNanoGptProviders, type NanoGptUpstream, type NanoGptUpstreamList } from '../../services/llm/modelCatalog';
import { toast } from '../Toast';
import { uid } from '../../utils/uid';

function getEndpointPlaceholder(apiFormat?: ApiFormat) {
    const fmt = apiFormat || 'openai';
    if (fmt === 'ollama') return 'http://localhost:11434  or  https://ollama.com';
    if (fmt === 'claude') return 'https://api.anthropic.com/v1';
    if (fmt === 'gemini') return 'https://generativelanguage.googleapis.com/v1beta';
    return 'http://localhost:11434/v1';
}

function getApiKeyPlaceholder(apiFormat?: ApiFormat) {
    const fmt = apiFormat || 'openai';
    if (fmt === 'ollama') return 'Ollama API key (optional for local)';
    if (fmt === 'claude') return 'sk-ant-...';
    if (fmt === 'gemini') return 'AIza...';
    return 'sk-...';
}

export function ProvidersPanel() {
    const settings = useAppStore(s => s.settings);
    const addProvider = useAppStore(s => s.addProvider);
    const updateProvider = useAppStore(s => s.updateProvider);
    const removeProvider = useAppStore(s => s.removeProvider);

    const [activeTab, setActiveTab] = useState(settings.providers[0]?.id || '');
    const [isExpanded, setIsExpanded] = useState(true);
    const [isTesting, setIsTesting] = useState(false);
    const [testResult, setTestResult] = useState<{ ok: boolean; detail: string } | null>(null);

    const activeProvider = settings.providers.find(p => p.id === activeTab) || settings.providers[0];

    // Which service tiers the active model offers, from its host's model list.
    const tierEndpoint = activeProvider?.endpoint ?? '';
    const tierModel = activeProvider?.modelName ?? '';
    const tierHostKnown = (activeProvider?.apiFormat || 'openai') === 'openai' && ['nanogpt', 'openrouter'].includes(thinkingHostOf(tierEndpoint));
    const [offeredTiers, setOfferedTiers] = useState<{ key: string; tiers: ServiceTier[] | undefined } | null>(null);
    const tierKey = `${tierEndpoint}|${tierModel}`;
    useEffect(() => {
        if (!tierHostKnown || !tierModel.trim()) return;
        let cancelled = false;
        const timer = setTimeout(async () => {
            await ensureModelCatalog(tierEndpoint, 10_000);
            await ensureOpenRouterServiceTiers(tierEndpoint, tierModel, 10_000);
            if (!cancelled) setOfferedTiers({ key: tierKey, tiers: lookupServiceTiers(tierEndpoint, tierModel) });
        }, 600);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [tierHostKnown, tierEndpoint, tierModel, tierKey]);
    const tiersForModel = offeredTiers?.key === tierKey ? offeredTiers.tiers : undefined;
    const tierNote = (tier: ServiceTier) => (tiersForModel && !tiersForModel.includes(tier) ? ' — not offered' : '');

    // Which upstream hosts NanoGPT can route the active model to.
    const isNanoGpt = (activeProvider?.apiFormat || 'openai') === 'openai' && thinkingHostOf(tierEndpoint) === 'nanogpt';
    const [upstreams, setUpstreams] = useState<{ key: string; list?: NanoGptUpstreamList; error?: string } | null>(null);
    useEffect(() => {
        if (!isNanoGpt || !tierModel.trim()) return;
        let cancelled = false;
        const timer = setTimeout(async () => {
            try {
                const list = await fetchNanoGptProviders(tierEndpoint, tierModel);
                if (!cancelled) setUpstreams({ key: tierKey, list });
            } catch (err) {
                if (!cancelled) setUpstreams({ key: tierKey, error: err instanceof Error ? err.message : String(err) });
            }
        }, 600);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [isNanoGpt, tierEndpoint, tierModel, tierKey]);
    const upstreamState = upstreams?.key === tierKey ? upstreams : null;
    const upstreamList = upstreamState?.list;
    const chosenUpstream = activeProvider?.upstreamProvider ?? '';
    const upstreamLabel = (u: NanoGptUpstream) => {
        const bits: string[] = [];
        if (u.inputPerM !== undefined && u.outputPerM !== undefined) bits.push(`$${u.inputPerM.toFixed(2)} / $${u.outputPerM.toFixed(2)} per M`);
        if (u.tps !== undefined) bits.push(`${Math.round(u.tps)} tok/s`);
        if (u.quantization) bits.push(u.quantization);
        if (!u.available) bits.push('unavailable');
        return bits.length ? `${u.name} — ${bits.join(', ')}` : u.name;
    };

    const handleAddProvider = () => {
        const newProvider: LLMProvider = {
            id: uid(),
            label: `Provider ${settings.providers.length + 1}`,
            endpoint: 'http://localhost:11434/v1',
            apiKey: '',
            modelName: '',
            apiFormat: 'openai',
            streamingEnabled: true,
        };
        addProvider(newProvider);
        setActiveTab(newProvider.id);
        setTestResult(null);
    };

    const handleRemoveProvider = (id: string) => {
        if (settings.providers.length <= 1) return;
        removeProvider(id);
        const remaining = settings.providers.filter(p => p.id !== id);
        setActiveTab(remaining[0]?.id || '');
        setTestResult(null);
    };

    const handleFieldChange = (field: keyof LLMProvider, value: string | number | boolean | undefined) => {
        if (!activeProvider) return;
        updateProvider(activeProvider.id, { [field]: value });
    };

    const handleApiFormatChange = (newFormat: ApiFormat) => {
        if (!activeProvider) return;
        let endpoint = (activeProvider.endpoint || '').replace(/\/+$/, '');
        if (newFormat === 'ollama') {
            endpoint = endpoint.replace(/\/v1\/?$/, '').replace(/\/+$/, '');
        } else if (newFormat === 'openai' || newFormat === 'claude') {
            if (endpoint && !endpoint.endsWith('/v1') && /localhost:11434|127\.0\.0\.1:11434/.test(endpoint)) {
                endpoint = endpoint + '/v1';
            }
        }
        updateProvider(activeProvider.id, { apiFormat: newFormat, endpoint });
    };

    const handleEndpointBlur = (endpoint: string) => {
        if (!activeProvider || !endpoint) return;
        const detected = detectFormatFromEndpoint(endpoint);
        if (!detected) return;
        const currentFormat = activeProvider.apiFormat || 'openai';
        if (currentFormat === detected) return;
        let normalizedEndpoint = endpoint.replace(/\/+$/, '');
        if (detected === 'ollama') {
            normalizedEndpoint = normalizedEndpoint.replace(/\/v1\/?$/, '').replace(/\/+$/, '');
        }
        updateProvider(activeProvider.id, { apiFormat: detected, endpoint: normalizedEndpoint });
    };

    const handleTest = async () => {
        if (!activeProvider || !activeProvider.endpoint) return;
        setIsTesting(true);
        setTestResult(null);
        const result = await testConnection(activeProvider);
        setTestResult(result);
        setIsTesting(false);
        if (result.ok) {
            toast.success('Connection successful');
        } else {
            toast.error(`Connection failed: ${result.detail}`);
        }
    };

    const canDelete = settings.providers.length > 1;
    const config = activeProvider;
    const parsedBody = parseCustomBody(config?.customBody);
    const bodyError = 'error' in parsedBody ? parsedBody.error : null;

    return (
        <div className="flex flex-col">
            <div className="flex flex-col mb-8">
                <label className="text-text-dim text-xs uppercase tracking-widest mb-3 font-bold">Providers</label>
                <div className="flex items-center gap-1 border-b border-border overflow-x-auto pb-px">
                    {settings.providers.map((p) => (
                        <button
                            key={p.id}
                            onClick={() => { setActiveTab(p.id); setTestResult(null); }}
                            className={`px-4 py-3 md:py-2 text-xs md:text-[11px] uppercase tracking-wider whitespace-nowrap transition-all border-b-2 -mb-px ${activeTab === p.id
                                ? 'text-terminal border-terminal bg-terminal/5 font-bold'
                                : 'text-text-dim border-transparent hover:text-text-primary'
                            }`}
                        >
                            {p.label || p.modelName || 'Provider'}
                        </button>
                    ))}
                    <button
                        onClick={handleAddProvider}
                        className="px-4 py-3 md:py-2 text-text-dim hover:text-terminal transition-colors touch-btn"
                    >
                        <Plus size={18} />
                    </button>
                </div>
            </div>

            {config && (
                <div className="mb-8">
                    <div className="border border-border rounded mb-3 bg-void-lighter overflow-hidden">
                        <button
                            onClick={() => setIsExpanded(!isExpanded)}
                            className="w-full flex items-center justify-between p-3 bg-void hover:bg-surface transition-colors min-h-[48px]"
                        >
                            <div className="flex items-center gap-2 text-sm font-bold text-text-primary uppercase tracking-wider">
                                {isExpanded ? <ChevronDown size={16} className="text-terminal" /> : <ChevronRight size={16} className="text-text-dim" />}
                                {config.label || config.modelName || 'Provider'}
                            </div>
                        </button>

                        {isExpanded && (
                            <div className="p-4 space-y-4 border-t border-border bg-void">
                                <div>
                                    <label className="block text-[11px] text-text-dim uppercase tracking-wider mb-1">Label</label>
                                    <input
                                        type="text"
                                        value={config.label}
                                        onChange={(e) => handleFieldChange('label', e.target.value)}
                                        placeholder="My Provider"
                                        className="w-full bg-surface border border-border px-3 py-3 md:py-2 text-[16px] md:text-sm text-text-primary placeholder:text-text-dim/40 focus:border-terminal focus:outline-none"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[11px] text-text-dim uppercase tracking-wider mb-1">API Endpoint</label>
                                    <input
                                        type="text"
                                        value={config.endpoint}
                                        onChange={(e) => handleFieldChange('endpoint', e.target.value)}
                                        onBlur={(e) => handleEndpointBlur(e.target.value)}
                                        placeholder={getEndpointPlaceholder(config.apiFormat)}
                                        className="w-full bg-surface border border-border px-3 py-3 md:py-2 text-[16px] md:text-sm text-text-primary placeholder:text-text-dim/40 font-mono focus:border-terminal focus:outline-none"
                                    />
                                    {(config.apiFormat || 'openai') === 'ollama' && (
                                        <p className="text-[10px] text-text-dim mt-1">
                                            Local: <span className="font-mono">http://localhost:11434</span> &middot; Cloud: <span className="font-mono">https://ollama.com</span> (needs API key)
                                        </p>
                                    )}
                                </div>
                                <div>
                                    <label className="block text-[11px] text-text-dim uppercase tracking-wider mb-1">API Format</label>
                                    <select
                                        value={config.apiFormat || 'openai'}
                                        onChange={(e) => handleApiFormatChange(e.target.value as ApiFormat)}
                                        className="w-full bg-surface border border-border px-3 py-3 md:py-2 text-[16px] md:text-sm text-text-primary focus:border-terminal focus:outline-none appearance-none"
                                    >
                                        <option value="openai">OpenAI</option>
                                        <option value="ollama">Ollama</option>
                                        <option value="claude">Claude (Anthropic)</option>
                                        <option value="gemini">Gemini (Google)</option>
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-[11px] text-text-dim uppercase tracking-wider mb-1">Model Name</label>
                                    <input
                                        type="text"
                                        value={config.modelName}
                                        onChange={(e) => handleFieldChange('modelName', e.target.value)}
                                        placeholder="llama3"
                                        className="w-full bg-surface border border-border px-3 py-3 md:py-2 text-[16px] md:text-sm text-text-primary placeholder:text-text-dim/40 font-mono focus:border-terminal focus:outline-none"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[11px] text-text-dim uppercase tracking-wider mb-1">API Key</label>
                                    <input
                                        type="password"
                                        value={config.apiKey}
                                        onChange={(e) => handleFieldChange('apiKey', e.target.value)}
                                        placeholder={getApiKeyPlaceholder(config.apiFormat)}
                                        className="w-full bg-surface border border-border px-3 py-3 md:py-2 text-[16px] md:text-sm text-text-primary placeholder:text-text-dim/40 font-mono focus:border-terminal focus:outline-none"
                                    />
                                </div>
                                <div className="flex items-center justify-between gap-3 py-2">
                                    <label className="text-[11px] text-text-dim uppercase tracking-wider truncate">Enable Streaming</label>
                                    <button
                                        onClick={() => handleFieldChange('streamingEnabled', config.streamingEnabled === false)}
                                        className={`relative w-11 h-6 shrink-0 rounded-full transition-colors ${config.streamingEnabled !== false ? 'bg-terminal/60' : 'bg-border'}`}
                                        title={config.streamingEnabled !== false ? 'Streaming on — click to disable' : 'Streaming off — click to enable'}
                                    >
                                        <span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white transition-transform ${config.streamingEnabled !== false ? 'translate-x-5' : 'translate-x-0'}`} />
                                    </button>
                                </div>
                                {tierHostKnown && (
                                    <div>
                                        <label className="block text-[11px] text-text-dim uppercase tracking-wider mb-1">Service Tier</label>
                                        <select
                                            value={config.serviceTier ?? ''}
                                            onChange={(e) => handleFieldChange('serviceTier', (e.target.value || undefined) as ServiceTier | undefined)}
                                            className="w-full bg-surface border border-border px-3 py-3 md:py-2 text-[16px] md:text-sm text-text-primary focus:border-terminal focus:outline-none appearance-none"
                                        >
                                            <option value="">Default</option>
                                            <option value="flex">Flex (cheaper, slower){tierNote('flex')}</option>
                                            <option value="priority">Priority (faster, costs more){tierNote('priority')}</option>
                                        </select>
                                        <p className="text-[10px] text-text-dim mt-1">
                                            {tiersForModel === undefined
                                                ? 'Only some models offer a tier.'
                                                : tiersForModel.length === 0
                                                    ? 'This model offers no tiers; requests run at the default tier.'
                                                    : `This model offers: ${tiersForModel.map(t => (t === 'flex' ? 'Flex' : 'Priority')).join(', ')}.`}
                                            {' '}A tier the model does not offer is not sent.
                                        </p>
                                    </div>
                                )}
                                {isNanoGpt && (
                                    <div>
                                        <label className="block text-[11px] text-text-dim uppercase tracking-wider mb-1">Upstream Provider</label>
                                        <select
                                            value={chosenUpstream}
                                            onChange={(e) => handleFieldChange('upstreamProvider', e.target.value || undefined)}
                                            disabled={!chosenUpstream && !upstreamList?.selectable}
                                            className="w-full bg-surface border border-border px-3 py-3 md:py-2 text-[16px] md:text-sm text-text-primary focus:border-terminal focus:outline-none appearance-none disabled:opacity-50"
                                        >
                                            <option value="">Auto (NanoGPT picks)</option>
                                            {chosenUpstream && !upstreamList?.providers.some(u => u.id === chosenUpstream) && (
                                                <option value={chosenUpstream}>{chosenUpstream}</option>
                                            )}
                                            {upstreamList?.selectable && upstreamList.providers.map(u => (
                                                <option key={u.id} value={u.id}>{upstreamLabel(u)}</option>
                                            ))}
                                        </select>
                                        <p className="text-[10px] text-text-dim mt-1">
                                            {!tierModel.trim()
                                                ? 'Enter a model name to see its providers.'
                                                : upstreamState?.error
                                                    ? `Could not load providers (${upstreamState.error}).`
                                                    : !upstreamList
                                                        ? 'Loading providers…'
                                                        : !upstreamList.selectable
                                                            ? 'NanoGPT routes this model itself; a chosen provider is not used.'
                                                            : 'Preferred host; NanoGPT falls back to another if it fails.'}
                                            {chosenUpstream && ' A chosen provider is billed pay-as-you-go (~5% markup), not from a subscription.'}
                                        </p>
                                    </div>
                                )}
                                <div>
                                    <label htmlFor="provider-max-output" className="block text-[11px] text-text-dim uppercase tracking-wider mb-1">Max Output Tokens</label>
                                    <input
                                        id="provider-max-output"
                                        type="number"
                                        inputMode="numeric"
                                        min={1}
                                        value={config.maxOutputTokens ?? ''}
                                        onChange={(e) => handleFieldChange('maxOutputTokens', e.target.valueAsNumber > 0 ? Math.round(e.target.valueAsNumber) : undefined)}
                                        placeholder="No limit"
                                        className="w-full bg-surface border border-border px-3 py-3 md:py-2 text-[16px] md:text-sm text-text-primary placeholder:text-text-dim/40 font-mono focus:border-terminal focus:outline-none"
                                    />
                                    <p className="text-[10px] text-text-dim mt-1">The longest reply this model accepts, thinking included. Set it only if the host refuses requests for being too long.</p>
                                </div>
                                <div>
                                    <label htmlFor="provider-custom-body" className="block text-[11px] text-text-dim uppercase tracking-wider mb-1">Custom Body</label>
                                    <textarea
                                        id="provider-custom-body"
                                        value={config.customBody ?? ''}
                                        onChange={(e) => handleFieldChange('customBody', e.target.value || undefined)}
                                        placeholder={'{\n  "top_a": 0.2\n}'}
                                        rows={4}
                                        spellCheck={false}
                                        autoCapitalize="off"
                                        className={`w-full bg-surface border px-3 py-2 text-[16px] md:text-xs text-text-primary placeholder:text-text-dim/40 font-mono focus:outline-none resize-y ${bodyError ? 'border-danger/60 focus:border-danger' : 'border-border focus:border-terminal'}`}
                                    />
                                    <p className={`text-[10px] mt-1 break-words ${bodyError ? 'text-danger' : 'text-text-dim'}`}>
                                        {bodyError
                                            ? `Not sent: ${bodyError}`
                                            : <>JSON added to every request to this provider, over the app's own values. Set a field to <code>null</code> to remove it. <code>messages</code>, <code>contents</code> and <code>stream</code> can't be changed.</>}
                                    </p>
                                </div>
                                <p className="text-[11px] text-text-dim">
                                    Thinking is set per slot in AI Presets, so one provider can think for the story and skip it for helper calls.
                                </p>
                                <div className="pt-2">
                                    <button
                                        onClick={handleTest}
                                        disabled={isTesting || !config.endpoint}
                                        className="w-full bg-surface border border-terminal/40 hover:border-terminal text-terminal text-xs uppercase tracking-widest py-3 transition-all hover:glow-border disabled:opacity-50 flex items-center justify-center gap-2 min-h-[48px]"
                                    >
                                        {isTesting ? <><Loader2 size={14} className="animate-spin" /> Testing...</> : 'Test Connection'}
                                    </button>
                                    {testResult && (
                                        <div className={`flex items-center gap-2 text-xs px-3 py-2 border mt-2 ${testResult.ok ? 'border-terminal/30 text-terminal bg-terminal/5' : 'border-danger/30 text-danger bg-danger/5'}`}>
                                            {testResult.ok ? <CheckCircle size={14} /> : <XCircle size={14} />}
                                            {testResult.detail}
                                        </div>
                                    )}
                                </div>
                                <div className="pt-2">
                                    <button
                                        onClick={() => handleRemoveProvider(config.id)}
                                        disabled={!canDelete}
                                        className="w-full bg-void border border-danger/40 text-danger text-xs uppercase tracking-widest py-3 transition-all hover:bg-danger/10 disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center gap-2 min-h-[48px]"
                                    >
                                        <Trash2 size={14} /> Delete Provider
                                    </button>
                                    {!canDelete && (
                                        <p className="text-[10px] text-text-dim mt-1 text-center">Cannot delete the last provider</p>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}