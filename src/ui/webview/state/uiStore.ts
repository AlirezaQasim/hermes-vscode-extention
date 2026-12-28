import { writable } from 'svelte/store';
import type {
    CatalogSyncState,
    ConnectorInfo,
    GoalArchitectureSettings,
    HermesGuardrailConfig,
    MarketplaceSkillItem,
    McpServerInfo,
    MemoryFileEntry,
    NotificationItem,
    PlanTaskItem,
    PluginInfo,
    RemoteControlState,
    SystemStatusInfo,
    TabId,
    WebviewToHostMessage
} from '../types';

declare function acquireVsCodeApi(): {
    postMessage(message: any): void;
    getState(): any;
    setState(state: any): void;
};

let vsCodeApi: ReturnType<typeof acquireVsCodeApi> | null = null;
try {
    if (typeof acquireVsCodeApi === 'function') {
        vsCodeApi = acquireVsCodeApi();
    }
} catch {
    // Standalone test environment
}

export function postToHost(message: WebviewToHostMessage): void {
    if (vsCodeApi) {
        vsCodeApi.postMessage(message);
    } else {
        console.log('[Webview -> Host Mock]:', message);
    }
}

export const activeTab = writable<TabId>('chat');
export const isConnected = writable<boolean>(false);
export const autoApproveSetting = writable<boolean>(false);
export const autoSyncOnStartupSetting = writable<boolean>(true);
export const cwdSetting = writable<string>('');
export const appVersion = writable<string>('');
export const goalModeStore = writable<boolean>(false);
export const goalSettingsStore = writable<GoalArchitectureSettings>({
    injectEnvContext: true,
    requireVerification: true,
    proposeBeforeOutOfScope: true,
    injectAgentsMdSummary: false,
    circuitBreakerEnabled: true,
    circuitBreakerFailures: 3,
    circuitBreakerMinutes: 15
});
export const guardrailConfigStore = writable<HermesGuardrailConfig>({
    compressionEnabled: true,
    compressionThreshold: 0.52,
    warningsEnabled: true,
    hardStopEnabled: false,
    hardStopExactFailure: 5,
    hardStopSameToolFailure: 8,
    memoryCharLimit: 2200,
    userCharLimit: 1375
});
export const memoryFilesStore = writable<MemoryFileEntry[]>([]);
export const remoteControlStore = writable<RemoteControlState>({
    settings: {
        handoffEnabled: false,
        defaultPlatform: '',
        mirrorEnabled: false,
        mirrorPlatform: '',
        mirrorToolProgress: false,
        mirrorApprovals: true,
        mirrorTurnSummary: true,
        mirrorIncludeDetails: false
    },
    platforms: [],
    approvalsMode: 'manual',
    approvers: [],
    approversIsWildcard: true,
    mirrorPluginEnabled: false,
    loading: false,
    error: null
});
export const jumpToToolIdStore = writable<string | null>(null);
export const isSketchOpenStore = writable<boolean>(false);
export const mcpServersStore = writable<McpServerInfo[]>([]);
export const planTasksStore = writable<PlanTaskItem[]>([]);
export const tasksDrawerOpenStore = writable<boolean>(false);
export const tasksPinnedStore = writable<boolean>(false);

export interface AgentActivity {
    state: 'idle' | 'thinking' | 'streaming' | 'tool' | 'writing_skill' | 'syncing';
    label: string;
    detail?: string;
}

export const agentActivity = writable<AgentActivity>({
    state: 'idle',
    label: 'Local CLI'
});

export interface ModalState {
    open: boolean;
    icon?: string;
    title: string;
    message: string;
    callout?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    onConfirm?: () => void;
}

export const modalStore = writable<ModalState>({
    open: false,
    title: '',
    message: ''
});

export function openModal(state: Omit<ModalState, 'open'>): void {
    modalStore.set({ ...state, open: true });
}

export function closeModal(): void {
    modalStore.update((s) => ({ ...s, open: false }));
}

export const toastStore = writable<string | null>(null);
export const notificationsStore = writable<NotificationItem[]>([]);
export const isNotifTrayOpen = writable<boolean>(false);

export const voiceTranscriptStore = writable<{ text: string; timestamp: number } | null>(null);
export const catalogSyncStore = writable<CatalogSyncState>({
    syncing: false,
    stage: '',
    stageKey: '',
    blocking: false
});
export const pluginsListStore = writable<PluginInfo[]>([]);
export const pluginsCatalogMetaStore = writable<{ fromCache: boolean; error: string | null }>({
    fromCache: false,
    error: null
});
export const skillsMarketplaceStore = writable<MarketplaceSkillItem[]>([]);
export const skillsMarketplaceMetaStore = writable<{ fromCache: boolean; error: string | null; loading: boolean }>({
    fromCache: false,
    error: null,
    loading: false
});
export const connectorsListStore = writable<ConnectorInfo[]>([]);
export const connectorsMetaStore = writable<{ authRequired: boolean; error: string | null; loading: boolean }>({
    authRequired: false,
    error: null,
    loading: false
});
export const connectorConnectingStore = writable<{ app: string; url?: string | null } | null>(null);
export const systemStatusStore = writable<SystemStatusInfo | null>(null);

const notifTimers = new Map<string, any>();

function detectLevel(message: string): NotificationItem['level'] {
    if (message.startsWith('⚠️') || /warn|offline|invalid/i.test(message)) return 'warning';
    if (message.startsWith('❌') || /fail|error/i.test(message)) return 'error';
    if (message.startsWith('✓') || message.startsWith('✅') || /saved|success|completed|connected|created/i.test(message)) return 'success';
    return 'info';
}

export function dismissNotification(id: string): void {
    const t = notifTimers.get(id);
    if (t) {
        clearTimeout(t);
        notifTimers.delete(id);
    }
    notificationsStore.update((list) => list.filter((item) => item.id !== id));
}

export function clearNotifications(): void {
    for (const t of notifTimers.values()) clearTimeout(t);
    notifTimers.clear();
    notificationsStore.set([]);
    toastStore.set(null);
}

export function pushNotification(message: string, level?: NotificationItem['level'], duration: number = 3600): void {
    const cleanMsg = String(message || '').trim();
    if (!cleanMsg) return;
    const id = `n-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const resolvedLevel = level || detectLevel(cleanMsg);
    notificationsStore.update((list) => [{ id, message: cleanMsg, level: resolvedLevel, timestamp: Date.now() }, ...list].slice(0, 8));
    toastStore.set(cleanMsg);

    if (duration > 0) {
        const timer = setTimeout(() => {
            dismissNotification(id);
        }, duration);
        notifTimers.set(id, timer);
    }
}

export function showToast(message: string, duration: number = 3200): void {
    pushNotification(message, undefined, duration);
}
