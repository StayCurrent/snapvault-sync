import type { CloudConnection, CloudCredentialInput, CloudProvider } from "./cloud-connection";
import type { CloudLibrarySummary } from "./cloud-library-discovery";

export interface ConnectionEditInput {
  connection: CloudConnection;
  credential: CloudCredentialInput;
}

export interface ConnectionEditValidation {
  targetChanged: boolean;
  librarySummary?: CloudLibrarySummary;
}

export function sameCloudTarget(
  current: Pick<CloudConnection, "provider" | "bucket" | "prefix">,
  candidate: Pick<CloudConnection, "provider" | "bucket" | "prefix">,
  provider: CloudProvider,
): boolean {
  const prefix = (value: string): string => value.trim().replace(/^\/+|\/+$/g, "");
  return (candidate.provider ?? provider) === (current.provider ?? provider)
    && current.bucket.trim() === candidate.bucket.trim()
    && prefix(current.prefix) === prefix(candidate.prefix);
}
