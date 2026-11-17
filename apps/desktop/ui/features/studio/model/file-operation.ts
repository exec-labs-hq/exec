// The platform owns these DTOs (contracts: finite native file operations). Types only,
// no values; the feature re-exports so existing imports keep their path.
export type {
  StudioFileOperationResult,
  StudioFileOperationStart,
  StudioFileOperationStatus,
  StudioImportIssue,
  StudioImportIssueCode,
} from "../../../platform/tauri/studio/file-operation.js";
