import * as vscode from 'vscode';
import type {
    ConnectorInfo,
    ConnectorService,
    MarketplaceService,
    McpService,
    PluginService,
    SkillService
} from '../../services';

export interface MarketplaceControllerDeps {
    pluginService: PluginService;
    marketplaceService: MarketplaceService;
    connectorService: ConnectorService;
    skillService: SkillService;
    mcpService: McpService;
    getAcpCommand: () => string | undefined;
    post: (payload: Record<string, any>) => void;
    onDataChanged: (patch: {
        skills?: any[];
        plugins?: any[];
        connectors?: ConnectorInfo[];
        systemStatus?: any;
        mcpServers?: any[];
    }) => void;
}

/**
 * Handles live routing for Skills Marketplace, Plugins catalog/actions,
 * Connectors OAuth flows, MCP Servers (`config.yaml`), and System Status.
 */
export class MarketplaceController {
    private deps: MarketplaceControllerDeps;

    constructor(deps: MarketplaceControllerDeps) {
        this.deps = deps;
    }

    public async refreshPlugins(includeCatalog: boolean): Promise<void> {
        const res = await this.deps.pluginService.getPlugins(includeCatalog);
        this.deps.onDataChanged({ plugins: res.plugins });
        this.deps.post({
            type: 'pluginsList',
            plugins: res.plugins,
            fromCache: Boolean(res.fromCache),
            catalogError: res.catalogError
        });
    }

    public async runPluginAction(action: string, name: string): Promise<void> {
        const acpCmd = this.deps.getAcpCommand();
        const result = await this.deps.pluginService.runPluginAction(action as any, name, acpCmd);
        const updated = await this.deps.pluginService.getPlugins(false);
        const sysStatus = await this.deps.pluginService.getSystemStatus().catch(() => null);
        this.deps.onDataChanged({
            plugins: updated.plugins,
            ...(sysStatus ? { systemStatus: sysStatus } : {})
        });
        this.deps.post({
            type: 'pluginActionResult',
            name,
            action,
            success: result.success,
            output: result.output
        });
    }

    public async refreshSkillsMarketplace(forceRefresh: boolean): Promise<void> {
        const res = await this.deps.marketplaceService.getSkillsMarketplace(forceRefresh);
        this.deps.post({
            type: 'skillsMarketplaceList',
            skills: res.skills,
            fromCache: res.fromCache,
            error: res.error
        });
    }

    public async installMarketplaceSkill(identifier: string): Promise<void> {
        const acpCmd = this.deps.getAcpCommand();
        const result = await this.deps.marketplaceService.installMarketplaceSkill(identifier, acpCmd);
        const skills = await this.deps.skillService.getSkills();
        this.deps.onDataChanged({ skills });
        this.deps.post({
            type: 'skillMarketplaceInstallResult',
            identifier,
            success: result.success,
            output: result.output
        });
    }

    public async refreshConnectors(): Promise<void> {
        const acpCmd = this.deps.getAcpCommand();
        const res = await this.deps.connectorService.listConnectors(acpCmd);
        this.deps.onDataChanged({ connectors: res.connectors });
        this.deps.post({
            type: 'connectorsList',
            connectors: res.connectors,
            authRequired: res.authRequired,
            error: res.error
        });
    }

    public async handleConnectorAction(message: any): Promise<void> {
        const acpCmd = this.deps.getAcpCommand();
        if (typeof message.app !== 'string' || !message.app.trim()) return;
        const app = message.app.trim().toLowerCase();

        if (message.action === 'connect') {
            const started = this.deps.connectorService.startConnectFlow(app, {
                alias: typeof message.alias === 'string' ? message.alias : undefined,
                configuredCommand: acpCmd,
                onAuthUrl: (url) => {
                    this.deps.post({ type: 'connectorConnectUrl', app, url });
                    vscode.env.openExternal(vscode.Uri.parse(url));
                },
                onComplete: async (result) => {
                    await this.refreshConnectors();
                    this.deps.post({
                        type: 'connectorActionResult',
                        action: 'connect',
                        app: result.app,
                        success: result.success,
                        output: result.output
                    });
                }
            });
            if (!started.started) {
                this.deps.post({
                    type: 'connectorActionResult',
                    action: 'connect',
                    app,
                    success: false,
                    output: started.error || 'Could not start connect flow'
                });
            }
        } else if (message.action === 'disconnect') {
            const result = await this.deps.connectorService.disconnectAccount(
                app,
                typeof message.alias === 'string' ? message.alias : undefined,
                acpCmd
            );
            await this.refreshConnectors();
            this.deps.post({
                type: 'connectorActionResult',
                action: 'disconnect',
                app,
                success: result.success,
                output: result.output
            });
        } else if (message.action === 'enable' || message.action === 'disable') {
            const result = await this.deps.connectorService.setConnectorEnabled(app, message.action === 'enable', acpCmd);
            await this.refreshConnectors();
            this.deps.post({
                type: 'connectorActionResult',
                action: message.action,
                app,
                success: result.success,
                output: result.output
            });
        }
    }

    public cancelConnectorConnect(): void {
        this.deps.connectorService.cancelConnectFlow();
        this.deps.post({ type: 'connectorActionResult', action: 'cancel', app: '', success: true, output: '' });
    }

    public async refreshSystemStatus(): Promise<void> {
        const status = await this.deps.pluginService.getSystemStatus();
        this.deps.onDataChanged({ systemStatus: status });
        this.deps.post({ type: 'systemStatus', systemStatus: status });
    }

    public async refreshMcpServers(): Promise<void> {
        const servers = await this.deps.mcpService.getServers();
        this.deps.onDataChanged({ mcpServers: servers });
        this.deps.post({ type: 'mcpServersList', servers });
    }

    public async toggleMcpServer(name: string, enabled: boolean): Promise<void> {
        const res = await this.deps.mcpService.setServerEnabled(name, enabled);
        const servers = await this.deps.mcpService.getServers();
        this.deps.onDataChanged({ mcpServers: servers });
        this.deps.post({
            type: 'mcpToggleResult',
            name,
            enabled,
            success: res.success,
            error: res.error,
            servers
        });
    }

    public async openConfigFile(): Promise<void> {
        const cfgPath = this.deps.mcpService.getConfigPath();
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(cfgPath));
        await vscode.window.showTextDocument(doc);
    }
}
