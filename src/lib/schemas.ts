import { NextResponse } from "next/server";
import { z } from "zod";

// GitHub allows legacy names with a trailing hyphen and managed users with an
// underscore. Being stricter would make those people impossible to remove.
export const USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;
const TOPIC_PATTERN = /^[a-z0-9][a-z0-9-]{0,49}$/;
const KEY_PATTERN =
  /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/=]+( .*)?$/;

/** GitHub's own limit for Actions secrets and variables. */
const MAX_VALUE_BYTES = 48 * 1024;

// "." and ".." would change which GitHub API path a request hits
const notDotPath = (v: string) => v !== "." && v !== "..";

const repo = z
  .string({ error: "repo is required" })
  .regex(/^[A-Za-z0-9._-]{1,100}$/, "repo must be a valid repository name")
  .refine(notDotPath, "repo must be a valid repository name");

const envName = z
  .string({ error: "Environment name is required" })
  .min(1, "Environment name is required")
  .max(255, "Environment name must be 255 characters or fewer")
  .refine((v) => notDotPath(v) && !/[\u0000-\u001f\u007f]/.test(v), "Environment name is not valid");

const username = z
  .string({ error: "username is required" })
  .regex(USERNAME_PATTERN, "username must be a valid GitHub username");

const entryName = z
  .string({ error: "name is required" })
  .max(255, "Name must be 255 characters or fewer")
  .regex(/^[A-Z0-9_]+$/, "Name must contain only uppercase letters, digits, and underscores")
  .refine((v) => !v.startsWith("GITHUB_"), "Name cannot start with GITHUB_");

const value = z
  .string({ error: "value is required" })
  .refine((v) => Buffer.byteLength(v) <= MAX_VALUE_BYTES, "Value must be 48 KB or smaller");
const secretValue = value.min(1, "value is required");

const id = (field: string) => {
  const message = `${field} is required and must be a number`;
  return z.number({ error: message }).int(message).positive(message);
};

export const repoUserSchema = z.object({ repo, username });
export const userSchema = z.object({ username });
export const revokeInvitationSchema = z.object({ repo, invitationId: id("invitationId") });
export const resendInvitationSchema = z.object({ repo, invitationId: id("invitationId"), username });

export const secretSchema = z.object({ repo, name: entryName, value: secretValue });
export const variableSchema = z.object({ repo, name: entryName, value });
export const entryRefSchema = z.object({ repo, name: entryName });

export const environmentSchema = z.object({ repo, name: envName });
export const envSecretSchema = z.object({ repo, env: envName, name: entryName, value: secretValue });
export const envVariableSchema = z.object({ repo, env: envName, name: entryName, value });
export const envEntryRefSchema = z.object({ repo, env: envName, name: entryName });

export const createDeployKeySchema = z.object({
  repo,
  title: z
    .string({ error: "title is required (max 100 characters)" })
    .trim()
    .min(1, "title is required (max 100 characters)")
    .max(100, "title is required (max 100 characters)"),
  key: z
    .string({ error: "key must be an SSH public key (e.g. ssh-ed25519 AAAA…)" })
    .trim()
    .max(16 * 1024, "key is too long")
    .regex(KEY_PATTERN, "key must be an SSH public key (e.g. ssh-ed25519 AAAA…)"),
  readOnly: z.boolean({ error: "readOnly must be a boolean" }).default(true),
});
export const deleteDeployKeySchema = z.object({ repo, keyId: id("keyId") });

const TOPICS_ERROR = "topics must be up to 20 lowercase words (letters, digits, hyphens; max 50 chars each)";
export const repoSettingsSchema = z.object({
  repo,
  description: z
    .string({ error: "description must be at most 350 characters" })
    .max(350, "description must be at most 350 characters")
    .optional(),
  homepage: z
    .string({ error: "homepage must be a string" })
    .max(255, "homepage must be at most 255 characters")
    .regex(/^(https?:\/\/\S+)?$/, "homepage must be a full URL starting with http:// or https://")
    .optional(),
  topics: z
    .array(z.string({ error: TOPICS_ERROR }).regex(TOPIC_PATTERN, TOPICS_ERROR), { error: TOPICS_ERROR })
    .max(20, TOPICS_ERROR)
    .optional(),
  private: z.boolean({ error: "private must be a boolean" }).optional(),
  archived: z.boolean({ error: "archived must be a boolean" }).optional(),
});

/** For query parameters, where a full schema would be overkill. */
export const isRepoName = (v: unknown): v is string => repo.safeParse(v).success;
export const isEnvName = (v: unknown): v is string => envName.safeParse(v).success;

type Parsed<T> = { data: T; invalid?: undefined } | { data?: undefined; invalid: NextResponse };

/**
 * Read and validate a JSON request body.
 *
 * Usage:
 *   const { data, invalid } = await parseBody(request, schema);
 *   if (invalid) return invalid;
 */
export async function parseBody<S extends z.ZodType>(request: Request, schema: S): Promise<Parsed<z.output<S>>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { invalid: NextResponse.json({ error: "Request body must be valid JSON" }, { status: 400 }) };
  }

  const result = schema.safeParse(body);
  if (result.success) return { data: result.data };
  return {
    invalid: NextResponse.json({ error: result.error.issues[0]?.message ?? "Invalid request" }, { status: 400 }),
  };
}
