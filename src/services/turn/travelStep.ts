import type { ChatMessage, GameContext } from '../../types';
import { storeAccess } from '../ports/store';
import { commitPendingTurn } from './pendingCommit';

/** Makes one travel move. The last reply is saved first, so the journey starts from where that scene ended. */
export async function takeTravelStep(move: (context: GameContext) => { patch: Partial<GameContext>; message: ChatMessage } | null): Promise<boolean> {
    const campaignId = storeAccess().getState().activeCampaignId;
    try { await commitPendingTurn(); }
    catch { return false; } // commitPendingTurn already explained the failure.
    const store = storeAccess().getState();
    if (!campaignId || store.activeCampaignId !== campaignId || store.pipelinePhase !== 'idle') return false;
    const step = move(store.context);
    if (!step) return false;
    store.updateContext(step.patch);
    store.addMessage(step.message);
    return true;
}
