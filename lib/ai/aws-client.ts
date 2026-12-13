import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import { awsCredentialsProvider } from "@vercel/oidc-aws-credentials-provider";

/**
 * Server-only AWS client factory. Local development uses the normal AWS SDK
 * credential chain. Vercel can set VERCEL_AWS_ROLE_ARN to exchange its OIDC
 * token for short-lived, narrowly scoped credentials instead of storing
 * personal or long-lived AWS access keys.
 */
export function createBedrockClient(params: {
  region?: string;
  maxAttempts?: number;
}): BedrockRuntimeClient {
  const roleArn = process.env.VERCEL_AWS_ROLE_ARN?.trim();
  return new BedrockRuntimeClient({
    region: params.region ?? process.env.AWS_REGION,
    maxAttempts: params.maxAttempts ?? 2,
    ...(roleArn
      ? {
          credentials: awsCredentialsProvider({
            roleArn,
            roleSessionName: "sejukops-bedrock",
            durationSeconds: 3600,
          }),
        }
      : {}),
  });
}

export function bedrockCredentialMode(): "vercel_oidc" | "aws_default_chain" {
  return process.env.VERCEL_AWS_ROLE_ARN?.trim() ? "vercel_oidc" : "aws_default_chain";
}