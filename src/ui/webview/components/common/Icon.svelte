<script>
    export let name = 'dot';
    export let size = 14;
    export let className = '';
</script>

<svg
    class="hermes-svg-icon {className}"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill={name === 'stop' ? 'currentColor' : 'none'}
    stroke={name === 'stop' ? 'none' : 'currentColor'}
    stroke-width="1.85"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
>
    {#if name === 'hermes'}
        <path d="M12 3v18" />
        <path d="M5 7c2.5 0 4.5-2 7-2s4.5 2 7 2" />
        <path d="M7.5 11.5c1.5 1.5 7.5 1.5 9 0" />
        <path d="M8.5 16c1.2 1.1 5.8 1.1 7 0" />
        <circle cx="12" cy="3.5" r="1.3" fill="currentColor" stroke="none" />
    {:else if name === 'bell'}
        <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
        <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    {:else if name === 'chevronDown'}
        <polyline points="6 9 12 15 18 9" />
    {:else if name === 'chevronUp'}
        <polyline points="18 15 12 9 6 15" />
    {:else if name === 'chat'}
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    {:else if name === 'history'}
        <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
        <path d="M3 3v5h5" />
        <path d="M12 7v5l3 2" />
    {:else if name === 'sparkles'}
        <path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z" />
    {:else if name === 'puzzle'}
        <path d="M19 11V7a2 2 0 0 0-2-2h-4a2 2 0 1 1-4 0H5a2 2 0 0 0-2 2v4a2 2 0 1 1 0 4v4a2 2 0 0 0 2 2h4a2 2 0 1 0 4 0h4a2 2 0 0 0 2-2v-4a2 2 0 1 0 0-4z" />
    {:else if name === 'plug'}
        <path d="M12 22v-5" />
        <path d="M9 8V2" />
        <path d="M15 8V2" />
        <path d="M18 8v5a6 6 0 0 1-12 0V8z" />
    {:else if name === 'server'}
        <rect x="2" y="3" width="20" height="7" rx="1" />
        <rect x="2" y="14" width="20" height="7" rx="1" />
        <line x1="6" y1="6.5" x2="6.01" y2="6.5" />
        <line x1="6" y1="17.5" x2="6.01" y2="17.5" />
    {:else if name === 'sliders'}
        <line x1="4" y1="21" x2="4" y2="14" />
        <line x1="4" y1="10" x2="4" y2="3" />
        <line x1="12" y1="21" x2="12" y2="12" />
        <line x1="12" y1="8" x2="12" y2="3" />
        <line x1="20" y1="21" x2="20" y2="16" />
        <line x1="20" y1="12" x2="20" y2="3" />
        <line x1="1" y1="14" x2="7" y2="14" />
        <line x1="9" y1="8" x2="15" y2="8" />
        <line x1="17" y1="16" x2="23" y2="16" />
    {:else if name === 'pin'}
        <path d="M12 17v5" />
        <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1V4H8v2h1z" />
    {:else if name === 'plus'}
        <line x1="12" y1="5" x2="12" y2="19" />
        <line x1="5" y1="12" x2="19" y2="12" />
    {:else if name === 'compact'}
        <polyline points="4 14 10 14 10 20" />
        <polyline points="20 10 14 10 14 4" />
        <line x1="14" y1="10" x2="21" y2="3" />
        <line x1="3" y1="21" x2="10" y2="14" />
    {:else if name === 'check'}
        <polyline points="20 6 9 17 4 12" />
    {:else if name === 'x'}
        <line x1="18" y1="6" x2="6" y2="18" />
        <line x1="6" y1="6" x2="18" y2="18" />
    {:else if name === 'spinner'}
        <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    {:else if name === 'alert'}
        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
    {:else if name === 'shield'}
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    {:else if name === 'send'}
        <line x1="12" y1="19" x2="12" y2="5" />
        <polyline points="5 12 12 5 19 12" />
    {:else if name === 'stop'}
        <rect x="5" y="5" width="14" height="14" rx="2" />
    {:else if name === 'play'}
        <polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none" />
    {:else if name === 'target'}
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="4.5" />
        <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
    {:else if name === 'folder'}
        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
    {:else if name === 'terminal'}
        <polyline points="4 17 10 11 4 5" />
        <line x1="12" y1="19" x2="20" y2="19" />
    {:else if name === 'refresh'}
        <polyline points="23 4 23 10 17 10" />
        <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
    {:else if name === 'list'}
        <line x1="10" y1="6" x2="21" y2="6" />
        <line x1="10" y1="12" x2="21" y2="12" />
        <line x1="10" y1="18" x2="21" y2="18" />
        <polyline points="3 6 4 7 6 5" />
        <polyline points="3 12 4 13 6 11" />
        <polyline points="3 18 4 19 6 17" />
    {:else if name === 'circle'}
        <circle cx="12" cy="12" r="8" />
    {:else}
        <circle cx="12" cy="12" r="5" fill="currentColor" stroke="none" />
    {/if}
</svg>
