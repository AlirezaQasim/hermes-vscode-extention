<script>
    import { pluginsListStore, pluginsCatalogMetaStore, openModal, postToHost, showToast } from '../../state/uiStore';
    import { tStore as t } from '../../i18n';
    import MarketplaceCapsule from '../hud/MarketplaceCapsule.svelte';

    let pluginFilter = 'installed';
    let pluginSearch = '';
    let isRefreshing = false;

    $: installedCount = $pluginsListStore.filter(p => p.installed).length;
    $: catalogCount = $pluginsListStore.length;

    $: filteredPlugins = $pluginsListStore.filter((p) => {
        if (pluginFilter === 'installed' && !p.installed) return false;
        if (!pluginSearch.trim()) return true;
        const q = pluginSearch.toLowerCase();
        return (
            (p.name || '').toLowerCase().includes(q) ||
            (p.description || '').toLowerCase().includes(q) ||
            (p.tier || '').toLowerCase().includes(q)
        );
    });

    function handleRefreshCatalog() {
        if (isRefreshing) return;
        isRefreshing = true;
        postToHost({ type: 'refreshPlugins', includeCatalog: true });
        showToast($t('plugins.refreshed'));
        setTimeout(() => { isRefreshing = false; }, 900);
    }

    function handleMarketplaceOpen() {
        if ($pluginsListStore.length <= 10 && !isRefreshing) {
            postToHost({ type: 'refreshPlugins', includeCatalog: true });
        }
    }

    function handleMarketplaceAction(e) {
        const item = e.detail?.item;
        if (!item) return;
        if (!item.installed) runAction('install', item);
        else if (item.updateAvailable) runAction('update', item);
    }

    function runAction(action, plugin) {
        if (action === 'remove') {
            openModal({
                icon: '🗑️',
                title: $t('modal.confirmTitle'),
                message: $t('plugins.removeConfirm'),
                callout: plugin.name,
                confirmLabel: $t('plugins.remove'),
                cancelLabel: $t('modal.cancel'),
                onConfirm: () => {
                    postToHost({ type: 'pluginAction', action: 'remove', name: plugin.name });
                    showToast($t('plugins.actionStarted', { action: $t('plugins.remove'), name: plugin.name }));
                }
            });
            return;
        }
        postToHost({ type: 'pluginAction', action, name: plugin.name, source: plugin.source });
        showToast($t('plugins.actionStarted', { action: $t(`plugins.${action}`), name: plugin.name }));
    }
</script>

<div class="panel-container plugins-panel">
    <div class="panel-header">
        <div class="panel-title-row">
            <h3>{$t('plugins.title')}</h3>
            <div class="panel-actions">
                <button type="button" class="btn-panel-action" on:click={handleRefreshCatalog} disabled={isRefreshing}>
                    <span class="btn-action-icon {isRefreshing ? 'spinning' : ''}">↻</span>
                    <span>{$t('plugins.refresh')}</span>
                </button>
            </div>
        </div>
        <p class="panel-desc">{$t('plugins.desc')}</p>

        <MarketplaceCapsule
            mode="plugins"
            items={$pluginsListStore}
            loading={isRefreshing}
            fromCache={$pluginsCatalogMetaStore.fromCache}
            error={$pluginsCatalogMetaStore.error}
            on:open={handleMarketplaceOpen}
            on:refresh={handleRefreshCatalog}
            on:action={handleMarketplaceAction}
        />

        <div class="filter-pills-row">
            <button
                type="button"
                class="filter-pill {pluginFilter === 'installed' ? 'active' : ''}"
                on:click={() => pluginFilter = 'installed'}
            >
                <span>{$t('plugins.filter.installed')} ({installedCount})</span>
            </button>
            <button
                type="button"
                class="filter-pill {pluginFilter === 'catalog' ? 'active' : ''}"
                on:click={() => {
                    pluginFilter = 'catalog';
                    postToHost({ type: 'refreshPlugins', includeCatalog: true });
                }}
            >
                <span>{$t('plugins.filter.catalog')} ({catalogCount})</span>
            </button>
        </div>

        <input
            type="text"
            bind:value={pluginSearch}
            class="search-input"
            placeholder={$t('plugins.search')}
        />
    </div>

    <div id="plugins-list" class="cards-list">
        {#if filteredPlugins.length === 0}
            <div class="empty-state">
                <span class="empty-icon">🧩</span>
                <p>{$t('plugins.empty')}</p>
            </div>
        {:else}
            {#each filteredPlugins as plugin (plugin.name)}
                <div class="skill-card" data-plugin={plugin.name}>
                    <div class="skill-card-header">
                        <span class="card-title"><bdi>🧩 {plugin.name}</bdi></span>
                        <div class="card-badges">
                            {#if plugin.tier === 'official'}
                                <span class="chip-tag chip-model">{$t('plugins.official')}</span>
                            {/if}
                            {#if plugin.installed}
                                <span class="chip-tag {plugin.enabled !== false ? 'chip-learned' : 'chip-archived-badge'}">
                                    {plugin.enabled !== false ? $t('plugins.enabled') : $t('plugins.disabled')}
                                </span>
                            {/if}
                            {#if plugin.updateAvailable}
                                <span class="chip-tag chip-model">{$t('plugins.updateAvailable')}</span>
                            {/if}
                            {#if plugin.version}
                                <span class="chip-tag chip-count" dir="ltr">{plugin.version}</span>
                            {/if}
                            {#if plugin.category}
                                <span class="chip-tag chip-count">{plugin.category}</span>
                            {/if}
                            {#if typeof plugin.installs === 'number'}
                                <span class="chip-tag chip-count" dir="ltr">{plugin.installs.toLocaleString()}</span>
                            {/if}
                        </div>
                    </div>

                    {#if plugin.description}
                        <div class="card-desc bidi-plaintext" dir="auto" title={plugin.description}>
                            {plugin.description}
                        </div>
                    {/if}

                    <div class="card-footer">
                        {#if !plugin.installed}
                            <button type="button" class="btn-card-action btn-use-skill" on:click={() => runAction('install', plugin)}>
                                <span class="btn-action-icon">⬇️</span>
                                <span>{$t('plugins.install')}</span>
                            </button>
                        {:else}
                            {#if plugin.updateAvailable}
                                <button type="button" class="btn-card-action btn-use-skill" on:click={() => runAction('update', plugin)}>
                                    <span class="btn-action-icon">↻</span>
                                    <span>{$t('plugins.update')}</span>
                                </button>
                            {/if}
                            {#if plugin.enabled !== false}
                                <button type="button" class="btn-card-action" on:click={() => runAction('disable', plugin)}>
                                    <span>{$t('plugins.disable')}</span>
                                </button>
                            {:else}
                                <button type="button" class="btn-card-action btn-use-skill" on:click={() => runAction('enable', plugin)}>
                                    <span>{$t('plugins.enable')}</span>
                                </button>
                            {/if}
                            <button type="button" class="btn-card-action btn-delete-session" on:click={() => runAction('remove', plugin)}>
                                <span class="btn-action-icon">🗑️</span>
                                <span>{$t('plugins.remove')}</span>
                            </button>
                        {/if}
                    </div>
                </div>
            {/each}
        {/if}
    </div>
</div>
