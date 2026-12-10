import { ProxyConfig, FilteredTool, FilterPatterns } from './types.js';
import { UpstreamConnection, MCPClient } from './upstream-client.js';
import { applyFilters } from './filter.js';
import { formatCommandDisplay } from './utils/command-formatter.js';
import { PolicyFile, createAuditLog, type AuditLog } from './policy.js';

const POLICY_POLL_MS = 1000;

export class ProxyOrchestrator {
  private config: ProxyConfig;
  private upstreamConnection: UpstreamConnection;
  private tools: FilteredTool[] | null = null;
  private ready: boolean = false;
  private readonly policyFile: PolicyFile | null;
  private readonly audit: AuditLog;
  private poll: NodeJS.Timeout | undefined;
  private refreshing: Promise<void> = Promise.resolve();
  private toolsChanged: () => void = () => {};

  constructor(config: ProxyConfig, client: MCPClient) {
    this.config = config;
    this.policyFile = config.policyPath ? new PolicyFile(config.policyPath) : null;
    this.audit = createAuditLog(config.auditPath);

    // Determine identifier string based on config mode
    const identifier =
      config.mode === 'http'
        ? config.upstreamUrl
        : formatCommandDisplay(config.upstreamCommand, config.upstreamArgs);

    this.upstreamConnection = new UpstreamConnection(identifier, client, config.timeouts);

    client.onToolListChanged?.(() => {
      void this.refresh().then(
        () => this.toolsChanged(),
        (error: Error) => console.error(`Could not refresh tools from upstream: ${error.message}`)
      );
    });
  }

  async startup(): Promise<void> {
    await this.upstreamConnection.connect();

    this.tools = await this.upstreamConnection.fetchTools();

    const patterns = this.patterns();
    // Fails the startup on an invalid pattern instead of failing the first request.
    applyFilters(this.tools, patterns);
    this.record({ event: 'start', allow: patterns.allowPatterns, deny: patterns.denyPatterns });

    if (this.policyFile) {
      this.poll = setInterval(() => this.syncPolicy(), POLICY_POLL_MS);
      this.poll.unref();
    }
    this.ready = true;
  }

  /** Fetches the upstream tool list again. Chained so an older response never wins. */
  refresh(): Promise<void> {
    const next = this.refreshing
      .catch(() => undefined)
      .then(async () => {
        this.tools = await this.upstreamConnection.refreshTools();
      });
    this.refreshing = next;
    return next;
  }

  onToolsChanged(listener: () => void): void {
    this.toolsChanged = listener;
  }

  record(entry: Record<string, unknown>): void {
    this.audit(entry);
  }

  getCachedTools(): FilteredTool[] {
    if (!this.ready || this.tools === null) {
      throw new Error('Proxy not ready');
    }

    return applyFilters(this.tools, this.patterns()).allowed;
  }

  isToolAllowed(name: string): boolean {
    return this.getCachedTools().some((tool) => tool.name === name);
  }

  isReady(): boolean {
    return this.ready;
  }

  getUpstreamConnection(): UpstreamConnection {
    return this.upstreamConnection;
  }

  shutdown(): void {
    clearInterval(this.poll);
    this.upstreamConnection.disconnect();
    this.ready = false;
  }

  // Read on every use, so a call is always judged by the policy file as it is now.
  private patterns(): FilterPatterns {
    this.syncPolicy();
    return this.policyFile?.current() ?? this.config;
  }

  private syncPolicy(): void {
    if (!this.policyFile?.reload()) {
      return;
    }

    const { allowPatterns, denyPatterns } = this.policyFile.current();
    try {
      this.record({ event: 'policy_changed', allow: allowPatterns, deny: denyPatterns });
    } catch (error) {
      console.error(`Could not write the audit log: ${(error as Error).message}`);
    }
    this.toolsChanged();
  }
}
