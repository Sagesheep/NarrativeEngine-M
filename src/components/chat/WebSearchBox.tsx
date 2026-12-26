import { Globe } from 'lucide-react';
import type { WebSearchRecord } from '../../types';

/** What an `!online` search found, on the player's own message. Collapsed until tapped. */
export function WebSearchBox({ search }: { search: WebSearchRecord }) {
    return (
        <details className="mb-2 min-w-0 rounded-sm border border-terminal/20 bg-void-darker">
            <summary className="flex min-h-[44px] cursor-pointer items-center gap-2 px-3 py-1.5 text-xs text-text-dim">
                <Globe size={13} className="shrink-0 text-terminal" />
                <span className="min-w-0 truncate">Searched: {search.query}</span>
            </summary>
            <div className="space-y-3 border-t border-terminal/10 px-3 py-2 text-xs text-text-dim">
                <p className="whitespace-pre-wrap break-words leading-relaxed">{search.findings}</p>
                {search.sources.length > 0 && (
                    <ul>
                        {search.sources.map(source => (
                            <li key={source.url}>
                                <a href={source.url} target="_blank" rel="noopener noreferrer" className="flex min-h-[44px] items-center text-terminal underline underline-offset-2 [overflow-wrap:anywhere]">
                                    {source.title}
                                </a>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </details>
    );
}
