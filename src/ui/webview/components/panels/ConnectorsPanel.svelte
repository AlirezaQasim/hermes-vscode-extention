<script>
    import {
        connectorsListStore,
        connectorsMetaStore,
        connectorConnectingStore,
        openModal,
        postToHost,
        showToast
    } from '../../state/uiStore';
    import { tStore as t } from '../../i18n';
    import MarketplaceCapsule from '../hud/MarketplaceCapsule.svelte';

    let filter = 'all'; // 'all' | 'connected' | 'available'
    let search = '';

    $: connectedCount = $connectorsListStore.filter((c) => c.connected).length;
    $: availableCount = $connectorsListStore.filter((c) => !c.connected).length;

    $: filteredConnectors = $connectorsListStore.filter((c) => {
        if (filter === 'connected' && !c.connected) return false;
        if (filter === 'available' && c.connected) return false;
        if (!search.trim()) return true;
        const q = search.toLowerCase();
        return (c.name || '').toLowerCase().includes(q)
            || (c.accounts || []).some((a) => (a.name || '').toLowerCase().includes(q));
    });

    $: marketplaceItems = $connectorsListStore.map((c) => ({
        name: c.name,
        identifier: c.name,
        description: c.connected ? $t('connectors.connected') : $t('connectors.notConnected'),
        tier: c.connected ? 'connected' : 'available',
        connected: c.connected,
        installed: c.connected
    }));

    function handleRefresh() {
        connectorsMetaStore.update((m) => ({ ...m, loading: true }));
        postToHost({ type: 'refreshConnectors' });
        showToast($t('connectors.refreshed'));
    }

    function handleConnect(app) {
        postToHost({ type: 'connectorAction', action: 'connect', app });
    }

    function handleCancelConnect() {
        postToHost({ type: 'cancelConnectorConnect' });
    }

    function handleOpenUrl(url) {
        if (url) {
            postToHost({ type: 'openExternalUrl', url });
        }
    }

    async function handleCopyUrl(url) {
        if (!url) return;
        try {
            await navigator.clipboard.writeText(url);
            showToast($t('connectors.linkCopied'));
        } catch {
            showToast(url);
        }
    }

    function handleToggleEnabled(conn) {
        postToHost({
            type: 'connectorAction',
            action: conn.enabledForAgent ? 'disable' : 'enable',
            app: conn.name
        });
    }

    function promptDisconnect(conn, alias) {
        openModal({
            icon: '🔌',
            title: $t('modal.confirmTitle'),
            message: $t('connectors.disconnectConfirm'),
            callout: alias ? `${conn.name} (${alias})` : conn.name,
            confirmLabel: $t('connectors.disconnect'),
            cancelLabel: $t('modal.cancel'),
            onConfirm: () => {
                postToHost({ type: 'connectorAction', action: 'disconnect', app: conn.name, alias });
            }
        });
    }

    function handleAuthUpgrade() {
        postToHost({ type: 'runAuthUpgradeTerminal' });
    }

    function handleMarketplaceAction(e) {
        const item = e.detail?.item;
        if (!item) return;
        if (!item.connected) {
            handleConnect(item.name);
        }
    }
</script>

