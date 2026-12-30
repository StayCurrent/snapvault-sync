import type { CloudConnection, CloudProvider } from "./cloud-connection";
import type { CloudPairingLink } from "./pairing-link";

/** Non-secret form draft. Secret values stay in the password inputs and are never persisted here. */
export interface CloudSetupDraft {
  provider: CloudProvider;
  region: string;
  bucket: string;
  prefix: string;
  endpoint: string;
  pathStyle: boolean;
  accessKeyId: string;
  oneTime: string;
}

export function emptyCloudSetupDraft(provider: CloudProvider): CloudSetupDraft {
  return { provider, region: "", bucket: "", prefix: "", endpoint: "", pathStyle: provider === "s3", accessKeyId: "", oneTime: "" };
}

export function cloudSetupDraftFromConnection(provider: CloudProvider, connection: CloudConnection | undefined, accessKeyId = ""): CloudSetupDraft {
  return {
    provider,
    region: connection?.region ?? "",
    bucket: connection?.bucket ?? "",
    prefix: connection?.prefix ?? "",
    endpoint: connection?.endpoint ?? "",
    pathStyle: connection?.pathStyle !== false,
    accessKeyId,
    oneTime: "",
  };
}

export function connectionFromDraft(draft: CloudSetupDraft): CloudConnection {
  return {
    provider: draft.provider,
    region: draft.region.trim(),
    bucket: draft.bucket.trim(),
    prefix: draft.prefix.trim(),
    ...(draft.endpoint.trim() ? { endpoint: draft.endpoint.trim() } : {}),
    ...(draft.provider === "s3" ? { pathStyle: draft.pathStyle } : {}),
  };
}

export function applyPairingLinkToDraft(draft: CloudSetupDraft, link: CloudPairingLink): CloudSetupDraft {
  return {
    ...draft,
    provider: link.provider ?? draft.provider,
    region: link.region,
    bucket: link.bucket,
    prefix: link.prefix,
    endpoint: link.endpoint ?? "",
    pathStyle: link.provider === "s3" ? link.pathStyle !== false : false,
    oneTime: link.code,
  };
}

export function isPairingLinkInput(value: string): boolean {
  return /^snapvault-sync:\/\/(?:oss|s3)-pair\?/i.test(value.trim());
}
