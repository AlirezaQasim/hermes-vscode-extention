<script>
    import { createEventDispatcher, onDestroy } from 'svelte';
    import { tStore as t } from '../../i18n';

    export let mode = 'skills'; // 'skills' | 'plugins' | 'connectors'
    export let items = [];
    export let loading = false;
    export let fromCache = false;
    export let error = null;

    const dispatch = createEventDispatcher();
    let isOpen = false;
    let sortBy = 'popular'; // 'popular' | 'newest' | 'official'
    let closeTimer = null;

    onDestroy(() => {
        if (closeTimer) clearTimeout(closeTimer);
    });

    function openMenu() {
        if (closeTimer) {
            clearTimeout(closeTimer);
            closeTimer = null;
        }
        isOpen = true;
        dispatch('open');
    }

    function scheduleClose() {
        if (closeTimer) clearTimeout(closeTimer);
        closeTimer = setTimeout(() => {
            isOpen = false;
        }, 200);
    }

    function toggleMenu() {
        if (isOpen) {
            isOpen = false;
        } else {
            openMenu();
        }
    }

    function parseDateMs(val) {
        if (!val) return 0;
        const ms = Date.parse(val);
        return Number.isFinite(ms) ? ms : 0;
    }

    $: displayItems = (() => {
        const list = Array.isArray(items) ? [...items] : [];
        if (sortBy === 'official') {
            return list
                .filter((x) => {
                    const tier = (x.tier || x.trustLevel || '').toLowerCase();
                    return tier === 'official' || tier === 'verified' || tier === 'trusted';
                })
                .slice(0, 6);
        }
        if (sortBy === 'newest') {
            return list
                .sort((a, b) => parseDateMs(b.updatedAt) - parseDateMs(a.updatedAt))
                .slice(0, 6);
        }
        return list
            .sort((a, b) => ((b.installs ?? b.weeklyInstalls ?? -1) - (a.installs ?? a.weeklyInstalls ?? -1)))
            .slice(0, 6);
    })();

    function handleAction(item) {
        dispatch('action', { item });
    }

    function handleRefresh() {
        dispatch('refresh');
    }
</script>

<div
    class="marketplace-hover-wrap"
    role="group"
    aria-label={$t('marketplace.title')}
    on:mouseenter={openMenu}
    on:mouseleave={scheduleClose}
>
    <button
        type="button"
        class="marketplace-capsule-trigger {isOpen ? 'open' : ''}"
        aria-expanded={isOpen}
        on:click|stopPropagation={toggleMenu}
    >
        <span class="mkt-trigger-left">
            <span class="mkt-spark">✨</span>
            <span class="mkt-title">{$t('marketplace.title')}</span>
            <span class="mkt-live-badge">{$t('marketplace.badge')}</span>
        </span>
        <span class="mkt-trigger-right">
            {#if items.length > 0}
                <span class="mkt-count" dir="ltr">{items.length}</span>
            {/if}
            <span class="mkt-caret">▾</span>
        </span>
    </button>

    {#if isOpen}
        <div
            class="marketplace-hover-panel"
            role="region"
            aria-label={$t('marketplace.title')}
            on:mouseenter={openMenu}
            on:mouseleave={scheduleClose}
        >
            <div class="mkt-panel-top">
                <div class="mkt-sort-pills">
                    <button type="button" class="mkt-sort-pill {sortBy === 'popular' ? 'active' : ''}" on:click={() => (sortBy = 'popular')}>
                        {$t('marketplace.popular')}
                    </button>
                    <button type="button" class="mkt-sort-pill {sortBy === 'newest' ? 'active' : ''}" on:click={() => (sortBy = 'newest')}>
                        {$t('marketplace.newest')}
                    </button>
                    <button type="button" class="mkt-sort-pill {sortBy === 'official' ? 'active' : ''}" on:click={() => (sortBy = 'official')}>
                        {$t('marketplace.official')}
                    </button>
                </div>
                <button type="button" class="mkt-refresh-btn" on:click={handleRefresh} disabled={loading} title={$t('marketplace.refresh')}>
                    <span class={loading ? 'spinning' : ''}>↻</span>
                </button>
            </div>

            {#if error}
                <div class="mkt-status-note warn">
                    <span>⚠️ {$t('marketplace.offline')}</span>
                    {#if fromCache}
                        <span class="mkt-cache-tag">{$t('marketplace.fromCache')}</span>
                    {/if}
                </div>
            {:else if fromCache && items.length > 0}
                <div class="mkt-status-note">
                    <span>{$t('marketplace.fromCache')}</span>
                </div>
            {/if}

            {#if loading && items.length === 0}
                <div class="mkt-empty">{$t('marketplace.loading')}</div>
            {:else if displayItems.length === 0}
                <div class="mkt-empty">{$t('marketplace.empty')}</div>
            {:else}
                <div class="mkt-items-list">
                    {#each displayItems as item, idx (item.identifier || item.name)}
                        <div class="mkt-item-row" style="--stagger: {idx * 25}ms;">
                            <div class="mkt-item-info">
                                <div class="mkt-item-head">
                                    <span class="mkt-item-name"><bdi dir="ltr">{item.name}</bdi></span>
                                    {#if item.tier || item.trustLevel}
                                        <span class="chip-tag chip-model">{item.tier || item.trustLevel}</span>
                                    {/if}
                                    {#if typeof item.installs === 'number'}
                                        <span class="mkt-meta-num" dir="ltr">{item.installs.toLocaleString()} {$t('marketplace.installs')}</span>
                                    {:else if typeof item.weeklyInstalls === 'number'}
                                        <span class="mkt-meta-num" dir="ltr">{item.weeklyInstalls.toLocaleString()}/wk</span>
                                    {/if}
                                </div>
                                {#if item.description}
                                    <div class="mkt-item-desc bidi-plaintext" dir="auto">{item.description}</div>
                                {/if}
                            </div>
                            <button
                                type="button"
                                class="btn-card-action btn-use-skill mkt-action-btn"
                                on:click={() => handleAction(item)}
                            >
                                {#if mode === 'connectors'}
                                    {item.connected ? $t('connectors.connected') : $t('connectors.connect')}
                                {:else if item.installed}
                                    {item.updateAvailable ? $t('plugins.update') : $t('plugins.installed')}
                                {:else}
                                    {$t('marketplace.install')}
                                {/if}
                            </button>
                        </div>
                    {/each}
                </div>
            {/if}
        </div>
    {/if}
</div>