<div class="panel-container connectors-panel">
    <div class="panel-header">
        <div class="panel-title-row">
            <h3>{$t('connectors.title')}</h3>
            <div class="panel-actions">
                <button type="button" class="btn-panel-action" on:click={handleRefresh} disabled={$connectorsMetaStore.loading}>
                    <span class="btn-action-icon {$connectorsMetaStore.loading ? 'spinning' : ''}">↻</span>
                    <span>{$t('connectors.refresh')}</span>
                </button>
            </div>
        </div>
        <p class="panel-desc">{$t('connectors.desc')}</p>

        <MarketplaceCapsule
            mode="connectors"
            items={marketplaceItems}
            loading={$connectorsMetaStore.loading}
            fromCache={false}
            error={$connectorsMetaStore.error}
            on:refresh={handleRefresh}
            on:action={handleMarketplaceAction}
        />

        <div class="filter-pills-row">
            <button type="button" class="filter-pill {filter === 'all' ? 'active' : ''}" on:click={() => (filter = 'all')}>
                <span>{$t('connectors.filter.all')} ({$connectorsListStore.length})</span>
            </button>
            <button type="button" class="filter-pill {filter === 'connected' ? 'active' : ''}" on:click={() => (filter = 'connected')}>
                <span>{$t('connectors.filter.connected')} ({connectedCount})</span>
            </button>
            <button type="button" class="filter-pill {filter === 'available' ? 'active' : ''}" on:click={() => (filter = 'available')}>
                <span>{$t('connectors.filter.available')} ({availableCount})</span>
            </button>
        </div>

        <input
            type="text"
            bind:value={search}
            class="search-input"
            placeholder={$t('connectors.search')}
        />
    </div>

    {#if $connectorConnectingStore}
        <div class="connector-waiting-banner">
            <div class="connector-waiting-top">
                <span class="spinning">↻</span>
                <span><strong><bdi dir="ltr">{$connectorConnectingStore.app}</bdi></strong> — {$t('connectors.connecting')}</span>
            </div>
            <div class="connector-waiting-actions">
                {#if $connectorConnectingStore.url}
                    <button type="button" class="btn-card-action btn-use-skill" on:click={() => handleOpenUrl($connectorConnectingStore.url)}>
                        {$t('connectors.openLink')}
                    </button>
                    <button type="button" class="btn-card-action" on:click={() => handleCopyUrl($connectorConnectingStore.url)}>
                        {$t('connectors.copyLink')}
                    </button>
                {/if}
                <button type="button" class="btn-card-action btn-delete-session" on:click={handleCancelConnect}>
                    {$t('connectors.cancel')}
                </button>
            </div>
        </div>
    {/if}

    {#if $connectorsMetaStore.authRequired}
        <div class="empty-state">
            <span class="empty-icon">🔐</span>
            <p class="bidi-plaintext" dir="auto">{$t('connectors.authRequired')}</p>
            <button type="button" class="btn-panel-action btn-primary-subtle" on:click={handleAuthUpgrade}>
                {$t('connectors.authUpgradeBtn')}
            </button>
        </div>
    {:else}
        <div id="connectors-list" class="cards-list">
            {#if filteredConnectors.length === 0}
                <div class="empty-state">
                    <span class="empty-icon">🔌</span>
                    <p>{$connectorsMetaStore.error || $t('connectors.empty')}</p>
                </div>
            {:else}
                {#each filteredConnectors as conn (conn.name)}
                    <div class="skill-card" data-connector={conn.name}>
                        <div class="skill-card-header">
                            <span class="card-title"><bdi dir="ltr">🔌 {conn.name}</bdi></span>
                            <div class="card-badges">
                                <span class="chip-tag {conn.connected ? 'chip-learned' : 'chip-count'}">
                                    {conn.connected ? $t('connectors.connected') : $t('connectors.notConnected')}
                                </span>
                                {#if !conn.enabledForAgent}
                                    <span class="chip-tag chip-archived-badge">{$t('connectors.offForAgent')}</span>
                                {/if}
                            </div>
                        </div>

                        {#if conn.accounts && conn.accounts.length > 0}
                            <div class="connector-accounts-list">
                                {#each conn.accounts as acc (`${acc.app}-${acc.name}`)}
                                    <div class="connector-account-row">
                                        <span class="connector-account-name"><bdi dir="ltr">{acc.name}</bdi></span>
                                        <span class="chip-tag chip-count" dir="ltr">{acc.status}</span>
                                        <button type="button" class="btn-card-action btn-delete-session" on:click={() => promptDisconnect(conn, acc.name)}>
                                            {$t('connectors.disconnect')}
                                        </button>
                                    </div>
                                {/each}
                            </div>
                        {/if}

                        <div class="card-footer">
                            <button type="button" class="btn-card-action" on:click={() => handleToggleEnabled(conn)}>
                                {conn.enabledForAgent ? $t('connectors.disable') : $t('connectors.enable')}
                            </button>
                            <button type="button" class="btn-card-action btn-use-skill" on:click={() => handleConnect(conn.name)}>
                                {$t('connectors.connect')}
                            </button>
                        </div>
                    </div>
                {/each}
            {/if}
        </div>
    {/if}
</div>
