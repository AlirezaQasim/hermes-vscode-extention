<script>
    import { onMount, onDestroy, createEventDispatcher } from 'svelte';
    import { messages } from '../../state/chatStore';
    import { planTasksStore, tasksDrawerOpenStore, tasksPinnedStore, jumpToToolIdStore } from '../../state/uiStore';
    import { tStore as t } from '../../i18n';
    import Icon from '../common/Icon.svelte';

    const dispatch = createEventDispatcher();

    let innerTab = 'plan';
    let toolFilter = 'all';
    let dockEl;
    let headerRowEl;

    $: allTools = (() => {
        const list = [];
        for (const msg of $messages) {
            if (msg.role === 'tool' || !msg.toolCalls || !Array.isArray(msg.toolCalls)) continue;
            for (const tc of msg.toolCalls) {
                const rawArgs = tc.args || tc.arguments;
                if (typeof rawArgs === 'string' && /^\{\s*"output"\s*:/.test(rawArgs.trim())) continue;
                if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) && Object.keys(rawArgs).length === 1 && 'output' in rawArgs) continue;
                list.push(tc);
            }
        }
        return list;
    })();

    $: subagentCalls = allTools.filter((tc) => {
        const nm = (tc.name || tc.title || '').toLowerCase();
        return nm.includes('delegate') || nm.includes('subagent') || nm.includes('spawn_agent');
    });

    $: toolsDone = allTools.filter((tc) => tc.status === 'done').length;
    $: toolsRunning = allTools.filter((tc) => tc.status === 'running').length;
    $: toolsFailed = allTools.filter((tc) => tc.status === 'error' || tc.status === 'failed').length;
    $: toolsInterrupted = allTools.filter((tc) => tc.status === 'interrupted').length;
    $: filteredTools = allTools.filter((tc) => {
        if (toolFilter === 'running') return tc.status === 'running';
        if (toolFilter === 'failed') return tc.status === 'error' || tc.status === 'failed';
        if (toolFilter === 'interrupted') return tc.status === 'interrupted';
        return true;
    });

    $: planDone = $planTasksStore.filter((p) => p.status === 'done').length;
    $: planRunning = $planTasksStore.filter((p) => p.status === 'running').length;
    $: planTotal = $planTasksStore.length;

    $: hasAnyActivity = planTotal > 0 || allTools.length > 0 || subagentCalls.length > 0;
    $: progressPct = planTotal > 0
        ? Math.round((planDone / planTotal) * 100)
        : allTools.length > 0
        ? Math.round((toolsDone / allTools.length) * 100)
        : 0;

    $: summaryParts = (() => {
        const parts = [];
        if (planTotal > 0) parts.push(`${planDone}/${planTotal} ${$t('tasks.tasksWord')}`);
        if (allTools.length > 0) {
            const toolChunks = [];
            if (toolsRunning > 0) toolChunks.push(`${toolsRunning} ${$t('tasks.running')}`);
            if (toolsDone > 0) toolChunks.push(`${toolsDone} ${$t('tasks.done')}`);
            if (toolsFailed > 0) toolChunks.push(`${toolsFailed} ${$t('tasks.error')}`);
            if (toolsInterrupted > 0) toolChunks.push(`${toolsInterrupted} ${$t('tasks.interrupted')}`);
            parts.push(toolChunks.length > 0 ? toolChunks.join(' · ') : `${allTools.length} ${$t('tasks.toolsWord')}`);
        }
        if (subagentCalls.length > 0) parts.push(`${subagentCalls.length} ${$t('tasks.subagentsWord')}`);
        return parts.join(' · ');
    })();

    $: if ($tasksDrawerOpenStore && innerTab === 'plan' && planTotal === 0) {
        if (subagentCalls.length > 0) innerTab = 'subagents';
        else if (allTools.length > 0) innerTab = 'tools';
    }

    function toggleOpen() {
        const next = !$tasksDrawerOpenStore;
        tasksDrawerOpenStore.set(next);
        dispatch('toggle', { open: next });
    }

    function togglePin(e) {
        e.stopPropagation();
        tasksPinnedStore.update((v) => !v);
        dispatch('layoutChange');
    }

    function jumpToTool(tcId) {
        jumpToToolIdStore.set(tcId);
        if (!$tasksPinnedStore) {
            tasksDrawerOpenStore.set(false);
            dispatch('toggle', { open: false });
        }
    }

    function handleOutsideClick(e) {
        if ($tasksDrawerOpenStore && !$tasksPinnedStore && dockEl && !dockEl.contains(e.target)) {
            tasksDrawerOpenStore.set(false);
            dispatch('toggle', { open: false });
        }
    }

    function handleKeydown(e) {
        if (e.key === 'Escape' && $tasksDrawerOpenStore && !$tasksPinnedStore) {
            tasksDrawerOpenStore.set(false);
            dispatch('toggle', { open: false });
        }
    }

    export function getCollapsedHeight() {
        return headerRowEl ? headerRowEl.offsetHeight : 0;
    }

    export function getTotalHeight() {
        return dockEl ? dockEl.offsetHeight : 0;
    }

    function formatToolLabel(tc) {
        const name = tc?.title || tc?.name || 'tool';
        const args = tc?.args || tc?.arguments;
        if (!args) return name;
        let detail = '';
        if (typeof args === 'string') {
            detail = args;
        } else if (typeof args === 'object') {
            detail = String(
                args.command ||
                args.cmd ||
                args.file_path ||
                args.path ||
                args.target ||
                args.url ||
                args.query ||
                args.pattern ||
                args.skill_name ||
                args.name ||
                ''
            );
        }
        detail = detail.replace(/\s+/g, ' ').trim();
        if (!detail || detail === name) return name;
        const short = detail.length > 60 ? detail.slice(0, 58) + '…' : detail;
        return `${name}: ${short}`;
    }

    onMount(() => {
        window.addEventListener('click', handleOutsideClick);
        window.addEventListener('keydown', handleKeydown);
    });

    onDestroy(() => {
        window.removeEventListener('click', handleOutsideClick);
        window.removeEventListener('keydown', handleKeydown);
    });
