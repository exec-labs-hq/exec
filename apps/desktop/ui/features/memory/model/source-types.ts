/** Memory source descriptors and agent memory-tool setup, mirroring exec-memory-protocol. */

import type { CoverageLevel } from './types.js';

export type ContentLevel = 'metadata' | 'visible_content' | 'tools_and_output';

export type SourceStatusKind = 'idle' | 'scanning' | 'healthy' | 'partial' | 'degraded' | 'unavailable';

export interface SourceCapabilities {
  can_capture_future: boolean;
  can_import_history: boolean;
  can_choose_content_level: boolean;
  can_refresh: boolean;
  can_remove_imported_data: boolean;
  can_configure_mcp: boolean;
}

export type SourceMcpConfigStatus = 'configured' | 'needs_user_approval' | 'unsupported' | 'failed';

export interface SourceMcpConfigResult {
  status: SourceMcpConfigStatus;
  source_id: string;
  details?: string | null;
  guidance?: string | null;
  error?: string | null;
  reason?: string | null;
}

export type SourceMcpToolsStatus =
  | { state: 'configured' }
  | { state: 'outdated' }
  | { state: 'partial'; missing_tools: string[] }
  | { state: 'not_configured' }
  | { state: 'agent_not_initialized' };

export interface SourceDescriptor {
  id: string;
  harness_id: string;
  display_name: string;
  enabled: boolean;
  content_level: ContentLevel;
  status: SourceStatusKind;
  coverage: CoverageLevel;
  diagnostic_code?: string | null;
  capabilities: SourceCapabilities;
  discovered_count?: number | null;
  imported_count?: number | null;
  stored_bytes?: number | null;
  last_checked_at?: number | null;
  mcp_tools?: SourceMcpToolsStatus | null;
}
