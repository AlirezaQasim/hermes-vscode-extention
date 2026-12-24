<script>
    import { sendUserPrompt } from '../../state/chatStore';
    import { tStore as t, direction } from '../../i18n';

    function triggerMission(prompt) {
        sendUserPrompt(prompt);
    }

    $: arrowGlyph = $direction === 'rtl' ? '←' : '→';
</script>

<div class="mission-hub-screen">
    <div class="mission-top-banner">
        <span class="mission-banner-sub">{$t('mission.bannerSub')}</span>
        <div class="mission-status-grid">
            <span class="status-cell-left">CORE / 01</span>
            <span class="status-cell-right">SYSTEM READY</span>
        </div>
    </div>

    <!-- Astrolabe / Celestial Compass Dial -->
    <div class="astrolabe-dial-wrap">
        <div class="astrolabe-dial">
            <div class="dial-orbit-ring">
                <div class="dial-orbit-planet"></div>
            </div>
            <div class="dial-ticks-ring"></div>
            <div class="dial-inner-ring">
                <div class="dial-core-emblem">⚚</div>
            </div>
        </div>
        <div class="mission-core-label">{$t('mission.coreLabel')}</div>
    </div>

    <div class="mission-headings">
        <h2 class="mission-title">{$t('hero.title')}</h2>
        <p class="mission-subtitle">{$t('hero.subtitle')}</p>
    </div>

    <!-- Suggested Mission Cards -->
    <div class="mission-cards-container">
        <div
            class="mission-card"
            on:click={() => triggerMission($t('mission.prompt.code'))}
            on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') triggerMission($t('mission.prompt.code')); }}
            role="button"
            tabindex="0"
        >
            <div class="card-top-row">
                <span class="card-tag">{$t('mission.tag.intel')}</span>
                <span class="card-icon-box">⊞</span>
            </div>
            <h3 class="card-title">{$t('mission.code.title')}</h3>
            <p class="card-desc">{$t('mission.code.desc')}</p>
            <span class="card-arrow-btn">{arrowGlyph}</span>
        </div>

        <div
            class="mission-card"
            on:click={() => triggerMission($t('mission.prompt.refactor'))}
            on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') triggerMission($t('mission.prompt.refactor')); }}
            role="button"
            tabindex="0"
        >
            <div class="card-top-row">
                <span class="card-tag">{$t('mission.tag.debug')}</span>
                <span class="card-icon-box">⚡</span>
            </div>
            <h3 class="card-title">{$t('mission.refactor.title')}</h3>
            <p class="card-desc">{$t('mission.refactor.desc')}</p>
            <span class="card-arrow-btn">{arrowGlyph}</span>
        </div>
    </div>

    <!-- Workspace Sub-bar -->
    <div class="mission-workspace-subbar">
        <span class="subbar-pill workspace-pill">📁 <bdi>hermes-workspace</bdi></span>
        <span class="subbar-divider">|</span>
        <span class="subbar-pill local-pill">🛡️ {$t('mission.localOnly')}</span>
    </div>
</div>
