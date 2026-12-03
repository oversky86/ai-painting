import type { BusinessStatus } from "./business-status.server";
import type {
  ModificationRequestWithNotes,
  PortraitVersionRow,
} from "./supplier-store.server";

/**
 * A version may have multiple requests when the studio asks the customer to
 * clarify or replace an earlier request. Keep every request for the audit trail.
 */
export type PortraitProgress = {
  versions: PortraitVersionRow[];
  requests: ModificationRequestWithNotes[];
  /** Latest valid version number (0 before the first upload). */
  versionCount: number;
  modificationCount: number;
  /** Version number the supplier uploads next. */
  nextVersion: number;
  staleVersionIds: string[];
  staleRequestIds: string[];
};

export function resolvePortraitProgress(
  status: BusinessStatus,
  versions: PortraitVersionRow[],
  requests: ModificationRequestWithNotes[],
): PortraitProgress {
  const sortedVersions = [...versions].sort((a, b) => a.version_number - b.version_number);
  const validVersions = sortedVersions;
  const versionCount = validVersions[validVersions.length - 1]?.version_number || 0;
  const validRequests = [...requests]
    .filter((request) => request.against_version <= versionCount)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));

  const validVersionIds = new Set(validVersions.map((v) => v.id));
  const validRequestIds = new Set(validRequests.map((r) => r.id));
  return {
    versions: validVersions,
    requests: validRequests,
    versionCount,
    modificationCount: validRequests.length,
    nextVersion: versionCount + 1,
    staleVersionIds: sortedVersions.filter((v) => !validVersionIds.has(v.id)).map((v) => v.id),
    staleRequestIds: requests.filter((r) => !validRequestIds.has(r.id)).map((r) => r.id),
  };
}
