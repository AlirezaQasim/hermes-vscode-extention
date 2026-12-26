<script>
    import { onDestroy } from 'svelte';
    import {
        activeTab,
        isConnected,
        agentActivity,
        catalogSyncStore,
        pluginsListStore,
        connectorsListStore,
        notificationsStore,
        isNotifTrayOpen,
        postToHost
    } from '../../state/uiStore';
    import { sessionsList } from '../../state/sessionStore';
    import { skillsList } from '../../state/skillStore';
    import { tStore as t } from '../../i18n';

    let thinkingSeconds = 0;
    let thinkingInterval = null;
    let isNavDrawerOpen = false;
    let hoverCloseTimer = null;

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

    onDestroy(() => {
        if (thinkingInterval) clearInterval(thinkingInterval);
        if (hoverCloseTimer) clearTimeout(hoverCloseTimer);
    });

    function openDrawer() {
        if (hoverCloseTimer) {
            clearTimeout(hoverCloseTimer);
            hoverCloseTimer = null;
        }
        isNavDrawerOpen = true;
    }

    function scheduleCloseDrawer() {
        if (hoverCloseTimer) clearTimeout(hoverCloseTimer);
        hoverCloseTimer = setTimeout(() => {
            isNavDrawerOpen = false;
        }, 180);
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
        ? ($agentActivity.detail ? `⚡ ${$agentActivity.detail}` : $t('status.writingSkill'))
        : $agentActivity.state === 'tool'
        ? ($agentActivity.label || $t('status.tool'))
        : $agentActivity.state === 'streaming'
        ? $t('status.responding')
        : $t('status.connected');

    $: statusTooltip = isSyncing ? syncStageText : statusLabel;

    $: installedPluginsCount = $pluginsListStore.filter((p) => p.installed).length;
    $: connectedConnectorsCount = $connectorsListStore.filter((c) => c.connected).length;
    $: effectiveTab = $activeTab === 'settings' ? 'models' : $activeTab;

    $: navItems = [
        { id: 'chat', icon: '💬', label: $t('tab.chat'), badge: null },
        { id: 'sessions', icon: '🕒', label: $t('tab.sessions'), badge: $sessionsList.length },
        { id: 'skills', icon: '⚡', label: $t('tab.skills'), badge: $skillsList.length },
        { id: 'plugins', icon: '🧩', label: $t('tab.plugins'), badge: installedPluginsCount },
        { id: 'connectors', icon: '🔌', label: $t('tab.connectors'), badge: connectedConnectorsCount },
        { id: 'models', icon: '⚙️', label: $t('tab.models'), badge: null }
    ];

    $: currentNavItem = navItems.find((item) => item.id === effectiveTab) || navItems[0];
</script>

<header id="dashboard-navbar" class="hud-navbar hud-navbar-compact">
    <button type="button" class="brand brand-btn" on:click={() => setTab('chat')} title="Hermes Home">
        <span class="brand-logo">⚚</span>
        <div class="brand-titles">
            <span class="brand-title">{$t('brand.title')}</span>
            <span class="brand-subtitle">{$t('brand.subtitle')}</span>
        </div>
    </button>

    <button
        type="button"
        class="hud-status-pill {statusClass}"
        id="hud-status-pill"
        title={statusTooltip}
        on:click={handleStatusClick}
    >
        {#if $agentActivity.state === 'writing_skill'}
            <span class="pulse-icon">⚡</span>
        {:else if isSyncing}
            <span class="spinning sync-pill-icon">↻</span>
        {:else}
            <span class="pulse-dot"></span>
        {/if}
        <span class="status-label" id="hud-status-text">
            {statusLabel}
        </span>
    </button>

    <div class="hud-right-controls">
        <!-- Lightweight Notification Tray Bell -->
        <button
            type="button"
            class="hud-bell-btn {$notificationsStore.length > 0 ? 'has-items' : ''}"
            id="hud-notif-bell"
            title={$t('notif.title')}
            aria-label={$t('notif.title')}
            on:click|stopPropagation={toggleNotifTray}
        >
            <span>🔔</span>
            {#if $notificationsStore.length > 0}
                <span class="hud-bell-badge" dir="ltr">{$notificationsStore.length}</span>
            {/if}
        </button>

        <!-- Hover-Animated Navigation Drawer Trigger -->
        <div
            class="hud-nav-drawer-wrap"
            role="navigation"
            aria-label={$t('hud.openNav')}
            on:mouseenter={openDrawer}
            on:mouseleave={scheduleCloseDrawer}
        >
            <button
                type="button"
                class="hud-nav-trigger {isNavDrawerOpen ? 'open' : ''}"
                id="hud-nav-trigger"
                aria-expanded={isNavDrawerOpen}
                aria-controls="hud-nav-drawer"
                on:click|stopPropagation={toggleDrawer}
                title={$t('hud.openNav')}
            >
                <span class="nav-trigger-icon">{currentNavItem.icon}</span>
                <span class="nav-trigger-label">{currentNavItem.label}</span>
                <span class="nav-trigger-caret">▾</span>
            </button>

            {#if isNavDrawerOpen}
                <div
                    id="hud-nav-drawer"
                    class="hud-nav-drawer"
                    role="menu"
                    tabindex="-1"
                    on:mouseenter={openDrawer}
                    on:mouseleave={scheduleCloseDrawer}
                >
                    <div class="hud-drawer-header">
                        <span>{$t('hud.menuTitle')}</span>
                        <span class="drawer-version-tag" dir="ltr">v1.0.6</span>
                    </div>
                    <div class="hud-drawer-grid">
                        {#each navItems as item, idx (item.id)}
                            <button
                                type="button"
                                role="menuitem"
                                class="hud-drawer-item {effectiveTab === item.id ? 'active' : ''}"
                                style="--stagger: {idx * 28}ms;"
                                on:click={() => setTab(item.id)}
                            >
                                <span class="drawer-item-icon">{item.icon}</span>
                                <span class="drawer-item-label">{item.label}</span>
                                {#if item.badge !== null}
                                    <span class="nav-badge" dir="ltr">{item.badge}</span>
                                {/if}
                            </button>
                        {/each}
                    </div>
                </div>
            {/if}
        </div>
    </div>
</header>
