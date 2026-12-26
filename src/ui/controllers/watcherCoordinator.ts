import * as fs from 'fs';
import type { Logger } from '../../utils/logger';

interface ManagedWatcher {
    key: string;
    targetPath: string;
    onChange: () => void;
    watcher: fs.FSWatcher | null;
    retryTimer: NodeJS.Timeout | null;
    debounceTimer: NodeJS.Timeout | null;
}

/**
 * Coordinates filesystem watchers with automatic retry when a directory doesn't exist
 * yet at activation time and leak-free disposal on extension deactivate.
 */
export class WatcherCoordinator {
    private logger: Logger;
    private entries = new Map<string, ManagedWatcher>();
    private disposed = false;

    constructor(logger: Logger) {
        this.logger = logger;
    }

    public watch(key: string, targetPath: string, onChange: () => void, recursive = false): void {
        this.unwatch(key);
        const entry: ManagedWatcher = {
            key,
            targetPath,
            onChange,
            watcher: null,
            retryTimer: null,
            debounceTimer: null
        };
        this.entries.set(key, entry);
        this.tryAttach(entry, recursive);
    }

    private tryAttach(entry: ManagedWatcher, recursive: boolean): void {
        if (this.disposed || !this.entries.has(entry.key)) return;
        if (!fs.existsSync(entry.targetPath)) {
            entry.retryTimer = setTimeout(() => this.tryAttach(entry, recursive), 15000);
            if (typeof entry.retryTimer.unref === 'function') entry.retryTimer.unref();
            return;
        }
        try {
            entry.watcher = fs.watch(entry.targetPath, { recursive }, () => {
                if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
                entry.debounceTimer = setTimeout(() => {
                    entry.debounceTimer = null;
                    if (!this.disposed) entry.onChange();
                }, 400);
            });
            entry.watcher.on('error', (err) => {
                this.logger.debug(`Watcher "${entry.key}" error:`, err);
                this.closeWatcherOnly(entry);
                entry.retryTimer = setTimeout(() => this.tryAttach(entry, recursive), 15000);
                if (typeof entry.retryTimer.unref === 'function') entry.retryTimer.unref();
            });
        } catch (err) {
            this.logger.debug(`Watcher "${entry.key}" attach failed:`, err);
        }
    }

    private closeWatcherOnly(entry: ManagedWatcher): void {
        if (entry.watcher) {
            try { entry.watcher.close(); } catch {}
            entry.watcher = null;
        }
    }

    public unwatch(key: string): void {
        const entry = this.entries.get(key);
        if (!entry) return;
        this.closeWatcherOnly(entry);
        if (entry.retryTimer) clearTimeout(entry.retryTimer);
        if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
        this.entries.delete(key);
    }

    public dispose(): void {
        this.disposed = true;
        for (const key of Array.from(this.entries.keys())) {
            this.unwatch(key);
        }
    }
}
