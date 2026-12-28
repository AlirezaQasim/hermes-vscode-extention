<script>
    import { onMount, onDestroy } from 'svelte';
    import {
        activeTab,
        isConnected,
        agentActivity,
        catalogSyncStore,
        pluginsListStore,
        connectorsListStore,
        mcpServersStore,
        goalModeStore,
        notificationsStore,
        isNotifTrayOpen,
        postToHost
    } from '../../state/uiStore';
    import { sessionsList } from '../../state/sessionStore';
    import { skillsList } from '../../state/skillStore';
    import { attachFloatingPositioner, portal } from '../../utils/floatingPosition';
    import { tStore as t } from '../../i18n';
    import Icon from '../common/Icon.svelte';

    let thinkingSeconds = 0;
    let thinkingInterval = null;
    let isNavDrawerOpen = false;
    let navTriggerEl;
    let navDrawerEl;
    let navPositionCleanup = null;

    function detachNavPositioner() {
        if (navPositionCleanup) {
            navPositionCleanup();
            navPositionCleanup = null;
        }
    }

    $: if (isNavDrawerOpen && navDrawerEl && navTriggerEl) {
        detachNavPositioner();
        navPositionCleanup = attachFloatingPositioner(navDrawerEl, navTriggerEl, {
            preferTop: false,
            align: 'end',
            padding: 8,
            gap: 6
        });
    } else if (!isNavDrawerOpen) {
        detachNavPositioner();
    }

    $: if ($agentActivity.state === 'thinking') {
        if (!thinkingInterval) {
            thinkingSeconds = 0;
            const startTime = Date.now();
            thinkingInterval = setInterval(() => {
                thinkingSeconds = Number(((Date.now() - startTime) / 1000).toFixed(1));
            }, 100);
        }
    } else if (thinkingInterval) {
        clearInterval(thinkingInterval);
        thinkingInterval = null;
    }

    function handleOutsideClick(e) {
        if (isNavDrawerOpen && !e.target.closest('#hud-nav-drawer') && !e.target.closest('.hud-nav-drawer-wrap')) {
            isNavDrawerOpen = false;
        }
    }

    onMount(() => {
        window.addEventListener('click', handleOutsideClick);
        return () => window.removeEventListener('click', handleOutsideClick);
    });

    onDestroy(() => {
        if (thinkingInterval) clearInterval(thinkingInterval);
        detachNavPositioner();
    });

    function handleDrawerKeydown(e) {
        if (!isNavDrawerOpen) return;
        if (e.key === 'Escape') {
            e.preventDefault();
            isNavDrawerOpen = false;
            navTriggerEl?.focus();
            return;
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const items = Array.from(navDrawerEl?.querySelectorAll('[role="menuitem"]') || []);
            if (!items.length) return;
            const cur = items.indexOf(document.activeElement);
            const next = e.key === 'ArrowDown' ? (cur + 1) % items.length : (cur - 1 + items.length) % items.length;
            items[next]?.focus();
        }
    }

    function toggleDrawer() {
        isNavDrawerOpen = !isNavDrawerOpen;
    }

    function setTab(tab) {
        $activeTab = tab;
        isNavDrawerOpen = false;
        postToHost({ type: 'switchTab', tab });
    }

    function handleStatusClick() {
        if (!$isConnected) {
            postToHost({ type: 'reconnect' });
        } else {
            setTab('models');
        }
    }

    function toggleNotifTray() {
        $isNotifTrayOpen = !$isNotifTrayOpen;
        isNavDrawerOpen = false;
    }

    $: isSyncing = Boolean($catalogSyncStore?.syncing) && !$catalogSyncStore?.blocking;
    $: syncStageText = $catalogSyncStore?.stageKey ? $t($catalogSyncStore.stageKey) : ($catalogSyncStore?.stage || $t('status.syncing'));

    $: statusClass = $agentActivity.label === 'Connecting...'
        ? 'connecting'
        : isSyncing
        ? 'syncing'
        : !$isConnected
        ? 'disconnected'
        : $agentActivity.state === 'thinking'
        ? 'thinking'
        : $agentActivity.state === 'writing_skill'
        ? 'writing-skill'
        : $agentActivity.state === 'tool'
        ? 'running-tool'
        : $agentActivity.state === 'streaming'
        ? 'streaming'
        : 'connected';

    $: statusLabel = $agentActivity.label === 'Connecting...'
        ? $t('status.connecting')
        : isSyncing
        ? $t('status.syncing')
        : !$isConnected
        ? $t('status.disconnected')
        : $agentActivity.state === 'thinking'
        ? `${$t('status.thinking')} · ${thinkingSeconds.toFixed(1)}s`
        : $agentActivity.state === 'writing_skill'
        ? ($agentActivity.detail || $t('status.writingSkill'))
        : $agentActivity.state === 'tool'
        ? ($agentActivity.label || $t('status.tool'))
        : $agentActivity.state === 'streaming'
        ? $t('status.responding')
        : $t('status.connected');

    $: statusTooltip = isSyncing ? syncStageText : statusLabel;
    $: installedPluginsCount = $pluginsListStore.filter((p) => p.installed).length;
    $: connectedConnectorsCount = $connectorsListStore.filter((c) => c.connected).length;
    $: enabledMcpCount = $mcpServersStore.filter((m) => m.enabled).length;
    $: effectiveTab = $activeTab === 'settings' ? 'models' : $activeTab;

    $: navItems = [
        { id: 'chat', icon: 'chat', label: $t('tab.chat'), badge: null },
        { id: 'sessions', icon: 'history', label: $t('tab.sessions'), badge: $sessionsList.length },
        { id: 'skills', icon: 'sparkles', label: $t('tab.skills'), badge: $skillsList.length },
        { id: 'plugins', icon: 'puzzle', label: $t('tab.plugins'), badge: installedPluginsCount },
        { id: 'connectors', icon: 'plug', label: $t('tab.connectors'), badge: connectedConnectorsCount },
        { id: 'mcp', icon: 'server', label: $t('tab.mcp'), badge: enabledMcpCount },
        { id: 'models', icon: 'sliders', label: $t('tab.models'), badge: null }
    ];

    $: currentNavItem = navItems.find((item) => item.id === effectiveTab) || navItems[0];
