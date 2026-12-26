<script>
    import { mcpServersStore, postToHost, showToast } from '../../state/uiStore';
    import { tStore as t } from '../../i18n';

    let isRefreshing = false;

    function handleRefresh() {
        isRefreshing = true;
        postToHost({ type: 'refreshMcpServers' });
        showToast($t('mcp.refreshed'));
        setTimeout(() => { isRefreshing = false; }, 600);
    }

    function handleToggle(server) {
        const next = !server.enabled;
        postToHost({ type: 'toggleMcpServer', name: server.name, enabled: next });
        showToast(next ? $t('mcp.enabledToast', { name: server.name }) : $t('mcp.disabledToast', { name: server.name }));
    }

    function handleOpenConfig() {
        postToHost({ type: 'openConfigFile' });
    }
</script>

<div class="panel-container mcp-panel">
    <div class="panel-header">
        <div class="panel-title-row">
            <h3>{$t('mcp.title')}</h3>
            <div class="panel-actions">
                <button type="button" class="btn-panel-action chrome-pill" on:click={handleOpenConfig}>
                    <span>📄</span>
                    <span>{$t('mcp.openConfig')}</span>
                </button>
                <button type="button" class="btn-panel-action chrome-pill" on:click={handleRefresh} disabled={isRefreshing}>
                    <span class="btn-action-icon {isRefreshing ? 'spinning' : ''}">↻</span>
                    <span>{$t('mcp.refresh')}</span>
                </button>
            </div>
        </div>
        <p class="panel-desc">{$t('mcp.desc')}</p>
    </div>

    <div id="mcp-servers-list" class="cards-list">
        {#if $mcpServersStore.length === 0}
            <div class="empty-state">
                <span class="empty-icon">🔌</span>
                <p>{$t('mcp.empty')}</p>
                <button type="button" class="btn-card-action chrome-pill" on:click={handleOpenConfig}>
                    <span>{$t('mcp.openConfig')}</span>
                </button>
            </div>
        {:else}
            {#each $mcpServersStore as server (server.name)}
                <div class="skill-card mcp-server-card" data-mcp={server.name}>
                    <div class="skill-card-header">
                        <span class="card-title"><bdi>🔌 {server.name}</bdi></span>
                        <div class="card-badges">
                            <span class="chip-tag chip-count" dir="ltr">{server.transport}</span>
                            <button
                                type="button"
                                class="mcp-toggle-btn chrome-pill {server.enabled ? 'is-on' : 'is-off'}"
                                aria-pressed={server.enabled}
                                on:click={() => handleToggle(server)}
                            >
                                {server.enabled ? $t('mcp.on') : $t('mcp.off')}
                            </button>
                        </div>
                    </div>
                    {#if server.command || server.url}
                        <div class="card-desc mcp-endpoint" dir="ltr">
                            <code>{server.url || `${server.command}${server.args?.length ? ' ' + server.args.join(' ') : ''}`}</code>
                        </div>
                    {/if}
                </div>
            {/each}
        {/if}
    </div>
</div>
