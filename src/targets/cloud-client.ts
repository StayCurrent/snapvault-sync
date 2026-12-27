import { cloudProvider, type CloudConnection, type CloudCredential, type ObjectStoreClient, type ObjectStoreTransport } from "../core/cloud-connection";
import { OssRestClient } from "./oss-rest-client";
import { S3RestClient } from "./s3-rest-client";

/** Build the provider-specific signer while keeping one repository and pairing contract. */
export function createCloudClient(connection: CloudConnection, credential: CloudCredential, transport: ObjectStoreTransport): ObjectStoreClient {
  const provider = cloudProvider(connection);
  const common = {
    region: connection.region,
    bucket: connection.bucket,
    prefix: connection.prefix,
    ...(connection.endpoint ? { endpoint: connection.endpoint } : {}),
    accessKeyId: credential.accessKeyId,
    accessKeySecret: credential.accessKeySecret,
    ...(credential.securityToken ? { securityToken: credential.securityToken } : {}),
  };
  return provider === "s3"
    ? new S3RestClient({ ...common, ...(connection.pathStyle !== undefined ? { pathStyle: connection.pathStyle } : {}) }, transport)
    : new OssRestClient(common, transport);
}
