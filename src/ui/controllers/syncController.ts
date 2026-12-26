import type { Logger } from '../../utils/logger';
import type { ConfigService, PluginService, SessionService } from '../../services';
import type { CatalogSyncState } from '../webview/types';

export interface SyncControllerDeps {
    logger: Logger;
    configService: ConfigService;
    sessionService: SessionService;
    pluginService: PluginService;
    getClient: () => any;
    getCurrentSessionId: () => string | null;
    postState: (type: string, payload: Record<string, any>) => void;
    onSynced: (data: {
        modelConfig?: any;
        quotaInfo?: any;
        systemStatus?: any;
        plugins?: any[] | undefined;
    }) => Promise<void>;
    getFallbackModelConfig: () => any;
}

/**
 * Owns live catalog sync deduplication, first-activation blocking modal flag,
 * and dynamic capsule stage emission.
 */
export class SyncController {
    private deps: SyncControllerDeps;
    private state: CatalogSyncState = {
        syncing: false,
        stage: '',
        stageKey: '',
        blocking: false
    };
    private inFlight: Promise<void> | null = null;

    constructor(deps: SyncControllerDeps) {
        this.deps = deps;
    }

    public getState(): CatalogSyncState {
        return this.state;
    }

    public emit(
        syncing: boolean,
        stageKey: string,
        options?: {
            blocking?: boolean | undefined;
            source?: 'first_activation' | 'startup' | 'manual' | 'background' | undefined;
            error?: string | undefined;
        }
    ): void {
        this.state = {
            syncing,
            stage: '',
            stageKey,
            blocking: syncing ? Boolean(options?.blocking) : false,
            source: options?.source,
            error: options?.error,
            lastSyncedAt: syncing ? this.state.lastSyncedAt : Date.now()
        };
        this.deps.postState('catalogSyncState', { catalogSyncState: this.state });
    }

    public async syncLiveCatalog(
        forceRefresh: boolean = true,
        stageKey: string = 'sync.stage.catalog',
        options?: {
            blocking?: boolean | undefined;
            source?: 'first_activation' | 'startup' | 'manual' | 'background' | undefined;
        }
    ): Promise<void> {
        if (this.inFlight) {
            return this.inFlight;
        }
        const effectiveStageKey = stageKey || 'sync.stage.catalog';
        const effectiveBlocking = Boolean(options?.blocking);
        const effectiveSource = options?.source || (effectiveBlocking ? 'first_activation' : 'background');

        const runSync = async (): Promise<void> => {
            this.emit(true, effectiveStageKey, {
                blocking: effectiveBlocking,
                source: effectiveSource
            });
            let syncError: string | undefined;
            let nextModelConfig: any = undefined;
            let nextQuotaInfo: any = undefined;
            let nextSystemStatus: any = undefined;
            let nextPlugins: any[] | undefined = undefined;

            try {
                const client = this.deps.getClient();
                const acpModels = client
                    ? await client.getAvailableModels(this.deps.getCurrentSessionId() || undefined).catch(() => [])
                    : [];
                const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 26000));
                const [synced, sysStatus, pluginsRes] = await Promise.all([
                    Promise.race([
                        this.deps.configService.syncCatalogWithHermes(this.deps.sessionService, acpModels, forceRefresh),
                        timeoutPromise
                    ]),
                    this.deps.pluginService.getSystemStatus().catch(() => null),
                    this.deps.pluginService.getPlugins(false).catch(() => null)
                ]);
                if (synced) {
                    nextModelConfig = synced;
                    if (synced.quota) nextQuotaInfo = synced.quota;
                } else if (!this.deps.getFallbackModelConfig()) {
                    nextModelConfig = await this.deps.configService.getModelConfig();
                }
                if (sysStatus) nextSystemStatus = sysStatus;
                if (pluginsRes?.plugins) nextPlugins = pluginsRes.plugins;
            } catch (error: any) {
                syncError = error?.message || String(error);
                this.deps.logger.warn('Live catalog sync error:', error);
                if (!this.deps.getFallbackModelConfig()) {
                    nextModelConfig = await this.deps.configService.getModelConfig().catch(() => null);
                }
            } finally {
                await this.deps.onSynced({
                    modelConfig: nextModelConfig,
                    quotaInfo: nextQuotaInfo,
                    systemStatus: nextSystemStatus,
                    plugins: nextPlugins
                });
                this.emit(false, syncError ? 'sync.stage.error' : 'sync.stage.done', {
                    blocking: false,
                    source: effectiveSource,
                    error: syncError
                });
            }
        };

        const tracked = runSync().finally(() => {
            if (this.inFlight === tracked) {
                this.inFlight = null;
            }
        });
        this.inFlight = tracked;
        return tracked;
    }
}
