<script>
    import { onDestroy } from 'svelte';
    import { activeTab, isConnected, agentActivity, catalogSyncStore, pluginsListStore, postToHost } from '../../state/uiStore';
    import { sessionsList } from '../../state/sessionStore';
    import { skillsList } from '../../state/skillStore';
    import { tStore as t } from '../../i18n';

    let thinkingSeconds = 0;
    let thinkingInterval = null;

    $: if ($agentActivity.state === 'thinking') {
        if (!thinkingInterval) {
            thinkingSeconds = 0;
            const startTime = Date.now();
            thinkingInterval = setInterval(() => {
                thinkingSeconds = Number(((Date.now() - startTime) / 1000).toFixed(1));
            }, 100);
        }
    } else {
        if (thinkingInterval) {
            clearInterval(thinkingInterval);
            thinkingInterval = null;
        }
    }

    onDestroy(() => {
        if (thinkingInterval) clearInterval(thinkingInterval);
    });

    function setTab(tab) {
        $activeTab = tab;
        postToHost({ type: 'switchTab', tab });
    }

    function handleStatusClick() {
        if (!$isConnected) {
            postToHost({ type: 'reconnect' });
        } else {
            setTab('models');
        }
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
</script>

<header id="dashboard-navbar" class="hud-navbar">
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

    <nav class="nav-tabs">
        <button
            type="button"
            class="nav-tab {$activeTab === 'chat' ? 'active' : ''}"
            on:click={() => setTab('chat')}
            title={$t('tab.chat')}
        >
            <span class="nav-icon">💬</span>
            <span class="nav-text">{$t('tab.chat')}</span>
        </button>

        <button
            type="button"
            class="nav-tab {$activeTab === 'sessions' ? 'active' : ''}"
            on:click={() => setTab('sessions')}
            title={$t('tab.sessions')}
        >
            <span class="nav-icon">🕒</span>
            <span class="nav-badge" id="nav-sessions-count">{$sessionsList.length}</span>
        </button>

        <button
            type="button"
            class="nav-tab {$activeTab === 'skills' ? 'active' : ''}"
            on:click={() => setTab('skills')}
            title={$t('tab.skills')}
        >
            <span class="nav-icon">⚡</span>
            <span class="nav-badge" id="nav-skills-count">{$skillsList.length}</span>
        </button>

        <button
            type="button"
            class="nav-tab {$activeTab === 'plugins' ? 'active' : ''}"
            on:click={() => setTab('plugins')}
            title={$t('tab.plugins')}
        >
            <span class="nav-icon">🧩</span>
            <span class="nav-badge" id="nav-plugins-count">{$pluginsListStore.filter(p => p.installed).length}</span>
        </button>

        <button
            type="button"
            class="nav-tab {$activeTab === 'models' || $activeTab === 'settings' ? 'active' : ''}"
            on:click={() => setTab('models')}
            title={$t('tab.models')}
        >
            <span class="nav-icon">⚙️</span>
        </button>
    </nav>
</header>