</script>

<header id="dashboard-navbar" class="hud-navbar">
    <button type="button" class="brand brand-btn" on:click={() => setTab('chat')} title="Hermes Home">
        <span class="brand-logo"><Icon name="hermes" size={16} /></span>
        <span class="brand-title">{$t('brand.title')}</span>
    </button>

    <button
        type="button"
        class="hud-status-pill {statusClass}"
        id="hud-status-pill"
        title={statusTooltip}
        on:click={handleStatusClick}
    >
        {#if isSyncing}
            <Icon name="refresh" size={12} className="spinning" />
        {:else}
            <span class="pulse-dot"></span>
        {/if}
        <span class="status-label tabular" id="hud-status-text">{statusLabel}</span>
    </button>

    <div class="hud-right-controls">
        {#if $goalModeStore}
            <button
                type="button"
                class="hud-icon-btn goal-active-btn"
                id="hud-goal-badge"
                title={$t('goal.activeTooltip')}
                on:click={() => goalModeStore.set(false)}
            >
                <Icon name="target" size={14} />
            </button>
        {/if}

        <button
            type="button"
            class="hud-icon-btn {$notificationsStore.length > 0 ? 'has-items' : ''}"
            id="hud-notif-bell"
            title={$t('notif.title')}
            aria-label={$t('notif.title')}
            on:click|stopPropagation={toggleNotifTray}
        >
            <Icon name="bell" size={14} />
            {#if $notificationsStore.length > 0}
                <span class="hud-bell-badge tabular" dir="ltr">{$notificationsStore.length}</span>
            {/if}
        </button>

        <div class="hud-nav-drawer-wrap" role="navigation" aria-label={$t('hud.openNav')}>
            <button
                type="button"
                id="hud-nav-trigger"
                class="hud-nav-trigger"
                bind:this={navTriggerEl}
                aria-haspopup="menu"
                aria-expanded={isNavDrawerOpen}
                on:click|stopPropagation={toggleDrawer}
                on:keydown={handleDrawerKeydown}
            >
                <Icon name={currentNavItem.icon} size={13} />
                <span class="hud-nav-trigger-label">{currentNavItem.label}</span>
                <Icon name="chevronDown" size={12} />
            </button>

            {#if isNavDrawerOpen}
                <div
                    id="hud-nav-drawer"
                    class="hud-nav-drawer popover-surface"
                    role="menu"
                    tabindex="-1"
                    bind:this={navDrawerEl}
                    use:portal={'#app-container'}
                    on:keydown={handleDrawerKeydown}
                >
                    {#each navItems as item (item.id)}
                        <button
                            type="button"
                            role="menuitem"
                            class="hud-nav-item {effectiveTab === item.id ? 'active' : ''}"
                            on:click={() => setTab(item.id)}
                        >
                            <span class="hud-nav-item-left">
                                <Icon name={item.icon} size={14} />
                                <span>{item.label}</span>
                            </span>
                            {#if item.badge !== null && item.badge > 0}
                                <span class="hud-nav-badge tabular" dir="ltr">{item.badge}</span>
                            {:else if effectiveTab === item.id}
                                <span class="hud-nav-check"><Icon name="check" size={13} /></span>
                            {/if}
                        </button>
                    {/each}
                </div>
            {/if}
        </div>
    </div>

    {#if isSyncing}
        <div class="topbar-sync-bar" aria-hidden="true">
            <div class="topbar-sync-bar-inner"></div>
        </div>
    {/if}
</header>
