<script>
    import { createEventDispatcher } from 'svelte';
    import { startNewSession, clearMessages, requestContextCompression } from '../../state/chatStore';
    import { activeTab, postToHost, autoApproveSetting, goalModeStore, showToast } from '../../state/uiStore';
    import { tStore as t } from '../../i18n';

    export let isOpen = false;
    const dispatch = createEventDispatcher();

    function close() {
        dispatch('close');
    }

    function selectCommand(cmd) {
        close();
        if (cmd === '/new') {
            startNewSession();
            showToast($t('toast.newChat'));
        } else if (cmd === '/clear') {
            clearMessages();
            showToast($t('modal.clearChatSuccess'));
        } else if (cmd === '/compress') {
            requestContextCompression();
            showToast($t('modal.compressingInProgress'));
        } else if (cmd === '/model') {
            $activeTab = 'models';
        } else if (cmd === '/skills') {
            $activeTab = 'skills';
        } else if (cmd === '/plugins') {
            $activeTab = 'plugins';
        } else if (cmd === '/connectors') {
            $activeTab = 'connectors';
            postToHost({ type: 'switchTab', tab: 'connectors' });
        } else if (cmd === '/mcp') {
            $activeTab = 'mcp';
            postToHost({ type: 'switchTab', tab: 'mcp' });
        } else if (cmd === '/goal') {
            goalModeStore.update((v) => !v);
            showToast($goalModeStore ? $t('goal.enabledToast') : $t('goal.disabledToast'));
        } else if (cmd === '/approve') {
            const next = !$autoApproveSetting;
            $autoApproveSetting = next;
            postToHost({ type: 'updateSetting', key: 'autoApprovePermissions', value: next });
            showToast(next ? $t('cmd.approve.enabled') : $t('cmd.approve.disabled'));
        } else if (cmd === '/reconnect') {
            postToHost({ type: 'reconnect' });
            showToast($t('cmd.reconnect.toast'));
        }
    }
</script>

{#if isOpen}
    <div id="command-mode-popup" class="command-palette-popup">
        <div class="popup-header">
            <span class="popup-title">{$t('palette.title')}</span>
            <button type="button" class="popup-close-hint" on:click={close}>{$t('palette.close')}</button>
        </div>
        <div class="popup-items" id="popup-command-items">
            <button type="button" class="popup-item" on:click={() => selectCommand('/new')}>
                <span class="cmd-name">/new</span>
                <span class="cmd-desc">{$t('cmd.new.desc')}</span>
                <span class="cmd-key">↵</span>
            </button>
            <button type="button" class="popup-item" on:click={() => selectCommand('/clear')}>
                <span class="cmd-name">/clear</span>
                <span class="cmd-desc">{$t('cmd.clear.desc')}</span>
                <span class="cmd-key">↵</span>
            </button>
            <button type="button" class="popup-item" on:click={() => selectCommand('/compress')}>
                <span class="cmd-name">/compress</span>
                <span class="cmd-desc">{$t('cmd.compress.desc')}</span>
                <span class="cmd-key">↵</span>
            </button>
            <button type="button" class="popup-item" on:click={() => selectCommand('/model')}>
                <span class="cmd-name">/model</span>
                <span class="cmd-desc">{$t('cmd.model.desc')}</span>
                <span class="cmd-key">↵</span>
            </button>
            <button type="button" class="popup-item" on:click={() => selectCommand('/skills')}>
                <span class="cmd-name">/skills</span>
                <span class="cmd-desc">{$t('cmd.skills.desc')}</span>
                <span class="cmd-key">↵</span>
            </button>
            <button type="button" class="popup-item" on:click={() => selectCommand('/plugins')}>
                <span class="cmd-name">/plugins</span>
                <span class="cmd-desc">{$t('cmd.plugins.desc')}</span>
                <span class="cmd-key">↵</span>
            </button>
            <button type="button" class="popup-item" on:click={() => selectCommand('/connectors')}>
                <span class="cmd-name">/connectors</span>
                <span class="cmd-desc">{$t('cmd.connectors.desc')}</span>
                <span class="cmd-key">↵</span>
            </button>
            <button type="button" class="popup-item" on:click={() => selectCommand('/mcp')}>
                <span class="cmd-name">/mcp</span>
                <span class="cmd-desc">{$t('cmd.mcp.desc')}</span>
                <span class="cmd-key">↵</span>
            </button>
            <button type="button" class="popup-item" on:click={() => selectCommand('/goal')}>
                <span class="cmd-name">/goal</span>
                <span class="cmd-desc">{$t('cmd.goal.desc')}</span>
                <span class="cmd-key">↵</span>
            </button>
            <button type="button" class="popup-item" on:click={() => selectCommand('/approve')}>
                <span class="cmd-name">/approve</span>
                <span class="cmd-desc">{$t('cmd.approve.desc')}</span>
                <span class="cmd-key">↵</span>
            </button>
            <button type="button" class="popup-item" on:click={() => selectCommand('/reconnect')}>
                <span class="cmd-name">/reconnect</span>
                <span class="cmd-desc">{$t('cmd.reconnect.desc')}</span>
                <span class="cmd-key">↵</span>
            </button>
        </div>
    </div>
{/if}