</script>

{#if hasAnyActivity}
    <div
        id="tasks-activity-dock"
        class="tasks-strip {$tasksPinnedStore ? 'is-pinned' : ''}"
        role="region"
        aria-label={$t('tasks.stripLabel')}
        bind:this={dockEl}
    >
        <div class="tasks-header-row" bind:this={headerRowEl}>
            <button
                type="button"
                id="tasks-strip-toggle"
                class="tasks-strip-toggle"
                aria-expanded={$tasksDrawerOpenStore}
                on:click|stopPropagation={toggleOpen}
            >
                <span class="tasks-summary-left">
                    <span class="tasks-status-dot {toolsRunning > 0 || planRunning > 0 ? 'running' : toolsFailed > 0 ? 'error' : 'done'}">
                        <Icon name={toolsRunning > 0 || planRunning > 0 ? 'spinner' : toolsFailed > 0 ? 'alert' : 'check'} size={13} className={toolsRunning > 0 || planRunning > 0 ? 'spinning' : ''} />
                    </span>
                    <span class="tasks-summary-text tabular">{summaryParts || $t('tasks.stripLabel')}</span>
                </span>
                <span class="tasks-summary-right">
                    <span class="tasks-progress-track" aria-hidden="true">
                        <span class="tasks-progress-fill" style="width: {progressPct}%;"></span>
                    </span>
                    <span class="tasks-caret">
                        <Icon name={$tasksDrawerOpenStore ? 'chevronUp' : 'chevronDown'} size={13} />
                    </span>
                </span>
            </button>

            <button
                type="button"
                id="tasks-pin-btn"
                class="pin-btn {$tasksPinnedStore ? 'is-active' : ''}"
                aria-pressed={$tasksPinnedStore}
                title={$t('tasks.pinTitle')}
                on:click={togglePin}
            >
                <Icon name="pin" size={13} />
            </button>
        </div>

        {#if $tasksDrawerOpenStore}
            <div class="tasks-drawer-body" role="region" aria-label={$t('tasks.stripLabel')}>
                <div class="tasks-inner-tabs" role="tablist">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={innerTab === 'plan'}
                        class="task-tab-btn chrome-pill {innerTab === 'plan' ? 'task-tab-active' : ''}"
                        on:click={() => (innerTab = 'plan')}
                    >{$t('tasks.tabPlan')} ({planDone}/{planTotal})</button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={innerTab === 'tools'}
                        class="task-tab-btn chrome-pill {innerTab === 'tools' ? 'task-tab-active' : ''}"
                        on:click={() => (innerTab = 'tools')}
                    >{$t('tasks.tabTools')} ({allTools.length})</button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={innerTab === 'subagents'}
                        class="task-tab-btn chrome-pill {innerTab === 'subagents' ? 'task-tab-active' : ''}"
                        on:click={() => (innerTab = 'subagents')}
                    >{$t('tasks.tabSubagents')} ({subagentCalls.length})</button>
                </div>

                {#if innerTab === 'plan'}
                    <div class="tasks-tab-content">
                        {#if planTotal === 0}
                            <div class="tasks-empty">{$t('tasks.emptyPlan')}</div>
                        {:else}
                            {#each $planTasksStore as item (item.id)}
                                <div class="tasks-row {item.status === 'done' ? 'is-done' : ''}">
                                    <span class="tasks-row-label tasks-row-wrap bidi-plaintext" dir="auto">
                                        <span class="tasks-row-icon status-{item.status}">
                                            <Icon name={item.status === 'done' ? 'check' : item.status === 'running' ? 'spinner' : item.status === 'error' ? 'x' : 'circle'} size={12} className={item.status === 'running' ? 'spinning' : ''} />
                                        </span>
                                        <span class="tasks-label-text">{item.label}</span>
                                    </span>
                                    <span class="status-badge badge-{item.status}">
                                        {item.status === 'done' ? $t('tasks.done') : item.status === 'running' ? $t('tasks.running') : item.status === 'error' ? $t('tasks.error') : $t('tasks.pending')}
                                    </span>
                                </div>
                            {/each}
                        {/if}
                    </div>
                {:else if innerTab === 'tools'}
                    <div class="tasks-filter-row">
                        <button type="button" class="chip-mini {toolFilter === 'all' ? 'active' : ''}" on:click={() => (toolFilter = 'all')}>{$t('models.filter.all')} ({allTools.length})</button>
                        <button type="button" class="chip-mini {toolFilter === 'running' ? 'active' : ''}" on:click={() => (toolFilter = 'running')}>{$t('tasks.running')} ({toolsRunning})</button>
                        <button type="button" class="chip-mini {toolFilter === 'failed' ? 'active' : ''}" on:click={() => (toolFilter = 'failed')}>{$t('tasks.error')} ({toolsFailed})</button>
                        {#if toolsInterrupted > 0}
                            <button type="button" class="chip-mini {toolFilter === 'interrupted' ? 'active' : ''}" on:click={() => (toolFilter = 'interrupted')}>{$t('tasks.interrupted')} ({toolsInterrupted})</button>
                        {/if}
                    </div>
                    <div class="tasks-tab-content tasks-mono">
                        {#if filteredTools.length === 0}
                            <div class="tasks-empty">{$t('tasks.emptyTools')}</div>
                        {:else}
                            {#each filteredTools as tc (tc.id)}
                                <button type="button" class="tasks-tool-row tasks-tool-jump" on:click={() => jumpToTool(tc.id)} title={formatToolLabel(tc)}>
                                    <span class="tasks-row-label" dir="ltr">{formatToolLabel(tc)}</span>
                                    <span class="status-badge badge-{tc.status === 'running' ? 'running' : tc.status === 'error' || tc.status === 'failed' ? 'error' : tc.status === 'interrupted' ? 'interrupted' : 'done'}">
                                        {tc.status === 'running' ? $t('tasks.running') : tc.status === 'error' || tc.status === 'failed' ? $t('tasks.error') : tc.status === 'interrupted' ? $t('tasks.interrupted') : $t('tasks.done')}
                                    </span>
                                </button>
                            {/each}
                        {/if}
                    </div>
                {:else}
                    <div class="tasks-tab-content">
                        {#if subagentCalls.length === 0}
                            <div class="tasks-empty">{$t('tasks.emptySubagents')}</div>
                        {:else}
                            {#each subagentCalls as sa (sa.id)}
                                <div class="tasks-row">
                                    <span class="tasks-row-label tasks-row-wrap bidi-plaintext" dir="auto">{sa.title || sa.args?.goal || sa.args?.task || sa.name}</span>
                                    <span class="status-badge badge-{sa.status === 'running' ? 'running' : sa.status === 'error' ? 'error' : 'done'}">
                                        {sa.status === 'running' ? $t('tasks.running') : sa.status === 'error' ? $t('tasks.error') : $t('tasks.done')}
                                    </span>
                                </div>
                            {/each}
                        {/if}
                    </div>
                {/if}
            </div>
        {/if}
    </div>
{/if}
