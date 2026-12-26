import { ScrollText, Globe, Zap, BookOpen, Bookmark, Brain, Sliders, Images, NotebookPen, MapPin, MessageSquareCode, type LucideIcon } from 'lucide-react';
import type { ContextTabId } from '../../types';

export const CONTEXT_TABS: readonly { id: ContextTabId; label: string; icon: LucideIcon }[] = [
  { id: 'sys',       label: 'System',    icon: ScrollText },
  { id: 'rules-mgr', label: 'RuleMgr',   icon: Sliders },
  { id: 'prompts',   label: 'Prompts',   icon: MessageSquareCode },
  { id: 'world',     label: 'World',     icon: Globe },
  { id: 'places',    label: 'Places',    icon: MapPin },
  { id: 'mem',       label: 'Knowledge', icon: Brain },
  { id: 'eng',       label: 'Engines',   icon: Zap },
  { id: 'gallery',   label: 'Gallery',   icon: Images },
  { id: 'chapters',  label: 'Chapters',  icon: BookOpen },
  { id: 'chr',       label: 'Bookkeep',  icon: Bookmark },
  { id: 'notes',     label: 'Notes',     icon: NotebookPen },
];
